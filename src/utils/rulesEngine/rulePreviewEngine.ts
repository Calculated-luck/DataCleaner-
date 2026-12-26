import type { PreservedDataset, RawRow } from '../../types/pipeline';
import { cleanStructuralText, DEFAULT_NULL_TOKENS } from '../cleaningRules';
import { type EventLogger, eventLog as defaultEventLog } from '../eventLog';
import { computeSha256FromText } from '../hash';
import {
  createRedactionTracker,
  redactDiagnosticMessage,
  redactSampleEntry,
  redactValue,
} from './piiRedactor';
import { dispatchRuleExecutor } from './executors';
import { buildExecutionPlan } from './ruleConfigService';
import type {
  CellDiffRecord,
  PreviewOptions,
  PreviewResult,
  PreviewSampleEntry,
  PreviewStrategy,
  RuleConfig,
  RuleEvaluationResult,
  RulePreviewCounts,
  RulePreviewSummary,
} from './types';

export type PreviewDatasetInput =
  | PreservedDataset
  | {
      rows: readonly RawRow[];
      headers?: readonly string[];
      sha256?: string;
      rawCsvText?: string;
      fileName?: string;
    };

function cloneAndFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    const cloned = value.map((item) => cloneAndFreeze(item));
    return Object.freeze(cloned) as unknown as T;
  }
  const clonedObj: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    clonedObj[k] = cloneAndFreeze(v);
  }
  return Object.freeze(clonedObj) as T;
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

const NULL_TOKEN_SET = new Set(DEFAULT_NULL_TOKENS);

function scoreRowForTargetedSampling(row: RawRow): number {
  let score = 0;
  const values = row?.values && typeof row.values === 'object' ? Object.values(row.values) : [];
  for (const raw of values) {
    const str = String(raw ?? '');
    const trimmed = cleanStructuralText(str);
    if (trimmed === '' || NULL_TOKEN_SET.has(trimmed.toLowerCase())) {
      score += 3;
      continue;
    }
    if (str !== str.trim() || /\s{2,}/.test(str)) {
      score += 2;
    }
    if (/^\d{1,2}[/-]\d{1,2}[/-]\d{2,4}$/.test(trimmed)) {
      score += 2;
    }
    if (/[\u0000-\u001F\u007F]/.test(str) || /^-?[\dOolI.]+$/.test(trimmed)) {
      score += 2;
    }
  }
  return score;
}

function selectSampleRows(
  rows: readonly RawRow[],
  maxRows: number,
  strategy: PreviewStrategy
): RawRow[] {
  if (rows.length <= maxRows) {
    return [...rows];
  }

  if (strategy === 'even_stride') {
    const picked: RawRow[] = [];
    for (let i = 0; i < maxRows; i++) {
      const idx = Math.floor((i * rows.length) / maxRows);
      picked.push(rows[idx]);
    }
    return picked;
  }

  if (strategy === 'targeted_nulls_or_mismatches') {
    const ranked = rows
      .map((row, idx) => ({ idx, row, score: scoreRowForTargetedSampling(row) }))
      .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx))
      .slice(0, maxRows)
      .sort((a, b) => a.idx - b.idx);
    return ranked.map((item) => item.row);
  }

  // Default: 'head'
  return rows.slice(0, maxRows);
}

function toPreviewCounts(evalResult: RuleEvaluationResult): RulePreviewCounts {
  const unchangedCount = evalResult.cellDiffs.filter((d) => d.status === 'unchanged').length;
  const skippedCount = evalResult.cellDiffs.filter((d) => d.status === 'skipped').length;
  const blockedCount = evalResult.cellDiffs.filter((d) => d.status === 'blocked').length;
  const erroredCount = evalResult.cellDiffs.filter((d) => d.status === 'errored').length;

  return {
    matchedCount: evalResult.matchedRows,
    modifiedCount: evalResult.modifiedCells,
    unchangedCount,
    skippedCount,
    blockedCount,
    erroredCount,
  };
}

function diffPriority(status: CellDiffRecord['status']): number {
  switch (status) {
    case 'modified':
      return 0;
    case 'blocked':
      return 1;
    case 'skipped':
      return 2;
    case 'errored':
      return 3;
    default:
      return 4;
  }
}

function toSampleEntry(diff: CellDiffRecord): PreviewSampleEntry {
  return {
    sourceRow: diff.sourceRow,
    column: diff.column,
    ruleId: diff.ruleId,
    category: diff.category,
    status: diff.status,
    beforeValue: diff.beforeValue,
    afterValue: diff.afterValue,
    reasonCode: diff.reasonCode,
    reason: diff.reason,
    redacted: false,
  };
}

/**
 * Non-destructive Before/After Rule Preview Engine.
 * Deep-freezes sampled rows and rule configurations before evaluation,
 * enforces row/sample/duration caps, chains rules deterministically via
 * buildExecutionPlan, and redacts all PII/secrets in preview outputs.
 */
