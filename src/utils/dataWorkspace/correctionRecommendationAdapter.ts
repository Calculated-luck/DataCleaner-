import type { RawRow } from '../../types/pipeline';
import { computeSha256FromText } from '../hash';
import type {
  RuleValidationResult,
  SafeExecutionResult,
  SchemaValidationContext,
} from '../rulesEngine/phase2Types';
import {
  createRedactionTracker,
  redactDiagnosticMessage,
  redactValue,
} from '../rulesEngine/piiRedactor';
import { createRuleAuditLogger } from '../rulesEngine/ruleAuditLogger';
import { previewRules } from '../rulesEngine/rulePreviewEngine';
import { recommendRulesForDataset } from '../rulesEngine/ruleRecommendationEngine';
import { validateRuleConfig } from '../rulesEngine/ruleValidator';
import { executeRulesSafely } from '../rulesEngine/safeRuleExecutor';
import type {
  PreviewOptions,
  RuleCategoryId,
  RuleConfig,
  RuleScope,
} from '../rulesEngine/types';
import {
  assertDatasetReadAccess,
  DEFAULT_QUERY_TIMEOUT_MS,
  enforceTimeout,
  resolveDatasetChecksum,
  resolveDatasetId,
  verifyPreservedReadOnly,
} from './accessAndSafetyGuards';
import { profileDatasetColumns } from './columnProfilingService';
import type {
  ColumnCorrectionApprovalRequest,
  ColumnCorrectionApprovalResult,
  ColumnCorrectionContext,
  ColumnCorrectionProvider,
  ColumnCorrectionProviderContext,
  ColumnCorrectionRecommendation,
  ColumnDeepProfile,
  ColumnIssueSummary,
  CorrectionRecommendationResult,
  IssueSeverity,
  IssueType,
  ProviderColumnCorrectionDraft,
  RedactedColumnCorrectionPayload,
  TypeCorrectionPlanItem,
} from './profilingTypes';
import { detectAndPlanTypeCorrections } from './typeDetectionAndCorrectionService';
import type { DataScopeView, DataWorkspaceDatasetRef } from './types';
import { DataWorkspaceError } from './types';

const SEVERITY_RANK_WEIGHT: Record<IssueSeverity, number> = {
  critical: 4,
  error: 3,
  warning: 2,
  info: 1,
};

function clamp01(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.max(0, Math.min(1, Math.round(val * 10_000) / 10_000));
}

function safeCategory(cat: unknown): cat is RuleCategoryId {
  return (
    cat === 'formatting' ||
    cat === 'missing_values' ||
    cat === 'type_coercion' ||
    cat === 'deduplication' ||
    cat === 'constraints' ||
    cat === 'lookup_normalization'
  );
}

function resolveRowsAndHeaders(
  datasetRef: DataWorkspaceDatasetRef,
  scopeView: Extract<DataScopeView, 'original_preserved' | 'current_cleaned'>
): { rows: RawRow[]; headers: string[] } {
  const rawRows = [...(datasetRef.rawRows ?? datasetRef.dataset?.rows ?? [])];
  let rows: RawRow[];
  if (scopeView === 'original_preserved') {
    rows = rawRows;
  } else if (datasetRef.executionResult) {
    rows = [...datasetRef.executionResult.cleanedRows];
  } else if (Array.isArray(datasetRef.processedRows)) {
    rows = datasetRef.processedRows
      .filter((p) => p.status !== 'quarantined' && p.status !== 'excluded')
      .map((p) => ({ sourceRow: p.sourceRow, values: { ...p.cleanedValues } }));
  } else {
    rows = rawRows;
  }

  const seen = new Set<string>();
  const declared = datasetRef.headers ?? datasetRef.dataset?.headers ?? [];
  for (const h of declared) {
    if (typeof h === 'string' && h.trim()) seen.add(h);
  }
  for (const r of rows) {
    if (r?.values && typeof r.values === 'object') {
      for (const k of Object.keys(r.values)) {
        if (k.trim()) seen.add(k);
      }
    }
  }
  return { rows, headers: Array.from(seen) };
}

