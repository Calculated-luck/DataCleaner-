import { describe, expect, it } from 'vitest';
import { createDataWorkspaceFacade } from '../index';
import { executeRulesSafely } from '../../rulesEngine';
import type { DataWorkspaceDatasetRef, ReadAuthContext } from '../types';

import { computeSha256FromText } from '../../hash';

function auth(tenantId = 'tenant-e2e'): ReadAuthContext {
  return {
    tenantId,
    actorId: 'user-e2e',
    roles: ['owner'],
    permissions: ['dataset:read'],
  };
}

describe('Analytics Phase End-to-End Integration', () => {
  it('runs preserve upload -> execute rules -> compare datasets -> build charts -> generate insights -> profiling report', async () => {
    const rawCsvText = 'id,email,score\n1,alice@example.com,85';
    const sha = await computeSha256FromText(rawCsvText);
    const datasetRef: DataWorkspaceDatasetRef = {
      tenantId: 'tenant-e2e',
      datasetId: 'ds-e2e',
      checksumSha256: sha,
      headers: ['id', 'email', 'score'],
      rawRows: [
        { sourceRow: 1, values: { id: '1', email: 'alice@example.com', score: '85' } },
        { sourceRow: 2, values: { id: '2', email: 'invalid-email', score: 'abc' } },
        { sourceRow: 3, values: { id: '1', email: 'alice@example.com', score: '85' } }, // exact duplicate
      ],
      preservedFileBytes: new TextEncoder().encode(rawCsvText).buffer,
    };

    const facade = createDataWorkspaceFacade();

    // 1. Execute rules safely
    const execRes = await executeRulesSafely({
      rows: datasetRef.rawRows!,
      headers: datasetRef.headers,
      checksumSha256: datasetRef.checksumSha256,
    }, {
      rules: [],
      schemaRules: [
        { column: 'id', expectedType: 'integer', required: true, unique: true },
        { column: 'email', expectedType: 'email', required: true },
        { column: 'score', expectedType: 'integer', required: true },
      ],
      cleaningRules: {
        version: 'v1.0.0',
        label: 'Test Rules',
        trimWhitespace: true,
        normalizeNullTokens: true,
        deduplicateExactRows: true,
      },
    } as any);

    const cleanedDatasetRef: DataWorkspaceDatasetRef = {
      ...datasetRef,
      executionResult: execRes,
    };

    // 2. Compare baseline vs cleaned dataset
    const comp = await facade.comparison.compareDatasets(datasetRef, cleanedDatasetRef, {
      authContext: auth(),
      mode: 'preserved_vs_cleaned',
      keyColumns: ['id'],
    });
    expect(comp.notModified).toBe(false);

    // 3. Build interactive chart payloads
    const charts = await facade.charts.buildInteractiveChartPayloads(cleanedDatasetRef, {
      authContext: auth(),
      chartTypes: ['distribution', 'histogram'],
    });
    expect(charts.notModified).toBe(false);

    // 4. Generate AI data insights
    const insights = await facade.aiInsights.generateAiDataInsights(cleanedDatasetRef, {
      authContext: auth(),
    });
    expect(insights.insights.length).toBeGreaterThan(0);

    // 5. Generate versioned profiling report
    const { report } = await facade.profilingReports.generateProfilingReport(cleanedDatasetRef, {
      authContext: auth(),
      baselineDatasetRef: datasetRef,
    });
    expect(report.reportId).toBeDefined();
    expect(report.comparisonDelta).toBeDefined();
  });
});
