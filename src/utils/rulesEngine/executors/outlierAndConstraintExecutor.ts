import type { RawRow } from '../../../types/pipeline';
import { cleanStructuralText } from '../../cleaningRules';
import { safeRegexTest } from '../ruleEvaluators';
import type { CellDiffRecord, RuleConfig } from '../types';
import { parseStrictCalendarDate } from './dateAndTypeExecutor';
import { MISSING_EXECUTOR_NULL_TOKENS } from './missingValueExecutor';
import {
  createEmptyMetricsBucket,
  extractRowId,
  resolveRuleTargetColumns,
  type AnomalyAction,
  type AnomalyDetectorKind,
  type AnomalyRecord,
  type ExecutorContext,
  type ExecutorResult,
  type RuleExecutor,
} from './types';

export interface OutlierAndConstraintParams {
  // Domain constraints
  minValue?: number;
  maxValue?: number;
  inclusiveMin?: boolean;
  inclusiveMax?: boolean;
  minLength?: number;
  maxLength?: number;
  enumAllowlist?: string[];
  referentialSet?: string[];
  caseInsensitive?: boolean;
  regexPattern?: string;
  crossFieldColumn?: string;
  crossFieldOperator?: 'lt' | 'lte' | 'gt' | 'gte' | 'eq' | 'neq';
  // Statistical outlier detector
  detector?: 'iqr' | 'z_score' | 'modified_z_score' | 'percentile';
  iqrMultiplier?: number;
  zThreshold?: number;
  lowerPercentile?: number; // 0..1 or 0..100
  upperPercentile?: number; // 0..1 or 0..100
  minSampleSize?: number;
  // Action when violation / outlier detected
  action?: AnomalyAction;
  nullTokens?: string[];
}

function interpolateQuantile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const clampedP = Math.max(0, Math.min(1, p));
  const pos = clampedP * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const frac = pos - lo;
  return sorted[lo] * (1 - frac) + sorted[hi] * frac;
}

function normalizePercentileFraction(raw: number | undefined, defaultFrac: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return defaultFrac;
  return raw > 1 ? raw / 100 : raw;
}

interface StatBounds {
  detector: 'iqr' | 'z_score' | 'modified_z_score' | 'percentile';
  lowerBound: number;
  upperBound: number;
  threshold?: number;
  skipZeroVariance?: boolean;
  scoreForValue: (val: number) => number;
}

