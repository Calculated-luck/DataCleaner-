import type {
  ColumnSchemaRule,
  PipelineRunSummary,
  ProcessedRow,
  RawRow,
} from '../../types/pipeline';
import { computeSha256FromText } from '../hash';
import type { RuleHistoryEntry, RuleHistoryService } from '../rulesEngine';
import type { SchemaDriftEntry, SafeExecutionResult } from '../rulesEngine/phase2Types';
import { validateRuleSet } from '../rulesEngine/ruleValidator';
import type { RuleConfig, RuleScope } from '../rulesEngine/types';
import { buildPipelineVisualizationPayload } from '../visualizationSelector';
import {
  assertDatasetReadAccess,
  DEFAULT_QUERY_TIMEOUT_MS,
  enforceTimeout,
  resolveDatasetChecksum,
  resolveDatasetId,
  verifyPreservedReadOnly,
} from './accessAndSafetyGuards';
import type {
  DashboardCacheKey,
  DashboardCacheOptions,
  DashboardReadOptions,
  DashboardRulesSummary,
  DataDashboardResponse,
  DataDashboardSummary,
  DataWorkspaceDatasetRef,
  HistoryPointerSummary,
  SchemaDriftSummary,
} from './types';

export const DEFAULT_DASHBOARD_CACHE_MAX_ENTRIES = 64;

function serializeCacheKey(k: DashboardCacheKey): string {
  return [
    k.tenantId,
    k.datasetId,
    k.checksumSha256,
    k.ruleSetVersion,
    k.runId,
    k.historyHeadHash,
    k.schemaVersion,
  ].join('::');
}

function deriveEffectiveProcessedRows(
  datasetRef: DataWorkspaceDatasetRef,
  overrideCleanedRows?: readonly RawRow[],
  overrideQuarantined?: SafeExecutionResult['quarantinedRecords'],
  overrideSkipped?: SafeExecutionResult['skippedRecords']
): ProcessedRow[] {
  if (!overrideCleanedRows && Array.isArray(datasetRef.processedRows)) {
    return datasetRef.processedRows as ProcessedRow[];
  }

  const rawRows = datasetRef.rawRows ?? datasetRef.dataset?.rows ?? [];
  const rawMap = new Map<number, RawRow>(rawRows.map((r) => [r.sourceRow, r]));

  const exec = datasetRef.executionResult;
  const cleanedList = overrideCleanedRows ?? exec?.cleanedRows;
  const quarantinedList = overrideQuarantined ?? exec?.quarantinedRecords ?? [];
  const skippedList = overrideSkipped ?? exec?.skippedRecords ?? [];

  if (!cleanedList) {
    return [];
  }

  const out: ProcessedRow[] = [];
  const seenSourceRows = new Set<number>();

  for (const row of cleanedList) {
    seenSourceRows.add(row.sourceRow);
    const raw = rawMap.get(row.sourceRow);
    out.push({
      sourceRow: row.sourceRow,
      status: 'cleaned',
      originalValues: { ...(raw?.values ?? row.values) },
      cleanedValues: { ...row.values },
      issues: [],
      reasonCodes: [],
    });
  }

  for (const q of quarantinedList) {
    if (seenSourceRows.has(q.sourceRow)) continue;
    seenSourceRows.add(q.sourceRow);
    const raw = rawMap.get(q.sourceRow);
    out.push({
      sourceRow: q.sourceRow,
      status: 'quarantined',
      originalValues: { ...(raw?.values ?? {}) },
      cleanedValues: { ...(raw?.values ?? {}) },
      issues: [
        {
          column: '*',
          code: 'SCHEMA_MISMATCH',
          severity: 'invalid',
          rawValue: '',
          message: q.diagnosticRedacted,
          autoFixable: false,
        },
      ],
      reasonCodes: ['SCHEMA_MISMATCH'],
    });
  }

  for (const s of skippedList) {
    if (s.sourceRow === undefined || seenSourceRows.has(s.sourceRow)) continue;
    seenSourceRows.add(s.sourceRow);
    const raw = rawMap.get(s.sourceRow);
    out.push({
      sourceRow: s.sourceRow,
      status: 'excluded',
      originalValues: { ...(raw?.values ?? {}) },
      cleanedValues: { ...(raw?.values ?? {}) },
      issues: [],
      reasonCodes: [],
    });
  }

  return out;
}

