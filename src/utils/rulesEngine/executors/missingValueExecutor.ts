import type { RawRow } from '../../../types/pipeline';
import { cleanStructuralText } from '../../cleaningRules';
import type { CellDiffRecord, RuleConfig } from '../types';
import {
  createEmptyMetricsBucket,
  extractRowId,
  resolveRuleTargetColumns,
  type DroppedRowRecord,
  type ExecutorContext,
  type ExecutorResult,
  type ImputationRecord,
  type RuleExecutor,
} from './types';

export const MISSING_EXECUTOR_NULL_TOKENS: readonly string[] = [
  '',
  'null',
  'n/a',
  'na',
  '-',
  'nan',
  'none',
  'nil',
  '--',
  '?',
  '??',
  'missing',
  'undefined',
  'tbd',
];

export type MissingStrategy =
  | 'standardize_empty'
  | 'preserve'
  | 'drop_row'
  | 'fill_constant'
  | 'fill_default'
  | 'impute_mean'
  | 'impute_median'
  | 'impute_mode'
  | 'carry_forward'
  | 'quarantine'
  | 'flag_quarantine';

export interface MissingValueExecutorParams {
  strategy?: MissingStrategy;
  policy?: MissingStrategy;
  nullTokens?: string[];
  extraNullTokens?: string[];
  constantValue?: string;
  fillValue?: string;
  defaultMap?: Record<string, string>;
  useSchemaDefaults?: boolean;
  precision?: number;
  modeTieBreak?: 'first_seen' | 'lexicographic';
  maxGap?: number;
  leadingNullPolicy?: 'leave_null' | 'fill_constant' | 'quarantine' | 'drop_row';
  exceededGapPolicy?: 'leave_null' | 'fill_constant' | 'quarantine' | 'drop_row';
  standardizeEmpty?: boolean;
}

function buildNullTokenSet(params: MissingValueExecutorParams): Set<string> {
  const base =
    Array.isArray(params.nullTokens) && params.nullTokens.length > 0
      ? params.nullTokens
      : MISSING_EXECUTOR_NULL_TOKENS;
  const set = new Set<string>(base.map((t) => String(t ?? '').trim().toLowerCase()));
  set.add('');
  if (Array.isArray(params.extraNullTokens)) {
    for (const tok of params.extraNullTokens) {
      set.add(String(tok ?? '').trim().toLowerCase());
    }
  }
  return set;
}

function isMissingCell(raw: string, tokenSet: Set<string>): boolean {
  const cleaned = cleanStructuralText(String(raw ?? ''));
  if (cleaned === '') return true;
  return tokenSet.has(cleaned.toLowerCase());
}

