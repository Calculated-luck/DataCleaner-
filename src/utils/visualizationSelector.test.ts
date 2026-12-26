import { describe, expect, it } from 'vitest';
import type {
  CleaningRuleConfig,
  DatasetProfile,
  PipelineRunSummary,
  ProcessedRow,
  RawRow,
} from '../types/pipeline';
import {
  allocatePercentages,
  buildPipelineVisualizationPayload,
} from './visualizationSelector';

const RULES: CleaningRuleConfig = {
  version: 'v2.0.0',
  label: 'Safe Default',
  trimWhitespace: true,
  normalizeNullTokens: true,
  normalizeTextCasing: false,
  parseUnambiguousDates: true,
  dateDisambiguation: 'strict_quarantine',
  deduplicateExactRows: true,
  quarantineDuplicateKeys: true,
  primaryKeyColumn: 'id',
  autoFixOcrDigits: false,
  quarantineOutOfRange: true,
  quarantineMissingRequired: true,
  quarantineMissingOptional: false,
  detectOutliersIqr: true,
};

function makeRun(overrides: Partial<PipelineRunSummary> = {}): PipelineRunSummary {
  return {
    runId: 'run-1',
    timestamp: '2026-12-26T12:00:00.000Z',
    datasetName: 'patients.csv',
    datasetSha256: 'abc123def456',
    outputFingerprint: 'out-111',
    ruleVersion: 'v2.0.0',
    ruleConfig: RULES,
    schemaSnapshot: [],
    totalRows: 4,
    cleanedCount: 2,
    quarantinedCount: 1,
    excludedCount: 1,
    overrideCount: 0,
    deduplicatedCount: 1,
    auditEventCount: 3,
    beforeCompletenessPct: 75,
    afterCompletenessPct: 95,
    issueCountsBefore: {},
    ...overrides,
  };
}