export async function previewRules(
  datasetRef: PreviewDatasetInput,
  ruleConfigs: readonly RuleConfig[],
  options: PreviewOptions = {}
): Promise<PreviewResult> {
  const startTime = nowMs();
  const strategy: PreviewStrategy = options.strategy ?? 'head';
  const maxRows = Math.max(1, Math.floor(options.maxRows ?? 50));
  const maxDurationMs = Math.max(0, options.maxDurationMs ?? 2500);
  const maxSamplesPerRule = Math.max(1, Math.floor(options.maxSamplesPerRule ?? 10));
  const maxTotalSamples = Math.max(1, Math.floor(options.maxTotalSamples ?? 40));
  const logger: EventLogger = options.logger ?? defaultEventLog;

  const rawRows = Array.isArray(datasetRef?.rows) ? datasetRef.rows : [];
  const totalDatasetRows = rawRows.length;
  const sampledSlice = selectSampleRows(rawRows, maxRows, strategy);

  const frozenSampleRows = cloneAndFreeze(sampledSlice);
  const frozenRuleConfigs = cloneAndFreeze([...ruleConfigs]);

  const truncationReasons: string[] = [];
  let truncated = false;
  const pushTruncation = (reason: string) => {
    truncated = true;
    if (!truncationReasons.includes(reason)) {
      truncationReasons.push(reason);
    }
  };

  if (totalDatasetRows > sampledSlice.length) {
    pushTruncation(`Row sample cap reached (${sampledSlice.length} of ${totalDatasetRows} rows).`);
  }

  const checksumSha256 = typeof datasetRef?.sha256 === 'string' ? datasetRef.sha256.trim() : '';
  const hasValidHexSha = /^[0-9a-f]{64}$/i.test(checksumSha256);
  let checksumValidated = false;
  const diagnosticsRaw: string[] = [];

  if (hasValidHexSha) {
    if (typeof datasetRef.rawCsvText === 'string' && datasetRef.rawCsvText.length > 0) {
      const actualDigest = await computeSha256FromText(datasetRef.rawCsvText);
      checksumValidated = actualDigest.toLowerCase() === checksumSha256.toLowerCase();
      if (!checksumValidated) {
        diagnosticsRaw.push('Dataset checksumSha256 did not match rawCsvText digest.');
      }
    } else {
      checksumValidated = true;
    }
  }

  const plan = buildExecutionPlan(frozenRuleConfigs, options.scope);
  if (plan.skippedDisabledIds.length > 0) {
    diagnosticsRaw.push(`Skipped ${plan.skippedDisabledIds.length} disabled rule(s).`);
  }
  if (plan.conflicts.hasErrors || plan.conflicts.hasWarnings) {
    for (const conflict of plan.conflicts.items) {
      diagnosticsRaw.push(`[${conflict.type}] ${conflict.message}`);
    }
  }

  const tracker = createRedactionTracker();
  const redactionPolicy = options.redactionPolicy ?? {};
  const redactionEnabled = redactionPolicy.enabled !== false;

  const perRuleSummaries: RulePreviewSummary[] = [];
  const cumulativeCellDiffs: CellDiffRecord[] = [];
  let cumulativeWorkingRows: readonly RawRow[] = frozenSampleRows;

  const matchedRowsSet = new Set<number>();
  const modifiedRowsSet = new Set<number>();
  const blockedRowsSet = new Set<number>();
  const skippedRowsSet = new Set<number>();
  const erroredRowsSet = new Set<number>();

  let totalCellsModified = 0;
  let totalCellsUnchanged = 0;
  let totalCellsSkipped = 0;
  let totalCellsBlocked = 0;
  let totalCellsErrored = 0;

  let candidateAggregateDiffs: CellDiffRecord[] = [];

  for (const rule of plan.orderedRules) {
    const elapsed = nowMs() - startTime;
    if (maxDurationMs === 0 || elapsed >= maxDurationMs) {
      pushTruncation(`Preview time budget exceeded (${maxDurationMs}ms).`);
      break;
    }

    const execContext = {
      readOnlyPreview: true,
      redactionPolicy,
      redactValue: (val: string, col?: string) =>
        redactValue(val, col, redactionPolicy).value,
      deadlineMs: maxDurationMs > 0 ? startTime + maxDurationMs : undefined,
    };
    const isolatedExec = await dispatchRuleExecutor(rule, frozenSampleRows, execContext);
    const cumulativeExec = await dispatchRuleExecutor(rule, cumulativeWorkingRows, execContext);
    const isolatedEval = { result: isolatedExec.evaluation, nextRows: isolatedExec.nextRows };
    const cumulativeEval = { result: cumulativeExec.evaluation, nextRows: cumulativeExec.nextRows };
    cumulativeWorkingRows = cloneAndFreeze(cumulativeEval.nextRows);

    for (const err of cumulativeEval.result.rowErrors) {
      diagnosticsRaw.push(`Row ${err.sourceRow} (${rule.ruleId}): ${err.message}`);
    }

    const prioritizedDiffs = [...cumulativeEval.result.cellDiffs].sort(
      (a, b) => diffPriority(a.status) - diffPriority(b.status)
    );
    const nonUnchanged = prioritizedDiffs.filter((d) => d.status !== 'unchanged');
    const ruleSampleSource = nonUnchanged.length > 0 ? nonUnchanged : prioritizedDiffs;
    if (ruleSampleSource.length > maxSamplesPerRule) {
      pushTruncation(`Per-rule sample cap reached (${maxSamplesPerRule} samples).`);
    }

    const redactedRuleSamples = ruleSampleSource
      .slice(0, maxSamplesPerRule)
      .map((d) => redactSampleEntry(toSampleEntry(d), redactionPolicy, tracker));

    perRuleSummaries.push({
      ruleId: rule.ruleId,
      category: rule.category,
      isolated: toPreviewCounts(isolatedEval.result),
      cumulative: toPreviewCounts(cumulativeEval.result),
      samples: redactedRuleSamples,
    });

    for (const diff of cumulativeEval.result.cellDiffs) {
      cumulativeCellDiffs.push(diff);
      if (diff.status === 'modified') {
        totalCellsModified += 1;
        matchedRowsSet.add(diff.sourceRow);
        modifiedRowsSet.add(diff.sourceRow);
      } else if (diff.status === 'blocked') {
        totalCellsBlocked += 1;
        matchedRowsSet.add(diff.sourceRow);
        blockedRowsSet.add(diff.sourceRow);
      } else if (diff.status === 'skipped') {
        totalCellsSkipped += 1;
        matchedRowsSet.add(diff.sourceRow);
        skippedRowsSet.add(diff.sourceRow);
      } else if (diff.status === 'errored') {
        totalCellsErrored += 1;
        matchedRowsSet.add(diff.sourceRow);
        erroredRowsSet.add(diff.sourceRow);
      } else {
        totalCellsUnchanged += 1;
      }
    }

    candidateAggregateDiffs.push(...nonUnchanged);
  }

  if (candidateAggregateDiffs.length === 0 && cumulativeCellDiffs.length > 0) {
    candidateAggregateDiffs = cumulativeCellDiffs.slice(0, maxTotalSamples);
  } else if (candidateAggregateDiffs.length > maxTotalSamples) {
    pushTruncation(`Aggregate sample cap reached (${maxTotalSamples} samples).`);
  }

  const aggregateSamples = candidateAggregateDiffs
    .slice(0, maxTotalSamples)
    .map((d) => redactSampleEntry(toSampleEntry(d), redactionPolicy, tracker));

  const redactedDiagnostics = diagnosticsRaw.map(
    (msg) => redactDiagnosticMessage(msg, redactionPolicy, tracker).message
  );

  const sampleHash = await computeSha256FromText(JSON.stringify(frozenSampleRows));
  const durationMs = Math.max(0, Math.round((nowMs() - startTime) * 100) / 100);
  const redactionReport = tracker.buildReport(redactionEnabled);

  const compareCtx = options.compareSchemasReport;
  const compareSchemasContext = {
    reportId: compareCtx?.reportId ?? null,
    status: compareCtx?.status ?? 'none',
    summary: compareCtx?.summary ?? 'No schema comparison context attached.',
  };

  logger.record('rules_preview_executed', {
    durationMs,
    sampledCount: frozenSampleRows.length,
    modifiedCells: totalCellsModified,
    truncated,
    redactedCount: redactionReport.redactedFieldCount + redactionReport.redactedPatternCount,
    strategy,
  });

  return {
    previewId: `prev-${sampleHash.slice(0, 12)}`,
    guard: {
      readOnlyPreview: true,
      canCommitDirectly: false,
      originalMutated: false,
    },
    strategy,
    truncated,
    truncationReasons,
    durationMs,
    sampledRowCount: frozenSampleRows.length,
    totalDatasetRows,
    sampleHash,
    checksumSha256,
    checksumValidated,
    compareSchemasContext,
    executionPlanSummary: {
      orderedRuleIds: plan.orderedRules.map((r) => r.ruleId),
      conflictCount: plan.conflicts.items.length,
      hasBlockingConflicts: plan.conflicts.hasErrors,
    },
    counts: {
      rows: {
        evaluated: frozenSampleRows.length,
        matched: matchedRowsSet.size,
        modified: modifiedRowsSet.size,
        unchanged: Math.max(0, frozenSampleRows.length - matchedRowsSet.size),
        skipped: skippedRowsSet.size,
        blocked: blockedRowsSet.size,
        errored: erroredRowsSet.size,
      },
      cells: {
        evaluated:
          totalCellsModified +
          totalCellsUnchanged +
          totalCellsSkipped +
          totalCellsBlocked +
          totalCellsErrored,
        modified: totalCellsModified,
        unchanged: totalCellsUnchanged,
        skipped: totalCellsSkipped,
        blocked: totalCellsBlocked,
        errored: totalCellsErrored,
      },
    },
    perRuleSummaries,
    aggregateSamples,
    redactionReport,
    diagnostics: redactedDiagnostics,
  };
}
