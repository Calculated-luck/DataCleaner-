import type { PipelineRunSummary } from '../types/pipeline';
import {
  type FileLike,
  validateUploadedFile,
  type FileUploadValidationOutcome,
} from './fileValidation';
import { computeSha256FromBuffer } from './hash';
import {
  PRESERVED_DB_NAME,
  preserveUploadedFile,
  type PreserveUploadedFileContext,
  type PreserveUploadedFileResult,
} from './preserveUploadedFile';

export const REPOSITORY_DB_NAME = 'cleandata-repository-db';
export const REPOSITORY_DB_VERSION = 1;
export const PRESERVED_META_STORE = 'preserved_files';
export const PIPELINE_RUNS_STORE = 'pipeline_runs';

export type PreservedFileStatus = 'preserved' | 'verified' | 'failed' | 'deleted';
export type RunProcessingStatus = 'processing' | 'completed' | 'failed';

export interface PreservedFileRecord {
  storageKey: string;
  originalName: string;
  sanitizedName: string;
  mimeType: string;
  sizeBytes: number;
  checksumSha256: string;
  preservedAt: string;
  status: PreservedFileStatus;
}

export interface LinkedPipelineRunRecord {
  idempotencyKey: string;
  runId: string;
  checksumSha256: string;
  storageKey: string | null;
  sheetName: string;
  ruleVersion: string;
  status: RunProcessingStatus;
  createdAt: string;
  updatedAt: string;
  errorMessage?: string;
  summary?: PipelineRunSummary;
}

export interface RepositoryOptions {
  dbName?: string;
  originalsDbName?: string;
  indexedDB?: IDBFactory | null;
  nowIso?: () => string;
}

export interface LinkedRunsByChecksum {
  checksumSha256: string;
  original: PreservedFileRecord | null;
  runs: LinkedPipelineRunRecord[];
  legacyRuns: PipelineRunSummary[];
}

export interface IdempotentPipelineInput {
  file: File;
  sheetName: string;
  ruleVersion: string;
  process: (preserved: PreservedFileRecord, runContext: {
    idempotencyKey: string;
    runId: string;
  }) => Promise<PipelineRunSummary>;
  preserveContext?: Omit<PreserveUploadedFileContext, 'indexedDB' | 'dbName'>;
  repositoryOptions?: RepositoryOptions;
}

export interface IdempotentPipelineResult {
  validation: FileUploadValidationOutcome;
  preservedRecord: PreservedFileRecord | null;
  runRecord: LinkedPipelineRunRecord | null;
  reused: boolean;
  deduplicatedOriginal: boolean;
  error?: Error;
}

// Tracks concurrent in-flight runs and preservations per repository database + key
const inFlightPreserves = new Map<string, Promise<PreserveUploadedFileResult>>();
const inFlightRuns = new Map<string, Promise<IdempotentPipelineResult>>();

export function buildProcessingIdempotencyKey(
  checksumSha256: string,
  sheetName: string,
  ruleVersion: string
): string {
  const checksum = String(checksumSha256 ?? '').trim().toLowerCase();
  const sheet = String(sheetName ?? '').trim() || 'Sheet1';
  const version = String(ruleVersion ?? '').trim() || 'v1.0.0';
  return `${checksum}::${encodeURIComponent(sheet)}::${encodeURIComponent(version)}`;
}

function resolveIdb(override?: IDBFactory | null): IDBFactory {
  if (override === null) {
    throw new Error('Browser IndexedDB storage is unavailable.');
  }
  const factory = override ?? (typeof globalThis !== 'undefined' ? globalThis.indexedDB : undefined);
  if (!factory) {
    throw new Error('Browser IndexedDB storage is unavailable.');
  }
  return factory;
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

function openRepositoryDb(
  idb: IDBFactory,
  dbName = REPOSITORY_DB_NAME
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      request = idb.open(dbName, REPOSITORY_DB_VERSION);
    } catch (err) {
      reject(err instanceof Error ? err : new Error('Could not open repository database.'));
      return;
    }

    request.onupgradeneeded = () => {
      const db = request.result;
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

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Could not open repository database.'));
    request.onblocked = () => reject(new Error('Repository database is blocked by another tab.'));
  });
}

