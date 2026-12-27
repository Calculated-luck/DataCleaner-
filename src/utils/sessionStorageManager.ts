/**
 * Local Session & IndexedDB Storage Manager for CleanData.
 * Reuses existing preserveUploadedFile, fileRepository, and reconcileStorage helpers.
 */

import {
  type LinkedPipelineRunRecord,
  listPipelineRunRecords,
  listPreservedFileMetadata,
  PRESERVED_META_STORE,
  type PreservedFileRecord,
  REPOSITORY_DB_NAME,
  REPOSITORY_DB_VERSION,
} from './fileRepository';
import {
  deletePreservedOriginal,
  getPreservedOriginalBlob,
  listPreservedOriginals,
  PRESERVED_DB_NAME,
  type PreservedOriginalMetadata,
} from './preserveUploadedFile';
import { reconcileStorage, type ReconciliationReport } from './reconcileStorage';

export interface LocalSessionSummary {
  storageKey: string;
  fileName: string;
  originalName: string;
  extension: string;
  mimeType: string;
  sizeBytes: number;
  checksumSha256: string;
  preservedAt: string;
  lastRunAt: string | null;
  ruleVersion: string | null;
  cleanedCount: number | null;
  quarantinedCount: number | null;
  qualityScore: number | null;
  status: 'preserved' | 'verified' | 'failed' | 'deleted';
  blobAvailable: boolean;
}

export interface StorageUsageSummary {
  supported: boolean;
  usageBytes: number | null;
  quotaBytes: number | null;
  percentUsed: number | null;
}

export interface ClearTempArtifactsResult {
  clearedLocalStorageKeys: string[];
  clearedSessionStorageKeys: number;
  preservedFilesUntouched: boolean;
}

export interface SessionStorageOptions {
  indexedDB?: IDBFactory | null;
  originalsDbName?: string;
  repositoryDbName?: string;
  localStorage?: Storage | null;
  sessionStorage?: Storage | null;
  storageManager?: { estimate?: () => Promise<{ usage?: number; quota?: number }> } | null;
}

const TEMP_LOCAL_STORAGE_EXACT_KEYS = ['cleandata-saved-runs-v1'] as const;
const TEMP_LOCAL_STORAGE_PREFIXES = [
  'cleandata-cache-',
  'cleandata_cache_',
  'cleandata-temp-',
  'cleandata_temp_',
  'cleandata_tmp_',
  'cleandata-report-cache-',
] as const;

function resolveLocalStorage(override?: Storage | null): Storage | null {
  if (override !== undefined) return override;
  return typeof localStorage !== 'undefined' ? localStorage : null;
}

function resolveSessionStorage(override?: Storage | null): Storage | null {
  if (override !== undefined) return override;
  return typeof sessionStorage !== 'undefined' ? sessionStorage : null;
}

function computeDerivedQualityScore(
  cleanedCount: number,
  quarantinedCount: number,
  excludedCount = 0
): number | null {
  const total = cleanedCount + quarantinedCount + excludedCount;
  if (total <= 0) return null;
  return Math.round((cleanedCount / total) * 100);
}

async function deleteRepoMetaRecord(
  storageKey: string,
  options: SessionStorageOptions
): Promise<void> {
  const idb =
    options.indexedDB !== undefined
      ? options.indexedDB
      : typeof indexedDB !== 'undefined'
        ? indexedDB
        : null;
  if (!idb) return;

  const dbName = options.repositoryDbName ?? REPOSITORY_DB_NAME;
  await new Promise<void>((resolve) => {
    let req: IDBOpenDBRequest;
    try {
      req = idb.open(dbName, REPOSITORY_DB_VERSION);
    } catch {
      resolve();
      return;
    }

    req.onerror = () => resolve();
    req.onupgradeneeded = () => {
      // Do not create unwanted stores just to delete a record
      req.transaction?.abort();
    };
    req.onsuccess = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(PRESERVED_META_STORE)) {
        db.close();
        resolve();
        return;
      }
      try {
        const tx = db.transaction([PRESERVED_META_STORE], 'readwrite');
        tx.objectStore(PRESERVED_META_STORE).delete(storageKey);
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => {
          db.close();
          resolve();
        };
        tx.onabort = () => {
          db.close();
          resolve();
        };
      } catch {
        db.close();
        resolve();
      }
    };
  });
}

/**
 * Lists recent preserved files/sessions merged with any linked repository run metadata.
 */