function buildSchemaDriftSummary(
  datasetRef: DataWorkspaceDatasetRef,
  compareStatus: SchemaDriftSummary['status'],
  compareLabel: string,
  compareDetail: string
): SchemaDriftSummary {
  const schemaCtx = datasetRef.schemaContext;
  const schemaVersion =
    schemaCtx?.schemaVersion ||
    datasetRef.scope?.schemaVersion ||
    datasetRef.cleaningRules?.version ||
    'v1.0.0';

  let entries: SchemaDriftEntry[] = schemaCtx?.driftEntries
    ? [...schemaCtx.driftEntries]
    : [];
  let addedCount = 0;

  // Derive schema drift counts if latestRun & previousRun schemaSnapshots are supplied without explicit driftEntries
  if (entries.length === 0 && datasetRef.latestRun?.schemaSnapshot && datasetRef.previousRun?.schemaSnapshot) {
    const prevMap = new Map<string, ColumnSchemaRule>(
      datasetRef.previousRun.schemaSnapshot.map((c) => [c.column, c])
    );
    const currMap = new Map<string, ColumnSchemaRule>(
      datasetRef.latestRun.schemaSnapshot.map((c) => [c.column, c])
    );

    for (const [col, curr] of currMap.entries()) {
      const prev = prevMap.get(col);
      if (!prev) {
        addedCount += 1;
      } else {
        if (prev.expectedType !== curr.expectedType) {
          entries.push({
            column: col,
            kind: 'type_changed',
            previousType: prev.expectedType,
            currentType: curr.expectedType,
          });
        }
        if (prev.required !== curr.required) {
          entries.push({
            column: col,
            kind: 'nullability_changed',
          });
        }
      }
    }
    for (const [col, prev] of prevMap.entries()) {
      if (!currMap.has(col)) {
        entries.push({
          column: col,
          kind: 'removed',
          previousType: prev.expectedType,
        });
      }
    }
  }

  let removedCount = 0;
  let typeChangedCount = 0;
  let renamedCount = 0;
  let nullabilityChangedCount = 0;

  for (const e of entries) {
    if (e.kind === 'removed' || e.kind === 'missing') removedCount += 1;
    else if (e.kind === 'type_changed') typeChangedCount += 1;
    else if (e.kind === 'renamed') renamedCount += 1;
    else if (e.kind === 'nullability_changed') nullabilityChangedCount += 1;
  }

  const totalDriftCount = entries.length + addedCount;

  const effectiveStatus: SchemaDriftSummary['status'] =
    schemaCtx?.compareSchemasStatus &&
    schemaCtx.compareSchemasStatus !== 'none' &&
    (compareStatus === 'none' || compareStatus === 'single_run')
      ? schemaCtx.compareSchemasStatus
      : totalDriftCount > 0 && compareStatus !== 'changed'
      ? 'changed'
      : compareStatus;

  return {
    status: effectiveStatus,
    schemaVersion,
    label: compareLabel,
    detail: compareDetail,
    totalDriftCount,
    addedCount,
    removedCount,
    typeChangedCount,
    renamedCount,
    nullabilityChangedCount,
    entries,
  };
}

