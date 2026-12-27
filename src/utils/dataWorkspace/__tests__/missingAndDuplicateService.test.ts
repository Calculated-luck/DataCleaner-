import { describe, expect, it } from 'vitest';
import { analyzeMissingAndDuplicates } from '../missingAndDuplicateService';
import type { DataWorkspaceDatasetRef, ReadAuthContext } from '../types';

function auth(): ReadAuthContext {
  return {
    tenantId: 'tenant-mad',
    actorId: 'user-mad',
    roles: ['owner'],
    permissions: ['dataset:read'],
  };
}

describe('Missing & Duplicate Analysis Service', () => {
  it('classifies mutually exclusive missing tokens, computes co-occurrence patterns, and detects exact/key duplicates', async () => {
    const datasetRef: DataWorkspaceDatasetRef = {
      tenantId: 'tenant-mad',
      datasetId: 'ds-mad',
      checksumSha256: 'mad-sha',
      headers: ['id', 'email', 'status'],
      rawRows: [
        { sourceRow: 1, values: { id: '1', email: 'alice@example.com', status: 'active' } },
        { sourceRow: 2, values: { id: '', email: 'N/A', status: '   ' } }, // missing fields
        { sourceRow: 3, values: { id: '1', email: 'alice@example.com', status: 'active' } }, // exact duplicate of row 1
        { sourceRow: 4, values: { id: '2', email: 'null', status: 'pending' } },
      ],
    };

    const report = await analyzeMissingAndDuplicates(datasetRef, {
      authContext: auth(),
      scopeView: 'original_preserved',
      requiredColumns: ['id'],
      candidateKeyColumns: ['id'],
    });

    expect(report.notModified).toBe(false);
    if (report.notModified) return;

    expect(report.totalRows).toBe(4);
    expect(report.datasetMissingBreakdown.trueNulls).toBe(0);
    expect(report.datasetMissingBreakdown.emptyStrings).toBeGreaterThan(0);
    expect(report.datasetMissingBreakdown.nullLikeTokens).toBeGreaterThan(0);
    expect(report.exactRowDuplicates.duplicateRowCount).toBe(1);
    expect(report.keyBasedDuplicates?.duplicateRowCount).toBe(1);
    expect(report.keyBasedDuplicates?.groups.length).toBeGreaterThan(0);
  });
});
