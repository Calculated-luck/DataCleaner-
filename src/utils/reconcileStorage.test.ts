import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { createEventLog } from './eventLog';
import {
  getPreservedFileMetadata,
  PRESERVED_META_STORE,
  REPOSITORY_DB_NAME,
  REPOSITORY_DB_VERSION,
  savePreservedFileMetadata,
} from './fileRepository';
import {
  FILES_STORE,
  listPreservedOriginals,
  MAX_PRESERVED_ORIGINALS,
  METADATA_STORE,
  PRESERVED_DB_NAME,
  PRESERVED_DB_VERSION,
  preserveUploadedFile,
} from './preserveUploadedFile';
import {
  applyPreservedRetention,
  reconcileStorage,
  runStartupReconciliation,
} from './reconcileStorage';

function makeFile(name: string, content: string): File {
  const bytes = new TextEncoder().encode(content);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new File([copy], name, { type: 'text/csv' });
}

function openRaw(idb: IDBFactory, name: string, version: number, upgrade?: (db: IDBDatabase) => void): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = idb.open(name, version);
    req.onupgradeneeded = () => upgrade?.(req.result);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function putRaw(db: IDBDatabase, store: string, value: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction([store], 'readwrite');
    tx.objectStore(store).put(value);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function deleteRaw(db: IDBDatabase, store: string, key: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction([store], 'readwrite');
    tx.objectStore(store).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function seedHealthyEntry(idb: IDBFactory, name: string, content: string, preservedAt: string) {
  const saved = await preserveUploadedFile(makeFile(name, content), {
    indexedDB: idb,
    dbName: PRESERVED_DB_NAME,
    nowIso: () => preservedAt,
  });
  await savePreservedFileMetadata(
    {
      storageKey: saved.storageKey,
      originalName: saved.originalName,
      sanitizedName: saved.sanitizedName,
      mimeType: saved.mimeType,
      sizeBytes: saved.sizeBytes,
      checksumSha256: saved.checksumSha256,
      preservedAt: saved.preservedAt,
      status: 'verified',
    },
    { indexedDB: idb, dbName: REPOSITORY_DB_NAME }
  );
  return saved;
}

describe('reconcileStorage & retention', () => {
  it('reports healthy storage with zero issues', async () => {
    const idb = new IDBFactory();
    const logger = createEventLog(20);
    await seedHealthyEntry(idb, 'clean.csv', 'id,city\n1,Indore\n', '2026-12-26T10:00:00.000Z');

    const report = await reconcileStorage({ indexedDB: idb, logger });
    expect(report.ok).toBe(true);
    expect(report.skipped).toBe(false);
    expect(report.scannedCount).toBe(1);
    expect(report.healthyCount).toBe(1);
    expect(report.issues).toEqual([]);
    expect(logger.getEvents().some((e) => e.type === 'reconciliation_complete')).toBe(true);
  });

  it('detects missing file and marks repository record failed without deleting metadata', async () => {
    const idb = new IDBFactory();
    const saved = await seedHealthyEntry(idb, 'missing.csv', 'id\n1\n', '2026-12-26T10:00:00.000Z');

    const origDb = await openRaw(idb, PRESERVED_DB_NAME, PRESERVED_DB_VERSION);
    await deleteRaw(origDb, FILES_STORE, saved.storageKey);
    origDb.close();

    const report = await reconcileStorage({ indexedDB: idb });
    expect(report.ok).toBe(false);
    expect(report.issues.some((i) => i.code === 'missing_file' && i.storageKey === saved.storageKey)).toBe(true);

    // Metadata is preserved and marked failed — NEVER deleted
    expect(await listPreservedOriginals({ indexedDB: idb })).toHaveLength(1);
    const repoMeta = await getPreservedFileMetadata(saved.storageKey, { indexedDB: idb });
    expect(repoMeta?.status).toBe('failed');
  });

  it('detects orphaned metadata and orphaned blobs without deleting data', async () => {
    const idb = new IDBFactory();

    // Case A: original metadata + blob exist, but not registered in repository metadata
    const unregistered = await preserveUploadedFile(makeFile('unreg.csv', 'id\n2\n'), {
      indexedDB: idb,
      dbName: PRESERVED_DB_NAME,
    });

    // Case B: blob exists with NO metadata anywhere
    const origDb = await openRaw(idb, PRESERVED_DB_NAME, PRESERVED_DB_VERSION);
    await putRaw(origDb, FILES_STORE, {
      storageKey: 'orphan_blob_key.csv',
      blob: new Blob(['id\n99\n'], { type: 'text/csv' }),
    });
    origDb.close();

    const report = await reconcileStorage({ indexedDB: idb });
    expect(report.ok).toBe(false);
    expect(
      report.issues.some(
        (i) =>
          i.storageKey === unregistered.storageKey &&
          i.code === 'orphaned_metadata' &&
          i.orphanDetail === 'orphan_original_meta'
      )
    ).toBe(true);
    expect(
      report.issues.some(
        (i) =>
          i.storageKey === 'orphan_blob_key.csv' &&
          i.code === 'orphaned_metadata' &&
          i.orphanDetail === 'orphan_blob'
      )
    ).toBe(true);

    // Nothing was deleted
    expect(await listPreservedOriginals({ indexedDB: idb })).toHaveLength(1);
  });

  it('detects size mismatch and checksum mismatch, marks failed, and logs redacted checksum_failure', async () => {
    const idb = new IDBFactory();
    const logger = createEventLog(20);
    const saved = await seedHealthyEntry(idb, 'secret_name.csv', 'id,val\n1,good\n', '2026-12-26T10:00:00.000Z');

    // Tamper with stored blob content (different size AND different checksum)
    const origDb = await openRaw(idb, PRESERVED_DB_NAME, PRESERVED_DB_VERSION);
    await putRaw(origDb, FILES_STORE, {
      storageKey: saved.storageKey,
      blob: new Blob(['corrupted longer payload!'], { type: 'text/csv' }),
    });
    origDb.close();

    const report = await reconcileStorage({ indexedDB: idb, logger });
    expect(report.ok).toBe(false);
    expect(report.issues.some((i) => i.code === 'size_mismatch')).toBe(true);
    expect(report.issues.some((i) => i.code === 'checksum_mismatch')).toBe(true);

    const repoMeta = await getPreservedFileMetadata(saved.storageKey, { indexedDB: idb });
    expect(repoMeta?.status).toBe('failed');

    const failEvents = logger.getEvents().filter((e) => e.type === 'checksum_failure');
    expect(failEvents).toHaveLength(1);
    const rawLog = JSON.stringify(failEvents);
    expect(rawLog).not.toContain('secret_name');
    expect(rawLog).not.toContain('corrupted longer');
  });

  it('skips startup reconciliation safely when IndexedDB is unavailable', async () => {
    const report = await runStartupReconciliation({ indexedDB: null });
    expect(report.ok).toBe(false);
    expect(report.skipped).toBe(true);
    expect(report.issues).toEqual([]);
  });

  it('enforces the 5-file retention limit and never removes the active file', async () => {
    const idb = new IDBFactory();
    const logger = createEventLog(20);
    const keys: string[] = [];

    // Seed 5 entries manually in both stores so we can add a 6th before calling retention helper
    const origDb = await openRaw(idb, PRESERVED_DB_NAME, PRESERVED_DB_VERSION, (db) => {
      if (!db.objectStoreNames.contains(FILES_STORE)) db.createObjectStore(FILES_STORE, { keyPath: 'storageKey' });
      if (!db.objectStoreNames.contains(METADATA_STORE)) db.createObjectStore(METADATA_STORE, { keyPath: 'storageKey' });
    });
    const repoDb = await openRaw(idb, REPOSITORY_DB_NAME, REPOSITORY_DB_VERSION, (db) => {
      if (!db.objectStoreNames.contains(PRESERVED_META_STORE)) {
        const s = db.createObjectStore(PRESERVED_META_STORE, { keyPath: 'storageKey' });
        s.createIndex('by_checksum', 'checksumSha256', { unique: false });
      }
    });

    for (let i = 1; i <= 6; i++) {
      const key = `hash_${i}.csv`;
      keys.push(key);
      const preservedAt = `2026-12-26T10:0${i}:00.000Z`;
      await putRaw(origDb, FILES_STORE, {
        storageKey: key,
        blob: new Blob([`id\n${i}\n`], { type: 'text/csv' }),
      });
      await putRaw(origDb, METADATA_STORE, {
        storageKey: key,
        originalName: `f${i}.csv`,
        sanitizedName: `f${i}.csv`,
        mimeType: 'text/csv',
        sizeBytes: 5,
        checksumSha256: `hash_${i}`,
        preservedAt,
      });
      await putRaw(repoDb, PRESERVED_META_STORE, {
        storageKey: key,
        originalName: `f${i}.csv`,
        sanitizedName: `f${i}.csv`,
        mimeType: 'text/csv',
        sizeBytes: 5,
        checksumSha256: `hash_${i}`,
        preservedAt,
        status: 'verified',
      });
    }
    origDb.close();
    repoDb.close();

    // Protect keys[0] (the OLDEST file!) as currently in use
    const result = await applyPreservedRetention({
      indexedDB: idb,
      maxFiles: MAX_PRESERVED_ORIGINALS,
      activeStorageKey: keys[0],
      logger,
    });

    expect(result.removedKeys).toEqual([keys[1]]);
    expect(result.keptKeys).toHaveLength(MAX_PRESERVED_ORIGINALS);
    expect(result.keptKeys).toContain(keys[0]);

    const removedRepoMeta = await getPreservedFileMetadata(keys[1], { indexedDB: idb });
    expect(removedRepoMeta?.status).toBe('deleted');
    const activeRepoMeta = await getPreservedFileMetadata(keys[0], { indexedDB: idb });
    expect(activeRepoMeta?.status).toBe('verified');
    expect(logger.getEvents().some((e) => e.type === 'retention_pruned')).toBe(true);
  });
});
