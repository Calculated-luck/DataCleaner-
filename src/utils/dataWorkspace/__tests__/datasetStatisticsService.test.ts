import { describe, expect, it } from 'vitest';
import {
  computeDatasetStatistics,
  type DataWorkspaceDatasetRef,
  type ReadAuthContext,
} from '../index';

function auth(tenantId = 'tenant-stats'): ReadAuthContext {
  return {
    tenantId,
    actorId: 'analyst-stats',
    roles: ['analyst'],
    permissions: ['dataset:read'],
  };
}

describe('Dataset Statistics & Column Profiling Service', () => {
  it('computes accurate numeric, text, date, and PII-redacted categorical stats across scoped views', async () => {
    const rawRows = [
      { sourceRow: 1, values: { amount: '10', joined: '2025-01-10', email: 'alice@example.com', dept: 'Sales' } },
      { sourceRow: 2, values: { amount: '12', joined: '2025-01-12T08:00:00Z', email: 'bob@example.com', dept: 'Sales' } },
      { sourceRow: 3, values: { amount: '14', joined: '13/01/2025', email: 'carol@example.com', dept: 'Ops' } },
      { sourceRow: 4, values: { amount: '15', joined: '04/05/2025', email: 'dave@example.com', dept: 'Sales' } },
      { sourceRow: 5, values: { amount: '100', joined: 'bad-date', email: 'erin@example.com', dept: 'N/A' } },
      { sourceRow: 6, values: { amount: '10', joined: '2025-01-10', email: 'alice@example.com', dept: 'Sales' } },
    ];

    const datasetRef: DataWorkspaceDatasetRef = {
      tenantId: 'tenant-stats',
      datasetId: 'ds-stats-1',
      checksumSha256: 'statsha256',
      headers: ['amount', 'joined', 'email', 'dept'],
      rawRows,
      processedRows: [
        ...rawRows.slice(0, 4).map((r) => ({
          sourceRow: r.sourceRow,
          status: 'cleaned' as const,
          originalValues: r.values,
          cleanedValues: r.values,
          issues: [],
          reasonCodes: [],
        })),
        {
          sourceRow: 5,
          status: 'quarantined' as const,
          originalValues: rawRows[4].values,
          cleanedValues: rawRows[4].values,
          issues: [{
            column: 'joined',
            code: 'INVALID_DATE',
            severity: 'invalid',
            rawValue: 'bad-date',
            message: 'bad date',
            autoFixable: false,
          }],
          reasonCodes: ['INVALID_DATE'],
        },
        {
          sourceRow: 6,
          status: 'cleaned' as const,
          originalValues: rawRows[5].values,
          cleanedValues: rawRows[5].values,
          issues: [],
          reasonCodes: [],
        },
      ],
    };

    const originalReport = await computeDatasetStatistics(datasetRef, {
      authContext: auth(),
      scopeView: 'original_preserved',
    });

    expect(originalReport.scopeView).toBe('original_preserved');
    expect(originalReport.totalRows).toBe(6);
    expect(originalReport.exactDuplicateGroupCount).toBe(1);
    expect(originalReport.exactDuplicateRowCount).toBe(1);
    expect(originalReport.quarantineCount).toBe(1);

    const amountCol = originalReport.columns.find((c) => c.column === 'amount')!;
    expect(amountCol.numeric?.min).toBe(10);
    expect(amountCol.numeric?.max).toBe(100);
    expect(amountCol.numeric?.iqrOutlierCount).toBeGreaterThanOrEqual(1);

    const emailCol = originalReport.columns.find((c) => c.column === 'email')!;
    expect(emailCol.isSensitiveColumn).toBe(true);
    expect(emailCol.categoricalBoolean?.topValues.every((v) => v.redacted)).toBe(true);
    expect(JSON.stringify(emailCol)).not.toContain('alice@example.com');

    const dateCol = originalReport.columns.find((c) => c.column === 'joined')!;
    expect(dateCol.dateTime?.formatAnomalies.ambiguousSlashCount).toBe(1);
    expect(dateCol.dateTime?.formatAnomalies.mixedFormatCount).toBeGreaterThan(0);
    expect(dateCol.dateTime?.timezoneAnomalies.mixedOffsets).toBe(true);

    const deptCol = originalReport.columns.find((c) => c.column === 'dept')!;
    expect(deptCol.nullLikeTokenCount).toBe(1);

    const quarantinedReport = await computeDatasetStatistics(datasetRef, {
      authContext: auth(),
      scopeView: 'quarantined',
    });
    expect(quarantinedReport.totalRows).toBe(1);
  });

  it('handles zero-row, single-row, constant-column, and zero-IQR edge cases safely without NaN', async () => {
    const emptyRef: DataWorkspaceDatasetRef = {
      tenantId: 'tenant-stats',
      headers: ['x'],
      rawRows: [],
      schemaRules: [{
        column: 'x',
        expectedType: 'number',
        required: false,
        unique: false,
        allowNegative: true,
        casingMode: 'none',
        trimWhitespace: true,
      }],
    };
    const emptyReport = await computeDatasetStatistics(emptyRef, {
      authContext: auth(),
      scopeView: 'original_preserved',
    });
    expect(emptyReport.totalRows).toBe(0);
    expect(emptyReport.columns[0].numeric?.mean).toBeNull();
    expect(emptyReport.columns[0].numeric?.stdDevSample).toBeNull();

    const constantRef: DataWorkspaceDatasetRef = {
      tenantId: 'tenant-stats',
      headers: ['val'],
      rawRows: [
        { sourceRow: 1, values: { val: '42' } },
        { sourceRow: 2, values: { val: '42' } },
        { sourceRow: 3, values: { val: '42' } },
        { sourceRow: 4, values: { val: '42' } },
      ],
    };
    const constReport = await computeDatasetStatistics(constantRef, {
      authContext: auth(),
      scopeView: 'original_preserved',
    });
    const num = constReport.columns[0].numeric!;
    expect(num.min).toBe(42);
    expect(num.max).toBe(42);
    expect(num.iqr).toBe(0);
    expect(num.iqrOutlierCount).toBe(0);
    expect(num.zScoreOutlierCount).toBe(0);
    expect(num.stdDevPopulation).toBe(0);
  });

  it('enforces wide-dataset sampling bounds and high-cardinality estimates', async () => {
    const rows = Array.from({ length: 40 }, (_, i) => ({
      sourceRow: i + 1,
      values: {
        c1: `item-${i}`,
        c2: String(i),
        c3: 'static',
      },
    }));

    const report = await computeDatasetStatistics(
      {
        tenantId: 'tenant-stats',
        headers: ['c1', 'c2', 'c3'],
        rawRows: rows,
      },
      {
        authContext: auth(),
        scopeView: 'original_preserved',
        maxSampleRows: 15,
        maxColumns: 2,
        cardinalityThreshold: 10,
      }
    );

    expect(report.sampling.sampled).toBe(true);
    expect(report.sampling.sampleSize).toBe(15);
    expect(report.sampling.totalRows).toBe(40);
    expect(report.sampling.profiledColumns).toBe(2);
    expect(report.sampling.skippedColumns).toEqual(['c3']);
    expect(report.columns[0].cardinalityIsEstimate).toBe(true);
  });

  it('denies unauthorized cross-tenant statistics queries', async () => {
    await expect(
      computeDatasetStatistics(
        { tenantId: 'tenant-stats', headers: ['a'], rawRows: [] },
        { authContext: auth('wrong-tenant') }
      )
    ).rejects.toMatchObject({ code: 'TENANT_MISMATCH' });
  });
});