async function resolveHistorySummary(
  historyService: RuleHistoryService | undefined,
  scope: RuleScope,
  fallbackRun?: SafeExecutionResult | PipelineRunSummary | null
): Promise<{
  summary: HistoryPointerSummary;
  restoredSnapshot: Awaited<ReturnType<RuleHistoryService['getSnapshotForRun']>>;
}> {
  if (!historyService) {
    const runId =
      fallbackRun && 'runId' in fallbackRun ? fallbackRun.runId : null;
    const status =
      fallbackRun && 'status' in fallbackRun ? fallbackRun.status : runId ? 'completed' : null;
    const timestamp =
      fallbackRun && 'timestamp' in fallbackRun ? fallbackRun.timestamp : null;

    return {
      summary: {
        totalEntries: 0,
        headEntryId: null,
        headSequence: 0,
        headHash: '0'.repeat(64),
        integrityValid: true,
        latestRunId: runId,
        lastExecutionStatus: status,
        lastExecutionTimestamp: timestamp,
        lastUndoableRunId: runId,
        isRestoredOrCompensated: false,
        compensatedRunId: null,
      },
      restoredSnapshot: null,
    };
  }

  const [entries, integrity, reconciled] = await Promise.all([
    historyService.listHistory({ scope }),
    historyService.verifyHistoryIntegrity(scope),
    historyService.getReconciledState(scope),
  ]);

  const head: RuleHistoryEntry | undefined =
    entries.length > 0 ? entries[entries.length - 1] : undefined;

  const compensatedRunIds = new Set(
    entries
      .filter((e) => e.status === 'compensated' && e.compensatesRunId)
      .map((e) => e.compensatesRunId!)
  );

  const runEntries = entries.filter((e) => e.entityType === 'rule_run');
  const latestRunEntry =
    runEntries.length > 0 ? runEntries[runEntries.length - 1] : undefined;

  const undoableCandidates = entries.filter(
    (e) =>
      e.entityType === 'rule_run' &&
      e.status === 'applied' &&
      e.runId &&
      !compensatedRunIds.has(e.runId)
  );
  const lastUndoableRunId =
    undoableCandidates.length > 0
      ? undoableCandidates[undoableCandidates.length - 1].runId ?? null
      : null;

  const isRestoredOrCompensated = Boolean(
    head?.status === 'compensated' ||
      head?.status === 'restored' ||
      reconciled?.compensatedRunId
  );

  let restoredSnapshot: Awaited<ReturnType<RuleHistoryService['getSnapshotForRun']>> = null;
  if (isRestoredOrCompensated && latestRunEntry?.runId) {
    restoredSnapshot = await historyService.getSnapshotForRun(
      latestRunEntry.runId,
      'result',
      scope
    );
  }

  return {
    summary: {
      totalEntries: entries.length,
      headEntryId: head?.entryId ?? null,
      headSequence: head?.sequence ?? 0,
      headHash: integrity.headHash,
      integrityValid: integrity.valid,
      latestRunId: latestRunEntry?.runId ?? reconciled?.activeRunId ?? null,
      lastExecutionStatus: latestRunEntry?.status ?? null,
      lastExecutionTimestamp: latestRunEntry?.timestamp ?? null,
      lastUndoableRunId,
      isRestoredOrCompensated,
      compensatedRunId: reconciled?.compensatedRunId ?? head?.compensatesRunId ?? null,
    },
    restoredSnapshot,
  };
}

function summarizeRules(
  rules: readonly RuleConfig[],
  ruleSetVersion: string,
  datasetRef: DataWorkspaceDatasetRef
): DashboardRulesSummary {
  let enabledRules = 0;
  let disabledRules = 0;
  let customRules = 0;
  let templateRules = 0;

  for (const r of rules) {
    if (r.enabled) enabledRules += 1;
    else disabledRules += 1;

    if (r.params?.customRule !== undefined || r.tags?.includes('custom_rule')) {
      customRules += 1;
    }
    if (r.tags?.some((t) => t.startsWith('template:'))) {
      templateRules += 1;
    }
  }

  if (rules.length === 0) {
    return {
      ruleSetVersion,
      totalRules: 0,
      enabledRules: 0,
      disabledRules: 0,
      customRules: 0,
      templateRules: 0,
      validationStatus: 'unchecked',
      validationErrorCount: 0,
      validationWarningCount: 0,
    };
  }

  const val = validateRuleSet(rules, datasetRef.schemaContext);
  const validationStatus: DashboardRulesSummary['validationStatus'] =
    val.errors.length > 0 ? 'invalid' : val.warnings.length > 0 ? 'warnings' : 'valid';

  return {
    ruleSetVersion,
    totalRules: rules.length,
    enabledRules,
    disabledRules,
    customRules,
    templateRules,
    validationStatus,
    validationErrorCount: val.errors.length,
    validationWarningCount: val.warnings.length,
  };
}

