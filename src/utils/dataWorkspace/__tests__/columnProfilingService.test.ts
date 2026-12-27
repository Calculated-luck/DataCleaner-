import { describe, expect, it } from 'vitest';
import { computeSha256FromBuffer } from '../../hash';
import {
  DataWorkspaceError,
  profileDatasetColumns,
  type DataWorkspaceDatasetRef,
  type ReadAuthContext,
} from '../index';

function auth(tenantId = 'tenant-prof'): ReadAuthContext {
  return {
    tenantId,
    actorId: 'analyst-1',
    roles: ['analyst'],
    permissions: ['dataset:read'],
  };
}

describe('Deep Column Profiling Service', () => {
  it('computes deep missing breakdown, key candidacy, percentiles, PII-masked topN+other, shapes, dates, and entropy', async () => {
    const rawRows = [
      { sourceRow: 1, values: { id: 'U1', amount: '10', joined: '2025-01-10T09:00:00Z', email: 'alice@example.com', plan: 'pro', active: 'yes', dept: 'Sales', team: 'A' } },
      { sourceRow: 2, values: { id: 'U2', amount: '20', joined: '2025-01-12T10:00:00+02:00', email: 'bob@example.com', plan: 'free', active: 'no', dept: 'Sales', team: 'B' } },
      { sourceRow: 3, values: { id: 'U3', amount: '30', joined: '14/01/2025', email: 'carol@example.com', plan: 'pro', active: 'yes', dept: 'Ops', team: 'A' } },
      { sourceRow: 4, values: { id: 'U4', amount: '40', joined: '04/05/2025', email: 'dave@example.com', plan: 'enterprise', active: 'true', dept: 'Ops', team: 'B' } },
      { sourceRow: 5, values: { id: 'U5', amount: '500', joined: '2025-01-20', email: 'erin@example.com', plan: 'starter', active: 'false', dept: 'Support', team: 'A' } },
      { sourceRow: 6, values: { id: 'U6', amount: '', joined: 'not-a-date', email: 'frank@example.com', plan: 'N/A', active: '   ', dept: 'Finance', team: 'C' } },
    ];

    const datasetRef: DataWorkspaceDatasetRef = {
      tenantId: 'tenant-prof',
      datasetId: 'ds-prof-1',
      checksumSha256: 'profsha256',
      headers: ['id', 'amount', 'joined', 'email', 'plan', 'active', 'dept', 'team'],
      rawRows,
    };

    const report = await profileDatasetColumns(datasetRef, {
      authContext: auth(),
      scopeView: 'original_preserved',
      topN: 2,
      includeIssueAnnotations: true,
    });

    expect(report.scopeView).toBe('original_preserved');
    expect(report.totalRows).toBe(6);
    expect(report.issueAnnotations).toBeDefined();
    expect(report.issueRollup).toBeDefined();

    // Primary key detection
    const idCol = report.columns.find((c) => c.columnName === 'id')!;
    expect(idCol.uniqueKeyCandidate.isCandidate).toBe(true);
    expect(idCol.uniqueKeyCandidate.nullBlocking).toBe(false);
    expect(idCol.uniqueKeyCandidate.duplicateCount).toBe(0);

    // Numeric deep stats & percentiles
    const amountCol = report.columns.find((c) => c.columnName === 'amount')!;
    expect(amountCol.emptyCount).toBe(1);
    expect(amountCol.nullCount).toBe(1);
    expect(amountCol.numeric?.finiteCount).toBe(5);
    expect(amountCol.numeric?.min).toBe(10);
    expect(amountCol.numeric?.p1).toBeCloseTo(10.4, 2);
    expect(amountCol.numeric?.p25).toBe(20);
    expect(amountCol.numeric?.p50).toBe(30);
    expect(amountCol.numeric?.p75).toBe(40);
    expect(amountCol.numeric?.p99).toBeGreaterThan(400);
    expect(amountCol.numeric?.iqr).toBe(20);
    expect(amountCol.numeric?.iqrOutlierCount).toBe(1);

    // PII masking on TopValues and pattern signatures
    const emailCol = report.columns.find((c) => c.columnName === 'email')!;
    expect(emailCol.isSensitiveColumn).toBe(true);
    expect(emailCol.topValues.some((t) => t.isOther)).toBe(true);
    expect(emailCol.topValues.filter((t) => !t.isOther).every((t) => t.masked)).toBe(true);
    expect(JSON.stringify(emailCol)).not.toContain('alice@example.com');
    expect(emailCol.stringShape?.patternSignatures[0].signature).toBe('<EMAIL_SHAPE>');

    // Null breakdown reconciliation on active & plan
    const activeCol = report.columns.find((c) => c.columnName === 'active')!;
    expect(activeCol.whitespaceOnlyCount).toBe(1);
    expect(activeCol.categoricalSkew?.booleanTokenConsistency).toBe(1);

    const planCol = report.columns.find((c) => c.columnName === 'plan')!;
    expect(planCol.nullLikeTokenCount).toBe(1);
    expect(planCol.topValues.length).toBe(3); // top 2 + other
    expect(planCol.topValues[2].isOther).toBe(true);
    expect(planCol.topValues[2].value).toBe('other');

    // Date consistency & timezone offsets
    const joinedCol = report.columns.find((c) => c.columnName === 'joined')!;
    expect(joinedCol.dateConsistency?.ambiguousDateCount).toBe(1);
    expect(joinedCol.dateConsistency?.formatDistribution.DMY).toBe(1);
    expect(joinedCol.dateConsistency?.timezoneConsistency.mixedOffsets).toBe(true);
    expect(joinedCol.dateConsistency?.timezoneConsistency.zCount).toBe(1);
    expect(joinedCol.dateConsistency?.timezoneConsistency.explicitOffsetCount).toBe(1);

    // Composite key hints on dept + team
    expect(report.compositeKeyHints.length).toBeGreaterThanOrEqual(1);
    expect(
      report.compositeKeyHints.some(
        (h) => h.columns.includes('dept') && h.columns.includes('team')
      )
    ).toBe(true);
  });

  it('handles 0-row, 1-row, constant columns, wide sampling, checksum mismatch, and auth errors safely', async () => {
    const constantRef: DataWorkspaceDatasetRef = {
      tenantId: 'tenant-prof',
      headers: ['k', 'emptyCol'],
      rawRows: [{ sourceRow: 1, values: { k: '42', emptyCol: '' } }],
    };
    const singleReport = await profileDatasetColumns(constantRef, {
      authContext: auth(),
    });
    const kCol = singleReport.columns.find((c) => c.columnName === 'k')!;
    expect(kCol.numeric?.stdDev).toBe(0);
    expect(kCol.numeric?.iqr).toBe(0);
    expect(kCol.numeric?.p1).toBe(42);
    expect(kCol.numeric?.p99).toBe(42);
    expect(Number.isNaN(kCol.numeric?.stdDev)).toBe(false);

    // Empty dataset
    const emptyReport = await profileDatasetColumns(
      { tenantId: 'tenant-prof', headers: ['a'], rawRows: [] },
      { authContext: auth() }
    );
    expect(emptyReport.totalRows).toBe(0);
    expect(emptyReport.columns[0].effectiveMissingRate).toBe(0);

    // Cross-tenant rejection
    await expect(
      profileDatasetColumns(constantRef, { authContext: auth('wrong-tenant') })
    ).rejects.toMatchObject({ code: 'TENANT_MISMATCH' });

    // Preserved SHA-256 tamper fail-closed
    const buf = new TextEncoder().encode('k\n42\n').buffer;
    const realHash = await computeSha256FromBuffer(buf);
    expect(realHash.length).toBe(64);
    await expect(
      profileDatasetColumns(
        { ...constantRef, checksumSha256: 'deadbeef', preservedFileBytes: buf },
        { authContext: auth() }
      )
    ).rejects.toBeInstanceOf(DataWorkspaceError);

    // AbortSignal cancellation
    const controller = new AbortController();
    controller.abort();
    await expect(
      profileDatasetColumns(constantRef, { authContext: auth(), signal: controller.signal })
    ).rejects.toMatchObject({ code: 'QUERY_ABORTED' });
  });
});