export async function listLocalSessions(
  options: SessionStorageOptions = {}
): Promise<LocalSessionSummary[]> {
  const origOpts = {
    dbName: options.originalsDbName ?? PRESERVED_DB_NAME,
    indexedDB: options.indexedDB,
  };
  const repoOpts = {
    dbName: options.repositoryDbName ?? REPOSITORY_DB_NAME,
    indexedDB: options.indexedDB,
  };

  let originals: PreservedOriginalMetadata[] = [];
  let repoRecords: PreservedFileRecord[] = [];
  let runRecords: LinkedPipelineRunRecord[] = [];

  try {
    originals = await listPreservedOriginals(origOpts);
  } catch {
    originals = [];
  }

  try {
    repoRecords = await listPreservedFileMetadata(repoOpts);
  } catch {
    repoRecords = [];
  }

  try {
    runRecords = await listPipelineRunRecords(repoOpts);
  } catch {
    runRecords = [];
  }

  // Group latest completed run by checksum
  const latestRunByChecksum = new Map<string, LinkedPipelineRunRecord>();
  for (const run of runRecords) {
    if (!run.checksumSha256) continue;
    const prev = latestRunByChecksum.get(run.checksumSha256);
    if (!prev || run.updatedAt > prev.updatedAt) {
      latestRunByChecksum.set(run.checksumSha256, run);
    }
  }

  const repoByKey = new Map<string, PreservedFileRecord>();
  for (const rec of repoRecords) {
    repoByKey.set(rec.storageKey, rec);
  }

  const sessionsByKey = new Map<string, LocalSessionSummary>();

  for (const orig of originals) {
    const repo = repoByKey.get(orig.storageKey);
    const run = latestRunByChecksum.get(orig.checksumSha256);
    const cleanedCount = run?.summary?.cleanedCount ?? null;
    const quarantinedCount = run?.summary?.quarantinedCount ?? null;
    const excludedCount = run?.summary?.excludedCount ?? 0;
    const qualityScore =
      cleanedCount !== null && quarantinedCount !== null
        ? computeDerivedQualityScore(cleanedCount, quarantinedCount, excludedCount)
        : null;

    const displayName = orig.sanitizedName || orig.originalName;
    const ext = displayName.includes('.')
      ? `.${displayName.split('.').pop()?.toLowerCase() ?? 'csv'}`
      : '.csv';

    sessionsByKey.set(orig.storageKey, {
      storageKey: orig.storageKey,
      fileName: displayName,
      originalName: orig.originalName,
      extension: ext,
      mimeType: orig.mimeType || 'text/csv',
      sizeBytes: orig.sizeBytes,
      checksumSha256: orig.checksumSha256,
      preservedAt: orig.preservedAt,
      lastRunAt: run?.updatedAt ?? run?.createdAt ?? null,
      ruleVersion: run?.ruleVersion ?? run?.summary?.ruleVersion ?? null,
      cleanedCount,
      quarantinedCount,
      qualityScore,
      status: repo?.status ?? 'preserved',
      blobAvailable: true,
    });
  }

  // Also include repository records that have no active blob (marked unavailable)
  for (const rec of repoRecords) {
    if (sessionsByKey.has(rec.storageKey) || rec.status === 'deleted') continue;
    const run = latestRunByChecksum.get(rec.checksumSha256);
    const cleanedCount = run?.summary?.cleanedCount ?? null;
    const quarantinedCount = run?.summary?.quarantinedCount ?? null;
    const excludedCount = run?.summary?.excludedCount ?? 0;
    const qualityScore =
      cleanedCount !== null && quarantinedCount !== null
        ? computeDerivedQualityScore(cleanedCount, quarantinedCount, excludedCount)
        : null;
    const ext = rec.sanitizedName.includes('.')
      ? `.${rec.sanitizedName.split('.').pop()?.toLowerCase() ?? 'csv'}`
      : '.csv';

    sessionsByKey.set(rec.storageKey, {
      storageKey: rec.storageKey,
      fileName: rec.sanitizedName || rec.originalName,
      originalName: rec.originalName,
      extension: ext,
      mimeType: rec.mimeType || 'text/csv',
      sizeBytes: rec.sizeBytes,
      checksumSha256: rec.checksumSha256,
      preservedAt: rec.preservedAt,
      lastRunAt: run?.updatedAt ?? run?.createdAt ?? null,
      ruleVersion: run?.ruleVersion ?? run?.summary?.ruleVersion ?? null,
      cleanedCount,
      quarantinedCount,
      qualityScore,
      status: rec.status,
      blobAvailable: false,
    });
  }

  return Array.from(sessionsByKey.values()).sort((a, b) => {
    const aTime = a.lastRunAt ?? a.preservedAt;
    const bTime = b.lastRunAt ?? b.preservedAt;
    return bTime.localeCompare(aTime);
  });
}

