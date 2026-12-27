import { describe, expect, it } from 'vitest';
import { analyzeMissingAndDuplicates } from '../missingAndDuplicateService';
import { computeDataQualityScore } from '../dataQualityScoreService';
import { compareCleanedDataState } from '../cleanedStateComparisonService';
import type { DataWorkspaceDatasetRef, ReadAuthContext } from '../types';

function auth(tenantId = 'tenant-int-q'): ReadAuthContext {
  return {
    tenantId,
    actorId: 'user-int',
    roles: ['owner'],
    permissions: ['dataset:read'],
  };
}

describe('Quality Analysis & Caching Integration', () => {
  it('supports snapshot cache hits, conditional ifNoneMatch 304, cross-tenant isolation, and complete metric reconciliation', async () => {
    const datasetRef: DataWorkspaceDatasetRef = {
      tenantId: 'tenant-int-q',
      datasetId: 'ds-int-q',
      checksumSha256: 'int-sha',
      headers: ['id', 'email'],
      rawRows: [
        { sourceRow: 1, values: { id: '1', email: 'alice@example.com' } },
        { sourceRow: 2, values: { id: '2', email: '' } },
      ],
    };

    // 1. Initial compute
    const rep1 = await analyzeMissingAndDuplicates(datasetRef, {
      authContext: auth(),
    });
    expect(rep1.notModified).toBe(false);
    if (rep1.notModified) return;

    expect(rep1.cacheHit).toBe(false);
    expect(rep1.etag).toBeDefined();

    // 2. Conditional read with matching ifNoneMatch -> notModified: true
    const rep1Cached = await analyzeMissingAndDuplicates(datasetRef, {
      authContext: auth(),
      ifNoneMatch: rep1.etag,
    });
    expect(rep1Cached.notModified).toBe(true);
    if (rep1Cached.notModified) {
      expect(rep1Cached.etag).toBe(rep1.etag);
    }

    // 3. Cross-tenant isolation check (fails closed with TENANT_MISMATCH)
    await expect(
      analyzeMissingAndDuplicates(datasetRef, {
        authContext: auth('tenant-evil'),
      })
    ).rejects.toMatchObject({ code: 'TENANT_MISMATCH' });

    // 4. Quality score & comparison end-to-end
    const scoreRep = await computeDataQualityScore(datasetRef, {
      authContext: auth(),
    });
    expect(scoreRep.notModified).toBe(false);
    if (!scoreRep.notModified) {
      expect(scoreRep.overallScore).toBeGreaterThan(0);
    }

    const compRep = await compareCleanedDataState(datasetRef, {
      authContext: auth(),
    });
    expect(compRep.notModified).toBe(false);
    if (!compRep.notModified) {
      expect(compRep.reconciliation.originalRowCount).toBe(2);
    }
  });
});
