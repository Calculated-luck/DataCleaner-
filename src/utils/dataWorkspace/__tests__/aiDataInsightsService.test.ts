import { describe, expect, it } from 'vitest';
import { generateAiDataInsights } from '../aiDataInsightsService';
import type { DataWorkspaceDatasetRef, ReadAuthContext } from '../types';
import type { InsightProviderAdapter, DataInsightItem } from '../analyticsPhaseTypes';

function auth(tenantId = 'tenant-ins'): ReadAuthContext {
  return {
    tenantId,
    actorId: 'user-ins',
    roles: ['owner'],
    permissions: ['dataset:read'],
  };
}

describe('AI Data Insights Service', () => {
  it('generates heuristic fallback insights when no provider is supplied', async () => {
    const datasetRef: DataWorkspaceDatasetRef = {
      tenantId: 'tenant-ins',
      datasetId: 'ds-ins',
      checksumSha256: 'ins-sha',
      headers: ['id', 'email'],
      rawRows: [
        { sourceRow: 1, values: { id: '1', email: 'alice@example.com' } },
        { sourceRow: 2, values: { id: '2', email: '' } },
      ],
    };

    const res = await generateAiDataInsights(datasetRef, {
      authContext: auth(),
    });

    expect(res.source).toBe('heuristic_fallback');
    expect(res.insights.length).toBeGreaterThan(0);
    expect(res.insights[0].metricRefs.length).toBeGreaterThan(0);
  });

  it('validates provider adapter insights and rejects ungrounded insights', async () => {
    const datasetRef: DataWorkspaceDatasetRef = {
      tenantId: 'tenant-ins',
      datasetId: 'ds-ins',
      checksumSha256: 'ins-sha',
      headers: ['id', 'email'],
      rawRows: [
        { sourceRow: 1, values: { id: '1', email: 'alice@example.com' } },
      ],
    };

    const mockAdapter: InsightProviderAdapter = {
      async generateInsights() {
        return [
          {
            insightId: 'fake-1',
            category: 'skew_hotspot',
            title: 'Valid Grounded Insight',
            rationale: 'Missing data in dataset.',
            severity: 'warning',
            confidence: 0.9,
            estimatedAffectedRows: 1,
            metricRefs: [
              {
                metricId: 'metric_total_missing',
                sourceReport: 'analyzeMissingAndDuplicates',
                observedValue: 0,
                unit: 'cells',
              },
            ],
          },
          {
            insightId: 'fake-2',
            category: 'skew_hotspot',
            title: 'Hallucinated Ungrounded Insight',
            rationale: 'Bad metric ref.',
            severity: 'critical',
            confidence: 0.5,
            estimatedAffectedRows: 9999, // exceeds totalRows (1)
            metricRefs: [
              {
                metricId: 'unknown_metric_id',
                sourceReport: 'fake',
                observedValue: 100,
              },
            ],
          },
        ];
      },
    };

    const res = await generateAiDataInsights(datasetRef, {
      authContext: auth(),
      providerAdapter: mockAdapter,
    });

    expect(res.source).toBe('ai_provider');
    // Only valid grounded insight should survive filtering
    expect(res.insights.length).toBe(1);
    expect(res.insights[0].insightId).toBe('fake-1');
  });
});
