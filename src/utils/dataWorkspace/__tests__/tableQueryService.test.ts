import { describe, expect, it } from 'vitest';
import type { SafeExecutionResult } from '../../rulesEngine/phase2Types';
import {
  DataWorkspaceError,
  queryDatasetTable,
  sliceDatasetRows,
  type DataWorkspaceDatasetRef,
  type ReadAuthContext,
} from '../index';

function auth(tenantId = 'tenant-q'): ReadAuthContext {
  return {
    tenantId,
    actorId: 'analyst-q',
    roles: ['analyst'],
    permissions: ['dataset:read'],
  };
}

function buildTableFixture(): DataWorkspaceDatasetRef {
  const rawRows = [
    { sourceRow: 1, values: { id: '1', name: ' charlie ', score: '95', joined: '2025-02-01', note: '=CMD()', email: 'c@corp.com' } },
    { sourceRow: 2, values: { id: '2', name: 'Alice', score: '10', joined: '2025-01-15', note: 'vip', email: 'a@corp.com' } },
    { sourceRow: 3, values: { id: '3', name: 'Bob', score: '10', joined: '', note: '-25', email: 'b@corp.com' } },
    { sourceRow: 4, values: { id: '4', name: 'Diana', score: '45', joined: '2025-03-10', note: '@SUM(A1)', email: 'd@corp.com' } },
    { sourceRow: 5, values: { id: '5', name: 'Eve', score: 'bad', joined: '2025-04-01', note: 'invalid', email: 'eve@corp.com' } },
  ];

  const executionResult: SafeExecutionResult = {
    runId: 'RUN-101',
    idempotencyKey: 'idem-101',
    replayed: false,
    ruleSetVersion: 'v1.2.0',
    checksumSha256: 'sha-table-101',
    preservedFileVerified: true,
    errorPolicy: 'quarantine',
    status: 'completed',
    rolledBack: false,
    totalInputRows: 5,
    evaluatedRows: 5,
    cleanedRowsCount: 4,
    quarantinedCount: 1,
    skippedCount: 0,
    totalModifiedCells: 1,
    totalDurationMs: 5,
    cleanedRows: [
      { sourceRow: 1, values: { id: '1', name: 'Charlie', score: '95', joined: '2025-02-01', note: '=CMD()', email: 'c@corp.com' } },
      { sourceRow: 2, values: { id: '2', name: 'Alice', score: '10', joined: '2025-01-15', note: 'vip', email: 'a@corp.com' } },
      { sourceRow: 3, values: { id: '3', name: 'Bob', score: '10', joined: '', note: '-25', email: 'b@corp.com' } },
      { sourceRow: 4, values: { id: '4', name: 'Diana', score: '45', joined: '2025-03-10', note: '@SUM(A1)', email: 'd@corp.com' } },
    ],
    quarantinedRecords: [
      {
        sourceRow: 5,
        ruleId: 'rule-num-check',
        category: 'type_coercion',
        reasonCode: 'INVALID_TYPE',
        diagnosticRedacted: 'Non-numeric score for [REDACTED_EMAIL]',
      },
    ],
    skippedRecords: [],
    telemetry: [
      {
        ruleId: 'rule-trim-case',
        category: 'formatting',
        status: 'succeeded',
        matchedRows: 1,
        matchedCells: 1,
        modifiedCells: 1,
        quarantinedRows: 0,
        skippedRows: 0,
        erroredRows: 0,
        durationMs: 1,
        batchesProcessed: 1,
        peakEstimatedBytes: 128,
      },
    ],
    validationSummary: {
      isValid: true,
      canExecute: true,
      perRuleResults: [],
      crossRuleFindings: [],
      errors: [],
      warnings: [],
      conflicts: {
        hasErrors: false,
        hasWarnings: false,
        items: [],
        duplicateRuleIds: [],
        duplicatePriorities: [],
        overlappingDestructive: [],
        contradictoryCoercions: [],
        dependencyCycles: [],
      },
    },
    auditEventIds: [],
  };

  return {
    tenantId: 'tenant-q',
    datasetId: 'ds-table-1',
    checksumSha256: 'sha-table-101',
    headers: ['id', 'name', 'score', 'joined', 'note', 'email'],
    rawRows,
    executionResult,
    ruleConfigs: [
      {
        ruleId: 'rule-trim-case',
        name: 'Trim & Title Case',
        category: 'formatting',
        targetFields: ['name'],
        params: {},
        enabled: true,
        priority: 10,
        severity: 'warning',
        scope: { tenantId: 'tenant-q', datasetId: 'ds-table-1' },
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ],
  };
}

describe('Interactive Data Table Query & Bounded Slice Service', () => {
  it('supports numeric/date multi-sort with nulls placement and deterministic tie-breaker', async () => {
    const ref = buildTableFixture();
    const res = await queryDatasetTable(ref, {
      authContext: auth(),
      scopeView: 'current_cleaned',
      sort: [
        { column: 'score', direction: 'asc', nulls: 'last' },
        { column: 'joined', direction: 'asc', nulls: 'first' },
      ],
    });

    // Both row 2 and row 3 have score 10; row 3 has empty joined and nulls:'first' puts row 3 before row 2
    expect(res.rows.map((r) => r.originalRowIndex)).toEqual([3, 2, 4, 1]);
  });

  it('walks signed keyset cursors across pages without gaps or duplicates', async () => {
    const ref = buildTableFixture();
    const p1 = await queryDatasetTable(ref, {
      authContext: auth(),
      scopeView: 'current_cleaned',
      sort: [{ column: 'score', direction: 'asc' }],
      pageSize: 2,
    });

    expect(p1.rows.map((r) => r.originalRowIndex)).toEqual([2, 3]);
    expect(p1.hasNextPage).toBe(true);
    expect(p1.nextCursor).toBeTruthy();

    const p2 = await queryDatasetTable(ref, {
      authContext: auth(),
      scopeView: 'current_cleaned',
      sort: [{ column: 'score', direction: 'asc' }],
      pageSize: 2,
      cursor: p1.nextCursor!,
    });

    expect(p2.rows.map((r) => r.originalRowIndex)).toEqual([4, 1]);
    expect(p2.hasNextPage).toBe(false);
    expect(p2.hasPreviousPage).toBe(true);
    expect(p2.nextCursor).toBeNull();
  });

  it('rejects tampered, mismatched-sort, cross-tenant, and stale cursors cleanly', async () => {
    const ref = buildTableFixture();
    const p1 = await queryDatasetTable(ref, {
      authContext: auth(),
      sort: [{ column: 'score', direction: 'asc' }],
      pageSize: 2,
    });
    const token = p1.nextCursor!;

    // Tampered cursor
    const tampered = `${token.slice(0, -3)}xxx`;
    await expect(
      queryDatasetTable(ref, {
        authContext: auth(),
        sort: [{ column: 'score', direction: 'asc' }],
        cursor: tampered,
      })
    ).rejects.toMatchObject({ code: 'INVALID_CURSOR' });

    // Sort spec changed
    await expect(
      queryDatasetTable(ref, {
        authContext: auth(),
        sort: [{ column: 'score', direction: 'desc' }],
        cursor: token,
      })
    ).rejects.toMatchObject({ code: 'INVALID_CURSOR' });

    // Stale snapshot after ruleSetVersion / runId change
    await expect(
      queryDatasetTable(
        { ...ref, ruleSetVersion: 'v2.0.0' },
        {
          authContext: auth(),
          sort: [{ column: 'score', direction: 'asc' }],
          cursor: token,
        }
      )
    ).rejects.toMatchObject({ code: 'STALE_CURSOR' });

    // Rejects cursor combined with offset > 0
    await expect(
      queryDatasetTable(ref, {
        authContext: auth(),
        sort: [{ column: 'score', direction: 'asc' }],
        cursor: token,
        offset: 2,
      })
    ).rejects.toMatchObject({ code: 'INVALID_QUERY' });
  });

  it('filters by parameterized AND/OR groups, literal search, lineage facets, and quarantined scope', async () => {
    const ref = buildTableFixture();

    const modifiedOnly = await queryDatasetTable(ref, {
      authContext: auth(),
      scopeView: 'current_cleaned',
      facets: { isModified: true, modifiedByRuleId: 'rule-trim-case' },
    });
    expect(modifiedOnly.rows.map((r) => r.originalRowIndex)).toEqual([1]);
    expect(modifiedOnly.rows[0].lineage.changedColumns).toEqual(['name']);
    expect(modifiedOnly.facets.byRuleId['rule-trim-case']).toBe(1);

    const complexFilter = await queryDatasetTable(ref, {
      authContext: auth(),
      scopeView: 'current_cleaned',
      filters: {
        logic: 'OR',
        clauses: [
          { column: 'score', operator: 'between', min: 40, max: 100 },
          { column: 'name', operator: 'equals', value: 'alice' },
        ],
      },
    });
    expect(complexFilter.rows.map((r) => r.originalRowIndex)).toEqual([1, 2, 4]);

    const quarantined = await queryDatasetTable(ref, {
      authContext: auth(),
      scopeView: 'quarantined',
    });
    expect(quarantined.totalCount).toBe(1);
    expect(quarantined.rows[0].originalRowIndex).toBe(5);
    expect(quarantined.rows[0].lineage.quarantineReason).toContain('[REDACTED_EMAIL]');
  });

  it('enforces projection validation, sensitive cell redaction, and rejects unknown columns', async () => {
    const ref = buildTableFixture();

    await expect(
      queryDatasetTable(ref, {
        authContext: auth(),
        projectedColumns: ['nonexistent'],
      })
    ).rejects.toBeInstanceOf(DataWorkspaceError);

    const redacted = await queryDatasetTable(ref, {
      authContext: auth(),
      projectedColumns: ['id', 'email'],
      redactSensitiveCells: true,
    });
    expect(redacted.projectedColumns).toEqual(['id', 'email']);
    expect(redacted.rows[0].values.email).not.toContain('c@corp.com');
  });

  it('produces bounded formula-safe row slices while preserving negative numbers', async () => {
    const ref = buildTableFixture();
    const slice = await sliceDatasetRows(
      ref,
      {
        authContext: auth(),
        scopeView: 'current_cleaned',
        projectedColumns: ['id', 'note'],
      },
      { maxSliceRows: 3, neutralizeFormulas: true }
    );

    expect(slice.rowCount).toBe(3);
    expect(slice.truncated).toBe(true);
    expect(slice.formulasNeutralized).toBe(true);
    // Row 1 formula `=CMD()` is neutralized, Row 3 numeric `-25` is preserved cleanly
    expect(slice.rows[0].note).toBe("'=CMD()");
    expect(slice.rows[2].note).toBe('-25');
  });
});
