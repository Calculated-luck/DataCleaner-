import { describe, expect, it } from 'vitest';
import { computeDataQualityScore, getQualityScoreHistory, recordQualityScoreHistory } from '../dataQualityScoreService';
import type { DataWorkspaceDatasetRef, ReadAuthContext } from '../types';

function auth(): ReadAuthContext {
  return {
    tenantId: 'tenant-dqs',
    actorId: 'user-dqs',
    roles: ['owner'],
    permissions: ['dataset:read'],
  };
}

describe('Data Quality Score Service & History', () => {
  it('computes deterministic 0..100 scores across 5 dimensions, rejects invalid weights, and records history', async () => {
    const datasetRef: DataWorkspaceDatasetRef = {
      tenantId: 'tenant-dqs',
      datasetId: 'ds-dqs',
      checksumSha256: 'dqs-sha',
      headers: ['id', 'score'],
      rawRows: [
        { sourceRow: 1, values: { id: '1', score: '95' } },
        { sourceRow: 2, values: { id: '2', score: '88' } },
      ],
    };

    // Invalid weights test
    await expect(
      computeDataQualityScore(datasetRef, {
        authContext: auth(),
        weights: { completeness: 0.5, validity: 0.1, uniqueness: 0.1, consistency: 0.1, schema_conformance: 0.1 }, // sum = 0.9 != 1.0
      })
    ).rejects.toMatchObject({ code: 'INVALID_WEIGHTS' });

    const report = await computeDataQualityScore(datasetRef, {
      authContext: auth(),
    });

    expect(report.notModified).toBe(false);
    if (report.notModified) return;

    expect(report.overallScore).toBeGreaterThanOrEqual(0);
    expect(report.overallScore).toBeLessThanOrEqual(100);
    expect(report.grade).toBeDefined();
    expect(report.dimensions.length).toBe(5);

    // History ledger round-trip
    const historyEntry = await recordQualityScoreHistory({
      tenantId: 'tenant-dqs',
      datasetId: 'ds-dqs',
      checksumSha256: 'dqs-sha',
      ruleSetVersion: 'v1.0.0',
      runId: 'RUN-100',
      schemaVersion: 'v1.0.0',
      scopeView: 'current_cleaned',
      timestamp: new Date().toISOString(),
      overallScore: report.overallScore,
      grade: report.grade,
      dimensionScores: {
        completeness: report.dimensionMap.completeness.score,
        validity: report.dimensionMap.validity.score,
        uniqueness: report.dimensionMap.uniqueness.score,
        consistency: report.dimensionMap.consistency.score,
        schema_conformance: report.dimensionMap.schema_conformance.score,
      },
    }, 'scope-dqs');

    expect(historyEntry.entryId).toBeDefined();
    const historyList = await getQualityScoreHistory('scope-dqs');
    expect(historyList.length).toBe(1);
    expect(historyList[0].overallScore).toBe(report.overallScore);
  });
});
