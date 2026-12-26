import { type EventLogger, eventLog as defaultEventLog } from './eventLog';
import {
  PIPELINE_RUNS_STORE,
  PRESERVED_META_STORE,
  type PreservedFileRecord,
  REPOSITORY_DB_NAME,
  REPOSITORY_DB_VERSION,
} from './fileRepository';
import { computeSha256FromBuffer } from './hash';
import {
  FILES_STORE,
  MAX_PRESERVED_ORIGINALS,
  METADATA_STORE,
  PRESERVED_DB_NAME,
  PRESERVED_DB_VERSION,
  type PreservedOriginalMetadata,
} from './preserveUploadedFile';

export type ReconciliationIssueCode =
  | 'missing_file'
  | 'orphaned_metadata'
  | 'size_mismatch'
  | 'checksum_mismatch';

export type OrphanDetail =
  | 'orphan_blob'
  | 'orphan_original_meta'
  | 'orphan_repo_meta';

export interface ReconciliationIssue {
  storageKey: string;
  code: ReconciliationIssueCode;
  orphanDetail?: OrphanDetail;
  expectedSize?: number;
  actualSize?: number;
  expectedChecksumPrefix?: string;
  actualChecksumPrefix?: string;
  markedInRepository: boolean;
}

export interface ReconciliationReport {
  ok: boolean;
  skipped: boolean;
  reason?: string;
  scannedCount: number;
  healthyCount: number;
  issues: ReconciliationIssue[];
  durationMs: number;
}

export interface ReconcileOptions {
  indexedDB?: IDBFactory | null;
  originalsDbName?: string;
  repositoryDbName?: string;
  logger?: EventLogger;
  nowIso?: () => string;
}

export interface RetentionOptions extends ReconcileOptions {
  maxFiles?: number;
  activeStorageKey?: string | null;
}

export interface RetentionResult {
  removedKeys: string[];
  keptKeys: string[];
  protectedActiveKey: string | null;
}

interface StoredFileRow {
  storageKey: string;
  blob: Blob;
}

interface MarkedRepoRecord extends PreservedFileRecord {
  issueCodes?: ReconciliationIssueCode[];
  lastReconciledAt?: string;
}

function resolveIdb(override?: IDBFactory | null): IDBFactory | null {
  if (override === null) return null;
  return override ?? (typeof globalThis !== 'undefined' ? globalThis.indexedDB ?? null : null);
}

function requestToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed.'));
  });
}

function waitForTx(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed.'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted.'));
  });
}

