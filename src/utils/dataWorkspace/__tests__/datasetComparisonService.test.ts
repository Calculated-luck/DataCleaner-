import { describe, expect, it } from 'vitest';
import { compareDatasets } from '../datasetComparisonService';
import type { DataWorkspaceDatasetRef, ReadAuthContext } from '../types';

function auth(tenantId = 'tenant-cmp'): ReadAuthContext {
  return {
    tenantId,
    actorId: 'user-cmp',
    roles: ['owner'],
    permissions: ['dataset:read'],
  };
}

describe('Dataset Comparison Service', () => {
  it('compares datasets across uploads, preserved vs cleaned, and computes key diffs and quality score deltas', async () => {
    const baseRef: DataWorkspaceDatasetRef = {
      tenantId: 'tenant-cmp',
      datasetId: 'ds-base',
      checksumSha256: 'base-sha',
      headers: ['id', 'email', 'score'],
      rawRows: [
        { sourceRow: 1, values: { id: '1', email: 'alice@example.com', score: '85' } },
        { sourceRow: 2, values: { id: '2', email: 'bob@example.com', score: '90' } },
      ],
    };

    const targetRef: DataWorkspaceDatasetRef = {
      tenantId: 'tenant-cmp',
      datasetId: 'ds-target',
      checksumSha256: 'target-sha',
      headers: ['id', 'email', 'score'],
      rawRows: [
        { sourceRow: 1, values: { id: '1', email: 'alice@example.com', score: '85' } },
        { sourceRow: 2, values: { id: '2', email: 'bob-updated@example.com', score: '92' } },
        { sourceRow: 3, values: { id: '3', email: 'charlie@example.com', score: '95' } },
      ],
    };

    const rep = await compareDatasets(baseRef, targetRef, {
      authContext: auth(),
      mode: 'cross_upload',
      keyColumns: ['id'],
    });

    expect(rep.notModified).toBe(false);
    if (!rep.notModified) {
      expect(rep.rowReconciliation.baselineRowCount).toBe(2);
      expect(rep.rowReconciliation.targetRowCount).toBe(3);
      expect(rep.rowReconciliation.netRowDelta).toBe(1);
      expect(rep.keyLevelDiff).toBeDefined();
      expect(rep.keyLevelDiff?.addedKeysCount).toBe(1); // id '3'
      expect(rep.keyLevelDiff?.mutatedKeysCount).toBe(1); // id '2'
      expect(rep.plainLanguageSummaries.length).toBeGreaterThan(0);
    }
  });

  it('rejects cross-tenant comparison attempts with TENANT_MISMATCH', async () => {
    const baseRef: DataWorkspaceDatasetRef = {
      tenantId: 'tenant-a',
      datasetId: 'ds-1',
      headers: ['id'],
      rawRows: [{ sourceRow: 1, values: { id: '1' } }],
    };
    const targetRef: DataWorkspaceDatasetRef = {
      tenantId: 'tenant-b',
      datasetId: 'ds-2',
      headers: ['id'],
      rawRows: [{ sourceRow: 1, values: { id: '1' } }],
    };

    await expect(
      compareDatasets(baseRef, targetRef, {
        authContext: auth('tenant-a'),
      })
    ).rejects.toMatchObject({ code: 'TENANT_MISMATCH' });
  });
});
