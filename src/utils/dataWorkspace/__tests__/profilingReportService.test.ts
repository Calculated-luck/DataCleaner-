import { describe, expect, it } from 'vitest';
import {
  generateProfilingReport,
  getProfilingReport,
  cleanupExpiredProfilingArtifacts,
} from '../profilingReportService';
import type { DataWorkspaceDatasetRef, ReadAuthContext } from '../types';

function auth(tenantId = 'tenant-rep'): ReadAuthContext {
  return {
    tenantId,
    actorId: 'user-rep',
    roles: ['owner'],
    permissions: ['dataset:read'],
  };
}

describe('Profiling Report Service & TTL Artifacts', () => {
  it('generates versioned profiling report with checksummed artifacts and supports idempotency and TTL cleanup', async () => {
    const datasetRef: DataWorkspaceDatasetRef = {
      tenantId: 'tenant-rep',
      datasetId: 'ds-rep',
      checksumSha256: 'rep-sha',
      headers: ['id', 'email'],
      rawRows: [
        { sourceRow: 1, values: { id: '1', email: 'alice@example.com' } },
        { sourceRow: 2, values: { id: '2', email: 'bob@example.com' } },
      ],
    };

    const { report, artifacts } = await generateProfilingReport(datasetRef, {
      authContext: auth(),
      ttlMs: 60_000,
    });

    expect(report.reportId).toBeDefined();
    expect(report.checksumSha256).toBe('rep-sha');
    expect(artifacts.length).toBe(2);
    expect(artifacts[0].checksumSha256).toBeDefined();

    // Idempotent retrieval (replayed: true)
    const { report: reportReplayed } = await generateProfilingReport(datasetRef, {
      authContext: auth(),
      ttlMs: 60_000,
    });
    expect(reportReplayed.reportId).toBe(report.reportId);
    expect(reportReplayed.replayed).toBe(true);

    // Get report by ID
    const fetched = await getProfilingReport(report.reportId, auth());
    expect(fetched.reportId).toBe(report.reportId);

    // Cleanup expired (simulating expired with -1 ttlMs)
    const { report: expiredRep } = await generateProfilingReport(datasetRef, {
      authContext: auth(),
      ttlMs: -1, // already expired
      forceRegenerate: true,
    });

    // Fetching expired report throws ARTIFACT_EXPIRED
    await expect(getProfilingReport(expiredRep.reportId, auth())).rejects.toThrow(/ARTIFACT_EXPIRED/);

    const cleanup = cleanupExpiredProfilingArtifacts(Date.now());
    expect(cleanup.removedCount).toBeGreaterThan(0);
  });
});