function buildRedactedOutboundPayload(
  checksumSha256: string,
  totalRows: number,
  columns: readonly ColumnDeepProfile[],
  issueSummaries: readonly ColumnIssueSummary[],
  detectionsByCol: ReadonlyMap<string, number>,
  redactionPolicy?: ColumnCorrectionContext['redactionPolicy']
): RedactedColumnCorrectionPayload {
  const tracker = createRedactionTracker();
  const issueMap = new Map(issueSummaries.map((s) => [s.columnName, s]));
  let scrubbedCount = 0;

  const redactedCols = columns.map((col) => {
    const colIssue = issueMap.get(col.columnName);
    const issueTypes: IssueType[] = [];
    if (colIssue) {
      for (const [t, cnt] of Object.entries(colIssue.byIssueType) as Array<[IssueType, number]>) {
        if (cnt > 0) issueTypes.push(t);
      }
    }

    const colNameRed = redactDiagnosticMessage(col.columnName, redactionPolicy, tracker);
    if (colNameRed.redacted) scrubbedCount += 1;

    const safePatterns = (col.stringShape?.patternSignatures ?? []).map((sig) => {
      const sRed = redactValue(sig.signature, col.columnName, redactionPolicy, tracker);
      if (sRed.redacted) scrubbedCount += 1;
      return sig.signature.includes('@') || sRed.redacted
        ? '<REDACTED_SHAPE>'
        : sig.signature;
    });

    return {
      columnName: col.columnName,
      inferredSemanticType: col.inferredSemanticType,
      confidence: detectionsByCol.get(col.columnName) ?? 0.5,
      effectiveMissingRate: col.effectiveMissingRate,
      duplicateFrequencyRate: col.duplicateFrequencyRate,
      issueCount: colIssue?.totalIssues ?? 0,
      issueTypes,
      patternSignatures: safePatterns,
      isSensitiveColumn: col.isSensitiveColumn,
    };
  });

  const report = tracker.buildReport(true);
  scrubbedCount += report.redactedFieldCount + report.redactedPatternCount;

  return {
    payloadVersion: '1.0',
    checksumSha256,
    totalRows,
    columnCount: columns.length,
    columns: redactedCols,
    redactionReport: {
      piiStripped: true,
      rawRowsExcluded: true,
      scrubbedCount,
    },
  };
}

function invokeProviderWithTimeout(
  provider: ColumnCorrectionProvider,
  payload: RedactedColumnCorrectionPayload,
  ctx: ColumnCorrectionProviderContext
): Promise<ProviderColumnCorrectionDraft[]> {
  if (ctx.signal?.aborted) {
    return Promise.reject(new Error('Column correction provider aborted before invocation.'));
  }

  return new Promise<ProviderColumnCorrectionDraft[]>((resolve, reject) => {
    let settled = false;
    const timer =
      ctx.timeoutMs > 0
        ? setTimeout(() => {
            if (settled) return;
            settled = true;
            reject(new Error(`Column correction provider timed out after ${ctx.timeoutMs}ms.`));
          }, ctx.timeoutMs)
        : null;

    const onAbort = () => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      reject(new Error('Column correction provider aborted via AbortSignal.'));
    };

    if (ctx.signal) {
      ctx.signal.addEventListener('abort', onAbort, { once: true });
    }

    Promise.resolve(provider.suggestColumnCorrections(payload, ctx))
      .then((res) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (ctx.signal) ctx.signal.removeEventListener('abort', onAbort);
        resolve(res);
      })
      .catch((err) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (ctx.signal) ctx.signal.removeEventListener('abort', onAbort);
        reject(err instanceof Error ? err : new Error('Column correction provider failed.'));
      });
  });
}

function computeRankScore(
  severity: IssueSeverity,
  impactRatio: number,
  confidence: number
): number {
  const sevWeight = SEVERITY_RANK_WEIGHT[severity];
  const score = sevWeight * 100 + clamp01(impactRatio) * 50 + clamp01(confidence) * 10;
  return Math.round(score * 10_000) / 10_000;
}

function pickPrimaryIssue(summary: ColumnIssueSummary | undefined): {
  issueType: IssueType;
  severity: IssueSeverity;
  count: number;
} {
  if (!summary || summary.totalIssues === 0) {
    return { issueType: 'format_mismatch', severity: 'info', count: 0 };
  }
  const order: readonly IssueType[] = [
    'mixed_encoding',
    'type_mismatch',
    'constraint_violation',
    'duplicate_value',
    'ambiguous_date',
    'format_mismatch',
    'statistical_outlier',
    'missing_token',
    'empty_or_whitespace',
    'duplicate_row',
  ];
  let bestType: IssueType = 'format_mismatch';
  let bestCount = 0;
  for (const t of order) {
    const cnt = summary.byIssueType[t] ?? 0;
    if (cnt > bestCount) {
      bestCount = cnt;
      bestType = t;
    }
  }
  return {
    issueType: bestType,
    severity: summary.highestSeverity ?? 'warning',
    count: summary.totalIssues,
  };
}

