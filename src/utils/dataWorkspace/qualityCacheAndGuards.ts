import { computeSha256FromText } from '../hash';
import type {
  QualitySamplingMetadata,
  QualitySnapshotCacheKey,
  QualityNotModifiedResponse,
} from './qualityAnalysisTypes';
import {
  assertDatasetReadAccess,
  DEFAULT_QUERY_TIMEOUT_MS,
  enforceTimeout,
  resolveDatasetChecksum,
  resolveDatasetId,
  verifyPreservedReadOnly,
} from './accessAndSafetyGuards';
import type { DataWorkspaceDatasetRef, ReadAuthContext } from './types';
import type { RuleAuditLogger } from '../rulesEngine/phase2Types';
import type { RedactionPolicy } from '../rulesEngine/types';
import type { RuleHistoryService } from '../rulesEngine';

export const DEFAULT_QUALITY_CACHE_MAX_ENTRIES = 64;
export const DEFAULT_CHUNK_SIZE = 1_000;
export const DEFAULT_MAX_SAMPLE_ROWS = 25_000;
export const DEFAULT_MAX_COLUMNS = 200;

export function serializeQualityCacheKey(k: QualitySnapshotCacheKey): string {
  return [
    k.tenantId,
    k.datasetId,
    k.checksumSha256,
    k.ruleSetVersion,
    k.runId,
    k.schemaVersion,
    k.historyHeadHash,
    k.scopeView,
    k.operation,
    k.optionsDigest,
  ].join('::');
}

const EXCLUDED_OPTION_KEYS = new Set([
  'authContext',
  'ifNoneMatch',
  'forceRefresh',
  'timeoutMs',
  'signal',
  'verifyPreservedBytes',
  'historyService',
  'configService',
  'auditLogger',
  'logger',
  'redactionPolicy',
  'indexedDB',
  'historyDbName',
  'nowIso',
]);

export async function computeOptionsDigest(options: Record<string, unknown>): Promise<string> {
  const filtered: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(options)) {
    if (!EXCLUDED_OPTION_KEYS.has(k)) {
      filtered[k] = v;
    }
  }
  const canonical = JSON.stringify(filtered, Object.keys(filtered).sort());
  const hash = await computeSha256FromText(canonical);
  return hash.slice(0, 16);
}

export interface QualityCacheService<T> {
  get: (key: QualitySnapshotCacheKey, ifNoneMatch?: string) => Promise<{ cached: T | null; notModified: boolean; etag: string; snapshotVersion: string } | null>;
  set: (key: QualitySnapshotCacheKey, value: T) => Promise<{ etag: string; snapshotVersion: string }>;
  invalidate: (scope?: Partial<Pick<QualitySnapshotCacheKey, 'tenantId' | 'datasetId' | 'checksumSha256'>>) => number;
  stats: () => { size: number; maxEntries: number };
}

export function createQualityCacheService<T>(maxEntries = 64): QualityCacheService<T> {
  const limit = Math.max(1, Math.floor(maxEntries));
  const cache = new Map<string, { value: T; etag: string; snapshotVersion: string; cacheKey: QualitySnapshotCacheKey }>();

  function touch(key: string, item: NonNullable<ReturnType<typeof cache.get>>) {
    cache.delete(key);
    cache.set(key, item);
    while (cache.size > limit) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
      else break;
    }
  }

  return {
    async get(cacheKey, ifNoneMatch) {
      const sKey = serializeQualityCacheKey(cacheKey);
      const existing = cache.get(sKey);
      if (!existing) return null;
      touch(sKey, existing);
      const reportEtag = existing.value && typeof existing.value === 'object' && 'etag' in existing.value ? (existing.value as any).etag : undefined;
      const notModified = Boolean(ifNoneMatch && (ifNoneMatch === existing.etag || (reportEtag && ifNoneMatch === reportEtag)));
      return {
        cached: notModified ? null : existing.value,
        notModified,
        etag: reportEtag || existing.etag,
        snapshotVersion: existing.snapshotVersion,
      };
    },
    async set(cacheKey, value) {
      const sKey = serializeQualityCacheKey(cacheKey);
      const payloadString = JSON.stringify({ cacheKey, value });
      const hash = await computeSha256FromText(payloadString);
      const etag = `W/"q-${hash.slice(0, 24)}"`;
      const snapshotVersion = `qsnap-${hash.slice(0, 12)}`;
      const entry = { value, etag, snapshotVersion, cacheKey };
      touch(sKey, entry);
      return { etag, snapshotVersion };
    },
    invalidate(scope) {
      if (!scope) {
        const count = cache.size;
        cache.clear();
        return count;
      }
      let removed = 0;
      for (const [sKey, entry] of cache.entries()) {
        const k = entry.cacheKey;
        if (scope.tenantId && k.tenantId !== scope.tenantId) continue;
        if (scope.datasetId && k.datasetId !== scope.datasetId) continue;
        if (scope.checksumSha256 && k.checksumSha256 !== scope.checksumSha256) continue;
        cache.delete(sKey);
        removed += 1;
      }
      return removed;
    },
    stats() {
      return { size: cache.size, maxEntries: limit };
    },
  };
}

