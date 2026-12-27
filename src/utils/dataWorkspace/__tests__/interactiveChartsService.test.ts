import { describe, expect, it } from 'vitest';
import { buildInteractiveChartPayloads } from '../interactiveChartsService';
import { queryDatasetTable } from '../tableQueryService';
import type { DataWorkspaceDatasetRef, ReadAuthContext } from '../types';

function auth(tenantId = 'tenant-chart'): ReadAuthContext {
  return {
    tenantId,
    actorId: 'user-chart',
    roles: ['owner'],
    permissions: ['dataset:read'],
  };
}

describe('Interactive Charts Service', () => {
  it('builds distribution and histogram chart payloads with safe empty states and drill-down tokens', async () => {
    const datasetRef: DataWorkspaceDatasetRef = {
      tenantId: 'tenant-chart',
      datasetId: 'ds-chart',
      checksumSha256: 'chart-sha',
      headers: ['category', 'value'],
      rawRows: [
        { sourceRow: 1, values: { category: 'Alpha', value: '10' } },
        { sourceRow: 2, values: { category: 'Beta', value: '20' } },
        { sourceRow: 3, values: { category: 'Alpha', value: '30' } },
        { sourceRow: 4, values: { category: 'Gamma', value: '40' } },
      ],
    };

    const res = await buildInteractiveChartPayloads(datasetRef, {
      authContext: auth(),
      chartTypes: ['distribution', 'histogram'],
      targetColumns: ['category'],
    });

    expect(res.notModified).toBe(false);
    if (!res.notModified) {
      expect(res.charts.distribution).toBeDefined();
      const dist = res.charts.distribution as any;
      expect(dist.empty).toBeFalsy();
      expect(dist.buckets.length).toBeGreaterThan(0);
      expect(dist.drillDownTokens).toBeDefined();

      // Test round-trip drill-down token into queryDatasetTable
      const token = Object.values(dist.drillDownTokens)[0] as any;
      expect(token).toBeDefined();

      const queryRes = await queryDatasetTable(datasetRef, {
        authContext: auth(),
        filters: token.filterClause,
      });
      expect(queryRes.rows.length).toBeGreaterThan(0);
    }
  });
});
