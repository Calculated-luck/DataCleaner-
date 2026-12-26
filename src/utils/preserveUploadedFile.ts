import {
  getFileExtension,
  isAllowedExtension,
  sanitizeFileName,
} from './fileValidation';
import { computeSha256FromBuffer } from './hash';

export const PRESERVED_DB_NAME = 'cleandata-originals-db';
export const PRESERVED_DB_VERSION = 1;
export const FILES_STORE = 'files';
export const METADATA_STORE = 'metadata';
export const MAX_PRESERVED_ORIGINALS = 5;

export interface PreservedOriginalMetadata {
  storageKey: string;
  originalName: string;
  sanitizedName: string;
  mimeType: string;
  sizeBytes: number;
  checksumSha256: string;
  preservedAt: string;
}

export interface PreserveUploadedFileResult extends PreservedOriginalMetadata {
  deduplicated: boolean;
}

export interface PreserveUploadedFileContext {
  sanitizedName?: string;
  extension?: string;
  mimeType?: string;
  checksumSha256?: string;
  maxFiles?: number;
  dbName?: string;
  /** Optional IndexedDB factory override (useful for isolated unit tests). */
  indexedDB?: IDBFactory | null;
  /** Optional hook to simulate read-back verification failure in tests. */
  verifyReadBack?: (blob: Blob, expectedSha256: string, expectedSize: number) => Promise<{
    sizeMatches: boolean;
    checksumMatches: boolean;
  }>;
  /** Optional custom writer hook to inject quota/write errors in tests. */
  nowIso?: () => string;
}

interface StoredFileRow {
  storageKey: string;
  blob: Blob;
}

export class PreserveFileError extends Error {
  public readonly code: 'UNAVAILABLE' | 'QUOTA_EXCEEDED' | 'VERIFY_FAILED' | 'WRITE_FAILED' | 'INVALID_EXT';

  constructor(
    message: string,
    code: 'UNAVAILABLE' | 'QUOTA_EXCEEDED' | 'VERIFY_FAILED' | 'WRITE_FAILED' | 'INVALID_EXT',
    cause?: unknown
  ) {
    super(message);
    this.name = 'PreserveFileError';
    this.code = code;
    if (cause !== undefined) {
      (this as { cause?: unknown }).cause = cause;
    }
  }
}

function resolveIdb(override?: IDBFactory | null): IDBFactory {
  if (override === null) {
    throw new PreserveFileError(
      'Browser IndexedDB storage is unavailable. Cleaning continued, but the original file was not saved.',
      'UNAVAILABLE'
    );
  }
  const factory = override ?? (typeof globalThis !== 'undefined' ? globalThis.indexedDB : undefined);
  if (!factory) {
    throw new PreserveFileError(
      'Browser IndexedDB storage is unavailable. Cleaning continued, but the original file was not saved.',
      'UNAVAILABLE'
    );
  }
  return factory;
}

function mapStorageError(err: unknown): PreserveFileError {
  if (err instanceof PreserveFileError) return err;
  const domName = err instanceof Error ? err.name : '';
  if (domName === 'QuotaExceededError') {
    return new PreserveFileError(
      'Browser storage is full. Cleaning continued, but the original file was not saved.',
      'QUOTA_EXCEEDED',
      err
    );
  }
  if (domName === 'SecurityError' || domName === 'InvalidStateError') {
    return new PreserveFileError(
      'Browser storage is blocked or unavailable. Cleaning continued, but the original file was not saved.',
      'UNAVAILABLE',
      err
    );
  }
  return new PreserveFileError(
    `Could not save the original file in browser storage: ${err instanceof Error ? err.message : 'unknown error'}.`,
    'WRITE_FAILED',
    err
  );
}

function openPreservedDb(
  idb: IDBFactory,
  dbName = PRESERVED_DB_NAME
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      request = idb.open(dbName, PRESERVED_DB_VERSION);
    } catch (err) {
      reject(mapStorageError(err));
      return;
    }

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(FILES_STORE)) {
        db.createObjectStore(FILES_STORE, { keyPath: 'storageKey' });
      }
      if (!db.objectStoreNames.contains(METADATA_STORE)) {
        db.createObjectStore(METADATA_STORE, { keyPath: 'storageKey' });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(mapStorageError(request.error));
    request.onblocked = () =>
      reject(
        new PreserveFileError(
          'Browser storage is locked by another tab. Cleaning continued, but the original file was not saved.',
          'UNAVAILABLE'
        )
      );
  });
}

function requestToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(mapStorageError(req.error));
  });
}

function waitForTransaction(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(mapStorageError(tx.error));
    tx.onabort = () => reject(mapStorageError(tx.error ?? new Error('Transaction aborted')));
  });
}

async function readRecordPair(
  db: IDBDatabase,
  storageKey: string
): Promise<{ fileRow?: StoredFileRow; meta?: PreservedOriginalMetadata }> {
  const tx = db.transaction([FILES_STORE, METADATA_STORE], 'readonly');
  const fileReq = tx.objectStore(FILES_STORE).get(storageKey) as IDBRequest<StoredFileRow | undefined>;
  const metaReq = tx.objectStore(METADATA_STORE).get(storageKey) as IDBRequest<PreservedOriginalMetadata | undefined>;
  const [fileRow, meta] = await Promise.all([requestToPromise(fileReq), requestToPromise(metaReq)]);
  await waitForTransaction(tx);
  return { fileRow, meta };
}

async function deleteRecordPair(db: IDBDatabase, storageKey: string): Promise<void> {
  const tx = db.transaction([FILES_STORE, METADATA_STORE], 'readwrite');
  tx.objectStore(FILES_STORE).delete(storageKey);
  tx.objectStore(METADATA_STORE).delete(storageKey);
  await waitForTransaction(tx);
}

async function pruneOldestOriginals(
  db: IDBDatabase,
  keepKey: string,
  maxFiles: number
): Promise<void> {
  if (maxFiles < 1) return;
  const tx = db.transaction([FILES_STORE, METADATA_STORE], 'readwrite');
  const metaStore = tx.objectStore(METADATA_STORE);
  const fileStore = tx.objectStore(FILES_STORE);
  const allMeta = (await requestToPromise(
    metaStore.getAll() as IDBRequest<PreservedOriginalMetadata[]>
  )) ?? [];

  if (allMeta.length <= maxFiles) {
    await waitForTransaction(tx);
    return;
  }

  // Sort oldest first; never evict the newly verified record
  const sorted = allMeta
    .slice()
    .sort((a, b) => a.preservedAt.localeCompare(b.preservedAt));
  let excess = sorted.length - maxFiles;
  for (const entry of sorted) {
    if (excess <= 0) break;
    if (entry.storageKey === keepKey) continue;
    metaStore.delete(entry.storageKey);
    fileStore.delete(entry.storageKey);
    excess--;
  }
  await waitForTransaction(tx);
}

/**
 * Preserves the exact original uploaded Blob and metadata atomically in IndexedDB.
 * Call ONLY after file validation has passed.
 * Cleaned rows and derived data are never stored in this database.
 */
