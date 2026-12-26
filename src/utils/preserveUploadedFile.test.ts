import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { computeSha256FromBuffer } from './hash';
import {
  deletePreservedOriginal,
  getPreservedOriginalBlob,
  listPreservedOriginals,
  MAX_PRESERVED_ORIGINALS,
  PreserveFileError,
  preserveUploadedFile,
} from './preserveUploadedFile';

function makeFile(name: string, bytes: Uint8Array, type = 'text/csv'): File {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new File([copy], name, { type });
}

describe('preserveUploadedFile', () => {
  it('stores CSV bytes byte-for-byte with matching SHA-256 checksum and storage key', async () => {
    const idb = new IDBFactory();
    const rawText = 'record_id,city,quantity\n101,Indore,12\n102,pune,12O\n';
    const rawBytes = new TextEncoder().encode(rawText);
    const expectedHash = await computeSha256FromBuffer(rawBytes.buffer);
    const file = makeFile('sales:v2.csv', rawBytes, 'text/csv');

    const saved = await preserveUploadedFile(file, {
      indexedDB: idb,
      sanitizedName: 'sales_v2.csv',
      extension: 'csv',
      nowIso: () => '2026-12-26T10:00:00.000Z',
    });

    expect(saved.storageKey).toBe(`${expectedHash}.csv`);
    expect(saved.originalName).toBe('sales:v2.csv');
    expect(saved.sanitizedName).toBe('sales_v2.csv');
    expect(saved.mimeType).toBe('text/csv');
    expect(saved.sizeBytes).toBe(rawBytes.byteLength);
    expect(saved.checksumSha256).toBe(expectedHash);
    expect(saved.preservedAt).toBe('2026-12-26T10:00:00.000Z');
    expect(saved.deduplicated).toBe(false);

    const readBack = await getPreservedOriginalBlob(saved.storageKey, { indexedDB: idb });
    expect(readBack).not.toBeNull();
    const storedBytes = new Uint8Array(await readBack!.blob.arrayBuffer());
    expect(storedBytes).toEqual(rawBytes);
    expect(await computeSha256FromBuffer(storedBytes.buffer)).toBe(expectedHash);
  });

  it('stores binary XLSX bytes unaltered', async () => {
    const idb = new IDBFactory();
    const xlsxBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0xaa, 0xbb, 0xcc, 0xdd]);
    const file = makeFile(
      'report.xlsx',
      xlsxBytes,
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );

    const saved = await preserveUploadedFile(file, { indexedDB: idb, extension: 'xlsx' });
    const readBack = await getPreservedOriginalBlob(saved.storageKey, { indexedDB: idb });
    expect(readBack).not.toBeNull();
    expect(saved.storageKey.endsWith('.xlsx')).toBe(true);
    expect(new Uint8Array(await readBack!.blob.arrayBuffer())).toEqual(xlsxBytes);
  });

  it('does not create a second copy or overwrite metadata for duplicate content', async () => {
    const idb = new IDBFactory();
    const content = new TextEncoder().encode('id,val\n1,hello\n');
    const firstFile = makeFile('first_upload.csv', content, 'text/csv');
    const secondFile = makeFile('renamed_copy.csv', content, 'text/csv');

    const first = await preserveUploadedFile(firstFile, {
      indexedDB: idb,
      nowIso: () => '2026-12-26T10:00:00.000Z',
    });
    const second = await preserveUploadedFile(secondFile, {
      indexedDB: idb,
      nowIso: () => '2026-12-26T11:00:00.000Z',
    });

    expect(first.deduplicated).toBe(false);
    expect(second.deduplicated).toBe(true);
    expect(second.storageKey).toBe(first.storageKey);
    expect(second.originalName).toBe('first_upload.csv');
    expect(second.preservedAt).toBe('2026-12-26T10:00:00.000Z');

    const all = await listPreservedOriginals({ indexedDB: idb });
    expect(all).toHaveLength(1);
  });

  it('removes ONLY the newly written record when read-back verification fails', async () => {
    const idb = new IDBFactory();
    const existing = await preserveUploadedFile(
      makeFile('keep_me.csv', new TextEncoder().encode('id\n1\n')),
      { indexedDB: idb, nowIso: () => '2026-12-26T09:00:00.000Z' }
    );

    const badFile = makeFile('corrupt_write.csv', new TextEncoder().encode('id\n2\n'));
    await expect(
      preserveUploadedFile(badFile, {
        indexedDB: idb,
        verifyReadBack: async () => ({ sizeMatches: true, checksumMatches: false }),
      })
    ).rejects.toBeInstanceOf(PreserveFileError);

    const all = await listPreservedOriginals({ indexedDB: idb });
    expect(all).toHaveLength(1);
    expect(all[0].storageKey).toBe(existing.storageKey);
  });

  it('reports a clear error when IndexedDB is unavailable', async () => {
    const file = makeFile('test.csv', new TextEncoder().encode('id\n1\n'));
    await expect(
      preserveUploadedFile(file, { indexedDB: null })
    ).rejects.toMatchObject({
      code: 'UNAVAILABLE',
    });
  });

  it('handles QuotaExceededError / failed writes gracefully', async () => {
    const quotaErrorFactory = {
      open: () => {
        const req: Record<string, unknown> = {
          result: undefined,
          error: Object.assign(new Error('Quota exceeded'), { name: 'QuotaExceededError' }),
          onupgradeneeded: null,
          onsuccess: null,
          onerror: null,
          onblocked: null,
        };
        queueMicrotask(() => {
          if (typeof req.onerror === 'function') (req.onerror as () => void)();
        });
        return req as unknown as IDBOpenDBRequest;
      },
    } as unknown as IDBFactory;

    const file = makeFile('quota.csv', new TextEncoder().encode('id\n99\n'));
    await expect(
      preserveUploadedFile(file, { indexedDB: quotaErrorFactory })
    ).rejects.toMatchObject({
      code: 'QUOTA_EXCEEDED',
    });
  });

  it('keeps at most 5 preserved files, pruning oldest first, and supports delete', async () => {
    const idb = new IDBFactory();
    const keys: string[] = [];

    for (let i = 1; i <= 6; i++) {
      const saved = await preserveUploadedFile(
        makeFile(`file_${i}.csv`, new TextEncoder().encode(`id\n${i}\n`)),
        {
          indexedDB: idb,
          nowIso: () => `2026-12-26T10:0${i}:00.000Z`,
        }
      );
      keys.push(saved.storageKey);
    }

    const afterCap = await listPreservedOriginals({ indexedDB: idb });
    expect(afterCap).toHaveLength(MAX_PRESERVED_ORIGINALS);
    expect(afterCap.some((item) => item.storageKey === keys[0])).toBe(false);
    expect(afterCap.some((item) => item.storageKey === keys[5])).toBe(true);

    await deletePreservedOriginal(keys[5], { indexedDB: idb });
    const afterDelete = await listPreservedOriginals({ indexedDB: idb });
    expect(afterDelete).toHaveLength(MAX_PRESERVED_ORIGINALS - 1);
  });
});