/**
 * Saves preservation metadata without ever overwriting an existing record
 * for the same storageKey.
 */
export async function savePreservedFileMetadata(
  record: PreservedFileRecord,
  options: RepositoryOptions = {}
): Promise<{ record: PreservedFileRecord; created: boolean }> {
  const idb = resolveIdb(options.indexedDB);
  const db = await openRepositoryDb(idb, options.dbName ?? REPOSITORY_DB_NAME);
  try {
    const tx = db.transaction([PRESERVED_META_STORE], 'readwrite');
    const store = tx.objectStore(PRESERVED_META_STORE);
    const existing = (await requestToPromise(
      store.get(record.storageKey) as IDBRequest<PreservedFileRecord | undefined>
    )) ?? null;

    if (existing) {
      await waitForTx(tx);
      return { record: existing, created: false };
    }

    store.add(record);
    await waitForTx(tx);
    return { record, created: true };
  } finally {
    db.close();
  }
}

export async function getPreservedFileMetadata(
  storageKey: string,
  options: RepositoryOptions = {}
): Promise<PreservedFileRecord | null> {
  const idb = resolveIdb(options.indexedDB);
  const db = await openRepositoryDb(idb, options.dbName ?? REPOSITORY_DB_NAME);
  try {
    const tx = db.transaction([PRESERVED_META_STORE], 'readonly');
    const result = await requestToPromise(
      tx.objectStore(PRESERVED_META_STORE).get(storageKey) as IDBRequest<PreservedFileRecord | undefined>
    );
    await waitForTx(tx);
    return result ?? null;
  } finally {
    db.close();
  }
}

export async function listPreservedFileMetadata(
  options: RepositoryOptions = {}
): Promise<PreservedFileRecord[]> {
  const idb = resolveIdb(options.indexedDB);
  const db = await openRepositoryDb(idb, options.dbName ?? REPOSITORY_DB_NAME);
  try {
    const tx = db.transaction([PRESERVED_META_STORE], 'readonly');
    const all = (await requestToPromise(
      tx.objectStore(PRESERVED_META_STORE).getAll() as IDBRequest<PreservedFileRecord[]>
    )) ?? [];
    await waitForTx(tx);
    return all.sort((a, b) => b.preservedAt.localeCompare(a.preservedAt));
  } finally {
    db.close();
  }
}

export async function getPreservedFileByChecksum(
  checksumSha256: string,
  options: RepositoryOptions = {}
): Promise<PreservedFileRecord | null> {
  const normalized = checksumSha256.trim().toLowerCase();
  const idb = resolveIdb(options.indexedDB);
  const db = await openRepositoryDb(idb, options.dbName ?? REPOSITORY_DB_NAME);
  try {
    const tx = db.transaction([PRESERVED_META_STORE], 'readonly');
    const index = tx.objectStore(PRESERVED_META_STORE).index('by_checksum');
    const matches = (await requestToPromise(
      index.getAll(normalized) as IDBRequest<PreservedFileRecord[]>
    )) ?? [];
    await waitForTx(tx);
    return matches[0] ?? null;
  } finally {
    db.close();
  }
}

export async function listPipelineRunRecords(
  options: RepositoryOptions = {}
): Promise<LinkedPipelineRunRecord[]> {
  const idb = resolveIdb(options.indexedDB);
  const db = await openRepositoryDb(idb, options.dbName ?? REPOSITORY_DB_NAME);
  try {
    const tx = db.transaction([PIPELINE_RUNS_STORE], 'readonly');
    const all = (await requestToPromise(
      tx.objectStore(PIPELINE_RUNS_STORE).getAll() as IDBRequest<LinkedPipelineRunRecord[]>
    )) ?? [];
    await waitForTx(tx);
    return all.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  } finally {
    db.close();
  }
}