export async function preserveUploadedFile(
  file: File,
  context: PreserveUploadedFileContext = {}
): Promise<PreserveUploadedFileResult> {
  const originalName = file.name;
  const sanitizedName = context.sanitizedName
    ? sanitizeFileName(context.sanitizedName)
    : sanitizeFileName(file.name);
  const rawExt = (context.extension ?? getFileExtension(sanitizedName)).toLowerCase();
  if (!isAllowedExtension(rawExt)) {
    throw new PreserveFileError(
      `Unsupported extension ".${rawExt}" cannot be preserved.`,
      'INVALID_EXT'
    );
  }
  const safeExt = rawExt;
  const mimeType = context.mimeType ?? file.type ?? '';
  const buffer = await file.arrayBuffer();
  const sizeBytes = buffer.byteLength;
  const checksumSha256 = context.checksumSha256 ?? (await computeSha256FromBuffer(buffer));
  const storageKey = `${checksumSha256}.${safeExt}`;
  const dbName = context.dbName ?? PRESERVED_DB_NAME;
  const maxFiles = context.maxFiles ?? MAX_PRESERVED_ORIGINALS;

  const idb = resolveIdb(context.indexedDB);
  const db = await openPreservedDb(idb, dbName);

  try {
    // 1. Deduplicate: if identical content (same SHA-256 + extension) already exists, never overwrite
    const existing = await readRecordPair(db, storageKey);
    if (existing.fileRow && existing.meta) {
      return {
        ...existing.meta,
        deduplicated: true,
      };
    }

    // Store an immutable Blob copy with the exact unaltered bytes
    const preservedBlob = new Blob([buffer], { type: mimeType });
    const record: PreservedOriginalMetadata = {
      storageKey,
      originalName,
      sanitizedName,
      mimeType,
      sizeBytes,
      checksumSha256,
      preservedAt: (context.nowIso ?? (() => new Date().toISOString()))(),
    };

    // 2. Write file Blob and metadata atomically in ONE readwrite transaction
    try {
      const writeTx = db.transaction([FILES_STORE, METADATA_STORE], 'readwrite');
      const fileStore = writeTx.objectStore(FILES_STORE);
      const metaStore = writeTx.objectStore(METADATA_STORE);
      if (existing.fileRow && !existing.meta) {
        // Recover only orphaned partial entry matching this exact key
        metaStore.put(record);
      } else if (!existing.fileRow && existing.meta) {
        fileStore.put({ storageKey, blob: preservedBlob });
      } else {
        fileStore.add({ storageKey, blob: preservedBlob });
        metaStore.add(record);
      }
      await waitForTransaction(writeTx);
    } catch (err) {
      throw mapStorageError(err);
    }

    // 3. Read back in a fresh transaction and verify size + SHA-256 checksum
    let verified = false;
    try {
      const readBack = await readRecordPair(db, storageKey);
      if (!readBack.fileRow?.blob || !readBack.meta) {
        throw new PreserveFileError(
          'Integrity verification failed: saved original could not be read back.',
          'VERIFY_FAILED'
        );
      }

      if (context.verifyReadBack) {
        const res = await context.verifyReadBack(readBack.fileRow.blob, checksumSha256, sizeBytes);
        if (!res.sizeMatches || !res.checksumMatches) {
          throw new PreserveFileError(
            'Integrity verification failed: saved file size or SHA-256 checksum did not match.',
            'VERIFY_FAILED'
          );
        }
      } else {
        const readBuffer = await readBack.fileRow.blob.arrayBuffer();
        const actualSize = readBuffer.byteLength;
        const actualHash = await computeSha256FromBuffer(readBuffer);
        if (actualSize !== sizeBytes || actualHash !== checksumSha256) {
          throw new PreserveFileError(
            'Integrity verification failed: saved file size or SHA-256 checksum did not match.',
            'VERIFY_FAILED'
          );
        }
      }
      verified = true;
    } finally {
      // Remove ONLY the newly written record if verification fails
      if (!verified) {
        try {
          await deleteRecordPair(db, storageKey);
        } catch {
          // Ignore cleanup failure so original verification error propagates clearly
        }
      }
    }

    // 4. Enforce retention cap (keep at most 5 newest files) only after verification passes
    await pruneOldestOriginals(db, storageKey, maxFiles);

    return {
      ...record,
      deduplicated: false,
    };
  } finally {
    db.close();
  }
}

export async function listPreservedOriginals(
  options: { dbName?: string; indexedDB?: IDBFactory | null } = {}
): Promise<PreservedOriginalMetadata[]> {
  const idb = resolveIdb(options.indexedDB);
  const db = await openPreservedDb(idb, options.dbName ?? PRESERVED_DB_NAME);
  try {
    const tx = db.transaction([METADATA_STORE], 'readonly');
    const all = (await requestToPromise(
      tx.objectStore(METADATA_STORE).getAll() as IDBRequest<PreservedOriginalMetadata[]>
    )) ?? [];
    await waitForTransaction(tx);
    return all.sort((a, b) => b.preservedAt.localeCompare(a.preservedAt));
  } finally {
    db.close();
  }
}

export async function getPreservedOriginalBlob(
  storageKey: string,
  options: { dbName?: string; indexedDB?: IDBFactory | null } = {}
): Promise<{ blob: Blob; metadata: PreservedOriginalMetadata } | null> {
  const idb = resolveIdb(options.indexedDB);
  const db = await openPreservedDb(idb, options.dbName ?? PRESERVED_DB_NAME);
  try {
    const pair = await readRecordPair(db, storageKey);
    if (!pair.fileRow?.blob || !pair.meta) return null;
    return { blob: pair.fileRow.blob, metadata: pair.meta };
  } finally {
    db.close();
  }
}

export async function deletePreservedOriginal(
  storageKey: string,
  options: { dbName?: string; indexedDB?: IDBFactory | null } = {}
): Promise<void> {
  const idb = resolveIdb(options.indexedDB);
  const db = await openPreservedDb(idb, options.dbName ?? PRESERVED_DB_NAME);
  try {
    await deleteRecordPair(db, storageKey);
  } finally {
    db.close();
  }
}
