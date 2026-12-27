import { describe, expect, it } from 'vitest';
import { compareCleanedDataState } from '../cleanedStateComparisonService';
import type { DataWorkspaceDatasetRef, ReadAuthContext } from '../types';

function auth(): ReadAuthContext {
  return {
    tenantId: 'tenant-csc',
    actorId: 'user-csc',
    roles: ['owner'],
    permissions: ['dataset:read'],
  };
}

describe('Cleaned State Comparison & Attribution Service', () => {
  it('reconciles rows strictly and compares before/after metrics with rule attributions', async () => {
    const datasetRef: DataWorkspaceDatasetRef = {
      tenantId: 'tenant-csc',
      datasetId: 'ds-csc',
      checksumSha256: 'csc-sha',
      headers: ['id', 'value'],
      rawRows: [
        { sourceRow: 1, values: { id: '1', value: '  100 ' } },
        { sourceRow: 2, values: { id: '2', value: 'N/A' } },
      ],
      executionResult: {
        runId: 'RUN-CSC-1',
        idempotencyKey: 'key-csc',
        replayed: false,
        ruleSetVersion: 'v1.0.0',
        checksumSha256: 'csc-sha',
        preservedFileVerified: true,
        errorPolicy: 'quarantine',
        status: 'completed',
        rolledBack: false,
        totalInputRows: 2,
        evaluatedRows: 2,
        cleanedRowsCount: 1,
        quarantinedCount: 1,
        skippedCount: 0,
        totalModifiedCells: 1,
        totalDurationMs: 12,
        cleanedRows: [{ sourceRow: 1, values: { id: '1', value: '100' } }],
        quarantinedRecords: [{ sourceRow: 2, ruleId: 'missing:required', category: 'missing_values', reasonCode: 'MISSING_REQUIRED', diagnosticRedacted: 'Missing' }],
        skippedRecords: [],
        telemetry: [],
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
        auditEventIds: ['EV-1'],
      },
    };

    const report = await compareCleanedDataState(datasetRef, {
      authContext: auth(),
    });

    expect(report.notModified).toBe(false);
    if (report.notModified) return;

    expect(report.reconciliation.originalRowCount).toBe(2);
    expect(report.reconciliation.cleanedRowCount).toBe(1);
    expect(report.reconciliation.quarantinedRowCount).toBe(1);
    expect(report.reconciliation.reconciliationBalanced).toBe(true);
    expect(report.attributions.length).toBeGreaterThan(0);
    expect(report.summaryStatements.length).toBeGreaterThan(0);
  });
});