describe('visualizationSelector', () => {
  it('rounds percentages with largest-remainder method so non-zero totals sum to exactly 100.0', () => {
    expect(allocatePercentages([0, 0, 0, 0])).toEqual([0, 0, 0, 0]);
    expect(allocatePercentages([5, 0, 0, 0])).toEqual([100, 0, 0, 0]);

    const thirds = allocatePercentages([1, 1, 1]);
    expect(thirds).toEqual([33.4, 33.3, 33.3]);
    expect(Number(thirds.reduce((a, b) => a + b, 0).toFixed(1))).toBe(100);

    const odd = allocatePercentages([2, 2, 2, 1]);
    expect(Number(odd.reduce((a, b) => a + b, 0).toFixed(1))).toBe(100);
  });

  it('handles empty and loading states cleanly without NaN', () => {
    const empty = buildPipelineVisualizationPayload({
      rawRows: [],
      processedRows: [],
      activeRules: RULES,
      isLoading: false,
    });
    expect(empty.state).toBe('empty');
    expect(empty.totalRows).toBe(0);
    expect(empty.reconciliation.isReconciled).toBe(true);
    expect(empty.reconciliation.isPctReconciled).toBe(true);
    expect(empty.schemaComparison.status).toBe('none');

    const loading = buildPipelineVisualizationPayload({
      rawRows: [],
      processedRows: [],
      activeRules: RULES,
      isLoading: true,
    });
    expect(loading.state).toBe('loading');
  });

  it('reconciles complete and partial runs exactly to total rows and 100%', () => {
    const rawRows: RawRow[] = [1, 2, 3, 4, 5, 6].map((n) => ({
      sourceRow: n,
      values: { id: String(n), email: n === 3 ? 'bad' : `u${n}@ex.com` },
    }));

    const partialProcessed: ProcessedRow[] = [
      {
        sourceRow: 1,
        status: 'cleaned',
        originalValues: rawRows[0].values,
        cleanedValues: rawRows[0].values,
        issues: [],
        reasonCodes: [],
      },
      {
        sourceRow: 2,
        status: 'approved_override',
        originalValues: rawRows[1].values,
        cleanedValues: rawRows[1].values,
        issues: [],
        reasonCodes: [],
      },
      {
        sourceRow: 3,
        status: 'quarantined',
        originalValues: rawRows[2].values,
        cleanedValues: rawRows[2].values,
        issues: [
          {
            column: 'email',
            code: 'INVALID_EMAIL',
            severity: 'invalid',
            rawValue: 'bad',
            message: 'Invalid email syntax',
            autoFixable: false,
          },
        ],
        reasonCodes: ['INVALID_EMAIL'],
      },
      {
        sourceRow: 4,
        status: 'excluded',
        originalValues: rawRows[3].values,
        cleanedValues: rawRows[3].values,
        issues: [],
        reasonCodes: ['DUPLICATE_EXACT'],
      },
    ];

    const payload = buildPipelineVisualizationPayload({
      rawRows,
      processedRows: partialProcessed,
      activeRules: RULES,
      checksumSha256: 'deadbeef1234567890',
      headers: ['id', 'email'],
    });

    expect(payload.state).toBe('partial');
    expect(payload.totalRows).toBe(6);
    expect(payload.kpis.cleaned.count).toBe(2);
    expect(payload.kpis.quarantined.count).toBe(1);
    expect(payload.kpis.skipped.count).toBe(1);
    expect(payload.kpis.remaining.count).toBe(2);
    expect(payload.reconciliation.segmentSum).toBe(6);
    expect(payload.reconciliation.isReconciled).toBe(true);
    expect(payload.reconciliation.isPctReconciled).toBe(true);
    expect(payload.checksumSha256).toBe('deadbeef1234567890');
    expect(payload.remainingWork.byColumn.map((c) => c.key)).toContain('(unprocessed rows)');
    expect(payload.remainingWork.byRule.map((r) => r.key)).toContain('PENDING_RUN');
  });

  it('computes accurate Before vs After deltas and remaining-work rankings', () => {
    const rawRows: RawRow[] = [
      { sourceRow: 1, values: { id: '1', age: '30', email: 'a@b.com' } },
      { sourceRow: 2, values: { id: '2', age: '-5', email: 'N/A' } },
      { sourceRow: 3, values: { id: '2', age: '20', email: 'bad' } },
      { sourceRow: 4, values: { id: '1', age: '30', email: 'a@b.com' } },
    ];
    const processedRows: ProcessedRow[] = [
      {
        sourceRow: 1,
        status: 'cleaned',
        originalValues: rawRows[0].values,
        cleanedValues: rawRows[0].values,
        issues: [],
        reasonCodes: [],
      },
      {
        sourceRow: 2,
        status: 'quarantined',
        originalValues: rawRows[1].values,
        cleanedValues: { id: '2', age: '-5', email: '' },
        issues: [
          { column: 'age', code: 'OUT_OF_RANGE', severity: 'invalid', rawValue: '-5', message: 'Negative age', autoFixable: false },
          { column: 'email', code: 'MISSING_REQUIRED', severity: 'invalid', rawValue: '', message: 'Missing email', autoFixable: false },
        ],
        reasonCodes: ['OUT_OF_RANGE', 'MISSING_REQUIRED'],
      },
      {
        sourceRow: 3,
        status: 'quarantined',
        originalValues: rawRows[2].values,
        cleanedValues: rawRows[2].values,
        issues: [
          { column: 'id', code: 'DUPLICATE_KEY', severity: 'invalid', rawValue: '2', message: 'Duplicate ID', autoFixable: false },
          { column: 'email', code: 'INVALID_EMAIL', severity: 'invalid', rawValue: 'bad', message: 'Bad email', autoFixable: false },
        ],
        reasonCodes: ['DUPLICATE_KEY', 'INVALID_EMAIL'],
      },
      {
        sourceRow: 4,
        status: 'excluded',
        originalValues: rawRows[3].values,
        cleanedValues: rawRows[3].values,
        issues: [],
        reasonCodes: ['DUPLICATE_EXACT'],
      },
    ];

    const beforeProfile: DatasetProfile = {
      rowCount: 4,
      columnCount: 3,
      totalCells: 12,
      missingCells: 1,
      completenessPct: 91.7,
      exactDuplicateRows: 1,
      duplicateKeyRows: 1,
      issueCountsByCode: {
        INVALID_EMAIL: 1,
        OUT_OF_RANGE: 1,
        OUTLIER_IQR: 1,
        DUPLICATE_EXACT: 1,
        DUPLICATE_KEY: 1,
      },
      invalidIssueCount: 4,
      warningIssueCount: 1,
      columns: [],
    };
    const afterProfile: DatasetProfile = {
      ...beforeProfile,
      rowCount: 1,
      totalCells: 3,
      missingCells: 0,
      completenessPct: 100,
    };

    const payload = buildPipelineVisualizationPayload({
      rawRows,
      processedRows,
      activeRules: RULES,
      beforeProfile,
      afterProfile,
      headers: ['id', 'age', 'email'],
      latestRun: makeRun({ runId: 'run-2', outputFingerprint: 'out-111' }),
      previousRun: makeRun({ runId: 'run-1', outputFingerprint: 'out-111' }),
    });

    expect(payload.state).toBe('complete');
    expect(payload.schemaComparison.status).toBe('match');

    const byKey = Object.fromEntries(payload.beforeAfter.map((m) => [m.key, m]));
    expect(byKey.missingOrNull).toMatchObject({ before: 1, after: 0, delta: -1, improved: true });
    expect(byKey.duplicates).toMatchObject({ before: 2, after: 1, delta: -1, improved: true });
    expect(byKey.outlierOrConstraintViolations).toMatchObject({ before: 2, after: 1, delta: -1, improved: true });
    expect(byKey.typeMismatches).toMatchObject({ before: 1, after: 1, delta: 0, improved: true });

    // Column 'email' has 2 pending issues (highest)
    expect(payload.remainingWork.byColumn[0].key).toBe('email');
    expect(payload.remainingWork.byColumn[0].count).toBe(2);
    expect(
      Number(payload.remainingWork.byColumn.reduce((s, x) => s + x.pct, 0).toFixed(1))
    ).toBe(100);
    expect(
      Number(payload.remainingWork.byRule.reduce((s, x) => s + x.pct, 0).toFixed(1))
    ).toBe(100);
  });

  it('distinguishes single-run and changed schema comparison statuses', () => {
    const single = buildPipelineVisualizationPayload({
      rawRows: [{ sourceRow: 1, values: { a: '1' } }],
      processedRows: [
        { sourceRow: 1, status: 'cleaned', originalValues: { a: '1' }, cleanedValues: { a: '1' }, issues: [], reasonCodes: [] },
      ],
      activeRules: RULES,
      latestRun: makeRun({ runId: 'run-1' }),
      previousRun: null,
    });
    expect(single.schemaComparison.status).toBe('single_run');

    const changed = buildPipelineVisualizationPayload({
      rawRows: [{ sourceRow: 1, values: { a: '1' } }],
      processedRows: [
        { sourceRow: 1, status: 'cleaned', originalValues: { a: '1' }, cleanedValues: { a: '1' }, issues: [], reasonCodes: [] },
      ],
      activeRules: RULES,
      latestRun: makeRun({ runId: 'run-2', outputFingerprint: 'different' }),
      previousRun: makeRun({ runId: 'run-1', outputFingerprint: 'out-111' }),
    });
    expect(changed.schemaComparison.status).toBe('changed');
  });
});