function sanitizeProviderDraft(
  draft: ProviderColumnCorrectionDraft,
  idx: number,
  scope: RuleScope,
  availableCols: ReadonlySet<string>,
  colSummaryMap: ReadonlyMap<string, ColumnIssueSummary>,
  colProfileMap: ReadonlyMap<string, ColumnDeepProfile>,
  schemaContext: SchemaValidationContext | undefined,
  redactionPolicy: ColumnCorrectionContext['redactionPolicy'],
  nowIso: string
): {
  ok: true;
  ruleDraft: RuleConfig;
  validation: RuleValidationResult;
  columnName: string;
  targetType?: ColumnCorrectionRecommendation['targetType'];
  issueType: IssueType;
  severity: IssueSeverity;
  confidence: number;
  impactRatio: number;
  affectedRows: number;
  failedRows: number;
  failurePolicy: 'quarantine' | 'nullify' | 'skip';
  rationale: string;
} | { ok: false } {
  if (!draft || typeof draft !== 'object') return { ok: false };
  const col = typeof draft.columnName === 'string' ? draft.columnName.trim() : '';
  if (!col || !availableCols.has(col)) return { ok: false };
  if (!safeCategory(draft.category)) return { ok: false };
  if (!draft.params || typeof draft.params !== 'object' || Array.isArray(draft.params)) {
    return { ok: false };
  }

  let clonedParams: Record<string, unknown>;
  try {
    clonedParams = JSON.parse(JSON.stringify(draft.params)) as Record<string, unknown>;
  } catch {
    return { ok: false };
  }

  const ruleDraft: RuleConfig = {
    ruleId: `colrec:ai:${col}:${draft.category}:${idx + 1}`,
    category: draft.category,
    name:
      typeof draft.name === 'string' && draft.name.trim()
        ? draft.name.trim()
        : `AI ${draft.category} on ${col}`,
    targetFields: [col],
    params: clonedParams,
    enabled: true,
    priority: (idx + 1) * 10,
    severity: draft.failurePolicy === 'skip' ? 'warning' : 'invalid',
    scope,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const validation = validateRuleConfig(ruleDraft, schemaContext);
  if (!validation.isValid) {
    return { ok: false };
  }

  const summary = colSummaryMap.get(col);
  const profile = colProfileMap.get(col);
  const primary = pickPrimaryIssue(summary);
  const totalRows = Math.max(1, profile?.totalRows ?? 1);
  const issueCount = summary?.totalIssues ?? 0;
  const impactRatio = clamp01(issueCount / totalRows);
  const rationale = redactDiagnosticMessage(
    typeof draft.rationale === 'string' && draft.rationale.trim()
      ? draft.rationale.trim()
      : `Suggested ${draft.category} correction for column "${col}".`,
    redactionPolicy
  ).message;

  return {
    ok: true,
    ruleDraft,
    validation,
    columnName: col,
    targetType: draft.targetType,
    issueType: draft.issueType ?? primary.issueType,
    severity: primary.count > 0 ? primary.severity : 'warning',
    confidence: clamp01(typeof draft.confidence === 'number' ? draft.confidence : 0.8),
    impactRatio,
    affectedRows: Math.min(totalRows, issueCount),
    failedRows: 0,
    failurePolicy: draft.failurePolicy ?? 'quarantine',
    rationale,
  };
}

function buildHeuristicColumnCandidates(
  columns: readonly ColumnDeepProfile[],
  issueSummaries: readonly ColumnIssueSummary[],
  planItems: readonly TypeCorrectionPlanItem[],
  scope: RuleScope,
  schemaContext: SchemaValidationContext | undefined,
  redactionPolicy: ColumnCorrectionContext['redactionPolicy'],
  nowIso: string
): Array<{
  columnName: string;
  targetType?: ColumnCorrectionRecommendation['targetType'];
  issueType: IssueType;
  severity: IssueSeverity;
  ruleDraft: RuleConfig;
  validation: RuleValidationResult;
  confidence: number;
  impactRatio: number;
  affectedRows: number;
  failedRows: number;
  failurePolicy: 'quarantine' | 'nullify' | 'skip';
  rationale: string;
}> {
  const issueMap = new Map(issueSummaries.map((s) => [s.columnName, s]));
  const planMap = new Map(planItems.map((p) => [p.columnName, p]));
  const out: Array<{
    columnName: string;
    targetType?: ColumnCorrectionRecommendation['targetType'];
    issueType: IssueType;
    severity: IssueSeverity;
    ruleDraft: RuleConfig;
    validation: RuleValidationResult;
    confidence: number;
    impactRatio: number;
    affectedRows: number;
    failedRows: number;
    failurePolicy: 'quarantine' | 'nullify' | 'skip';
    rationale: string;
  }> = [];

  let priority = 10;

  for (const colProf of columns) {
    const col = colProf.columnName;
    const summary = issueMap.get(col);
    const plan = planMap.get(col);
    const totalRows = Math.max(1, colProf.totalRows);
    const byType = summary?.byIssueType;

    // 1. Formatting / Mixed encoding / Whitespace cleanup
    const encodingCount = byType?.mixed_encoding ?? 0;
    const whitespaceCount =
      (colProf.whitespaceOnlyCount > 0 ? 0 : 0) +
      (byType?.format_mismatch ?? 0) +
      encodingCount;
    if (encodingCount > 0 || (byType?.format_mismatch ?? 0) > 0) {
      const ruleDraft: RuleConfig = {
        ruleId: `colrec:fmt:${col}`,
        category: 'formatting',
        name: `Sanitize encoding & whitespace on ${col}`,
        targetFields: [col],
        params: {
          trimWhitespace: true,
          collapseWhitespace: true,
          unicodeNormalize: true,
          casingMode: colProf.inferredSemanticType === 'email' ? 'lower_case' : 'preserve',
        },
        enabled: true,
        priority,
        severity: encodingCount > 0 ? 'invalid' : 'warning',
        scope,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      priority += 5;
      const validation = validateRuleConfig(ruleDraft, schemaContext);
      if (validation.isValid) {
        const issueType: IssueType = encodingCount > 0 ? 'mixed_encoding' : 'format_mismatch';
        const severity: IssueSeverity = encodingCount > 0 ? 'error' : 'warning';
        const impactRatio = clamp01(Math.min(totalRows, whitespaceCount) / totalRows);
        out.push({
          columnName: col,
          targetType: colProf.inferredSemanticType,
          issueType,
          severity,
          ruleDraft,
          validation,
          confidence: encodingCount > 0 ? 0.94 : 0.86,
          impactRatio,
          affectedRows: Math.min(totalRows, whitespaceCount),
          failedRows: 0,
          failurePolicy: 'skip',
          rationale: redactDiagnosticMessage(
            `Detected ${encodingCount} encoding anomaly cell(s) and formatting noise in "${col}".`,
            redactionPolicy
          ).message,
        });
      }
    }

    // 2. Missing value handling (null tokens or empty cells)
    const missingTokenCount = colProf.nullLikeTokenCount;
    const emptyCount = colProf.emptyCount + colProf.whitespaceOnlyCount;
    if (missingTokenCount + emptyCount > 0) {
      const isNumeric =
        colProf.inferredSemanticType === 'integer' ||
        colProf.inferredSemanticType === 'float' ||
        colProf.inferredSemanticType === 'currency';
      const useMedian = isNumeric && colProf.effectiveMissingRate <= 0.35;
      const ruleDraft: RuleConfig = {
        ruleId: `colrec:missing:${col}`,
        category: 'missing_values',
        name: useMedian
          ? `Standardize & impute missing values in ${col} via median`
          : `Standardize & quarantine missing values in ${col}`,
        targetFields: [col],
        params: useMedian
          ? {
              strategy: 'impute_median',
              policy: 'standardize_empty',
              nullTokens: ['n/a', 'na', 'null', 'none', 'nil', 'nan', '-', '--', '?', 'tbd'],
            }
          : {
              strategy: 'flag_quarantine',
              policy: 'flag_quarantine',
              nullTokens: ['n/a', 'na', 'null', 'none', 'nil', 'nan', '-', '--', '?', 'tbd'],
            },
        enabled: true,
        priority,
        severity: 'invalid',
        scope,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      priority += 5;
      const validation = validateRuleConfig(ruleDraft, schemaContext);
      if (validation.isValid) {
        const issueType: IssueType =
          missingTokenCount >= emptyCount ? 'missing_token' : 'empty_or_whitespace';
        const severity: IssueSeverity =
          (summary?.bySeverity.error ?? 0) > 0 ? 'error' : 'warning';
        out.push({
          columnName: col,
          targetType: colProf.inferredSemanticType,
          issueType,
          severity,
          ruleDraft,
          validation,
          confidence: clamp01(0.75 + colProf.effectiveMissingRate * 0.2),
          impactRatio: clamp01(colProf.effectiveMissingRate),
          affectedRows: colProf.nullCount,
          failedRows: 0,
          failurePolicy: useMedian ? 'nullify' : 'quarantine',
          rationale: redactDiagnosticMessage(
            `Column "${col}" has ${colProf.nullCount} missing/null value(s) (${Math.round(colProf.effectiveMissingRate * 100)}%).`,
            redactionPolicy
          ).message,
        });
      }
    }

    // 3. Semantic Type Conversion / Date Normalization / Ambiguous Date quarantine
    const typeMismatchCount = byType?.type_mismatch ?? 0;
    const ambiguousDateCount = byType?.ambiguous_date ?? 0;
    const needsTypePlan =
      plan &&
      plan.validation.isValid &&
      (typeMismatchCount > 0 ||
        ambiguousDateCount > 0 ||
        plan.targetSemanticType === 'currency' ||
        plan.targetSemanticType === 'boolean' ||
        plan.targetSemanticType === 'iso_date' ||
        plan.targetSemanticType === 'iso_datetime');

    if (needsTypePlan && plan) {
      const ruleDraft: RuleConfig = {
        ...plan.ruleDraft,
        ruleId: `colrec:type:${col}`,
        priority,
      };
      priority += 5;
      const validation = validateRuleConfig(ruleDraft, schemaContext);
      if (validation.isValid) {
        const issueCount = Math.max(typeMismatchCount, ambiguousDateCount, plan.estimatedFailureRows, 1);
        const issueType: IssueType =
          ambiguousDateCount > 0
            ? 'ambiguous_date'
            : typeMismatchCount > 0
            ? 'type_mismatch'
            : 'format_mismatch';
        const severity: IssueSeverity = typeMismatchCount > 0 ? 'error' : 'warning';
        out.push({
          columnName: col,
          targetType: plan.targetSemanticType,
          issueType,
          severity,
          ruleDraft,
          validation,
          confidence: plan.confidence,
          impactRatio: clamp01(issueCount / totalRows),
          affectedRows: Math.min(totalRows, plan.estimatedAffectedRows),
          failedRows: plan.estimatedFailureRows,
          failurePolicy: plan.conversionSpec.failurePolicy,
          rationale: redactDiagnosticMessage(
            `Enforce semantic type "${plan.targetSemanticType}" on "${col}" (${plan.estimatedFailureRows} conflicting cell(s), dateOrder=${plan.conversionSpec.dateOrder}).`,
            redactionPolicy
          ).message,
        });
      }
    }

    // 4. Statistical Outliers
    const outlierCount = byType?.statistical_outlier ?? colProf.numeric?.iqrOutlierCount ?? 0;
    if (outlierCount > 0) {
      const ruleDraft: RuleConfig = {
        ruleId: `colrec:outlier:${col}`,
        category: 'constraints',
        name: `Quarantine statistical outliers in ${col}`,
        targetFields: [col],
        params: {
          detector: 'iqr',
          iqrMultiplier: 1.5,
          action: 'quarantine',
          minSampleSize: 4,
        },
        enabled: true,
        priority,
        severity: 'warning',
        scope,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      priority += 5;
      const validation = validateRuleConfig(ruleDraft, schemaContext);
      if (validation.isValid) {
        out.push({
          columnName: col,
          targetType: colProf.inferredSemanticType,
          issueType: 'statistical_outlier',
          severity: 'warning',
          ruleDraft,
          validation,
          confidence: 0.87,
          impactRatio: clamp01(outlierCount / totalRows),
          affectedRows: outlierCount,
          failedRows: 0,
          failurePolicy: 'quarantine',
          rationale: redactDiagnosticMessage(
            `Detected ${outlierCount} statistical IQR outlier(s) in numeric column "${col}".`,
            redactionPolicy
          ).message,
        });
      }
    }

    // 5. Duplicate key values on candidate / unique columns
    const dupValCount = byType?.duplicate_value ?? 0;
    if (dupValCount > 0) {
      const ruleDraft: RuleConfig = {
        ruleId: `colrec:dedup:${col}`,
        category: 'deduplication',
        name: `Quarantine duplicate key values in ${col}`,
        targetFields: [col],
        params: {
          keyFields: [col],
          matchScope: 'columns',
          matchMode: 'normalized',
          keepPolicy: 'most_complete',
          duplicateAction: 'quarantine_duplicate',
        },
        enabled: true,
        priority,
        severity: 'invalid',
        scope,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      priority += 5;
      const validation = validateRuleConfig(ruleDraft, schemaContext);
      if (validation.isValid) {
        out.push({
          columnName: col,
          targetType: colProf.inferredSemanticType,
          issueType: 'duplicate_value',
          severity: 'error',
          ruleDraft,
          validation,
          confidence: 0.91,
          impactRatio: clamp01(dupValCount / totalRows),
          affectedRows: dupValCount,
          failedRows: 0,
          failurePolicy: 'quarantine',
          rationale: redactDiagnosticMessage(
            `Key column "${col}" contains ${dupValCount} colliding duplicate value(s).`,
            redactionPolicy
          ).message,
        });
      }
    }
  }

  return out;
}

/**
 * AI-Assisted Per-Column Correction Recommendation Adapter:
 * - Gated by `assertDatasetReadAccess` + `verifyPreservedReadOnly`.
 * - Integrates deep column profiling, issue highlighting, semantic type detection,
 *   and `recommendRulesForDataset`.
 * - Strips ALL raw rows & PII/secrets before invoking any external provider (opt-in only).
 * - Falls back deterministically on absent/disabled/failing/timed-out/aborted/empty providers.
 * - Drops any provider suggestion rejected by `validateRuleConfig`.
 * - Ranks deterministically by `(severity, impactRatio, confidence)`, attaches dry-run
 *   `previewHook`, and NEVER auto-applies changes (`autoApplied: false`).
 */
export async function recommendColumnCorrections(
  datasetRef: DataWorkspaceDatasetRef,
  context: ColumnCorrectionContext
): Promise<CorrectionRecommendationResult> {
  const timeoutMs = Math.max(0, Math.floor(context.timeoutMs ?? DEFAULT_QUERY_TIMEOUT_MS));
  const deadlineMs = Date.now() + timeoutMs;
  const scopeView: Extract<DataScopeView, 'original_preserved' | 'current_cleaned'> =
    context.scopeView ?? 'current_cleaned';

  await assertDatasetReadAccess(datasetRef, context.authContext, {
    auditLogger: context.auditLogger,
    redactionPolicy: context.redactionPolicy,
    nowIso: context.nowIso,
  });
  enforceTimeout(deadlineMs, context.abortSignal, 'correction recommendations auth');

  const verified = await verifyPreservedReadOnly(datasetRef);
  const checksumSha256 = verified.checksumSha256 || resolveDatasetChecksum(datasetRef);
  const nowFn = context.nowIso ?? (() => new Date().toISOString());
  const nowIso = nowFn();
  const scope: RuleScope = context.scope ?? datasetRef.scope ?? {
    tenantId: context.authContext.tenantId,
    datasetId: resolveDatasetId(datasetRef),
    schemaVersion: context.schemaContext?.schemaVersion ?? datasetRef.schemaContext?.schemaVersion ?? 'v1.0.0',
  };
  const schemaContext = context.schemaContext ?? datasetRef.schemaContext;
  const maxRecommendations = Math.max(1, Math.floor(context.maxRecommendations ?? 25));

  const auditLogger =
    context.auditLogger ??
    createRuleAuditLogger({
      eventLog: context.logger,
      redactionPolicy: context.redactionPolicy,
      nowIso: nowFn,
    });

  // 1. Deep column profiling + issue rollup + semantic type planning + Phase 4 rules engine recommendation
  const [profileReport, typePlanReport] = await Promise.all([
    profileDatasetColumns(datasetRef, {
      authContext: context.authContext,
      scopeView,
      maxSampleRows: context.maxSampleRows,
      includeIssueAnnotations: true,
      redactionPolicy: context.redactionPolicy,
      auditLogger,
      logger: context.logger,
      timeoutMs: Math.max(50, deadlineMs - Date.now()),
      signal: context.abortSignal,
      nowIso: nowFn,
    }),
    detectAndPlanTypeCorrections(datasetRef, {
      authContext: context.authContext,
      scopeView,
      schemaContext,
      scope,
      maxSampleRows: context.maxSampleRows,
      redactionPolicy: context.redactionPolicy,
      timeoutMs: Math.max(50, deadlineMs - Date.now()),
      signal: context.abortSignal,
      nowIso: nowFn,
    }),
  ]);

  const { rows, headers } = resolveRowsAndHeaders(datasetRef, scopeView);
  const rulesEngineInput =
    datasetRef.dataset ?? {
      rows,
      headers,
      sha256: checksumSha256,
      rawCsvText: '',
      fileName: datasetRef.preservedMetadata?.sanitizedName ?? 'dataset.csv',
    };

  const baseRulesResult = await recommendRulesForDataset(rulesEngineInput, {
    scope,
    schemaContext,
    existingRules: context.existingRules ?? datasetRef.ruleConfigs,
    maxSampleRows: context.maxSampleRows,
    provider: context.rulesProvider,
    allowExternalProvider: context.allowExternalProvider,
    timeoutMs: Math.max(50, Math.min(timeoutMs, deadlineMs - Date.now())),
    abortSignal: context.abortSignal,
    redactionPolicy: context.redactionPolicy,
    auditLogger,
    logger: context.logger,
    nowIso: nowFn,
  });

  const detectionsConfMap = new Map(
    typePlanReport.detections.map((d) => [d.columnName, d.confidence])
  );
  const outboundPayloadRedacted = buildRedactedOutboundPayload(
    checksumSha256,
    profileReport.totalRows,
    profileReport.columns,
    profileReport.issueSummary ?? [],
    detectionsConfMap,
    context.redactionPolicy
  );

  // 2. Optional AI provider invocation (strict opt-in, scrubbed payload, timeout/abort guarded)
  let source: 'ai_provider' | 'heuristic_fallback' = 'heuristic_fallback';
  let fallbackReason: string | undefined;
  let rejectedProviderDraftsCount = 0;

  const availableColSet = new Set(profileReport.columns.map((c) => c.columnName));
  const colSummaryMap = new Map(
    (profileReport.issueSummary ?? []).map((s) => [s.columnName, s])
  );
  const colProfileMap = new Map(profileReport.columns.map((c) => [c.columnName, c]));

  type AcceptedDraft = ReturnType<typeof buildHeuristicColumnCandidates>[number];
  let accepted: AcceptedDraft[] = [];

  if (context.provider && context.allowExternalProvider === true) {
    try {
      const providerDrafts = await invokeProviderWithTimeout(
        context.provider,
        outboundPayloadRedacted,
        {
          timeoutMs: Math.max(1, Math.min(2_000, deadlineMs - Date.now())),
          signal: context.abortSignal,
          scope,
        }
      );

      if (!Array.isArray(providerDrafts)) {
        fallbackReason = 'Provider returned non-array suggestion payload; used deterministic heuristic fallback.';
      } else {
        for (let i = 0; i < providerDrafts.length; i++) {
          const check = sanitizeProviderDraft(
            providerDrafts[i],
            i,
            scope,
            availableColSet,
            colSummaryMap,
            colProfileMap,
            schemaContext,
            context.redactionPolicy,
            nowIso
          );
          if (check.ok) {
            accepted.push(check);
          } else {
            rejectedProviderDraftsCount += 1;
          }
        }

        if (accepted.length > 0) {
          source = 'ai_provider';
        } else {
          fallbackReason =
            rejectedProviderDraftsCount > 0
              ? `All ${rejectedProviderDraftsCount} provider draft(s) failed validation; fell back to deterministic heuristics.`
              : 'Provider returned zero column correction drafts; fell back to deterministic heuristics.';
        }
      }
    } catch (err) {
      fallbackReason = redactDiagnosticMessage(
        err instanceof Error ? err.message : 'Column correction provider failed; used heuristic fallback.',
        context.redactionPolicy
      ).message;
    }
  } else if (context.provider && context.allowExternalProvider !== true) {
    fallbackReason = 'External AI provider opt-in disabled; used deterministic heuristics.';
  } else {
    fallbackReason = 'No column correction provider configured; used deterministic heuristics.';
  }

  if (source === 'heuristic_fallback') {
    accepted = buildHeuristicColumnCandidates(
      profileReport.columns,
      profileReport.issueSummary ?? [],
      typePlanReport.planItems,
      scope,
      schemaContext,
      context.redactionPolicy,
      nowIso
    );
  }

  // 3. Rank deterministically by (severity, impactRatio, confidence) and attach previewHook
  const previewDataset =
    datasetRef.dataset ?? {
      rows,
      headers,
      sha256: checksumSha256,
      rawCsvText: '',
      fileName: datasetRef.preservedMetadata?.sanitizedName ?? 'dataset.csv',
    };

  const recommendations: ColumnCorrectionRecommendation[] = accepted
    .map((c, idx) => {
      const rankScore = computeRankScore(c.severity, c.impactRatio, c.confidence);
      const recommendationId = `${c.ruleDraft.ruleId}#${idx + 1}`;
      return {
        recommendationId,
        columnName: c.columnName,
        targetType: c.targetType,
        issueType: c.issueType,
        severity: c.severity,
        ruleDraft: c.ruleDraft,
        validation: c.validation,
        confidence: clamp01(c.confidence),
        impactRatio: clamp01(c.impactRatio),
        rankScore,
        rationale: c.rationale,
        estimatedAffectedRows: c.affectedRows,
        estimatedFailedRows: c.failedRows,
        failurePolicy: c.failurePolicy,
        source,
        fallbackReason: source === 'heuristic_fallback' ? fallbackReason : undefined,
        previewHook: (previewOptions?: PreviewOptions) =>
          previewRules(previewDataset, [c.ruleDraft], {
            scope,
            redactionPolicy: context.redactionPolicy,
            ...previewOptions,
          }),
        requiresExplicitApproval: true as const,
        autoApplied: false as const,
      };
    })
    .sort((a, b) => {
      const sevDiff = SEVERITY_RANK_WEIGHT[b.severity] - SEVERITY_RANK_WEIGHT[a.severity];
      if (sevDiff !== 0) return sevDiff;
      if (b.impactRatio !== a.impactRatio) return b.impactRatio - a.impactRatio;
      if (b.confidence !== a.confidence) return b.confidence - a.confidence;
      return a.recommendationId.localeCompare(b.recommendationId);
    })
    .slice(0, maxRecommendations);

  const recSetHash = await computeSha256FromText(
    JSON.stringify({
      checksumSha256,
      source,
      ids: recommendations.map((r) => r.recommendationId),
    })
  );
  const recommendationSetId = `colrecset-${recSetHash.slice(0, 12)}`;

  const auditEv = await auditLogger.recordAuditEvent({
    eventType: 'recommendations_generated',
    scope,
    actor: redactDiagnosticMessage(context.authContext.actorId, context.redactionPolicy).message,
    severity: source === 'heuristic_fallback' && rejectedProviderDraftsCount > 0 ? 'warning' : 'info',
    message: `Generated ${recommendations.length} per-column correction recommendation(s) via ${source}.`,
    metadata: {
      recommendationSetId,
      source,
      recommendationCount: recommendations.length,
      rejectedProviderDraftsCount,
      scrubbedCount: outboundPayloadRedacted.redactionReport.scrubbedCount,
    },
  });

  return {
    recommendationSetId,
    source,
    fallbackReason,
    checksumSha256,
    outboundPayloadRedacted,
    baseRulesResult,
    recommendations,
    rejectedProviderDraftsCount,
    generatedAt: nowIso,
    auditEventId: auditEv.auditId,
  };
}

/**
 * Applies ONLY explicitly confirmed per-column correction recommendations:
 * - Enforces `assertDatasetReadAccess` + `verifyPreservedReadOnly`.
 * - Rejects unconfirmed or empty approval requests fail-closed.
 * - Re-validates every selected `ruleDraft` via `validateRuleConfig`.
 * - Optionally persists rules into `configService` and executes atomically via `executeRulesSafely`.
 */
export async function applyApprovedColumnCorrections(
  datasetRef: DataWorkspaceDatasetRef,
  recommendationResultOrList:
    | CorrectionRecommendationResult
    | readonly ColumnCorrectionRecommendation[],
  approvalRequest: ColumnCorrectionApprovalRequest
): Promise<ColumnCorrectionApprovalResult> {
  await assertDatasetReadAccess(datasetRef, approvalRequest.authContext, {
    auditLogger: approvalRequest.auditLogger,
  });

  if (approvalRequest.explicitlyConfirmed !== true) {
    throw new DataWorkspaceError(
      'UNAUTHORIZED_ACCESS',
      'Applying column correction recommendations requires explicitlyConfirmed === true.'
    );
  }

  const approvedIds = Array.from(
    new Set(
      (approvalRequest.approvedRecommendationIds ?? [])
        .map((id) => String(id ?? '').trim())
        .filter(Boolean)
    )
  );
  if (approvedIds.length === 0) {
    throw new DataWorkspaceError(
      'INVALID_QUERY',
      'At least one recommendationId must be explicitly approved.'
    );
  }

  const recommendations: readonly ColumnCorrectionRecommendation[] =
    Array.isArray(recommendationResultOrList)
      ? recommendationResultOrList
      : (recommendationResultOrList as CorrectionRecommendationResult).recommendations;
  const recMap = new Map<string, ColumnCorrectionRecommendation>(
    recommendations.map((r: ColumnCorrectionRecommendation) => [r.recommendationId, r])
  );

  for (const id of approvedIds) {
    if (!recMap.has(id)) {
      throw new DataWorkspaceError(
        'INVALID_QUERY',
        `Approved recommendationId "${id}" was not found in the recommendation set.`
      );
    }
  }

  await verifyPreservedReadOnly(datasetRef);

  const schemaContext = approvalRequest.schemaContext ?? datasetRef.schemaContext;
  const scope = approvalRequest.scope ?? datasetRef.scope;
  const appliedRules: RuleConfig[] = [];
  const rejectedRuleIds: string[] = [];
  const validationErrors: Array<{ ruleId: string; message: string }> = [];

  for (const id of approvedIds) {
    const rec = recMap.get(id)!;
    const val = validateRuleConfig(rec.ruleDraft, schemaContext);
    if (!val.isValid) {
      rejectedRuleIds.push(rec.ruleDraft.ruleId);
      validationErrors.push({
        ruleId: rec.ruleDraft.ruleId,
        message: val.errors.map((e) => e.message).join('; '),
      });
      continue;
    }

    if (approvalRequest.configService) {
      const existing = await approvalRequest.configService.getRule(
        rec.ruleDraft.ruleId,
        rec.ruleDraft.scope
      );
      if (existing) {
        await approvalRequest.configService.updateRule(
          rec.ruleDraft.ruleId,
          {
            category: rec.ruleDraft.category,
            name: rec.ruleDraft.name,
            targetFields: rec.ruleDraft.targetFields,
            params: rec.ruleDraft.params,
            enabled: rec.ruleDraft.enabled,
            priority: rec.ruleDraft.priority,
            severity: rec.ruleDraft.severity,
          },
          rec.ruleDraft.scope,
          {
            actor: approvalRequest.actorId,
            reason: approvalRequest.reason ?? 'Explicit user approval of column correction',
          }
        );
      } else {
        await approvalRequest.configService.createRule(
          {
            ruleId: rec.ruleDraft.ruleId,
            category: rec.ruleDraft.category,
            name: rec.ruleDraft.name,
            targetFields: rec.ruleDraft.targetFields,
            params: rec.ruleDraft.params,
            enabled: rec.ruleDraft.enabled,
            priority: rec.ruleDraft.priority,
            severity: rec.ruleDraft.severity,
            scope: rec.ruleDraft.scope,
            tags: ['column_correction', rec.source],
          },
          {
            actor: approvalRequest.actorId,
            reason: approvalRequest.reason ?? 'Explicit user approval of column correction',
          }
        );
      }
    }

    appliedRules.push(rec.ruleDraft);
  }

  let executionResult: SafeExecutionResult | undefined;
  if (appliedRules.length > 0) {
    const checksumSha256 = resolveDatasetChecksum(datasetRef);
    const { rows, headers } = resolveRowsAndHeaders(datasetRef, 'original_preserved');
    const safeInput =
      datasetRef.dataset ?? {
        rows,
        headers,
        sha256: checksumSha256,
        checksumSha256,
        fileName: datasetRef.preservedMetadata?.sanitizedName ?? 'dataset.csv',
        rawCsvText: '',
      };

    executionResult = await executeRulesSafely(safeInput, {
      rules: appliedRules,
      scope,
      schemaContext,
      errorPolicy: approvalRequest.errorPolicy ?? 'quarantine',
      auditLogger: approvalRequest.auditLogger,
      ruleSetVersion: approvalRequest.ruleSetVersion ?? 'v1.0.0',
      preservedFileBytes: datasetRef.preservedFileBytes,
      timeoutMs: approvalRequest.timeoutMs,
      abortSignal: approvalRequest.abortSignal,
    });
  }

  const auditLogger =
    approvalRequest.auditLogger ??
    createRuleAuditLogger({ indexedDB: null });
  const auditEv = await auditLogger.recordAuditEvent({
    eventType: 'recommendations_applied',
    scope,
    actor: redactDiagnosticMessage(approvalRequest.actorId).message,
    severity: validationErrors.length > 0 ? 'warning' : 'info',
    message: `Applied ${appliedRules.length} explicitly approved column correction rule(s).`,
    metadata: {
      approvedCount: approvedIds.length,
      appliedCount: appliedRules.length,
      rejectedCount: rejectedRuleIds.length,
      runId: executionResult?.runId,
    },
  });

  if (approvalRequest.historyService && appliedRules.length > 0) {
    await approvalRequest.historyService.appendHistoryEntry({
      scope,
      entityType: 'recommendation',
      entityId: approvedIds.join(','),
      version: 1,
      actor: approvalRequest.actorId,
      changeType: 'recommendations_applied',
      diffSummary: `Applied ${appliedRules.length} approved column correction(s).`,
      checksumSha256: resolveDatasetChecksum(datasetRef),
      ruleSetVersion: approvalRequest.ruleSetVersion ?? 'v1.0.0',
      status: 'applied',
      metadata: {
        appliedRuleIds: appliedRules.map((r) => r.ruleId),
      },
    });
  }

  return {
    executed: appliedRules.length > 0 && executionResult !== undefined,
    approvedRecommendationIds: approvedIds,
    appliedRuleIds: appliedRules.map((r) => r.ruleId),
    rejectedRuleIds,
    validationErrors,
    executionResult,
    auditEventId: auditEv.auditId,
  };
}