/**
 * Loads a preserved original Blob back as a File so Resume Session runs through the real pipeline.
 */
export async function loadPreservedSessionFile(
  storageKey: string,
  options: SessionStorageOptions = {}
): Promise<File | null> {
  const result = await getPreservedOriginalBlob(storageKey, {
    dbName: options.originalsDbName ?? PRESERVED_DB_NAME,
    indexedDB: options.indexedDB,
  });
  if (!result) return null;
  const { blob, metadata } = result;
  return new File([blob], metadata.sanitizedName || metadata.originalName, {
    type: metadata.mimeType || blob.type || 'text/csv',
    lastModified: Date.parse(metadata.preservedAt) || Date.now(),
  });
}

/**
 * Deletes a preserved original session (blob + metadata) from IndexedDB.
 */
export async function deletePreservedSession(
  storageKey: string,
  options: SessionStorageOptions = {}
): Promise<void> {
  await deletePreservedOriginal(storageKey, {
    dbName: options.originalsDbName ?? PRESERVED_DB_NAME,
    indexedDB: options.indexedDB,
  });
  await deleteRepoMetaRecord(storageKey, options);
}

/**
 * Queries navigator.storage.estimate() with a safe fallback for restricted/unsupported environments.
 */
export async function getStorageUsageSummary(
  options: SessionStorageOptions = {}
): Promise<StorageUsageSummary> {
  const manager =
    options.storageManager !== undefined
      ? options.storageManager
      : typeof navigator !== 'undefined' && navigator.storage
        ? navigator.storage
        : null;

  if (!manager || typeof manager.estimate !== 'function') {
    return {
      supported: false,
      usageBytes: null,
      quotaBytes: null,
      percentUsed: null,
    };
  }

  try {
    const est = await manager.estimate();
    const usageBytes = typeof est.usage === 'number' && Number.isFinite(est.usage) ? est.usage : null;
    const quotaBytes = typeof est.quota === 'number' && Number.isFinite(est.quota) ? est.quota : null;
    const percentUsed =
      usageBytes !== null && quotaBytes !== null && quotaBytes > 0
        ? Math.min(100, Math.round((usageBytes / quotaBytes) * 1000) / 10)
        : null;
    return {
      supported: true,
      usageBytes,
      quotaBytes,
      percentUsed,
    };
  } catch {
    return {
      supported: false,
      usageBytes: null,
      quotaBytes: null,
      percentUsed: null,
    };
  }
}

/**
 * Runs the existing storage reconciliation check across originals & repository stores.
 */
export async function runStorageReconciliation(
  options: SessionStorageOptions = {}
): Promise<ReconciliationReport> {
  return reconcileStorage({
    indexedDB: options.indexedDB,
    originalsDbName: options.originalsDbName ?? PRESERVED_DB_NAME,
    repositoryDbName: options.repositoryDbName ?? REPOSITORY_DB_NAME,
  });
}

/**
 * Clears ONLY temporary local caches, run history cache, and sessionStorage entries.
 * Preserved original files in IndexedDB and saved theme/rule presets remain untouched.
 */
export function clearTemporaryArtifactsAndCache(
  options: SessionStorageOptions = {}
): ClearTempArtifactsResult {
  const ls = resolveLocalStorage(options.localStorage);
  const ss = resolveSessionStorage(options.sessionStorage);
  const clearedLocalStorageKeys: string[] = [];

  if (ls) {
    const keysToRemove: string[] = [];
    for (let i = 0; i < ls.length; i++) {
      const key = ls.key(i);
      if (!key) continue;
      if (
        (TEMP_LOCAL_STORAGE_EXACT_KEYS as readonly string[]).includes(key) ||
        TEMP_LOCAL_STORAGE_PREFIXES.some((prefix) => key.startsWith(prefix))
      ) {
        keysToRemove.push(key);
      }
    }
    for (const key of keysToRemove) {
      try {
        ls.removeItem(key);
        clearedLocalStorageKeys.push(key);
      } catch {
        // Ignore storage removal errors in private browsing mode
      }
    }
  }

  let clearedSessionStorageKeys = 0;
  if (ss) {
    try {
      clearedSessionStorageKeys = ss.length;
      ss.clear();
    } catch {
      clearedSessionStorageKeys = 0;
    }
  }

  return {
    clearedLocalStorageKeys,
    clearedSessionStorageKeys,
    preservedFilesUntouched: true,
  };
}