export async function getPipelineRunByIdempotencyKey(
  idempotencyKey: string,
  options: RepositoryOptions = {}
): Promise<LinkedPipelineRunRecord | null> {
  const idb = resolveIdb(options.indexedDB);
  const db = await openRepositoryDb(idb, options.dbName ?? REPOSITORY_DB_NAME);
  try {
    const tx = db.transaction([PIPELINE_RUNS_STORE], 'readonly');
    const row = await requestToPromise(
      tx.objectStore(PIPELINE_RUNS_STORE).get(idempotencyKey) as IDBRequest<LinkedPipelineRunRecord | undefined>
    );
    await waitForTx(tx);
    return row ?? null;
  } finally {
    db.close();
  }
}

/**
 * Links an existing or newly completed PipelineRunSummary to a preserved original
 * by SHA-256 checksum, preserving backwards compatibility with legacy saved runs.
 */
export async function linkPipelineRunSummary(
  summary: PipelineRunSummary,
  sheetName = 'Sheet1',
  options: RepositoryOptions = {}
): Promise<LinkedPipelineRunRecord> {
  const checksum = summary.datasetSha256.trim().toLowerCase();
  const idempotencyKey = buildProcessingIdempotencyKey(checksum, sheetName, summary.ruleVersion);
  const now = (options.nowIso ?? (() => new Date().toISOString()))();
  const idb = resolveIdb(options.indexedDB);
  const db = await openRepositoryDb(idb, options.dbName ?? REPOSITORY_DB_NAME);
  try {
    const tx = db.transaction([PRESERVED_META_STORE, PIPELINE_RUNS_STORE], 'readwrite');
    const metaIndex = tx.objectStore(PRESERVED_META_STORE).index('by_checksum');
    const matchingOriginals = (await requestToPromise(
      metaIndex.getAll(checksum) as IDBRequest<PreservedFileRecord[]>
    )) ?? [];
    const runStore = tx.objectStore(PIPELINE_RUNS_STORE);
    const existing = await requestToPromise(
      runStore.get(idempotencyKey) as IDBRequest<LinkedPipelineRunRecord | undefined>
    );

    if (existing && existing.status === 'completed') {
      await waitForTx(tx);
      return existing;
    }

    const record: LinkedPipelineRunRecord = {
      idempotencyKey,
      runId: existing?.runId ?? summary.runId,
      checksumSha256: checksum,
      storageKey: existing?.storageKey ?? matchingOriginals[0]?.storageKey ?? null,
      sheetName: sheetName.trim() || 'Sheet1',
      ruleVersion: summary.ruleVersion,
      status: 'completed',
      createdAt: existing?.createdAt ?? summary.timestamp ?? now,
      updatedAt: now,
      summary,
    };

    runStore.put(record);
    await waitForTx(tx);
    return record;
  } finally {
    db.close();
  }
}

/**
 * Queries both IndexedDB linked run records and legacy PipelineRunSummary arrays
 * for a given SHA-256 checksum without altering legacy records.
 */
export async function getLinkedRunsByChecksum(
  checksumSha256: string,
  legacySavedRuns: readonly PipelineRunSummary[] = [],
  options: RepositoryOptions = {}
): Promise<LinkedRunsByChecksum> {
  const checksum = checksumSha256.trim().toLowerCase();
  const idb = resolveIdb(options.indexedDB);
  const db = await openRepositoryDb(idb, options.dbName ?? REPOSITORY_DB_NAME);
  try {
    const tx = db.transaction([PRESERVED_META_STORE, PIPELINE_RUNS_STORE], 'readonly');
    const metaIdx = tx.objectStore(PRESERVED_META_STORE).index('by_checksum');
    const runIdx = tx.objectStore(PIPELINE_RUNS_STORE).index('by_checksum');
    const [originals, runs] = await Promise.all([
      requestToPromise(metaIdx.getAll(checksum) as IDBRequest<PreservedFileRecord[]>),
      requestToPromise(runIdx.getAll(checksum) as IDBRequest<LinkedPipelineRunRecord[]>),
    ]);
    await waitForTx(tx);

    const legacyRuns = legacySavedRuns.filter(
      (r) => String(r.datasetSha256 ?? '').trim().toLowerCase() === checksum
    );

    return {
      checksumSha256: checksum,
      original: originals?.[0] ?? null,
      runs: (runs ?? []).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
      legacyRuns,
    };
  } finally {
    db.close();
  }
}