function openOriginalsDb(idb: IDBFactory, dbName: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let req: IDBOpenDBRequest;
    try {
      req = idb.open(dbName, PRESERVED_DB_VERSION);
    } catch (err) {
      reject(err);
      return;
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(FILES_STORE)) {
        db.createObjectStore(FILES_STORE, { keyPath: 'storageKey' });
      }
      if (!db.objectStoreNames.contains(METADATA_STORE)) {
        db.createObjectStore(METADATA_STORE, { keyPath: 'storageKey' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Could not open originals DB.'));
    req.onblocked = () => reject(new Error('Originals DB blocked.'));
  });
}

function openRepositoryDb(idb: IDBFactory, dbName: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let req: IDBOpenDBRequest;
    try {
      req = idb.open(dbName, REPOSITORY_DB_VERSION);
    } catch (err) {
      reject(err);
      return;
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(PRESERVED_META_STORE)) {
        const metaStore = db.createObjectStore(PRESERVED_META_STORE, { keyPath: 'storageKey' });
        metaStore.createIndex('by_checksum', 'checksumSha256', { unique: false });
      }
      if (!db.objectStoreNames.contains(PIPELINE_RUNS_STORE)) {
        const runStore = db.createObjectStore(PIPELINE_RUNS_STORE, { keyPath: 'idempotencyKey' });
        runStore.createIndex('by_checksum', 'checksumSha256', { unique: false });
        runStore.createIndex('by_run_id', 'runId', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Could not open repository DB.'));
    req.onblocked = () => reject(new Error('Repository DB blocked.'));
  });
}

/**
 * Reconciles originals and repository metadata stores WITHOUT deleting any data.
 * Detects missing files, orphaned metadata/blobs, size mismatches, and checksum mismatches,
 * and marks affected repository metadata records as 'failed' with issueCodes.
 */
export async function reconcileStorage(options: ReconcileOptions = {}): Promise<ReconciliationReport> {
  const startedAt = Date.now();
  const logger = options.logger ?? defaultEventLog;
  const now = (options.nowIso ?? (() => new Date().toISOString()))();
  const idb = resolveIdb(options.indexedDB);

  if (!idb) {
    return {
      ok: false,
      skipped: true,
      reason: 'IndexedDB is unavailable.',
      scannedCount: 0,
      healthyCount: 0,
      issues: [],
      durationMs: Date.now() - startedAt,
    };
  }

  let origDb: IDBDatabase | null = null;
  let repoDb: IDBDatabase | null = null;

  try {
    origDb = await openOriginalsDb(idb, options.originalsDbName ?? PRESERVED_DB_NAME);
    repoDb = await openRepositoryDb(idb, options.repositoryDbName ?? REPOSITORY_DB_NAME);

    // Read all entries in readonly transactions (zero deletions anywhere)
    const origTx = origDb.transaction([FILES_STORE, METADATA_STORE], 'readonly');
    const [fileRows, origMetaRows] = await Promise.all([
      requestToPromise(origTx.objectStore(FILES_STORE).getAll() as IDBRequest<StoredFileRow[]>),
      requestToPromise(
        origTx.objectStore(METADATA_STORE).getAll() as IDBRequest<PreservedOriginalMetadata[]>
      ),
    ]);
    await waitForTx(origTx);

    const repoReadTx = repoDb.transaction([PRESERVED_META_STORE], 'readonly');
    const repoMetaRows = (await requestToPromise(
      repoReadTx.objectStore(PRESERVED_META_STORE).getAll() as IDBRequest<MarkedRepoRecord[]>
    )) ?? [];
    await waitForTx(repoReadTx);

    const filesByKey = new Map((fileRows ?? []).map((r) => [r.storageKey, r]));
    const origMetaByKey = new Map((origMetaRows ?? []).map((r) => [r.storageKey, r]));
    const repoMetaByKey = new Map(repoMetaRows.map((r) => [r.storageKey, r]));

    const allKeys = new Set<string>([
      ...filesByKey.keys(),
      ...origMetaByKey.keys(),
      ...repoMetaByKey.keys(),
    ]);

    const issues: ReconciliationIssue[] = [];
    const repoIssuesByKey = new Map<string, ReconciliationIssueCode[]>();
    let healthyCount = 0;

    const addIssue = (issue: ReconciliationIssue) => {
      issues.push(issue);
      const list = repoIssuesByKey.get(issue.storageKey) ?? [];
      if (!list.includes(issue.code)) {
        list.push(issue.code);
      }
      repoIssuesByKey.set(issue.storageKey, list);
    };

    for (const key of allKeys) {
      const fileRow = filesByKey.get(key);
      const origMeta = origMetaByKey.get(key);
      const repoMeta = repoMetaByKey.get(key);

      // Ignore explicitly deleted historical repo tombstones when file & original meta are gone
      if (!fileRow && !origMeta && repoMeta?.status === 'deleted') {
        healthyCount++;
        continue;
      }

      const keyIssueStart = issues.length;

      // 1. Missing file: metadata exists without a matching stored Blob
      if (!fileRow && (origMeta || repoMeta)) {
        addIssue({
          storageKey: key,
          code: 'missing_file',
          markedInRepository: Boolean(repoMeta),
        });
      }

      // 2. Orphaned metadata / blob mismatches across the two stores
      if (fileRow && !origMeta && !repoMeta) {
        addIssue({
          storageKey: key,
          code: 'orphaned_metadata',
          orphanDetail: 'orphan_blob',
          markedInRepository: false,
        });
      } else if (origMeta && !repoMeta) {
        addIssue({
          storageKey: key,
          code: 'orphaned_metadata',
          orphanDetail: 'orphan_original_meta',
          markedInRepository: false,
        });
      } else if (repoMeta && repoMeta.status !== 'deleted' && !origMeta) {
        addIssue({
          storageKey: key,
          code: 'orphaned_metadata',
          orphanDetail: 'orphan_repo_meta',
          markedInRepository: true,
        });
      }

      // 3 & 4. Size & SHA-256 checksum verification whenever a Blob + reference metadata exist
      const refMeta = origMeta ?? repoMeta;
      if (fileRow?.blob && refMeta) {
        const buffer = await fileRow.blob.arrayBuffer();
        const actualSize = buffer.byteLength;
        if (actualSize !== refMeta.sizeBytes) {
          addIssue({
            storageKey: key,
            code: 'size_mismatch',
            expectedSize: refMeta.sizeBytes,
            actualSize,
            markedInRepository: Boolean(repoMeta),
          });
        }

        const actualChecksum = await computeSha256FromBuffer(buffer);
        if (actualChecksum !== refMeta.checksumSha256) {
          const expectedPrefix = refMeta.checksumSha256.slice(0, 12);
          const actualPrefix = actualChecksum.slice(0, 12);
          addIssue({
            storageKey: key,
            code: 'checksum_mismatch',
            expectedChecksumPrefix: expectedPrefix,
            actualChecksumPrefix: actualPrefix,
            markedInRepository: Boolean(repoMeta),
          });
          logger.record('checksum_failure', {
            stage: 'reconciliation',
            sizeBytes: actualSize,
            expectedPrefix,
            actualPrefix,
          });
        }
      }

      if (issues.length === keyIssueStart) {
        healthyCount++;
      }
    }

    // Non-destructively mark repository records that have issues
    if (repoIssuesByKey.size > 0) {
      const markTx = repoDb.transaction([PRESERVED_META_STORE], 'readwrite');
      const store = markTx.objectStore(PRESERVED_META_STORE);
      for (const [key, codes] of repoIssuesByKey.entries()) {
        const existing = repoMetaByKey.get(key);
        if (!existing) continue;
        store.put({
          ...existing,
          status: 'failed',
          issueCodes: codes,
          lastReconciledAt: now,
        } satisfies MarkedRepoRecord);
      }
      await waitForTx(markTx);
    }

    const durationMs = Date.now() - startedAt;
    logger.record('reconciliation_complete', {
      scannedCount: allKeys.size,
      issueCount: issues.length,
      missingFileCount: issues.filter((i) => i.code === 'missing_file').length,
      orphanedMetaCount: issues.filter((i) => i.code === 'orphaned_metadata').length,
      sizeMismatchCount: issues.filter((i) => i.code === 'size_mismatch').length,
      checksumMismatchCount: issues.filter((i) => i.code === 'checksum_mismatch').length,
      durationMs,
    });

    return {
      ok: issues.length === 0,
      skipped: false,
      scannedCount: allKeys.size,
      healthyCount,
      issues,
      durationMs,
    };
  } catch (err) {
    return {
      ok: false,
      skipped: true,
      reason: err instanceof Error ? err.message : 'Reconciliation failed.',
      scannedCount: 0,
      healthyCount: 0,
      issues: [],
      durationMs: Date.now() - startedAt,
    };
  } finally {
    origDb?.close();
    repoDb?.close();
  }
}

/**
 * Safe startup wrapper: never throws and never deletes stored data.
 */
export async function runStartupReconciliation(
  options: ReconcileOptions = {}
): Promise<ReconciliationReport> {
  try {
    return await reconcileStorage(options);
  } catch {
    return {
      ok: false,
      skipped: true,
      reason: 'Startup reconciliation skipped safely.',
      scannedCount: 0,
      healthyCount: 0,
      issues: [],
      durationMs: 0,
    };
  }
}

/**
 * Enforces the 5-file retention limit while NEVER removing the file currently in use.
 * Marks pruned repository metadata records as 'deleted' so historical audit links stay intact.
 */
export async function applyPreservedRetention(
  options: RetentionOptions = {}
): Promise<RetentionResult> {
  const maxFiles = Math.max(1, options.maxFiles ?? MAX_PRESERVED_ORIGINALS);
  const activeKey = options.activeStorageKey ?? null;
  const logger = options.logger ?? defaultEventLog;
  const idb = resolveIdb(options.indexedDB);

  if (!idb) {
    return { removedKeys: [], keptKeys: [], protectedActiveKey: activeKey };
  }

  const origDb = await openOriginalsDb(idb, options.originalsDbName ?? PRESERVED_DB_NAME);
  const repoDb = await openRepositoryDb(idb, options.repositoryDbName ?? REPOSITORY_DB_NAME);

  try {
    const readTx = origDb.transaction([METADATA_STORE], 'readonly');
    const allMeta = (await requestToPromise(
      readTx.objectStore(METADATA_STORE).getAll() as IDBRequest<PreservedOriginalMetadata[]>
    )) ?? [];
    await waitForTx(readTx);

    const sortedOldestFirst = allMeta
      .slice()
      .sort((a, b) => a.preservedAt.localeCompare(b.preservedAt));

    if (sortedOldestFirst.length <= maxFiles) {
      return {
        removedKeys: [],
        keptKeys: sortedOldestFirst.map((m) => m.storageKey),
        protectedActiveKey: activeKey,
      };
    }

    let excess = sortedOldestFirst.length - maxFiles;
    const removedKeys: string[] = [];
    const keptKeys: string[] = [];

    for (const entry of sortedOldestFirst) {
      if (excess > 0 && entry.storageKey !== activeKey) {
        removedKeys.push(entry.storageKey);
        excess--;
      } else {
        keptKeys.push(entry.storageKey);
      }
    }

    if (removedKeys.length > 0) {
      const delTx = origDb.transaction([FILES_STORE, METADATA_STORE], 'readwrite');
      const fileStore = delTx.objectStore(FILES_STORE);
      const metaStore = delTx.objectStore(METADATA_STORE);
      for (const key of removedKeys) {
        fileStore.delete(key);
        metaStore.delete(key);
      }
      await waitForTx(delTx);

      // Update repository records to 'deleted' without losing historical run linkage
      const repoTx = repoDb.transaction([PRESERVED_META_STORE], 'readwrite');
      const repoStore = repoTx.objectStore(PRESERVED_META_STORE);
      for (const key of removedKeys) {
        const existing = await requestToPromise(
          repoStore.get(key) as IDBRequest<MarkedRepoRecord | undefined>
        );
        if (existing) {
          repoStore.put({ ...existing, status: 'deleted' });
        }
      }
      await waitForTx(repoTx);
    }

    logger.record('retention_pruned', {
      removedCount: removedKeys.length,
      keptCount: keptKeys.length,
      maxFiles,
      protectedActive: Boolean(activeKey && keptKeys.includes(activeKey)),
    });

    return {
      removedKeys,
      keptKeys,
      protectedActiveKey: activeKey,
    };
  } finally {
    origDb.close();
    repoDb.close();
  }
}