function roundNumeric(val: number, precision: number): string {
  const factor = Math.pow(10, Math.max(0, Math.min(10, precision)));
  const rounded = Math.round(val * factor) / factor;
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

function computeColumnStats(
  rows: readonly RawRow[],
  column: string,
  tokenSet: Set<string>,
  strategy: MissingStrategy,
  precision: number,
  tieBreak: 'first_seen' | 'lexicographic'
): { ok: true; value: string } | { ok: false; code: string; reason: string } {
  const nonMissing: string[] = [];
  for (const row of rows) {
    const raw = String(row?.values?.[column] ?? '');
    if (!isMissingCell(raw, tokenSet)) {
      nonMissing.push(cleanStructuralText(raw));
    }
  }

  if (nonMissing.length === 0) {
    return {
      ok: false,
      code: 'ZERO_VALID_VALUES',
      reason: `Cannot compute ${strategy} for "${column}": column has zero valid non-null values.`,
    };
  }

  if (strategy === 'impute_mode') {
    const counts = new Map<string, number>();
    for (const v of nonMissing) {
      counts.set(v, (counts.get(v) ?? 0) + 1);
    }
    let bestVal = nonMissing[0];
    let bestCount = 0;
    for (const [val, count] of counts.entries()) {
      if (count > bestCount) {
        bestCount = count;
        bestVal = val;
      } else if (count === bestCount && tieBreak === 'lexicographic' && val.localeCompare(bestVal) < 0) {
        bestVal = val;
      }
    }
    return { ok: true, value: bestVal };
  }

  // Numeric mean / median
  const nums: number[] = [];
  for (const v of nonMissing) {
    const normalized = /^-?[\d,]+(\.\d+)?$/.test(v) ? v.replace(/,/g, '') : v;
    const n = Number(normalized);
    if (!Number.isFinite(n) || normalized === '') {
      return {
        ok: false,
        code: 'INVALID_TYPE',
        reason: `Cannot compute ${strategy} for "${column}": non-numeric value "${v}" encountered.`,
      };
    }
    nums.push(n);
  }

  if (strategy === 'impute_mean') {
    const sum = nums.reduce((acc, n) => acc + n, 0);
    return { ok: true, value: roundNumeric(sum / nums.length, precision) };
  }

  // impute_median
  const sorted = nums.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return { ok: true, value: roundNumeric(median, precision) };
}

function resolveSchemaDefault(
  column: string,
  context: ExecutorContext
): string | undefined {
  const desc = context.schemaContext?.columns.find((c) => c.column === column);
  if (!desc) return undefined;
  switch (desc.dataType) {
    case 'integer':
    case 'number':
      return '0';
    case 'boolean':
      return 'false';
    default:
      return undefined;
  }
}

export const missingValueExecutor: RuleExecutor<MissingValueExecutorParams> = {
  id: 'missing_values_executor',
  category: 'missing_values',
  description:
    'Handles null-token normalization, constant/default fills, deterministic mean/median/mode imputation, LOCF carry-forward, drop_row, and quarantine.',

  execute(
    rule: RuleConfig & { params: MissingValueExecutorParams },
    rows: readonly RawRow[],
    context: ExecutorContext
  ): ExecutorResult {
    const params = rule.params ?? {};
    const strategy: MissingStrategy = (params.strategy ?? params.policy ?? 'standardize_empty') as MissingStrategy;
    const tokenSet = buildNullTokenSet(params);
    const precision = typeof params.precision === 'number' && Number.isFinite(params.precision) ? params.precision : 4;
    const tieBreak = params.modeTieBreak ?? 'first_seen';
    const maxGap = typeof params.maxGap === 'number' && Number.isFinite(params.maxGap) ? Math.max(0, Math.floor(params.maxGap)) : undefined;
    const leadingPolicy = params.leadingNullPolicy ?? 'leave_null';
    const exceededPolicy = params.exceededGapPolicy ?? leadingPolicy;
    const standardizeEmpty = params.standardizeEmpty !== false;

    const workingRows: RawRow[] = rows.map((r) => ({
      sourceRow: r.sourceRow,
      values: r?.values && typeof r.values === 'object' ? { ...r.values } : {},
    }));
    const targetCols = resolveRuleTargetColumns(workingRows, rule);
    const cellDiffs: CellDiffRecord[] = [];
    const imputations: ImputationRecord[] = [];
    const droppedRowsMap = new Map<number, DroppedRowRecord>();
    const blockedRowSet = new Set<number>();
    const skippedRowSet = new Set<number>();
    const matchedRowSet = new Set<number>();
    const metrics = createEmptyMetricsBucket();

    let modifiedCells = 0;
    let unchangedCells = 0;

    // Precompute column-level statistics if needed
    const columnStatCache = new Map<string, ReturnType<typeof computeColumnStats>>();
    if (strategy === 'impute_mean' || strategy === 'impute_median' || strategy === 'impute_mode') {
      for (const col of targetCols) {
        columnStatCache.set(col, computeColumnStats(workingRows, col, tokenSet, strategy, precision, tieBreak));
      }
    }

    // Track carry-forward state per column
    const locfState = new Map<string, { lastVal?: string; lastSourceRow?: number; gap: number }>();
    for (const col of targetCols) {
      locfState.set(col, { gap: 0 });
    }

    for (let rowIdx = 0; rowIdx < workingRows.length; rowIdx++) {
      const row = workingRows[rowIdx];
      const rowId = extractRowId(row, rowIdx);
      const triggeringDropCols: string[] = [];

      for (const col of targetCols) {
        const before = String(row.values[col] ?? '');
        const missing = isMissingCell(before, tokenSet);

        if (!missing) {
          if (strategy === 'carry_forward') {
            locfState.set(col, { lastVal: cleanStructuralText(before), lastSourceRow: row.sourceRow, gap: 0 });
          }
          unchangedCells += 1;
          cellDiffs.push({
            sourceRow: row.sourceRow,
            column: col,
            ruleId: rule.ruleId,
            category: rule.category,
            status: 'unchanged',
            beforeValue: before,
            afterValue: before,
          });
          continue;
        }

        metrics.missingOrNull += 1;

        if (strategy === 'preserve') {
          unchangedCells += 1;
          cellDiffs.push({
            sourceRow: row.sourceRow,
            column: col,
            ruleId: rule.ruleId,
            category: rule.category,
            status: 'unchanged',
            beforeValue: before,
            afterValue: before,
          });
          continue;
        }

        if (strategy === 'standardize_empty') {
          const after = '';
          const status = before !== after ? 'modified' : 'unchanged';
          if (status === 'modified') {
            row.values[col] = after;
            modifiedCells += 1;
            matchedRowSet.add(row.sourceRow);
          } else {
            unchangedCells += 1;
          }
          cellDiffs.push({
            sourceRow: row.sourceRow,
            column: col,
            ruleId: rule.ruleId,
            category: rule.category,
            status,
            beforeValue: before,
            afterValue: after,
            reasonCode: status === 'modified' ? 'NULL_TOKEN' : undefined,
            reason: status === 'modified' ? 'Standardized null token to empty string.' : undefined,
          });
          continue;
        }

        if (strategy === 'drop_row') {
          skippedRowSet.add(row.sourceRow);
          matchedRowSet.add(row.sourceRow);
          triggeringDropCols.push(col);
          cellDiffs.push({
            sourceRow: row.sourceRow,
            column: col,
            ruleId: rule.ruleId,
            category: rule.category,
            status: 'skipped',
            beforeValue: before,
            afterValue: before,
            reasonCode: 'MISSING_VALUE_DROP',
            reason: `Row dropped under drop_row policy for column "${col}".`,
          });
          continue;
        }

        if (strategy === 'quarantine' || strategy === 'flag_quarantine') {
          blockedRowSet.add(row.sourceRow);
          matchedRowSet.add(row.sourceRow);
          cellDiffs.push({
            sourceRow: row.sourceRow,
            column: col,
            ruleId: rule.ruleId,
            category: rule.category,
            status: 'blocked',
            beforeValue: before,
            afterValue: standardizeEmpty ? '' : before,
            reasonCode: 'MISSING_REQUIRED',
            reason: `Missing value in "${col}" quarantined.`,
          });
          continue;
        }

        if (strategy === 'fill_constant' || strategy === 'fill_default') {
          let fillTarget: string | undefined;
          if (strategy === 'fill_constant') {
            fillTarget =
              typeof params.constantValue === 'string'
                ? params.constantValue
                : typeof params.fillValue === 'string'
                ? params.fillValue
                : undefined;
          } else {
            const mappedDefault =
              params.defaultMap && col in params.defaultMap ? params.defaultMap[col] : undefined;
            fillTarget =
              mappedDefault ??
              (typeof params.fillValue === 'string' ? params.fillValue : undefined) ??
              (params.useSchemaDefaults ? resolveSchemaDefault(col, context) : undefined);
          }

          if (fillTarget === undefined) {
            blockedRowSet.add(row.sourceRow);
            matchedRowSet.add(row.sourceRow);
            cellDiffs.push({
              sourceRow: row.sourceRow,
              column: col,
              ruleId: rule.ruleId,
              category: rule.category,
              status: 'blocked',
              beforeValue: before,
              afterValue: before,
              reasonCode: 'MISSING_DEFAULT_VALUE',
              reason: `No explicit constant/default configured for "${col}".`,
            });
            continue;
          }

          const changed = fillTarget !== before;
          row.values[col] = fillTarget;
          if (changed) modifiedCells += 1;
          else unchangedCells += 1;
          matchedRowSet.add(row.sourceRow);
          metrics.imputedCells += 1;
          imputations.push({
            rowIndex: rowIdx,
            rowId,
            column: col,
            strategy,
            reason: `Filled missing cell using ${strategy}.`,
            imputedValue: fillTarget,
          });
          cellDiffs.push({
            sourceRow: row.sourceRow,
            column: col,
            ruleId: rule.ruleId,
            category: rule.category,
            status: changed ? 'modified' : 'unchanged',
            beforeValue: before,
            afterValue: fillTarget,
            reasonCode: 'MISSING_FILLED',
            reason: `Filled missing value with "${fillTarget}".`,
          });
          continue;
        }

        if (strategy === 'impute_mean' || strategy === 'impute_median' || strategy === 'impute_mode') {
          const stat = columnStatCache.get(col)!;
          if (!stat.ok) {
            blockedRowSet.add(row.sourceRow);
            matchedRowSet.add(row.sourceRow);
            if (stat.code === 'INVALID_TYPE') {
              metrics.typeMismatches += 1;
            }
            cellDiffs.push({
              sourceRow: row.sourceRow,
              column: col,
              ruleId: rule.ruleId,
              category: rule.category,
              status: 'blocked',
              beforeValue: before,
              afterValue: before,
              reasonCode: stat.code,
              reason: stat.reason,
            });
            continue;
          }

          row.values[col] = stat.value;
          modifiedCells += 1;
          matchedRowSet.add(row.sourceRow);
          metrics.imputedCells += 1;
          imputations.push({
            rowIndex: rowIdx,
            rowId,
            column: col,
            strategy,
            reason: `Imputed via ${strategy}.`,
            imputedValue: stat.value,
          });
          cellDiffs.push({
            sourceRow: row.sourceRow,
            column: col,
            ruleId: rule.ruleId,
            category: rule.category,
            status: stat.value !== before ? 'modified' : 'unchanged',
            beforeValue: before,
            afterValue: stat.value,
            reasonCode: `IMPUTED_${strategy.toUpperCase()}`,
            reason: `Imputed "${col}" via ${strategy} = "${stat.value}".`,
          });
          continue;
        }

        // carry_forward (LOCF)
        const state = locfState.get(col)!;
        const hasCarry = state.lastVal !== undefined;
        const withinGap = maxGap === undefined || state.gap < maxGap;

        if (hasCarry && withinGap) {
          const fillVal = state.lastVal!;
          state.gap += 1;
          row.values[col] = fillVal;
          modifiedCells += 1;
          matchedRowSet.add(row.sourceRow);
          metrics.imputedCells += 1;
          imputations.push({
            rowIndex: rowIdx,
            rowId,
            column: col,
            strategy: 'carry_forward',
            reason: `Carried forward from row #${state.lastSourceRow}.`,
            imputedValue: fillVal,
            sourceRowIndex: state.lastSourceRow,
          });
          cellDiffs.push({
            sourceRow: row.sourceRow,
            column: col,
            ruleId: rule.ruleId,
            category: rule.category,
            status: fillVal !== before ? 'modified' : 'unchanged',
            beforeValue: before,
            afterValue: fillVal,
            reasonCode: 'IMPUTED_CARRY_FORWARD',
            reason: `LOCF filled from row #${state.lastSourceRow}.`,
          });
        } else {
          const fallbackPolicy = hasCarry ? exceededPolicy : leadingPolicy;
          const fallbackReason = hasCarry
            ? `Carry-forward maxGap (${maxGap}) exceeded.`
            : 'Leading missing value with no prior valid cell.';
          if (fallbackPolicy === 'fill_constant') {
            const constVal = params.constantValue ?? params.fillValue ?? '';
            row.values[col] = constVal;
            if (constVal !== before) modifiedCells += 1;
            else unchangedCells += 1;
            matchedRowSet.add(row.sourceRow);
            metrics.imputedCells += 1;
            imputations.push({
              rowIndex: rowIdx,
              rowId,
              column: col,
              strategy: 'carry_forward_fallback',
              reason: fallbackReason,
              imputedValue: constVal,
            });
            cellDiffs.push({
              sourceRow: row.sourceRow,
              column: col,
              ruleId: rule.ruleId,
              category: rule.category,
              status: constVal !== before ? 'modified' : 'unchanged',
              beforeValue: before,
              afterValue: constVal,
              reasonCode: 'CARRY_FORWARD_FALLBACK',
              reason: fallbackReason,
            });
          } else if (fallbackPolicy === 'quarantine') {
            blockedRowSet.add(row.sourceRow);
            matchedRowSet.add(row.sourceRow);
            cellDiffs.push({
              sourceRow: row.sourceRow,
              column: col,
              ruleId: rule.ruleId,
              category: rule.category,
              status: 'blocked',
              beforeValue: before,
              afterValue: before,
              reasonCode: 'MISSING_REQUIRED',
              reason: fallbackReason,
            });
          } else if (fallbackPolicy === 'drop_row') {
            skippedRowSet.add(row.sourceRow);
            matchedRowSet.add(row.sourceRow);
            triggeringDropCols.push(col);
            cellDiffs.push({
              sourceRow: row.sourceRow,
              column: col,
              ruleId: rule.ruleId,
              category: rule.category,
              status: 'skipped',
              beforeValue: before,
              afterValue: before,
              reasonCode: 'MISSING_VALUE_DROP',
              reason: fallbackReason,
            });
          } else {
            // leave_null
            unchangedCells += 1;
            cellDiffs.push({
              sourceRow: row.sourceRow,
              column: col,
              ruleId: rule.ruleId,
              category: rule.category,
              status: 'unchanged',
              beforeValue: before,
              afterValue: before,
              reasonCode: 'LOCF_LEFT_NULL',
              reason: fallbackReason,
            });
          }
        }
      }

      if (triggeringDropCols.length > 0) {
        droppedRowsMap.set(row.sourceRow, {
          rowIndex: rowIdx,
          rowId,
          reason: `Dropped due to missing value in [${triggeringDropCols.join(', ')}].`,
          triggeringColumns: triggeringDropCols,
        });
      }
    }

    const droppedRows = Array.from(droppedRowsMap.values());
    metrics.droppedRows = skippedRowSet.size;
    metrics.quarantinedRows = blockedRowSet.size;
    metrics.validRows = Math.max(0, workingRows.length - skippedRowSet.size - blockedRowSet.size);

    return {
      evaluation: {
        ruleId: rule.ruleId,
        category: rule.category,
        evaluatedRows: workingRows.length,
        matchedRows: matchedRowSet.size,
        modifiedCells,
        skippedRows: skippedRowSet.size,
        unchangedCells,
        blockedRows: blockedRowSet.size,
        erroredRows: 0,
        cellDiffs,
        rowErrors: [],
        blockedSourceRows: Array.from(blockedRowSet),
        skippedSourceRows: Array.from(skippedRowSet),
      },
      nextRows: workingRows,
      imputations,
      droppedRows,
      duplicateGroups: [],
      anomalies: [],
      metrics,
    };
  },
};
