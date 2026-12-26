import type { RawRow } from '../../../types/pipeline';
import { computeSha256FromText } from '../../hash';
import type { CellDiffRecord, RuleConfig } from '../types';
import { parseStrictCalendarDate } from './dateAndTypeExecutor';
import { MISSING_EXECUTOR_NULL_TOKENS } from './missingValueExecutor';
import {
  createEmptyMetricsBucket,
  extractRowId,
  resolveRuleTargetColumns,
  type DuplicateGroupAudit,
  type ExecutorContext,
  type ExecutorResult,
  type RuleExecutor,
} from './types';

export type DuplicateSurvivorStrategy =
  | 'first'
  | 'last'
  | 'most_complete'
  | 'latest_timestamp'
  | 'flag';

export type DuplicateAction = 'drop_duplicate' | 'quarantine_duplicate' | 'flag_only';

export interface DeduplicationNormalizationConfig {
  trim?: boolean;
  collapseWhitespace?: boolean;
  caseMode?: 'preserve' | 'lower' | 'upper';
  unicodeNormalize?: boolean;
  stripPunctuation?: boolean;
  treatNullsAsEqual?: boolean;
}

export interface DeduplicationExecutorParams {
  keyFields?: string[];
  matchScope?: 'columns' | 'full_row';
  matchMode?: 'exact' | 'normalized';
  normalization?: DeduplicationNormalizationConfig;
  keepPolicy?: DuplicateSurvivorStrategy;
  survivorStrategy?: DuplicateSurvivorStrategy;
  tieBreak?: 'first' | 'last';
  timestampColumn?: string;
  duplicateAction?: DuplicateAction;
  nullTokens?: string[];
}

function normalizeKeyPart(
  raw: string,
  norm: Required<DeduplicationNormalizationConfig>,
  nullSet: Set<string>
): { value: string; isNull: boolean } {
  let s = String(raw ?? '');
  if (norm.unicodeNormalize && typeof s.normalize === 'function') {
    s = s.normalize('NFC');
  }
  if (norm.trim) {
    s = s.trim();
  }
  if (norm.collapseWhitespace) {
    s = s.replace(/\s+/g, ' ');
    if (norm.trim) s = s.trim();
  }
  if (norm.stripPunctuation) {
    s = s.replace(/[^\w\s]/g, '');
  }
  if (norm.caseMode === 'lower') {
    s = s.toLowerCase();
  } else if (norm.caseMode === 'upper') {
    s = s.toUpperCase();
  }

  const isNull = s.trim() === '' || nullSet.has(s.trim().toLowerCase());
  if (isNull && norm.treatNullsAsEqual) {
    return { value: '<NULL>', isNull: true };
  }
  return { value: s, isNull };
}

function completenessScore(
  values: Record<string, string>,
  nullSet: Set<string>
): number {
  let count = 0;
  for (const val of Object.values(values)) {
    const t = String(val ?? '').trim().toLowerCase();
    if (t !== '' && !nullSet.has(t)) count += 1;
  }
  return count;
}

function resolveNormConfig(params: DeduplicationExecutorParams): {
  config: Required<DeduplicationNormalizationConfig>;
  labels: string[];
} {
  const isNormalized = params.matchMode === 'normalized';
  const norm = params.normalization ?? {};
  const config: Required<DeduplicationNormalizationConfig> = {
    trim: norm.trim ?? isNormalized,
    collapseWhitespace: norm.collapseWhitespace ?? isNormalized,
    caseMode: norm.caseMode ?? (isNormalized ? 'lower' : 'preserve'),
    unicodeNormalize: norm.unicodeNormalize ?? isNormalized,
    stripPunctuation: norm.stripPunctuation ?? false,
    treatNullsAsEqual: norm.treatNullsAsEqual ?? false,
  };
  const labels: string[] = [];
  if (config.trim) labels.push('trim');
  if (config.collapseWhitespace) labels.push('collapseWhitespace');
  if (config.caseMode !== 'preserve') labels.push(`case:${config.caseMode}`);
  if (config.unicodeNormalize) labels.push('NFC');
  if (config.stripPunctuation) labels.push('stripPunctuation');
  if (config.treatNullsAsEqual) labels.push('treatNullsAsEqual');
  return { config, labels };
}

