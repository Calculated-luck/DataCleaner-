import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it, vi } from 'vitest';
import type { PipelineRunSummary } from '../types/pipeline';
import {
  buildProcessingIdempotencyKey,
  executeIdempotentUploadRun,
  getLinkedRunsByChecksum,
  getPreservedFileByChecksum,
  linkPipelineRunSummary,
  listPipelineRunRecords,
  listPreservedFileMetadata,
  savePreservedFileMetadata,
} from './fileRepository';
import { computeSha256FromBuffer } from './hash';
import { getPreservedOriginalBlob, listPreservedOriginals, PreserveFileError } from './preserveUploadedFile';

function makeFile(name: string, content: string | Uint8Array, type = 'text/csv'): File {
  const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new File([copy], name, { type });
}

function makeSummary(overrides: Partial<PipelineRunSummary> = {}): PipelineRunSummary {
  return {
    runId: 'run-legacy-1',
    timestamp: '2026-12-26T09:00:00.000Z',
    datasetName: 'legacy.csv',
    datasetSha256: 'abc123',
    outputFingerprint: 'out456',
    ruleVersion: 'v1.0.0',
    ruleConfig: {
      version: 'v1.0.0',
      label: 'Balanced',
      trimWhitespace: true,
      normalizeNullTokens: true,
      normalizeTextCasing: true,
      parseUnambiguousDates: true,
      dateDisambiguation: 'strict_quarantine',
      deduplicateExactRows: true,
      quarantineDuplicateKeys: true,
      primaryKeyColumn: 'id',
      autoFixOcrDigits: false,
      quarantineOutOfRange: true,
      quarantineMissingRequired: true,
      quarantineMissingOptional: false,
      detectOutliersIqr: true,
    },
    schemaSnapshot: [],
    totalRows: 3,
    cleanedCount: 2,
    quarantinedCount: 1,
    excludedCount: 0,
    overrideCount: 0,
    deduplicatedCount: 0,
    auditEventCount: 4,
    beforeCompletenessPct: 80,
    afterCompletenessPct: 95,
    issueCountsBefore: {},
    ...overrides,
  };
}

function makeRepoOptions(idb: IDBFactory, suffix: string, now?: () => string) {
  return {
    indexedDB: idb,
    dbName: `repo-test-${suffix}`,
    originalsDbName: `orig-test-${suffix}`,
    nowIso: now,
  };
}