/**
 * Bounded chunked iteration helper for large datasets, ensuring timeout enforcement
 * and AbortSignal responsiveness between chunks.
 */
export async function processInChunks<T, R>(
  items: readonly T[],
  chunkSize: number,
  processor: (chunk: readonly T[], chunkIndex: number) => Promise<R> | R,
  deadlineMs: number,
  signal?: AbortSignal,
  label = 'quality chunked processing'
): Promise<{ results: R[]; chunksProcessed: number }> {
  const size = Math.max(1, Math.floor(chunkSize));
  const results: R[] = [];
  let chunksProcessed = 0;

  for (let i = 0; i < items.length; i += size) {
    enforceTimeout(deadlineMs, signal, `${label} (chunk ${chunksProcessed + 1})`);
    const chunk = items.slice(i, i + size);
    const res = await processor(chunk, chunksProcessed);
    results.push(res);
    chunksProcessed += 1;
  }

  return { results, chunksProcessed };
}

export async function resolveQualityContextAndAccess(
  datasetRef: DataWorkspaceDatasetRef,
  authContext: DataWorkspaceDatasetRef['scope'] | { authContext: any } | any,
  options: {
    auditLogger?: RuleAuditLogger;
    redactionPolicy?: RedactionPolicy;
    verifyPreservedBytes?: boolean;
    timeoutMs?: number;
    signal?: AbortSignal;
    historyService?: RuleHistoryService;
    nowIso?: () => string;
  } = {}
): Promise<{
  tenantId: string;
  datasetId: string;
  checksumSha256: string;
  preservedFileVerified: boolean;
  ruleSetVersion: string;
  runId: string;
  schemaVersion: string;
  historyHeadHash: string;
  deadlineMs: number;
}> {
  const timeoutMs = Math.max(0, Math.floor(options.timeoutMs ?? DEFAULT_QUERY_TIMEOUT_MS));
  const deadlineMs = Date.now() + timeoutMs;

  const authCtx = authContext?.authContext ?? authContext;
  const auth = await assertDatasetReadAccess(datasetRef, authCtx, {
    auditLogger: options.auditLogger,
    redactionPolicy: options.redactionPolicy,
    nowIso: options.nowIso,
  });
  enforceTimeout(deadlineMs, options.signal, 'quality auth check');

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
  const scope: any = {
    tenantId: auth.tenantId,
    datasetId,
    schemaVersion:
      datasetRef.schemaContext?.schemaVersion ||
      datasetRef.scope?.schemaVersion ||
      datasetRef.cleaningRules?.version ||
      'v1.0.0',
  };

  let headHash = '0'.repeat(64);
  let runId = datasetRef.executionResult?.runId || datasetRef.latestRun?.runId || 'no-run';
  let ruleSetVersion =
    datasetRef.ruleSetVersion ||
    datasetRef.executionResult?.ruleSetVersion ||
    datasetRef.cleaningRules?.version ||
    'v1.0.0';

  if (options.historyService) {
    try {
      const integrity = await options.historyService.verifyHistoryIntegrity(scope);
      headHash = integrity.headHash || headHash;
      const entries = await options.historyService.listHistory({ scope });
      if (entries.length > 0) {
        const lastRun = entries.filter((e) => e.entityType === 'rule_run').pop();
        if (lastRun?.runId) runId = lastRun.runId;
        if (lastRun?.ruleSetVersion) ruleSetVersion = lastRun.ruleSetVersion;
      }
    } catch {
      // ignore history lookup failures gracefully
    }
  }

  const schemaVersion =
    datasetRef.schemaContext?.schemaVersion ||
    datasetRef.scope?.schemaVersion ||
    datasetRef.cleaningRules?.version ||
    'v1.0.0';

  return {
    tenantId: auth.tenantId,
    datasetId,
    checksumSha256,
    preservedFileVerified: checksumVerified,
    ruleSetVersion,
    runId,
    schemaVersion,
    historyHeadHash: headHash,
    deadlineMs,
  };
}