function computeStatisticalBounds(
  values: readonly number[],
  detector: 'iqr' | 'z_score' | 'modified_z_score' | 'percentile',
  params: OutlierAndConstraintParams
): StatBounds | null {
  const minSample = Math.max(1, Math.floor(params.minSampleSize ?? 4));
  if (values.length < minSample) return null;

  const sorted = values.slice().sort((a, b) => a - b);
  if (sorted[0] === sorted[sorted.length - 1]) {
    // Constant column -> zero variance, never divide by zero or flag false outliers
    return null;
  }

  if (detector === 'iqr') {
    const k = typeof params.iqrMultiplier === 'number' && Number.isFinite(params.iqrMultiplier)
      ? Math.max(0, params.iqrMultiplier)
      : 1.5;
    const q1 = interpolateQuantile(sorted, 0.25);
    const q3 = interpolateQuantile(sorted, 0.75);
    const iqr = q3 - q1;
    if (iqr === 0) {
      return null;
    }
    const lowerBound = q1 - k * iqr;
    const upperBound = q3 + k * iqr;
    return {
      detector,
      lowerBound,
      upperBound,
      threshold: k,
      scoreForValue: (x) =>
        x < lowerBound ? (q1 - x) / iqr : x > upperBound ? (x - q3) / iqr : 0,
    };
  }

  if (detector === 'z_score') {
    const threshold = typeof params.zThreshold === 'number' && Number.isFinite(params.zThreshold)
      ? Math.max(0.1, params.zThreshold)
      : 3.0;
    const mean = values.reduce((acc, v) => acc + v, 0) / values.length;
    const variance =
      values.reduce((acc, v) => acc + Math.pow(v - mean, 2), 0) / values.length;
    const stddev = Math.sqrt(variance);
    if (stddev === 0) return null;
    const lowerBound = mean - threshold * stddev;
    const upperBound = mean + threshold * stddev;
    return {
      detector,
      lowerBound,
      upperBound,
      threshold,
      scoreForValue: (x) => Math.abs(x - mean) / stddev,
    };
  }

  if (detector === 'modified_z_score') {
    const threshold = typeof params.zThreshold === 'number' && Number.isFinite(params.zThreshold)
      ? Math.max(0.1, params.zThreshold)
      : 3.5;
    const median = interpolateQuantile(sorted, 0.5);
    const absDevs = sorted.map((v) => Math.abs(v - median)).sort((a, b) => a - b);
    const mad = interpolateQuantile(absDevs, 0.5);
    if (mad === 0) {
      return null;
    }
    const scale = 0.6745;
    const delta = (threshold * mad) / scale;
    return {
      detector,
      lowerBound: median - delta,
      upperBound: median + delta,
      threshold,
      scoreForValue: (x) => (scale * Math.abs(x - median)) / mad,
    };
  }

  // percentile
  const pLow = normalizePercentileFraction(params.lowerPercentile, 0.01);
  const pHigh = normalizePercentileFraction(params.upperPercentile, 0.99);
  const lowerBound = interpolateQuantile(sorted, Math.min(pLow, pHigh));
  const upperBound = interpolateQuantile(sorted, Math.max(pLow, pHigh));
  return {
    detector: 'percentile',
    lowerBound,
    upperBound,
    scoreForValue: (x) => (x < lowerBound ? lowerBound - x : x > upperBound ? x - upperBound : 0),
  };
}

