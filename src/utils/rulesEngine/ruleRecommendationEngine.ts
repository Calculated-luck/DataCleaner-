import { computeSha256FromText } from '../hash';
import {
  profileDatasetForRecommendations,
  type RecommendationDatasetInput,
} from './datasetProfilerForRecommendations';
import type { SchemaValidationContext } from './phase2Types';
import type {
  ApprovalGateToken,
  DatasetRecommendationProfile,
  ProviderSuggestedRuleDraft,
  RecommendationBatchApplyRequest,
  RecommendationBatchApplyResult,
  RecommendationContext,
  RecommendationResult,
  RedactedRecommendationPayload,
  RuleRecommendation,
  RuleRecommendationSource,
} from './phase4Types';
import { redactDiagnosticMessage } from './piiRedactor';
import { createRuleAuditLogger } from './ruleAuditLogger';
import { previewRules } from './rulePreviewEngine';
import { validateRuleConfig } from './ruleValidator';
import type { PreviewOptions, RuleCategoryId, RuleConfig, RuleScope } from './types';

function clamp01(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.max(0, Math.min(1, Math.round(val * 1000) / 1000));
}

function normalizeScope(scope?: RuleScope): RuleScope {
  return {
    tenantId: scope?.tenantId?.trim() || 'default',
    datasetId: scope?.datasetId?.trim() || '*',
    schemaVersion: scope?.schemaVersion?.trim() || '*',
  };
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

function estimateDraftImpact(
  draft: RuleConfig,
  profile: DatasetRecommendationProfile
): { affectedRows: number; affectedCells: number; impactScore: number } {
  const targets = draft.targetFields.includes('*')
    ? profile.columns
    : profile.columns.filter((c) => draft.targetFields.includes(c.column));

  let affectedRows = 0;
  let affectedCells = 0;

  if (draft.category === 'deduplication') {
    const keyDupCount = profile.candidateKeyColumns
      .filter((k) => k.columns.some((col) => draft.targetFields.includes(col)))
      .reduce((acc, k) => acc + k.duplicateGroupCount, 0);
    affectedRows = Math.max(profile.exactDuplicateRowCount, keyDupCount);
    affectedCells = affectedRows * Math.max(1, draft.targetFields.length);
  } else {
    for (const c of targets) {
      let colHits = 0;
      if (draft.category === 'formatting') {
        colHits = Math.max(c.whitespaceNoiseCount, c.controlCharCount, c.inconsistentCaseCount);
      } else if (draft.category === 'missing_values') {
        colHits = c.missingCount;
      } else if (draft.category === 'type_coercion') {
        colHits = Math.max(
          c.dateSignals.ambiguousSlashCount +
            c.dateSignals.dmyOnlyCount +
            c.dateSignals.mdyOnlyCount +
            c.dateSignals.excelSerialCount +
            c.dateSignals.invalidDateCount,
          c.numericSignals.currencyLikeCount,
          Math.round(c.mixedTypeRate * c.rowCount)
        );
      } else if (draft.category === 'constraints') {
        colHits = Math.max(c.numericSignals.iqrOutlierCount, c.numericSignals.zScoreOutlierCount, 1);
      } else {
        colHits = Math.max(1, Math.round(c.rowCount * 0.1));
      }
      affectedCells += colHits;
      affectedRows = Math.max(affectedRows, colHits);
    }
  }

  const denom = Math.max(1, profile.sampledRowCount);
  const ratio = Math.min(1, affectedRows / denom);
  const impactScore = Math.round((ratio * 70 + Math.min(30, affectedCells)) * 100) / 100;
  return {
    affectedRows: Math.min(profile.totalRowCount, Math.max(0, affectedRows)),
    affectedCells: Math.max(0, affectedCells),
    impactScore,
  };
}

function buildHeuristicDrafts(
  profile: DatasetRecommendationProfile,
  context: RecommendationContext,
  nowIso: string
): Array<{
  ruleDraft: RuleConfig;
  confidence: number;
  rationale: string;
}> {
  const scope = normalizeScope(context.scope);
  const drafts: Array<{ ruleDraft: RuleConfig; confidence: number; rationale: string }> = [];
  let priority = 10;

  // 1. Schema drift adaptations for renamed columns in existingRules
  if (profile.schemaDriftSignals.length > 0 && context.existingRules?.length) {
    for (const drift of profile.schemaDriftSignals) {
      if (drift.kind === 'renamed' && drift.previousColumn) {
        const affectedExisting = context.existingRules.find((r) =>
          r.targetFields.includes(drift.previousColumn!)
        );
        if (affectedExisting) {
          drafts.push({
            ruleDraft: {
              ...affectedExisting,
              ruleId: `rec:drift:${drift.column}`,
              name: `Remap renamed column "${drift.previousColumn}" → "${drift.column}"`,
              targetFields: affectedExisting.targetFields.map((f) =>
                f === drift.previousColumn ? drift.column : f
              ),
              scope,
              createdAt: nowIso,
              updatedAt: nowIso,
            },
            confidence: 0.94,
            rationale: `Schema comparison detected "${drift.previousColumn}" renamed to "${drift.column}". Updating rule target preserves coverage.`,
          });
        }
      }
    }
  }

  // 2. Per-column structural cleaning recommendations
  for (const col of profile.columns) {
    const colLower = col.column.toLowerCase();

    // Formatting noise: whitespace, control chars, casing
    if (
      col.whitespaceNoiseCount > 0 ||
      col.controlCharCount > 0 ||
      (col.inferredType === 'email' && col.inconsistentCaseCount > 0) ||
      (col.inconsistentCaseRate > 0.2 &&
        col.inferredType === 'string' &&
        /city|state|country|region|name|dept|department|category/.test(colLower))
    ) {
      const casingMode =
        col.inferredType === 'email'
          ? 'lower_case'
          : /city|state|country|region|name|dept|department|category/.test(colLower)
          ? 'title_case'
          : 'preserve';
      drafts.push({
        ruleDraft: {
          ruleId: `rec:fmt:${col.column}`,
          category: 'formatting',
          name: `Clean whitespace & casing on ${col.column}`,
          targetFields: [col.column],
          params: {
            trimWhitespace: true,
            collapseWhitespace: true,
            unicodeNormalize: true,
            casingMode,
          },
          enabled: true,
          priority,
          severity: 'warning',
          scope,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        confidence: col.controlCharCount > 0 || col.whitespaceNoiseRate > 0.25 ? 0.93 : 0.82,
        rationale: `Detected ${col.whitespaceNoiseCount} whitespace noise cell(s) and ${col.controlCharCount} control/zero-width character(s) in "${col.column}".`,
      });
      priority += 5;
    }

    // Missing values
    if (col.missingCount > 0) {
      const isNumeric = col.inferredType === 'integer' || col.inferredType === 'number';
      const useMedian = isNumeric && col.missingRate > 0 && col.missingRate <= 0.35;
      drafts.push({
        ruleDraft: {
          ruleId: `rec:missing:${col.column}`,
          category: 'missing_values',
          name: useMedian
            ? `Impute missing numeric values in ${col.column} via median`
            : `Standardize & quarantine missing values in ${col.column}`,
          targetFields: [col.column],
          params: useMedian
            ? {
                strategy: 'impute_median',
                policy: 'standardize_empty',
                nullTokens: col.nullTokensDetected.length > 0 ? col.nullTokensDetected : ['n/a', 'null', 'na', '-', 'tbd'],
              }
            : {
                strategy: 'flag_quarantine',
                policy: 'flag_quarantine',
                nullTokens: col.nullTokensDetected.length > 0 ? col.nullTokensDetected : ['n/a', 'null', 'na', '-', 'tbd'],
              },
          enabled: true,
          priority,
          severity: 'invalid',
          scope,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        confidence: Math.min(0.95, 0.72 + col.missingRate * 0.4),
        rationale: `Column "${col.column}" has ${col.missingCount} missing value(s) (${Math.round(col.missingRate * 100)}%).`,
      });
      priority += 5;
    }

    // Dates (mixed, ambiguous, Excel serials, invalid calendar formats)
    if (
      col.inferredType === 'date' &&
      (col.dateSignals.hasMixedFormats ||
        col.dateSignals.dmyOnlyCount > 0 ||
        col.dateSignals.mdyOnlyCount > 0 ||
        col.dateSignals.excelSerialCount > 0 ||
        col.dateSignals.invalidDateCount > 0)
    ) {
      const ambiguousPolicy =
        col.dateSignals.mdyOnlyCount > col.dateSignals.dmyOnlyCount ? 'MDY' : 'DMY';
      drafts.push({
        ruleDraft: {
          ruleId: `rec:date:${col.column}`,
          category: 'type_coercion',
          name: `Normalize ${col.column} dates to ISO-8601`,
          targetFields: [col.column],
          params: {
            targetType: 'date',
            strictMode: true,
            ambiguousPolicy,
            locale: ambiguousPolicy.toLowerCase(),
            excelSerialDates: col.dateSignals.excelSerialCount > 0,
          },
          enabled: true,
          priority,
          severity: 'invalid',
          scope,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        confidence: 0.9,
        rationale: `Observed mixed/non-ISO date formats in "${col.column}" (DMY=${col.dateSignals.dmyOnlyCount}, MDY=${col.dateSignals.mdyOnlyCount}, ambiguous=${col.dateSignals.ambiguousSlashCount}, Excel serials=${col.dateSignals.excelSerialCount}).`,
      });
      priority += 5;
    }

    // Currency / Boolean / Integer coercion
    if (col.numericSignals.currencyLikeCount > 0) {
      drafts.push({
        ruleDraft: {
          ruleId: `rec:currency:${col.column}`,
          category: 'type_coercion',
          name: `Parse currency values in ${col.column}`,
          targetFields: [col.column],
          params: {
            targetType: 'currency',
            strictMode: true,
            allowThousandsSeparator: true,
            decimalPrecision: 2,
          },
          enabled: true,
          priority,
          severity: 'invalid',
          scope,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        confidence: 0.92,
        rationale: `Detected ${col.numericSignals.currencyLikeCount} currency-formatted string(s) in "${col.column}".`,
      });
      priority += 5;
    } else if (col.inferredType === 'boolean' && col.numericSignals.booleanLikeCount > 0) {
      drafts.push({
        ruleDraft: {
          ruleId: `rec:bool:${col.column}`,
          category: 'type_coercion',
          name: `Normalize boolean values in ${col.column}`,
          targetFields: [col.column],
          params: { targetType: 'boolean', strictMode: true },
          enabled: true,
          priority,
          severity: 'invalid',
          scope,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        confidence: 0.85,
        rationale: `Column "${col.column}" contains boolean-like tokens suitable for canonical boolean normalization.`,
      });
      priority += 5;
    } else if (
      (col.inferredType === 'integer' || col.inferredType === 'number') &&
      col.mixedTypeRate > 0.05
    ) {
      drafts.push({
        ruleDraft: {
          ruleId: `rec:coerce:${col.column}`,
          category: 'type_coercion',
          name: `Coerce numeric values in ${col.column}`,
          targetFields: [col.column],
          params: {
            targetType: col.inferredType === 'integer' ? 'integer' : 'float',
            strictMode: true,
            allowThousandsSeparator: true,
          },
          enabled: true,
          priority,
          severity: 'invalid',
          scope,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        confidence: 0.84,
        rationale: `Detected ${Math.round(col.mixedTypeRate * 100)}% non-standard numeric representations in "${col.column}".`,
      });
      priority += 5;
    }

    // Statistical outlier detection (IQR) when outliers found
    if (
      (col.inferredType === 'integer' || col.inferredType === 'number') &&
      col.numericSignals.iqrOutlierCount > 0
    ) {
      drafts.push({
        ruleDraft: {
          ruleId: `rec:outlier:${col.column}`,
          category: 'constraints',
          name: `Detect & quarantine IQR outliers in ${col.column}`,
          targetFields: [col.column],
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
        },
        confidence: 0.88,
        rationale: `Identified ${col.numericSignals.iqrOutlierCount} statistical IQR outlier(s) in "${col.column}" (range ${col.numericSignals.min}..${col.numericSignals.max}).`,
      });
      priority += 5;
    } else if (
      (col.inferredType === 'integer' || col.inferredType === 'number') &&
      col.numericSignals.min !== undefined &&
      col.numericSignals.min >= 0 &&
      /qty|quantity|amount|price|cost|age|count|total/.test(colLower)
    ) {
      drafts.push({
        ruleDraft: {
          ruleId: `rec:bounds:${col.column}`,
          category: 'constraints',
          name: `Enforce non-negative bounds on ${col.column}`,
          targetFields: [col.column],
          params: { minValue: 0, action: 'quarantine' },
          enabled: true,
          priority,
          severity: 'invalid',
          scope,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        confidence: 0.8,
        rationale: `Non-negative metric "${col.column}" should enforce minValue >= 0.`,
      });
      priority += 5;
    }
  }

  // 3. Deduplication (exact full-row or duplicate candidate keys)
  if (profile.exactDuplicateRowCount > 0) {
    drafts.push({
      ruleDraft: {
        ruleId: 'rec:dedup:exact_rows',
        category: 'deduplication',
        name: 'Remove exact duplicate rows',
        targetFields: ['*'],
        params: {
          matchScope: 'full_row',
          matchMode: 'normalized',
          keepPolicy: 'first',
          duplicateAction: 'drop_duplicate',
        },
        enabled: true,
        priority: priority + 10,
        severity: 'invalid',
        scope,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      confidence: 0.95,
      rationale: `Found ${profile.exactDuplicateRowCount} exact duplicate row(s) across sampled dataset.`,
    });
  }

  for (const keyInfo of profile.candidateKeyColumns) {
    if (keyInfo.duplicateGroupCount > 0) {
      drafts.push({
        ruleDraft: {
          ruleId: `rec:dedup:key:${keyInfo.columns.join('_')}`,
          category: 'deduplication',
          name: `Deduplicate key column [${keyInfo.columns.join(', ')}] keeping most complete survivor`,
          targetFields: [...keyInfo.columns],
          params: {
            keyFields: [...keyInfo.columns],
            matchScope: 'columns',
            matchMode: 'normalized',
            keepPolicy: 'most_complete',
            duplicateAction: 'quarantine_duplicate',
          },
          enabled: true,
          priority: priority + 15,
          severity: 'invalid',
          scope,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        confidence: 0.91,
        rationale: `Candidate key [${keyInfo.columns.join(', ')}] contains ${keyInfo.duplicateGroupCount} colliding duplicate group(s).`,
      });
    }
  }

  return drafts;
}

function invokeProviderWithTimeout(
  provider: NonNullable<RecommendationContext['provider']>,
  payload: RedactedRecommendationPayload,
  options: { timeoutMs: number; signal?: AbortSignal; scope?: RuleScope }
): Promise<ProviderSuggestedRuleDraft[]> {
  if (options.signal?.aborted) {
    return Promise.reject(new Error('Recommendation provider aborted before invocation.'));
  }

  return new Promise<ProviderSuggestedRuleDraft[]>((resolve, reject) => {
    let settled = false;
    const timer =
      options.timeoutMs > 0
        ? setTimeout(() => {
            if (settled) return;
            settled = true;
            reject(new Error(`Recommendation provider timed out after ${options.timeoutMs}ms.`));
          }, options.timeoutMs)
        : null;

    const onAbort = () => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      reject(new Error('Recommendation provider aborted via AbortSignal.'));
    };

    if (options.signal) {
      options.signal.addEventListener('abort', onAbort, { once: true });
    }

    Promise.resolve(
      provider.suggestRules(payload, {
        timeoutMs: options.timeoutMs,
        signal: options.signal,
        scope: options.scope,
      })
    )
      .then((res) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (options.signal) options.signal.removeEventListener('abort', onAbort);
        resolve(res);
      })
      .catch((err) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (options.signal) options.signal.removeEventListener('abort', onAbort);
        reject(err instanceof Error ? err : new Error('Recommendation provider failed.'));
      });
  });
}

function sanitizeAndValidateProviderDraft(
  raw: ProviderSuggestedRuleDraft,
  idx: number,
  scope: RuleScope,
  schemaContext: SchemaValidationContext | undefined,
  nowIso: string
): { ruleDraft?: RuleConfig; confidence: number; rationale: string; warnings: string[] } {
  if (!raw || typeof raw !== 'object') {
    return { confidence: 0, rationale: '', warnings: ['Malformed provider suggestion'] };
  }
  if (!safeCategory(raw.category)) {
    return { confidence: 0, rationale: '', warnings: ['Unknown category from provider'] };
  }
  if (!Array.isArray(raw.targetFields) || raw.targetFields.length === 0) {
    return { confidence: 0, rationale: '', warnings: ['Empty targetFields from provider'] };
  }
  if (!raw.params || typeof raw.params !== 'object' || Array.isArray(raw.params)) {
    return { confidence: 0, rationale: '', warnings: ['Invalid params from provider'] };
  }

  const ruleDraft: RuleConfig = {
    ruleId: `rec:ai:${raw.category}:${idx + 1}`,
    category: raw.category,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : `AI ${raw.category}`,
    targetFields: raw.targetFields.map(String),
    params: JSON.parse(JSON.stringify(raw.params)) as Record<string, unknown>,
    enabled: true,
    priority:
      typeof raw.priority === 'number' && Number.isFinite(raw.priority)
        ? raw.priority
        : (idx + 1) * 10,
    severity:
      raw.severity === 'invalid' || raw.severity === 'warning' || raw.severity === 'info'
        ? raw.severity
        : 'warning',
    scope,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const validation = validateRuleConfig(ruleDraft, schemaContext);
  if (!validation.isValid) {
    return {
      confidence: 0,
      rationale: '',
      warnings: validation.errors.map((e) => e.message),
    };
  }

  const rationale = redactDiagnosticMessage(
    typeof raw.rationale === 'string' && raw.rationale.trim()
      ? raw.rationale.trim()
      : `Suggested ${raw.category} rule for [${ruleDraft.targetFields.join(', ')}].`
  ).message;

  return {
    ruleDraft,
    confidence: clamp01(typeof raw.confidence === 'number' ? raw.confidence : 0.8),
    rationale,
    warnings: validation.warnings.map((w) => w.message),
  };
}

/**
 * Profiles the dataset read-only, scrubs all PII/secrets before optional AI provider
 * invocation, falls back deterministically to heuristic analysis on any error/timeout/opt-out,
 * validates every recommendation through `validateRuleConfig`, attaches a dry-run
 * `previewHook`, and never auto-applies or mutates any rules or data.
 */
export async function recommendRulesForDataset(
  datasetRef: RecommendationDatasetInput,
  context: RecommendationContext = {}
): Promise<RecommendationResult> {
  const nowFn = context.nowIso ?? (() => new Date().toISOString());
  const nowIso = nowFn();
  const scope = normalizeScope(context.scope);
  const maxRecommendations = Math.max(1, Math.floor(context.maxRecommendations ?? 20));
  const timeoutMs = Math.max(0, Math.floor(context.timeoutMs ?? 2000));

  const auditLogger =
    context.auditLogger ??
    createRuleAuditLogger({
      eventLog: context.logger,
      redactionPolicy: context.redactionPolicy,
      nowIso: nowFn,
    });

  // 1. Read-only PII-safe profiling
  const { profile, outboundPayloadRedacted } = await profileDatasetForRecommendations(datasetRef, {
    maxSampleRows: context.maxSampleRows,
    schemaContext: context.schemaContext,
    redactionPolicy: context.redactionPolicy,
    nowIso: nowFn,
  });

  // 2. Provider invocation ONLY if injected AND caller explicitly opted in
  let source: RuleRecommendationSource = 'heuristic_fallback';
  let fallbackReason: string | undefined;
  let rejectedProviderDraftsCount = 0;
  let acceptedCandidates: Array<{
    ruleDraft: RuleConfig;
    confidence: number;
    rationale: string;
    warnings: string[];
  }> = [];

  if (context.provider && context.allowExternalProvider === true) {
    try {
      const providerDrafts = await invokeProviderWithTimeout(
        context.provider,
        outboundPayloadRedacted,
        {
          timeoutMs,
          signal: context.abortSignal,
          scope,
        }
      );

      if (!Array.isArray(providerDrafts)) {
        fallbackReason = 'Provider returned non-array payload; used deterministic heuristic fallback.';
      } else {
        for (let i = 0; i < providerDrafts.length; i++) {
          const validated = sanitizeAndValidateProviderDraft(
            providerDrafts[i],
            i,
            scope,
            context.schemaContext,
            nowIso
          );
          if (validated.ruleDraft) {
            acceptedCandidates.push({
              ruleDraft: validated.ruleDraft,
              confidence: validated.confidence,
              rationale: validated.rationale,
              warnings: validated.warnings,
            });
          } else {
            rejectedProviderDraftsCount += 1;
          }
        }

        if (acceptedCandidates.length > 0) {
          source = 'ai_provider';
        } else {
          fallbackReason =
            rejectedProviderDraftsCount > 0
              ? `All ${rejectedProviderDraftsCount} provider suggestion(s) failed validation; fell back to heuristic rules.`
              : 'Provider returned zero suggestions; fell back to heuristic rules.';
        }
      }
    } catch (err) {
      fallbackReason = redactDiagnosticMessage(
        err instanceof Error ? err.message : 'Provider invocation failed; fell back to heuristics.',
        context.redactionPolicy
      ).message;
    }
  } else if (context.provider && context.allowExternalProvider !== true) {
    fallbackReason = 'External provider opt-in disabled; used local deterministic heuristics.';
  } else {
    fallbackReason = 'No external AI provider configured; used local deterministic heuristics.';
  }

  // 3. Deterministic heuristic fallback when provider unavailable/failed/rejected
  if (source === 'heuristic_fallback') {
    const heuristicDrafts = buildHeuristicDrafts(profile, context, nowIso);
    acceptedCandidates = [];
    for (const item of heuristicDrafts) {
      const valRes = validateRuleConfig(item.ruleDraft, context.schemaContext);
      if (valRes.isValid) {
        acceptedCandidates.push({
          ruleDraft: item.ruleDraft,
          confidence: item.confidence,
          rationale: item.rationale,
          warnings: valRes.warnings.map((w) => w.message),
        });
      }
    }
  }

  // 4. Deduplicate & rank deterministically + attach non-destructive previewHook
  const recommendations: RuleRecommendation[] = acceptedCandidates
    .map((c, idx) => {
      const impact = estimateDraftImpact(c.ruleDraft, profile);
      const recommendationId = `${c.ruleDraft.ruleId}#${idx + 1}`;
      return {
        recommendationId,
        ruleDraft: c.ruleDraft,
        category: c.ruleDraft.category,
        targetColumns: [...c.ruleDraft.targetFields],
        confidence: clamp01(c.confidence),
        impactScore: impact.impactScore,
        estimatedAffectedRows: impact.affectedRows,
        estimatedAffectedCells: impact.affectedCells,
        rationale: c.rationale,
        source,
        fallbackReason: source === 'heuristic_fallback' ? fallbackReason : undefined,
        warnings: c.warnings,
        requiresExplicitApproval: true as const,
        autoApplied: false as const,
        previewHook: (previewOptions?: PreviewOptions) =>
          previewRules(datasetRef, [c.ruleDraft], {
            scope,
            redactionPolicy: context.redactionPolicy,
            ...previewOptions,
          }),
      };
    })
    .sort((a, b) => {
      const rankA = a.impactScore * a.confidence;
      const rankB = b.impactScore * b.confidence;
      if (rankB !== rankA) return rankB - rankA;
      if (a.ruleDraft.priority !== b.ruleDraft.priority) {
        return a.ruleDraft.priority - b.ruleDraft.priority;
      }
      return a.recommendationId.localeCompare(b.recommendationId);
    })
    .slice(0, maxRecommendations);

  const recSetDigest = await computeSha256FromText(
    JSON.stringify({
      profileId: profile.profileId,
      source,
      ids: recommendations.map((r) => r.recommendationId),
    })
  );
  const recommendationSetId = `recset-${recSetDigest.slice(0, 12)}`;

  const auditEv = await auditLogger.recordAuditEvent({
    eventType: 'recommendations_generated',
    scope,
    actor: 'system',
    severity: source === 'heuristic_fallback' && rejectedProviderDraftsCount > 0 ? 'warning' : 'info',
    message: `Generated ${recommendations.length} rule recommendation(s) via ${source}${fallbackReason ? ` (${fallbackReason})` : ''}.`,
    metadata: {
      recommendationSetId,
      source,
      recommendationCount: recommendations.length,
      rejectedProviderDraftsCount,
      sampledRowCount: profile.sampledRowCount,
    },
  });

  return {
    recommendationSetId,
    source,
    fallbackReason,
    profile,
    outboundPayloadRedacted,
    recommendations,
    rejectedProviderDraftsCount,
    generatedAt: nowIso,
    auditEventId: auditEv.auditId,
  };
}

/**
 * Issues an immutable ApprovalGateToken binding an explicit human/caller selection of
 * recommendation IDs to a specific RecommendationResult prior to applying any changes.
 */
export async function createApprovalPlan(
  recommendationResult: RecommendationResult,
  approvedIds: readonly string[],
  actor: string,
  reason = 'Explicit user approval of recommended rules'
): Promise<ApprovalGateToken> {
  const uniqueIds = Array.from(
    new Set(approvedIds.map((id) => String(id ?? '').trim()).filter(Boolean))
  );
  if (uniqueIds.length === 0) {
    throw new Error('At least one recommendationId must be explicitly approved.');
  }

  const available = new Set(
    recommendationResult.recommendations.map((r) => r.recommendationId)
  );
  for (const id of uniqueIds) {
    if (!available.has(id)) {
      throw new Error(
        `Approved recommendationId "${id}" does not belong to set "${recommendationResult.recommendationSetId}".`
      );
    }
  }

  const payloadHash = await computeSha256FromText(
    JSON.stringify({
      recommendationSetId: recommendationResult.recommendationSetId,
      approvedIds: [...uniqueIds].sort(),
      actor: actor.trim() || 'user',
    })
  );

  return Object.freeze({
    approvalTokenId: `appr-${payloadHash.slice(0, 12)}`,
    recommendationSetId: recommendationResult.recommendationSetId,
    approvedIds: Object.freeze(uniqueIds),
    actor: actor.trim() || 'user',
    reason: reason.trim() || 'Explicit approval',
    createdAt: new Date().toISOString(),
    payloadHash,
  });
}

/**
 * Applies ONLY explicitly approved recommendations after verifying the ApprovalGateToken,
 * confirmation flag, and re-running `validateRuleConfig` pre-save checks.
 */
export async function applyApprovedRecommendations(
  request: RecommendationBatchApplyRequest
): Promise<RecommendationBatchApplyResult> {
  const { recommendationResult, approvalToken, explicitConfirm, configService } = request;
  if (explicitConfirm !== true) {
    throw new Error('explicitConfirm must be strictly true to apply recommended rules.');
  }
  if (
    approvalToken.recommendationSetId !== recommendationResult.recommendationSetId ||
    approvalToken.approvedIds.length === 0
  ) {
    throw new Error('Invalid or mismatched ApprovalGateToken for recommendation batch apply.');
  }

  const expectedHash = await computeSha256FromText(
    JSON.stringify({
      recommendationSetId: recommendationResult.recommendationSetId,
      approvedIds: [...approvalToken.approvedIds].sort(),
      actor: approvalToken.actor,
    })
  );
  if (expectedHash !== approvalToken.payloadHash) {
    throw new Error('ApprovalGateToken payload hash verification failed.');
  }

  const approvedSet = new Set(approvalToken.approvedIds);
  const selected = recommendationResult.recommendations.filter((r) =>
    approvedSet.has(r.recommendationId)
  );

  const appliedRuleIds: string[] = [];
  const skippedRuleIds: string[] = [];
  const validationErrors: Array<{ ruleId: string; message: string }> = [];

  for (const rec of selected) {
    const val = validateRuleConfig(rec.ruleDraft, request.schemaContext);
    if (!val.isValid) {
      skippedRuleIds.push(rec.ruleDraft.ruleId);
      validationErrors.push({
        ruleId: rec.ruleDraft.ruleId,
        message: val.errors.map((e) => e.message).join('; '),
      });
      continue;
    }

    const existing = await configService.getRule(rec.ruleDraft.ruleId, rec.ruleDraft.scope);
    if (existing) {
      await configService.updateRule(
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
          actor: approvalToken.actor,
          reason: approvalToken.reason,
        }
      );
    } else {
      await configService.createRule(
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
          tags: ['recommended', rec.source],
        },
        {
          actor: approvalToken.actor,
          reason: approvalToken.reason,
        }
      );
    }
    appliedRuleIds.push(rec.ruleDraft.ruleId);
  }

  let auditEventId: string | undefined;
  if (request.auditLogger) {
    const ev = await request.auditLogger.recordAuditEvent({
      eventType: 'recommendations_applied',
      scope: selected[0]?.ruleDraft.scope,
      actor: approvalToken.actor,
      severity: validationErrors.length > 0 ? 'warning' : 'info',
      message: `Applied ${appliedRuleIds.length} approved recommendation(s) from set "${recommendationResult.recommendationSetId}".`,
      metadata: {
        recommendationSetId: recommendationResult.recommendationSetId,
        appliedCount: appliedRuleIds.length,
        skippedCount: skippedRuleIds.length,
        approvalTokenId: approvalToken.approvalTokenId,
      },
    });
    auditEventId = ev.auditId;
  }

  let historyEntryId: string | undefined;
  if (request.historyService && appliedRuleIds.length > 0) {
    const entry = await request.historyService.appendHistoryEntry({
      scope: selected[0]?.ruleDraft.scope,
      entityType: 'recommendation',
      entityId: recommendationResult.recommendationSetId,
      version: 1,
      actor: approvalToken.actor,
      changeType: 'recommendations_applied',
      diffSummary: `Applied ${appliedRuleIds.length} approved recommendation(s): [${appliedRuleIds.join(', ')}].`,
      checksumSha256: recommendationResult.profile.checksumSha256,
      ruleSetVersion: request.ruleSetVersion ?? 'v1.0.0',
      status: 'applied',
      metadata: {
        approvalTokenId: approvalToken.approvalTokenId,
        appliedCount: appliedRuleIds.length,
      },
    });
    historyEntryId = entry.entryId;
  }

  return {
    applied: appliedRuleIds.length > 0,
    appliedRuleIds,
    skippedRuleIds,
    validationErrors,
    auditEventId,
    historyEntryId,
  };
}
