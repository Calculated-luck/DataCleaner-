import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { linkPipelineRunSummary, savePreservedFileMetadata } from '../fileRepository';
import { preserveUploadedFile } from '../preserveUploadedFile';
import {
  clearTemporaryArtifactsAndCache,
  deletePreservedSession,
  getStorageUsageSummary,
  listLocalSessions,
  loadPreservedSessionFile,
  runStorageReconciliation,
} from '../sessionStorageManager';
import type { PipelineRunSummary } from '../../types/pipeline';

function createMemoryStorage(initial: Record<string, string> = {}): Storage {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

describe('sessionStorageManager', () => {
  it('lists preserved sessions with linked run metadata, resumes files, reconciles, and deletes cleanly', async () => {
    const idb = new IDBFactory();
    const originalsDbName = `orig-${Date.now()}-${Math.random()}`;
    const repositoryDbName = `repo-${Date.now()}-${Math.random()}`;
    const opts = { indexedDB: idb, originalsDbName, repositoryDbName };

    const csv = 'id,name\n1,Alice\n2,Bob\n';
    const file = new File([csv], 'orders_test.csv', { type: 'text/csv' });

    const preserved = await preserveUploadedFile(file, {
      indexedDB: idb,
      dbName: originalsDbName,
      sanitizedName: 'orders_test.csv',
      extension: 'csv',
      mimeType: 'text/csv',
    });

    await savePreservedFileMetadata(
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
      { indexedDB: idb, dbName: repositoryDbName }
    );

    const summary: PipelineRunSummary = {
      runId: 'run-1',
      timestamp: '2026-03-25T10:00:00.000Z',
      datasetName: 'orders_test.csv',
      datasetSha256: preserved.checksumSha256,
      ruleVersion: 'v1.0.0',
      totalRows: 4,
      cleanedCount: 3,
      overrideCount: 0,
      quarantinedCount: 1,
      excludedCount: 0,
      deduplicatedCount: 0,
      auditEventCount: 1,
      beforeCompletenessPct: 75,
      afterCompletenessPct: 100,
      issueCountsBefore: {},
      outputFingerprint: 'abc123',
      ruleConfig: {} as PipelineRunSummary['ruleConfig'],
      schemaSnapshot: [],
    };

    await linkPipelineRunSummary(summary, 'Sheet1', {
      indexedDB: idb,
      dbName: repositoryDbName,
    });

    // List
    const sessions = await listLocalSessions(opts);
    expect(sessions).toHaveLength(1);
    expect(sessions[0].fileName).toBe('orders_test.csv');
    expect(sessions[0].checksumSha256).toBe(preserved.checksumSha256);
    expect(sessions[0].qualityScore).toBe(75);
    expect(sessions[0].blobAvailable).toBe(true);

    // Resume
    const resumed = await loadPreservedSessionFile(preserved.storageKey, opts);
    expect(resumed).not.toBeNull();
    expect(resumed?.name).toBe('orders_test.csv');
    expect(await resumed?.text()).toBe(csv);

    // Reconcile
    const report = await runStorageReconciliation(opts);
    expect(report.skipped).toBe(false);
    expect(report.ok).toBe(true);
    expect(report.healthyCount).toBe(1);

    // Delete
    await deletePreservedSession(preserved.storageKey, opts);
    const afterDelete = await listLocalSessions(opts);
    expect(afterDelete).toHaveLength(0);
  });

  it('handles navigator.storage.estimate() supported and fallback states safely', async () => {
    const supported = await getStorageUsageSummary({
      storageManager: {
        estimate: async () => ({ usage: 5120, quota: 10240 }),
      },
    });
    expect(supported).toEqual({
      supported: true,
      usageBytes: 5120,
      quotaBytes: 10240,
      percentUsed: 50,
    });

    const unsupported = await getStorageUsageSummary({ storageManager: null });
    expect(unsupported.supported).toBe(false);
    expect(unsupported.usageBytes).toBeNull();

    const failing = await getStorageUsageSummary({
      storageManager: {
        estimate: async () => {
          throw new Error('blocked');
        },
      },
    });
    expect(failing.supported).toBe(false);
  });

  it('clears temporary cache keys while keeping theme, presets, and preserved originals untouched', () => {
    const ls = createMemoryStorage({
      'cleandata-saved-runs-v1': '[{"runId":"1"}]',
      'cleandata-cache-profile': '{}',
      'cleandata_temp_preview': 'tmp',
      'cleandata-theme': 'dark',
      'cleandata-rule-presets-v1': '[{"name":"Custom"}]',
    });
    const ss = createMemoryStorage({ draft: 'abc', view: 'data' });

    const result = clearTemporaryArtifactsAndCache({
      localStorage: ls,
      sessionStorage: ss,
    });

    expect(result.preservedFilesUntouched).toBe(true);
    expect(result.clearedLocalStorageKeys.sort()).toEqual([
      'cleandata-cache-profile',
      'cleandata-saved-runs-v1',
      'cleandata_temp_preview',
    ]);
    expect(result.clearedSessionStorageKeys).toBe(2);

    // Non-temporary preferences remain intact
    expect(ls.getItem('cleandata-theme')).toBe('dark');
    expect(ls.getItem('cleandata-rule-presets-v1')).toBe('[{"name":"Custom"}]');
    expect(ss.length).toBe(0);
  });
});