export const deduplicationExecutor: RuleExecutor<DeduplicationExecutorParams> = {
  id: 'deduplication_executor',
  category: 'deduplication',
  description:
    'Deterministic exact and composite-key deduplication with configurable key normalization, 4 survivor policies, SHA-256 duplicateGroupId linking, and PII-redacted audits.',

  async execute(
    rule: RuleConfig & { params: DeduplicationExecutorParams },
    rows: readonly RawRow[],
    context: ExecutorContext
  ): Promise<ExecutorResult> {
    const params = rule.params ?? {};
    const workingRows: RawRow[] = rows.map((r) => ({
      sourceRow: r.sourceRow,
      values: r?.values && typeof r.values === 'object' ? { ...r.values } : {},
    }));

    const targetCols = resolveRuleTargetColumns(workingRows, rule);
    const allRowKeys = Array.from(
      new Set(workingRows.flatMap((r) => Object.keys(r.values ?? {})))
    ).sort();
    const keyColumns =
      params.matchScope === 'full_row'
        ? allRowKeys
        : Array.isArray(params.keyFields) && params.keyFields.length > 0
        ? params.keyFields.map(String)
        : targetCols.length > 0
        ? targetCols
        : allRowKeys;

    const nullSet = new Set(
      (params.nullTokens && params.nullTokens.length > 0
        ? params.nullTokens
        : MISSING_EXECUTOR_NULL_TOKENS
      ).map((t) => t.trim().toLowerCase())
    );
    const { config: normCfg, labels: normLabels } = resolveNormConfig(params);

    const rawSurvivor = params.survivorStrategy ?? params.keepPolicy ?? 'first';
    const isLegacyFlag = rawSurvivor === 'flag';
    const survivorStrategy: 'first' | 'last' | 'most_complete' | 'latest_timestamp' = isLegacyFlag
      ? 'first'
      : rawSurvivor;
    const duplicateAction: DuplicateAction =
      params.duplicateAction ?? (isLegacyFlag ? 'quarantine_duplicate' : 'drop_duplicate');
    const tieBreak = params.tieBreak ?? 'first';

    // Build deterministic key per row
    const groups = new Map<string, number[]>();
    const keyDisplayByRowIdx = new Map<number, string>();

    for (let idx = 0; idx < workingRows.length; idx++) {
      const vals = workingRows[idx].values;
      const parts: string[] = [];
      let allNull = true;

      for (const col of keyColumns) {
        const res = normalizeKeyPart(String(vals[col] ?? ''), normCfg, nullSet);
        if (!res.isNull) allNull = false;
        parts.push(res.value);
      }

      if (allNull && !normCfg.treatNullsAsEqual) {
        keyDisplayByRowIdx.set(idx, '');
        continue;
      }

      const composite = parts.join('\u0000');
      keyDisplayByRowIdx.set(idx, parts.join(' | '));
      const existing = groups.get(composite) ?? [];
      existing.push(idx);
      groups.set(composite, existing);
    }

    const winnerIdxByKey = new Map<string, number>();
    const groupAuditByKey = new Map<string, DuplicateGroupAudit>();

    for (const [compositeKey, indices] of groups.entries()) {
      if (indices.length <= 1) continue;

      let survivorIdx = indices[0];
      if (survivorStrategy === 'last') {
        survivorIdx = indices[indices.length - 1];
      } else if (survivorStrategy === 'most_complete') {
        let bestScore = -1;
        for (const candIdx of indices) {
          const score = completenessScore(workingRows[candIdx].values, nullSet);
          if (score > bestScore || (score === bestScore && tieBreak === 'last')) {
            bestScore = score;
            survivorIdx = candIdx;
          }
        }
      } else if (survivorStrategy === 'latest_timestamp') {
        const tsCol = params.timestampColumn ?? keyColumns[0];
        let bestMs = -Infinity;
        for (const candIdx of indices) {
          const rawTs = String(workingRows[candIdx].values[tsCol] ?? '');
          const parsed = parseStrictCalendarDate(rawTs, { ambiguousPolicy: 'strict_reject' });
          const ms = parsed.ok && typeof parsed.utcMs === 'number' ? parsed.utcMs : -Infinity;
          if (ms > bestMs || (ms === bestMs && tieBreak === 'last')) {
            bestMs = ms;
            survivorIdx = candIdx;
          }
        }
      }

      winnerIdxByKey.set(compositeKey, survivorIdx);

      const groupDigest = await computeSha256FromText(`${rule.ruleId}::${compositeKey}`);
      const duplicateGroupId = `dup-${groupDigest.slice(0, 12)}`;

      const keyDisplay = keyDisplayByRowIdx.get(survivorIdx) ?? '';
      const redactedDigest = context.redactValue
        ? context.redactValue(keyDisplay, keyColumns.join('_'))
        : `[hash:${groupDigest.slice(0, 10)}]`;

      const duplicateRowIds = indices
        .filter((i) => i !== survivorIdx)
        .map((i) => extractRowId(workingRows[i], i));

      groupAuditByKey.set(compositeKey, {
        duplicateGroupId,
        keyDigestRedacted: redactedDigest,
        matchColumns: [...keyColumns],
        survivorRowId: extractRowId(workingRows[survivorIdx], survivorIdx),
        survivorRowIndex: workingRows[survivorIdx].sourceRow,
        strategy: survivorStrategy,
        duplicateRowIds,
        duplicateCount: duplicateRowIds.length,
        normalizationApplied: normLabels,
      });
    }

    const cellDiffs: CellDiffRecord[] = [];
    const matchedRowSet = new Set<number>();
    const blockedRowSet = new Set<number>();
    const skippedRowSet = new Set<number>();
    const metrics = createEmptyMetricsBucket();
    const keyColLabel = keyColumns.join(' + ') || '*';

    let unchangedCells = 0;

    // Reverse lookup map rowIndex -> [compositeKey, DuplicateGroupAudit]
    const keyByRowIdx = new Map<number, string>();
    for (const [k, indices] of groups.entries()) {
      if (indices.length > 1) {
        for (const i of indices) keyByRowIdx.set(i, k);
      }
    }

    for (let idx = 0; idx < workingRows.length; idx++) {
      const row = workingRows[idx];
      const keyVal = keyDisplayByRowIdx.get(idx) ?? '';
      const compositeKey = keyByRowIdx.get(idx);

      if (!compositeKey) {
        unchangedCells += 1;
        cellDiffs.push({
          sourceRow: row.sourceRow,
          column: keyColLabel,
          ruleId: rule.ruleId,
          category: rule.category,
          status: 'unchanged',
          beforeValue: keyVal,
          afterValue: keyVal,
        });
        continue;
      }

      const winnerIdx = winnerIdxByKey.get(compositeKey)!;
      const audit = groupAuditByKey.get(compositeKey)!;
      const isDuplicateRow = isLegacyFlag || idx !== winnerIdx;

      if (!isDuplicateRow) {
        unchangedCells += 1;
        cellDiffs.push({
          sourceRow: row.sourceRow,
          column: keyColLabel,
          ruleId: rule.ruleId,
          category: rule.category,
          status: 'unchanged',
          beforeValue: keyVal,
          afterValue: keyVal,
        });
        continue;
      }

      matchedRowSet.add(row.sourceRow);
      metrics.duplicates += 1;

      if (duplicateAction === 'flag_only') {
        metrics.flaggedCells += 1;
        unchangedCells += 1;
        cellDiffs.push({
          sourceRow: row.sourceRow,
          column: keyColLabel,
          ruleId: rule.ruleId,
          category: rule.category,
          status: 'unchanged',
          beforeValue: keyVal,
          afterValue: keyVal,
          reasonCode: 'DUPLICATE_EXACT',
          reason: `Flagged duplicate in group ${audit.duplicateGroupId} (survivor row #${audit.survivorRowIndex}).`,
        });
      } else if (duplicateAction === 'quarantine_duplicate') {
        blockedRowSet.add(row.sourceRow);
        metrics.quarantinedRows += 1;
        cellDiffs.push({
          sourceRow: row.sourceRow,
          column: keyColLabel,
          ruleId: rule.ruleId,
          category: rule.category,
          status: 'blocked',
          beforeValue: keyVal,
          afterValue: keyVal,
          reasonCode: 'DUPLICATE_EXACT',
          reason: isLegacyFlag
            ? `Duplicate group ${audit.duplicateGroupId} quarantined under keepPolicy="flag".`
            : `Quarantined duplicate of row #${audit.survivorRowIndex} (${audit.duplicateGroupId}).`,
        });
      } else {
        // drop_duplicate
        skippedRowSet.add(row.sourceRow);
        metrics.droppedRows += 1;
        cellDiffs.push({
          sourceRow: row.sourceRow,
          column: keyColLabel,
          ruleId: rule.ruleId,
          category: rule.category,
          status: 'skipped',
          beforeValue: keyVal,
          afterValue: keyVal,
          reasonCode: 'DUPLICATE_EXACT',
          reason: `Dropped duplicate of row #${audit.survivorRowIndex} (${audit.duplicateGroupId}, strategy="${survivorStrategy}").`,
        });
      }
    }

    metrics.validRows = Math.max(0, workingRows.length - skippedRowSet.size - blockedRowSet.size);

    return {
      evaluation: {
        ruleId: rule.ruleId,
        category: rule.category,
        evaluatedRows: workingRows.length,
        matchedRows: matchedRowSet.size,
        modifiedCells: 0,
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
      imputations: [],
      droppedRows: [],
      duplicateGroups: Array.from(groupAuditByKey.values()),
      anomalies: [],
      metrics,
    };
  },
};