describe('fileRepository', () => {
  it('validates, preserves original bytes, stores metadata with status, and links run by checksum', async () => {
    const idb = new IDBFactory();
    const csv = 'id,city,qty\n101,Indore,12\n102,Bhopal,7\n';
    const rawBytes = new TextEncoder().encode(csv);
    const expectedHash = await computeSha256FromBuffer(rawBytes.buffer);
    const file = makeFile('sales.v2.csv', rawBytes, 'text/csv');
    const repoOpts = makeRepoOptions(idb, 'valid', () => '2026-12-26T10:00:00.000Z');

    const result = await executeIdempotentUploadRun({
      file,
      sheetName: 'Sheet1',
      ruleVersion: 'v1.0.0',
      repositoryOptions: repoOpts,
      process: async (preserved, ctx) =>
        makeSummary({
          runId: ctx.runId,
          datasetName: preserved.sanitizedName,
          datasetSha256: preserved.checksumSha256,
          ruleVersion: 'v1.0.0',
        }),
    });

    expect(result.validation.valid).toBe(true);
    expect(result.error).toBeUndefined();
    expect(result.reused).toBe(false);
    expect(result.preservedRecord).toMatchObject({
      storageKey: `${expectedHash}.csv`,
      originalName: 'sales.v2.csv',
      sanitizedName: 'sales.v2.csv',
      mimeType: 'text/csv',
      sizeBytes: rawBytes.byteLength,
      checksumSha256: expectedHash,
      preservedAt: '2026-12-26T10:00:00.000Z',
      status: 'verified',
    });
    expect(result.runRecord?.checksumSha256).toBe(expectedHash);
    expect(result.runRecord?.storageKey).toBe(`${expectedHash}.csv`);
    expect(result.runRecord?.status).toBe('completed');

    // Original blob remains byte-for-byte intact
    const savedBlob = await getPreservedOriginalBlob(`${expectedHash}.csv`, {
      indexedDB: idb,
      dbName: repoOpts.originalsDbName,
    });
    expect(savedBlob).not.toBeNull();
    expect(new Uint8Array(await savedBlob!.blob.arrayBuffer())).toEqual(rawBytes);

    const linked = await getLinkedRunsByChecksum(expectedHash, [], repoOpts);
    expect(linked.original?.storageKey).toBe(`${expectedHash}.csv`);
    expect(linked.runs).toHaveLength(1);
  });

  it('rejects invalid uploads before preserving or writing repository records', async () => {
    const idb = new IDBFactory();
    const repoOpts = makeRepoOptions(idb, 'invalid');
    const processSpy = vi.fn();

    const disguised = makeFile('payload.exe.csv', 'id,val\n1,2\n', 'text/csv');
    const res1 = await executeIdempotentUploadRun({
      file: disguised,
      sheetName: 'Sheet1',
      ruleVersion: 'v1.0.0',
      repositoryOptions: repoOpts,
      process: processSpy,
    });
    expect(res1.validation.valid).toBe(false);
    expect(res1.preservedRecord).toBeNull();
    expect(res1.runRecord).toBeNull();
    expect(processSpy).not.toHaveBeenCalled();

    const badMime = makeFile('data.csv', 'id,val\n1,2\n', 'application/pdf');
    const res2 = await executeIdempotentUploadRun({
      file: badMime,
      sheetName: 'Sheet1',
      ruleVersion: 'v1.0.0',
      repositoryOptions: repoOpts,
      process: processSpy,
    });
    expect(res2.validation.valid).toBe(false);

    expect(await listPreservedFileMetadata(repoOpts)).toHaveLength(0);
    expect(await listPipelineRunRecords(repoOpts)).toHaveLength(0);
    expect(await listPreservedOriginals({ indexedDB: idb, dbName: repoOpts.originalsDbName })).toHaveLength(0);
  });

  it('never overwrites an existing preserved original metadata record', async () => {
    const idb = new IDBFactory();
    const repoOpts = makeRepoOptions(idb, 'no-overwrite');

    const first = await savePreservedFileMetadata(
      {
        storageKey: 'deadbeef.csv',
        originalName: 'first.csv',
        sanitizedName: 'first.csv',
        mimeType: 'text/csv',
        sizeBytes: 12,
        checksumSha256: 'deadbeef',
        preservedAt: '2026-12-26T08:00:00.000Z',
        status: 'verified',
      },
      repoOpts
    );
    const second = await savePreservedFileMetadata(
      {
        storageKey: 'deadbeef.csv',
        originalName: 'renamed_attempt.csv',
        sanitizedName: 'renamed_attempt.csv',
        mimeType: 'text/csv',
        sizeBytes: 99,
        checksumSha256: 'deadbeef',
        preservedAt: '2026-12-26T12:00:00.000Z',
        status: 'verified',
      },
      repoOpts
    );

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.record.originalName).toBe('first.csv');
    expect(second.record.sizeBytes).toBe(12);
    expect(second.record.preservedAt).toBe('2026-12-26T08:00:00.000Z');
  });

  it('makes processing idempotent across sequential retries and concurrent calls', async () => {
    const idb = new IDBFactory();
    const repoOpts = makeRepoOptions(idb, 'idempotent');
    const file = makeFile('ledger.csv', 'id,amt\n1,50\n', 'text/csv');
    const processSpy = vi.fn(async (preserved, ctx) => {
      await new Promise((r) => setTimeout(r, 20));
      return makeSummary({
        runId: ctx.runId,
        datasetSha256: preserved.checksumSha256,
        ruleVersion: 'v1.0.0',
      });
    });

    // 3 concurrent calls with identical content, sheet name, and rule version
    const [a, b, c] = await Promise.all([
      executeIdempotentUploadRun({
        file,
        sheetName: 'Q1:2026/Sales',
        ruleVersion: 'v1.0.0',
        repositoryOptions: repoOpts,
        process: processSpy,
      }),
      executeIdempotentUploadRun({
        file: makeFile('ledger_copy.csv', 'id,amt\n1,50\n', 'text/csv'),
        sheetName: 'Q1:2026/Sales',
        ruleVersion: 'v1.0.0',
        repositoryOptions: repoOpts,
        process: processSpy,
      }),
      executeIdempotentUploadRun({
        file,
        sheetName: 'Q1:2026/Sales',
        ruleVersion: 'v1.0.0',
        repositoryOptions: repoOpts,
        process: processSpy,
      }),
    ]);

    expect(processSpy).toHaveBeenCalledTimes(1);
    expect(a.runRecord?.runId).toBe(b.runRecord?.runId);
    expect(a.runRecord?.runId).toBe(c.runRecord?.runId);
    expect([a.reused, b.reused, c.reused].filter(Boolean)).toHaveLength(2);

    // Sequential retry also reuses existing completed record
    const sequential = await executeIdempotentUploadRun({
      file,
      sheetName: 'Q1:2026/Sales',
      ruleVersion: 'v1.0.0',
      repositoryOptions: repoOpts,
      process: processSpy,
    });
    expect(sequential.reused).toBe(true);
    expect(processSpy).toHaveBeenCalledTimes(1);

    // Different ruleVersion creates a second run linked to the SAME single preserved original
    const v2 = await executeIdempotentUploadRun({
      file,
      sheetName: 'Q1:2026/Sales',
      ruleVersion: 'v2.0.0',
      repositoryOptions: repoOpts,
      process: async (preserved, ctx) =>
        makeSummary({
          runId: ctx.runId,
          datasetSha256: preserved.checksumSha256,
          ruleVersion: 'v2.0.0',
        }),
    });
    expect(v2.reused).toBe(false);
    expect(v2.deduplicatedOriginal).toBe(true);

    expect(await listPreservedFileMetadata(repoOpts)).toHaveLength(1);
    expect(await listPipelineRunRecords(repoOpts)).toHaveLength(2);
    expect(buildProcessingIdempotencyKey('abc', 'Q1:A', 'v1')).not.toBe(
      buildProcessingIdempotencyKey('abc', 'Q1/A', 'v1')
    );
  });

  it('rolls back failed processing cleanly without touching the original and succeeds on retry', async () => {
    const idb = new IDBFactory();
    const repoOpts = makeRepoOptions(idb, 'retry');
    const file = makeFile('flaky.csv', 'id,city\n10,Pune\n', 'text/csv');
    let attempts = 0;

    const first = await executeIdempotentUploadRun({
      file,
      sheetName: 'Sheet1',
      ruleVersion: 'v1.0.0',
      repositoryOptions: repoOpts,
      process: async () => {
        attempts++;
        throw new Error('Transient parse glitch');
      },
    });

    expect(attempts).toBe(1);
    expect(first.error?.message).toBe('Transient parse glitch');
    expect(first.runRecord?.status).toBe('failed');
    // Original metadata & blob remain intact
    expect(first.preservedRecord?.status).toBe('verified');
    const storedMeta = await getPreservedFileByChecksum(first.preservedRecord!.checksumSha256, repoOpts);
    expect(storedMeta?.storageKey).toBe(first.preservedRecord!.storageKey);

    // Retry succeeds in place using the SAME idempotencyKey (still 1 run record!)
    const retry = await executeIdempotentUploadRun({
      file,
      sheetName: 'Sheet1',
      ruleVersion: 'v1.0.0',
      repositoryOptions: repoOpts,
      process: async (preserved, ctx) => {
        attempts++;
        return makeSummary({
          runId: ctx.runId,
          datasetSha256: preserved.checksumSha256,
          ruleVersion: 'v1.0.0',
        });
      },
    });

    expect(attempts).toBe(2);
    expect(retry.error).toBeUndefined();
    expect(retry.runRecord?.status).toBe('completed');
    expect(retry.runRecord?.idempotencyKey).toBe(first.runRecord?.idempotencyKey);
    expect(await listPipelineRunRecords(repoOpts)).toHaveLength(1);
  });

  it('does not leave orphan metadata when preserveUploadedFile verification fails', async () => {
    const idb = new IDBFactory();
    const repoOpts = makeRepoOptions(idb, 'verify-rollback');
    const file = makeFile('corrupt.csv', 'id,city\n1,Indore\n', 'text/csv');

    await expect(
      executeIdempotentUploadRun({
        file,
        sheetName: 'Sheet1',
        ruleVersion: 'v1.0.0',
        repositoryOptions: repoOpts,
        preserveContext: {
          verifyReadBack: async () => ({ sizeMatches: true, checksumMatches: false }),
        },
        process: async () => makeSummary(),
      })
    ).rejects.toBeInstanceOf(PreserveFileError);

    expect(await listPreservedFileMetadata(repoOpts)).toHaveLength(0);
    expect(await listPipelineRunRecords(repoOpts)).toHaveLength(0);
    expect(await listPreservedOriginals({ indexedDB: idb, dbName: repoOpts.originalsDbName })).toHaveLength(0);
  });

  it('links legacy PipelineRunSummary records by checksum without modifying them', async () => {
    const idb = new IDBFactory();
    const repoOpts = makeRepoOptions(idb, 'legacy');
    const raw = new TextEncoder().encode('id,name\n1,Asha\n');
    const hash = await computeSha256FromBuffer(raw.buffer);

    await savePreservedFileMetadata(
      {
        storageKey: `${hash}.csv`,
        originalName: 'asha.csv',
        sanitizedName: 'asha.csv',
        mimeType: 'text/csv',
        sizeBytes: raw.byteLength,
        checksumSha256: hash,
        preservedAt: '2026-12-26T09:30:00.000Z',
        status: 'verified',
      },
      repoOpts
    );

    const legacySaved = [
      makeSummary({ runId: 'legacy-match', datasetSha256: hash, datasetName: 'asha.csv' }),
      makeSummary({ runId: 'legacy-other', datasetSha256: 'other-hash', datasetName: 'other.csv' }),
    ];

    const linked = await getLinkedRunsByChecksum(hash, legacySaved, repoOpts);
    expect(linked.original?.checksumSha256).toBe(hash);
    expect(linked.legacyRuns).toHaveLength(1);
    expect(linked.legacyRuns[0].runId).toBe('legacy-match');

    const promoted = await linkPipelineRunSummary(legacySaved[0], 'Sheet1', repoOpts);
    expect(promoted.storageKey).toBe(`${hash}.csv`);
    expect(promoted.checksumSha256).toBe(hash);
    expect(promoted.status).toBe('completed');
    // Original legacy object remains unaltered
    expect(legacySaved[0].runId).toBe('legacy-match');
  });
});