export interface DataDashboardService {
  getDataDashboardSummary: (
    datasetRef: DataWorkspaceDatasetRef,
    options: DashboardReadOptions
  ) => Promise<DataDashboardResponse>;
  invalidateDashboardCache: (scope?: Partial<Pick<DashboardCacheKey, 'tenantId' | 'datasetId' | 'checksumSha256'>>) => number;
  getCacheStats: () => { size: number; maxEntries: number; keys: string[] };
}

/**
 * Creates a bounded LRU-cached Data Dashboard aggregation service with
 * cross-tenant cache isolation, deterministic ETag/snapshotVersion computation,
 * conditional read support (`ifNoneMatch`), and automatic invalidation whenever
 * checksum, ruleSetVersion, runId, historyHeadHash, or schemaVersion changes.
 */
export function createDataDashboardService(
  cacheOptions: DashboardCacheOptions = {}
): DataDashboardService {
  const maxEntries = Math.max(
    1,
    Math.floor(cacheOptions.maxEntries ?? DEFAULT_DASHBOARD_CACHE_MAX_ENTRIES)
  );
  const cache = new Map<string, DataDashboardSummary>();

  function touchLru(key: string, value: DataDashboardSummary): void {
    if (cache.has(key)) {
      cache.delete(key);
    }
    cache.set(key, value);
    while (cache.size > maxEntries) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey !== undefined) {
        cache.delete(oldestKey);
      } else {
        break;
      }
    }
  }

  return {
    async getDataDashboardSummary(datasetRef, options) {
      const timeoutMs = Math.max(0, Math.floor(options.timeoutMs ?? DEFAULT_QUERY_TIMEOUT_MS));
      const deadlineMs = Date.now() + timeoutMs;

      // 1. Authorization & read-only original checksum guard (fail closed)
      const auth = await assertDatasetReadAccess(datasetRef, options.authContext, {
        auditLogger: options.auditLogger,
        redactionPolicy: options.redactionPolicy,
        nowIso: options.nowIso,
      });
      enforceTimeout(deadlineMs, options.signal, 'dashboard auth');

      let checksumVerified = false;
      let checksumSha256 = resolveDatasetChecksum(datasetRef);
      if (options.verifyPreservedBytes !== false && datasetRef.preservedFileBytes) {
        const verified = await verifyPreservedReadOnly(datasetRef);
        checksumVerified = verified.verified;
        checksumSha256 = verified.checksumSha256;
      } else if (datasetRef.preservedMetadata?.status === 'verified') {
        checksumVerified = true;
      }

      const datasetId = resolveDatasetId(datasetRef);
      const scope: RuleScope = {
        tenantId: auth.tenantId,
        datasetId,
        schemaVersion:
          datasetRef.schemaContext?.schemaVersion ||
          datasetRef.scope?.schemaVersion ||
          datasetRef.cleaningRules?.version ||
          '*',
      };

      // 2. Resolve history & config state to build composite cache key
      const historyData = await resolveHistorySummary(
        options.historyService,
        scope,
        datasetRef.executionResult ?? datasetRef.latestRun
      );
      enforceTimeout(deadlineMs, options.signal, 'dashboard history');

      let activeRuleConfigs: readonly RuleConfig[] = datasetRef.ruleConfigs ?? [];
      if (activeRuleConfigs.length === 0 && options.configService) {
        activeRuleConfigs = await options.configService.listRules(scope);
      }
      if (historyData.restoredSnapshot && historyData.summary.isRestoredOrCompensated) {
        activeRuleConfigs = historyData.restoredSnapshot.rulesSnapshot;
      }

      const effectiveRuleSetVersion =
        (historyData.summary.isRestoredOrCompensated && historyData.restoredSnapshot?.ruleSetVersion) ||
        datasetRef.ruleSetVersion ||
        datasetRef.executionResult?.ruleSetVersion ||
        datasetRef.cleaningRules?.version ||
        'v1.0.0';

      const effectiveRunId =
        historyData.summary.latestRunId ||
        datasetRef.executionResult?.runId ||
        datasetRef.latestRun?.runId ||
        'no-run';

      const schemaVersion =
        datasetRef.schemaContext?.schemaVersion ||
        datasetRef.scope?.schemaVersion ||
        datasetRef.cleaningRules?.version ||
        'v1.0.0';

      const cacheKeyObj: DashboardCacheKey = {
        tenantId: auth.tenantId,
        datasetId,
        checksumSha256,
        ruleSetVersion: effectiveRuleSetVersion,
        runId: effectiveRunId,
        historyHeadHash: historyData.summary.headHash,
        schemaVersion,
      };
      const serializedKey = serializeCacheKey(cacheKeyObj);

      // 3. Check bounded LRU cache unless forceRefresh
      if (!options.forceRefresh) {
        const cached = cache.get(serializedKey);
        if (cached) {
          touchLru(serializedKey, cached);
          if (options.ifNoneMatch && options.ifNoneMatch === cached.etag) {
            return {
              notModified: true,
              etag: cached.etag,
              snapshotVersion: cached.snapshotVersion,
              cacheKey: cacheKeyObj,
              tenantId: auth.tenantId,
              datasetId,
              checkedAt: (options.nowIso ?? (() => new Date().toISOString()))(),
            };
          }
          return {
            ...cached,
            cacheHit: true,
          };
        }
      }

      enforceTimeout(deadlineMs, options.signal, 'dashboard aggregation');

      // 4. Reconcile cleaning progress metrics via visualizationSelector contract
      const rawRows = datasetRef.rawRows ?? datasetRef.dataset?.rows ?? [];
      const headers = datasetRef.headers ?? datasetRef.dataset?.headers;
      const shouldUseRestoredSnapshot = Boolean(
        historyData.summary.isRestoredOrCompensated &&
          historyData.restoredSnapshot &&
          (!datasetRef.executionResult ||
            datasetRef.executionResult.runId === historyData.summary.compensatedRunId)
      );

      const processedRows = shouldUseRestoredSnapshot && historyData.restoredSnapshot
        ? deriveEffectiveProcessedRows(
            datasetRef,
            [...historyData.restoredSnapshot.cleanedRows],
            [...historyData.restoredSnapshot.quarantinedRecords],
            [...historyData.restoredSnapshot.skippedRecords]
          )
        : deriveEffectiveProcessedRows(datasetRef);

      const cleaningProgress = buildPipelineVisualizationPayload({
        rawRows: [...rawRows],
        processedRows,
        activeRules: datasetRef.cleaningRules ?? {
          version: effectiveRuleSetVersion,
          label: `Rules ${effectiveRuleSetVersion}`,
          trimWhitespace: true,
          normalizeNullTokens: true,
          normalizeTextCasing: true,
          parseUnambiguousDates: true,
          dateDisambiguation: 'strict_quarantine',
          deduplicateExactRows: true,
          quarantineDuplicateKeys: false,
          primaryKeyColumn: '',
          autoFixOcrDigits: false,
          quarantineOutOfRange: true,
          quarantineMissingRequired: true,
          quarantineMissingOptional: false,
          detectOutliersIqr: true,
        },
        beforeProfile: datasetRef.beforeProfile,
        afterProfile: datasetRef.afterProfile,
        checksumSha256: checksumSha256 === 'unknown-checksum' ? null : checksumSha256,
        latestRun: datasetRef.latestRun,
        previousRun: datasetRef.previousRun,
        headers: headers ? [...headers] : undefined,
      });

      const schemaDrift = buildSchemaDriftSummary(
        datasetRef,
        cleaningProgress.schemaComparison.status,
        cleaningProgress.schemaComparison.label,
        cleaningProgress.schemaComparison.detail
      );

      const rulesSummary = summarizeRules(activeRuleConfigs, effectiveRuleSetVersion, datasetRef);

      const preservedFile = {
        checksumSha256,
        storageKey: datasetRef.preservedMetadata?.storageKey ?? null,
        sanitizedName:
          datasetRef.preservedMetadata?.sanitizedName ??
          datasetRef.dataset?.fileName ??
          null,
        sizeBytes:
          datasetRef.preservedMetadata?.sizeBytes ??
          datasetRef.dataset?.fileSizeBytes ??
          0,
        preservedAt:
          datasetRef.preservedMetadata?.preservedAt ??
          datasetRef.dataset?.uploadedAt ??
          null,
        status: datasetRef.preservedMetadata?.status ?? ('in_memory' as const),
        checksumVerified,
      };

      const etagInput = JSON.stringify({
        cacheKey: cacheKeyObj,
        totalRows: cleaningProgress.totalRows,
        cleaned: cleaningProgress.kpis.cleaned.count,
        quarantined: cleaningProgress.kpis.quarantined.count,
        skipped: cleaningProgress.kpis.skipped.count,
        drift: schemaDrift.totalDriftCount,
        rulesCount: rulesSummary.totalRules,
        validationStatus: rulesSummary.validationStatus,
        historySeq: historyData.summary.headSequence,
      });
      const etagHash = await computeSha256FromText(etagInput);
      const etag = `W/"${etagHash.slice(0, 24)}"`;
      const snapshotVersion = `snap-${etagHash.slice(0, 12)}`;
      const generatedAt = (options.nowIso ?? (() => new Date().toISOString()))();

      const summary: DataDashboardSummary = {
        notModified: false,
        etag,
        snapshotVersion,
        cacheHit: false,
        cacheKey: cacheKeyObj,
        tenantId: auth.tenantId,
        datasetId,
        generatedAt,
        preservedFile,
        schemaDrift,
        rules: rulesSummary,
        history: historyData.summary,
        cleaningProgress,
      };

      touchLru(serializedKey, summary);

      if (options.ifNoneMatch && options.ifNoneMatch === etag) {
        return {
          notModified: true,
          etag,
          snapshotVersion,
          cacheKey: cacheKeyObj,
          tenantId: auth.tenantId,
          datasetId,
          checkedAt: generatedAt,
        };
      }

      return summary;
    },

    invalidateDashboardCache(scope) {
      if (!scope) {
        const count = cache.size;
        cache.clear();
        return count;
      }
      let removed = 0;
      for (const [k, entry] of cache.entries()) {
        if (scope.tenantId && entry.cacheKey.tenantId !== scope.tenantId) continue;
        if (scope.datasetId && entry.cacheKey.datasetId !== scope.datasetId) continue;
        if (scope.checksumSha256 && entry.cacheKey.checksumSha256 !== scope.checksumSha256) continue;
        cache.delete(k);
        removed += 1;
      }
      return removed;
    },

    getCacheStats() {
      return {
        size: cache.size,
        maxEntries,
        keys: Array.from(cache.keys()),
      };
    },
  };
}

const defaultDashboardService = createDataDashboardService();

/**
 * Convenience singleton-backed entrypoint for reading the aggregated Data Dashboard
 * summary with automatic ETag caching and tenant isolation.
 */
export function getDataDashboardSummary(
  datasetRef: DataWorkspaceDatasetRef,
  options: DashboardReadOptions
): Promise<DataDashboardResponse> {
  return defaultDashboardService.getDataDashboardSummary(datasetRef, options);
}

/**
 * Invalidates cached dashboard entries globally or scoped to tenant/dataset/checksum.
 */
export function invalidateDashboardCache(
  scope?: Partial<Pick<DashboardCacheKey, 'tenantId' | 'datasetId' | 'checksumSha256'>>
): number {
  return defaultDashboardService.invalidateDashboardCache(scope);
}