async function claimRunSlot(
  db: IDBDatabase,
  params: {
    idempotencyKey: string;
    checksumSha256: string;
    storageKey: string;
    sheetName: string;
    ruleVersion: string;
    now: string;
  }
): Promise<{ record: LinkedPipelineRunRecord; shouldExecute: boolean; createdNew: boolean }> {
  const tx = db.transaction([PIPELINE_RUNS_STORE], 'readwrite');
  const store = tx.objectStore(PIPELINE_RUNS_STORE);
  const existing = await requestToPromise(
    store.get(params.idempotencyKey) as IDBRequest<LinkedPipelineRunRecord | undefined>
  );

  if (existing) {
    if (existing.status === 'completed') {
      await waitForTx(tx);
      return { record: existing, shouldExecute: false, createdNew: false };
    }
    if (existing.status === 'processing') {
      await waitForTx(tx);
      return { record: existing, shouldExecute: false, createdNew: false };
    }
    // Failed prior attempt: allow safe retry reusing the exact same idempotencyKey
    const retried: LinkedPipelineRunRecord = {
      ...existing,
      status: 'processing',
      updatedAt: params.now,
      errorMessage: undefined,
    };
    store.put(retried);
    await waitForTx(tx);
    return { record: retried, shouldExecute: true, createdNew: false };
  }

  const fresh: LinkedPipelineRunRecord = {
    idempotencyKey: params.idempotencyKey,
    runId: `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    checksumSha256: params.checksumSha256,
    storageKey: params.storageKey,
    sheetName: params.sheetName.trim() || 'Sheet1',
    ruleVersion: params.ruleVersion.trim() || 'v1.0.0',
    status: 'processing',
    createdAt: params.now,
    updatedAt: params.now,
  };
  store.add(fresh);
  await waitForTx(tx);
  return { record: fresh, shouldExecute: true, createdNew: true };
}

async function updateRunRecord(
  db: IDBDatabase,
  record: LinkedPipelineRunRecord
): Promise<LinkedPipelineRunRecord> {
  const tx = db.transaction([PIPELINE_RUNS_STORE], 'readwrite');
  tx.objectStore(PIPELINE_RUNS_STORE).put(record);
  await waitForTx(tx);
  return record;
}

/**
 * End-to-end idempotent upload workflow (data layer only):
 * 1. Validates file via existing validateUploadedFile contract.
 * 2. Preserves original Blob via existing preserveUploadedFile contract (never overwrites).
 * 3. Stores preservation metadata with status in repository DB (never overwrites).
 * 4. Claims an idempotent run slot keyed by (checksumSha256, sheetName, ruleVersion),
 *    deduplicating both sequential retries and concurrent in-flight calls.
 * 5. On processing error, marks the run as 'failed' while leaving the preserved original untouched.
 */
export async function executeIdempotentUploadRun(
  input: IdempotentPipelineInput
): Promise<IdempotentPipelineResult> {
  const repoOpts = input.repositoryOptions ?? {};
  const dbName = repoOpts.dbName ?? REPOSITORY_DB_NAME;
  const originalsDbName = repoOpts.originalsDbName ?? PRESERVED_DB_NAME;
  const nowFn = repoOpts.nowIso ?? (() => new Date().toISOString());

  // 1. Validate first — invalid files never reach preserveUploadedFile or IndexedDB
  const { outcome: validation } = await validateUploadedFile(input.file as FileLike);
  if (!validation.valid) {
    return {
      validation,
      preservedRecord: null,
      runRecord: null,
      reused: false,
      deduplicatedOriginal: false,
      error: new Error(validation.errorMessage ?? 'File validation failed.'),
    };
  }

  // 2. Preserve original Blob unchanged (existing contract preserved)
  // Deduplicate concurrent preservation calls for identical (db, sha256, ext)
  const fileBuffer = await input.file.arrayBuffer();
  const checksumSha256 =
    input.preserveContext?.checksumSha256 ?? (await computeSha256FromBuffer(fileBuffer));
  const safeExt = (input.preserveContext?.extension ?? validation.extension).toLowerCase();
  const preserveFlightKey = `${originalsDbName}|${checksumSha256}.${safeExt}`;

  let preserved: PreserveUploadedFileResult;
  const activePreserve = inFlightPreserves.get(preserveFlightKey);
  if (activePreserve) {
    const shared = await activePreserve;
    preserved = { ...shared, deduplicated: true };
  } else {
    const preservePromise = preserveUploadedFile(input.file, {
      ...input.preserveContext,
      sanitizedName: input.preserveContext?.sanitizedName ?? validation.sanitizedName,
      extension: safeExt,
      mimeType: input.preserveContext?.mimeType ?? input.file.type,
      checksumSha256,
      dbName: originalsDbName,
      indexedDB: repoOpts.indexedDB,
      nowIso: nowFn,
    });
    inFlightPreserves.set(preserveFlightKey, preservePromise);
    try {
      preserved = await preservePromise;
    } finally {
      inFlightPreserves.delete(preserveFlightKey);
    }
  }

  // 3. Persist metadata with explicit status (never overwrites existing original metadata)
  const { record: preservedRecord } = await savePreservedFileMetadata(
    {
      storageKey: preserved.storageKey,
      originalName: preserved.originalName,
      sanitizedName: preserved.sanitizedName,
      mimeType: preserved.mimeType,
      sizeBytes: preserved.sizeBytes,
      checksumSha256: preserved.checksumSha256,
      preservedAt: preserved.preservedAt,
      status: 'verified',
    },
    repoOpts
  );

  // 4. Deduplicate concurrent calls sharing the same (checksum, sheetName, ruleVersion)
  const idempotencyKey = buildProcessingIdempotencyKey(
    preservedRecord.checksumSha256,
    input.sheetName,
    input.ruleVersion
  );
  const flightKey = `${dbName}|${idempotencyKey}`;
  const existingFlight = inFlightRuns.get(flightKey);
  if (existingFlight) {
    const shared = await existingFlight;
    return {
      ...shared,
      reused: true,
      deduplicatedOriginal: preserved.deduplicated,
    };
  }

  const runPromise = (async (): Promise<IdempotentPipelineResult> => {
    const idb = resolveIdb(repoOpts.indexedDB);
    const db = await openRepositoryDb(idb, dbName);
    try {
      const claim = await claimRunSlot(db, {
        idempotencyKey,
        checksumSha256: preservedRecord.checksumSha256,
        storageKey: preservedRecord.storageKey,
        sheetName: input.sheetName,
        ruleVersion: input.ruleVersion,
        now: nowFn(),
      });

      if (!claim.shouldExecute) {
        return {
          validation,
          preservedRecord,
          runRecord: claim.record,
          reused: true,
          deduplicatedOriginal: preserved.deduplicated,
        };
      }

      // 5. Execute processing; mark failed cleanly on error without touching original
      try {
        const summary = await input.process(preservedRecord, {
          idempotencyKey,
          runId: claim.record.runId,
        });
        const completed = await updateRunRecord(db, {
          ...claim.record,
          status: 'completed',
          updatedAt: nowFn(),
          errorMessage: undefined,
          summary,
        });
        return {
          validation,
          preservedRecord,
          runRecord: completed,
          reused: false,
          deduplicatedOriginal: preserved.deduplicated,
        };
      } catch (err) {
        const errorObj = err instanceof Error ? err : new Error('Pipeline processing failed.');
        const failed = await updateRunRecord(db, {
          ...claim.record,
          status: 'failed',
          updatedAt: nowFn(),
          errorMessage: errorObj.message,
        });
        return {
          validation,
          preservedRecord,
          runRecord: failed,
          reused: false,
          deduplicatedOriginal: preserved.deduplicated,
          error: errorObj,
        };
      }
    } finally {
      db.close();
    }
  })();

  inFlightRuns.set(flightKey, runPromise);
  try {
    return await runPromise;
  } finally {
    inFlightRuns.delete(flightKey);
  }
}