export const outlierAndConstraintExecutor: RuleExecutor<OutlierAndConstraintParams> = {
  id: 'outlier_and_constraint_executor',
  category: 'constraints',
  description:
    'Domain constraint validator (min/max inclusive/exclusive, length, regex, allowed sets, cross-field, referential) and statistical outlier detector (IQR, Z-score, Modified Z/MAD, Percentile) with flag/clamp/nullify/quarantine/reject actions.',

  execute(
    rule: RuleConfig & { params: OutlierAndConstraintParams },
    rows: readonly RawRow[],
    context: ExecutorContext
  ): ExecutorResult {
    const params = rule.params ?? {};
    const action: AnomalyAction = params.action ?? 'quarantine';
    const nullSet = new Set(
      (params.nullTokens && params.nullTokens.length > 0
        ? params.nullTokens
        : MISSING_EXECUTOR_NULL_TOKENS
      ).map((t) => t.trim().toLowerCase())
    );

    const workingRows: RawRow[] = rows.map((r) => ({
      sourceRow: r.sourceRow,
      values: r?.values && typeof r.values === 'object' ? { ...r.values } : {},
    }));
    const targetCols = resolveRuleTargetColumns(workingRows, rule);

    // Precompute statistical bounds per column if statistical detector configured
    const statBoundsByCol = new Map<string, StatBounds | null>();
    if (params.detector) {
      for (const col of targetCols) {
        const numericVals: number[] = [];
        for (const r of workingRows) {
          const raw = cleanStructuralText(String(r.values[col] ?? ''));
          if (raw === '' || nullSet.has(raw.toLowerCase())) continue;
          const n = Number(raw.replace(/,/g, ''));
          if (Number.isFinite(n)) numericVals.push(n);
        }
        statBoundsByCol.set(col, computeStatisticalBounds(numericVals, params.detector, params));
      }
    }

    const cellDiffs: CellDiffRecord[] = [];
    const anomalies: AnomalyRecord[] = [];
    const rowErrors: Array<{ sourceRow: number; message: string }> = [];
    const matchedRowSet = new Set<number>();
    const blockedRowSet = new Set<number>();
    const erroredRowSet = new Set<number>();
    const metrics = createEmptyMetricsBucket();

    let modifiedCells = 0;
    let unchangedCells = 0;
    let anomalySeq = 0;

    for (let rowIdx = 0; rowIdx < workingRows.length; rowIdx++) {
      const row = workingRows[rowIdx];
      const rowId = extractRowId(row, rowIdx);

      for (const col of targetCols) {
        const before = String(row.values[col] ?? '');
        const trimmed = before.trim();

        if (trimmed === '' || nullSet.has(trimmed.toLowerCase())) {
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

        interface ViolationSpec {
          detector: AnomalyDetectorKind;
          reasonCode: string;
          message: string;
          lowerBound?: number;
          upperBound?: number;
          threshold?: number;
          score?: number;
          numericVal?: number;
          clampable?: boolean;
        }

        let violation: ViolationSpec | null = null;

        // 1. Numeric domain bounds
        const hasMin = typeof params.minValue === 'number' && Number.isFinite(params.minValue);
        const hasMax = typeof params.maxValue === 'number' && Number.isFinite(params.maxValue);
        if (hasMin || hasMax) {
          const num = Number(trimmed.replace(/,/g, ''));
          if (!Number.isFinite(num)) {
            violation = {
              detector: 'domain_bounds',
              reasonCode: 'INVALID_TYPE',
              message: `Column "${col}" requires a numeric value for bounds check.`,
            };
          } else {
            const incMin = params.inclusiveMin !== false;
            const incMax = params.inclusiveMax !== false;
            const belowMin = hasMin && (incMin ? num < params.minValue! : num <= params.minValue!);
            const aboveMax = hasMax && (incMax ? num > params.maxValue! : num >= params.maxValue!);
            if (belowMin || aboveMax) {
              violation = {
                detector: 'domain_bounds',
                reasonCode: 'OUT_OF_RANGE',
                message: `Value ${num} violates numeric bounds [${params.minValue ?? '-∞'}, ${params.maxValue ?? '+∞'}].`,
                lowerBound: params.minValue,
                upperBound: params.maxValue,
                numericVal: num,
                clampable: true,
              };
            }
          }
        }

        // 2. String length bounds
        if (!violation) {
          const minL = typeof params.minLength === 'number' && Number.isFinite(params.minLength) ? params.minLength : undefined;
          const maxL = typeof params.maxLength === 'number' && Number.isFinite(params.maxLength) ? params.maxLength : undefined;
          if (minL !== undefined && trimmed.length < minL) {
            violation = {
              detector: 'length',
              reasonCode: 'LENGTH_BOUNDS',
              message: `Length ${trimmed.length} is below minLength ${minL}.`,
              lowerBound: minL,
              upperBound: maxL,
            };
          } else if (maxL !== undefined && trimmed.length > maxL) {
            violation = {
              detector: 'length',
              reasonCode: 'LENGTH_BOUNDS',
              message: `Length ${trimmed.length} exceeds maxLength ${maxL}.`,
              lowerBound: minL,
              upperBound: maxL,
            };
          }
        }

        // 3. Enum allowlist
        if (!violation && Array.isArray(params.enumAllowlist) && params.enumAllowlist.length > 0) {
          const caseInsensitive = params.caseInsensitive === true;
          const match = params.enumAllowlist.some((item) =>
            caseInsensitive
              ? String(item).trim().toLowerCase() === trimmed.toLowerCase()
              : String(item) === trimmed
          );
          if (!match) {
            violation = {
              detector: 'allowed_set',
              reasonCode: 'SCHEMA_MISMATCH',
              message: `Value "${trimmed}" is not in allowed enum set.`,
            };
          }
        }

        // 4. Referential integrity check
        if (!violation && Array.isArray(params.referentialSet) && params.referentialSet.length > 0) {
          const caseInsensitive = params.caseInsensitive === true;
          const match = params.referentialSet.some((item) =>
            caseInsensitive
              ? String(item).trim().toLowerCase() === trimmed.toLowerCase()
              : String(item) === trimmed
          );
          if (!match) {
            violation = {
              detector: 'referential',
              reasonCode: 'REFERENTIAL_MISMATCH',
              message: `Value "${trimmed}" failed referential integrity lookup.`,
            };
          }
        }

        // 5. ReDoS-safe regex validation
        if (!violation && typeof params.regexPattern === 'string' && params.regexPattern.length > 0) {
          const check = safeRegexTest(params.regexPattern, trimmed);
          if (check.error) {
            erroredRowSet.add(row.sourceRow);
            matchedRowSet.add(row.sourceRow);
            rowErrors.push({ sourceRow: row.sourceRow, message: check.error });
            cellDiffs.push({
              sourceRow: row.sourceRow,
              column: col,
              ruleId: rule.ruleId,
              category: rule.category,
              status: 'errored',
              beforeValue: before,
              afterValue: before,
              reasonCode: 'UNSAFE_REGEX',
              reason: check.error,
            });
            continue;
          }
          if (!check.matched) {
            violation = {
              detector: 'regex',
              reasonCode: 'SCHEMA_MISMATCH',
              message: `Value does not match required pattern.`,
            };
          }
        }

        // 6. Cross-field comparison (numeric or date-aware)
        if (!violation && typeof params.crossFieldColumn === 'string' && params.crossFieldColumn.trim()) {
          const otherCol = params.crossFieldColumn.trim();
          const op = params.crossFieldOperator ?? 'lte';
          if (otherCol in row.values) {
            const otherTrimmed = String(row.values[otherCol] ?? '').trim();
            if (otherTrimmed !== '' && !nullSet.has(otherTrimmed.toLowerCase())) {
              const lNum = Number(trimmed.replace(/,/g, ''));
              const rNum = Number(otherTrimmed.replace(/,/g, ''));
              let cmp: number;
              if (Number.isFinite(lNum) && Number.isFinite(rNum)) {
                cmp = lNum - rNum;
              } else {
                const lDate = parseStrictCalendarDate(trimmed);
                const rDate = parseStrictCalendarDate(otherTrimmed);
                if (lDate.ok && rDate.ok && lDate.utcMs !== undefined && rDate.utcMs !== undefined) {
                  cmp = lDate.utcMs - rDate.utcMs;
                } else {
                  cmp = trimmed.localeCompare(otherTrimmed);
                }
              }
              const pass =
                op === 'lt' ? cmp < 0 :
                op === 'lte' ? cmp <= 0 :
                op === 'gt' ? cmp > 0 :
                op === 'gte' ? cmp >= 0 :
                op === 'eq' ? cmp === 0 :
                cmp !== 0;

              if (!pass) {
                violation = {
                  detector: 'cross_field',
                  reasonCode: 'OUT_OF_RANGE',
                  message: `Cross-field check failed: "${col}" must be ${op} "${otherCol}".`,
                };
              }
            }
          }
        }

        // 7. Statistical outlier detection (IQR, z_score, modified_z_score, percentile)
        if (!violation && params.detector) {
          const bounds = statBoundsByCol.get(col);
          if (bounds) {
            const num = Number(trimmed.replace(/,/g, ''));
            if (Number.isFinite(num) && (num < bounds.lowerBound || num > bounds.upperBound)) {
              const score = bounds.scoreForValue(num);
              violation = {
                detector: bounds.detector,
                reasonCode: 'OUTLIER_IQR',
                message: `Statistical outlier (${bounds.detector}): ${num} outside [${bounds.lowerBound.toFixed(4)}, ${bounds.upperBound.toFixed(4)}].`,
                lowerBound: bounds.lowerBound,
                upperBound: bounds.upperBound,
                threshold: bounds.threshold,
                score,
                numericVal: num,
                clampable: true,
              };
            }
          }
        }

        if (!violation) {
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

        // Record violation + apply configured action
        metrics.outlierOrConstraintViolations += 1;
        anomalySeq += 1;
        const safeObs = context.redactValue ? context.redactValue(before, col) : before;

        let after = before;
        let diffStatus: CellDiffRecord['status'] = 'blocked';

        if (action === 'clamp_or_winsorize' && violation.clampable && violation.numericVal !== undefined) {
          let clamped = violation.numericVal;
          if (violation.lowerBound !== undefined && clamped < violation.lowerBound) {
            clamped = violation.lowerBound;
          }
          if (violation.upperBound !== undefined && clamped > violation.upperBound) {
            clamped = violation.upperBound;
          }
          after = String(Number(clamped.toFixed(6)));
          row.values[col] = after;
          diffStatus = after !== before ? 'modified' : 'unchanged';
          if (diffStatus === 'modified') {
            modifiedCells += 1;
            matchedRowSet.add(row.sourceRow);
          } else {
            unchangedCells += 1;
          }
        } else if (action === 'nullify') {
          after = '';
          row.values[col] = '';
          diffStatus = before !== '' ? 'modified' : 'unchanged';
          if (diffStatus === 'modified') {
            modifiedCells += 1;
            matchedRowSet.add(row.sourceRow);
          } else {
            unchangedCells += 1;
          }
        } else if (action === 'flag_only') {
          diffStatus = 'unchanged';
          unchangedCells += 1;
          metrics.flaggedCells += 1;
        } else if (action === 'reject') {
          diffStatus = 'errored';
          erroredRowSet.add(row.sourceRow);
          matchedRowSet.add(row.sourceRow);
          rowErrors.push({ sourceRow: row.sourceRow, message: violation.message });
        } else {
          // quarantine
          diffStatus = 'blocked';
          blockedRowSet.add(row.sourceRow);
          matchedRowSet.add(row.sourceRow);
        }

        const safeAfter = context.redactValue ? context.redactValue(after, col) : after;
        anomalies.push({
          anomalyId: `anom-${rule.ruleId}-${anomalySeq}`,
          ruleId: rule.ruleId,
          column: col,
          rowIndex: rowIdx,
          rowId,
          detector: violation.detector,
          actionTaken: action,
          reasonCode: violation.reasonCode,
          message: violation.message,
          observedValue: safeObs,
          lowerBound: violation.lowerBound,
          upperBound: violation.upperBound,
          threshold: violation.threshold,
          score: violation.score,
          beforeValue: safeObs,
          afterValue: safeAfter,
        });

        cellDiffs.push({
          sourceRow: row.sourceRow,
          column: col,
          ruleId: rule.ruleId,
          category: rule.category,
          status: diffStatus,
          beforeValue: before,
          afterValue: after,
          reasonCode: violation.reasonCode,
          reason: violation.message,
        });
      }
    }

    metrics.quarantinedRows = blockedRowSet.size + erroredRowSet.size;
    metrics.validRows = Math.max(0, workingRows.length - metrics.quarantinedRows);

    return {
      evaluation: {
        ruleId: rule.ruleId,
        category: rule.category,
        evaluatedRows: workingRows.length,
        matchedRows: matchedRowSet.size,
        modifiedCells,
        skippedRows: 0,
        unchangedCells,
        blockedRows: blockedRowSet.size,
        erroredRows: erroredRowSet.size,
        cellDiffs,
        rowErrors,
        blockedSourceRows: Array.from(blockedRowSet),
        skippedSourceRows: [],
      },
      nextRows: workingRows,
      imputations: [],
      droppedRows: [],
      duplicateGroups: [],
      anomalies,
      metrics,
    };
  },
};
