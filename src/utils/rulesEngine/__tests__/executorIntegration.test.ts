import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import type { PreservedDataset, RawRow } from '../../../types/pipeline';
import { computeSha256FromBuffer } from '../../hash';
import {
  buildDefaultRuleConfig,
  inferSchemaRules,
  runCleaningPipeline,
} from '../../pipelineEngine';
import { preserveUploadedFile } from '../../preserveUploadedFile';
import { compareSnapshots, createSnapshot } from '../../snapshotTimeline';
import { buildPipelineVisualizationPayload } from '../../visualizationSelector';
import {
  createIdempotencyLedger,
  createRuleAuditLogger,
  createRulesEngineFacade,
  executeRulesSafely,
  listRegisteredExecutors,
  previewRules,
  requiresFullSliceExecution,
  type RuleConfig,
  type SchemaValidationContext,
} from '../index';

function makeRule(
  partial: Partial<RuleConfig> & Pick<RuleConfig, 'ruleId' | 'category' | 'targetFields'>
): RuleConfig {
  return {
    ruleId: partial.ruleId,
    category: partial.category,
    name: partial.name ?? partial.ruleId,
    targetFields: partial.targetFields,
    params: partial.params ?? {},
    enabled: partial.enabled ?? true,
    priority: partial.priority ?? 10,
    severity: partial.severity ?? 'invalid',
    scope: partial.scope ?? { tenantId: 'default', datasetId: 'ds-int', schemaVersion: 'v1' },
    dependsOn: partial.dependsOn,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

describe('Phase 3 Executors Integration (Registry, Preview, Safe Execution, Redaction & Rollback)', () => {
  const scope = { tenantId: 'default', datasetId: 'ds-int', schemaVersion: 'v1' };
  const schemaContext: SchemaValidationContext = {
    schemaVersion: 'v1',
    columns: [
      { column: 'id', dataType: 'string', nullable: false },
      { column: 'contact_email', dataType: 'email', nullable: false },
      { column: 'joined_at', dataType: 'date', nullable: false },
      { column: 'amount', dataType: 'number', nullable: true },
      { column: 'status', dataType: 'string', nullable: true },
    ],
  };

  it('registers executors for all 6 rule categories and marks full-slice statistical/dedup rules', () => {
    const regs = listRegisteredExecutors();
    expect(regs.map((r) => r.category).sort()).toEqual([
      'constraints',
      'deduplication',
      'formatting',
      'lookup_normalization',
      'missing_values',
      'type_coercion',
    ]);

    expect(
      requiresFullSliceExecution(
        makeRule({ ruleId: 'd1', category: 'deduplication', targetFields: ['id'] })
      )
    ).toBe(true);
    expect(
      requiresFullSliceExecution(
        makeRule({
          ruleId: 'm1',
          category: 'missing_values',
          targetFields: ['amount'],
          params: { strategy: 'impute_mean' },
        })
      )
    ).toBe(true);
    expect(
      requiresFullSliceExecution(
        makeRule({
          ruleId: 'o1',
          category: 'constraints',
          targetFields: ['amount'],
          params: { detector: 'iqr' },
        })
      )
    ).toBe(true);
    expect(
      requiresFullSliceExecution(
        makeRule({
          ruleId: 't1',
          category: 'formatting',
          targetFields: ['status'],
          params: { trimWhitespace: true },
        })
      )
    ).toBe(false);

    const facade = createRulesEngineFacade({ indexedDB: null });
    expect(facade.executors.listRegisteredExecutors().length).toBe(6);
  });

  it('chains text, missing imputation, date coercion, dedup, and outlier clamping across previewRules and executeRulesSafely with batchSize=1 and strict PII redaction', async () => {
    const idb = new IDBFactory();
    const ledger = createIdempotencyLedger({ indexedDB: idb, dbName: `p3-ledger-${Date.now()}` });
    const auditLogger = createRuleAuditLogger({ indexedDB: idb, dbName: `p3-audit-${Date.now()}` });

    const originalBytes = new TextEncoder().encode(
      'id,contact_email,joined_at,amount,status\n...'
    ).buffer;
    const sha256 = await computeSha256FromBuffer(originalBytes);

    const rows: RawRow[] = [
      {
        sourceRow: 1,
        values: {
          id: 'u1',
          contact_email: '  Jane.Doe@Corp.IO ',
          joined_at: '03/04/2026',
          amount: '10',
          status: 'active',
        },
      },
      {
        sourceRow: 2,
        values: {
          id: 'u2',
          contact_email: 'jane.doe@corp.io',
          joined_at: '03/04/2026',
          amount: '20',
          status: '',
        },
      },
      {
        sourceRow: 3,
        values: {
          id: 'u3',
          contact_email: 'bob@example.com',
          joined_at: '05/04/2026',
          amount: 'N/A', // imputed using column-wide mean across full slice even when batchSize=1
          status: 'active',
        },
      },
      {
        sourceRow: 4,
        values: {
          id: 'u4',
          contact_email: 'carol@example.com',
          joined_at: '06/04/2026',
          amount: '15',
          status: 'active',
        },
      },
      {
        sourceRow: 5,
        values: {
          id: 'u5',
          contact_email: 'dan@example.com',
          joined_at: '07/04/2026',
          amount: '12',
          status: 'active',
        },
      },
      {
        sourceRow: 6,
        values: {
          id: 'u6',
          contact_email: 'eve@example.com',
          joined_at: '08/04/2026',
          amount: '5000', // statistical outlier winsorized cleanly
          status: 'active',
        },
      },
    ];
    const snapshotBefore = JSON.stringify(rows);

    const rules: RuleConfig[] = [
      makeRule({
        ruleId: 'p1-txt',
        category: 'formatting',
        targetFields: ['contact_email'],
        params: { trimWhitespace: true, caseMode: 'lower' },
        priority: 10,
      }),
      makeRule({
        ruleId: 'p2-date',
        category: 'type_coercion',
        targetFields: ['joined_at'],
        params: { targetType: 'date', ambiguousPolicy: 'DMY' },
        priority: 20,
      }),
      makeRule({
        ruleId: 'p3-dedup',
        category: 'deduplication',
        targetFields: ['contact_email'],
        params: {
          keyFields: ['contact_email'],
          matchMode: 'normalized',
          survivorStrategy: 'most_complete',
          duplicateAction: 'drop_duplicate',
        },
        priority: 30,
      }),
      makeRule({
        ruleId: 'p4-mean',
        category: 'missing_values',
        targetFields: ['amount'],
        params: { strategy: 'impute_mean', precision: 2 },
        priority: 40,
      }),
      makeRule({
        ruleId: 'p5-iqr',
        category: 'constraints',
        targetFields: ['amount'],
        params: {
          detector: 'iqr',
          iqrMultiplier: 1.5,
          action: 'clamp_or_winsorize',
          minSampleSize: 4,
        },
        priority: 50,
      }),
    ];

    // 1. Read-only Preview check (must redact email PII and never mutate input rows)
    const preview = await previewRules({ rows, sha256 }, rules, { maxRows: 10 });
    expect(preview.guard).toEqual({
      readOnlyPreview: true,
      canCommitDirectly: false,
      originalMutated: false,
    });
    expect(JSON.stringify(preview.aggregateSamples)).not.toContain('Jane.Doe@Corp.IO');
    expect(JSON.stringify(preview.aggregateSamples)).not.toContain('jane.doe@corp.io');
    expect(JSON.stringify(rows)).toBe(snapshotBefore);

    // 2. Safe execution with batchSize=1 verifies full-slice dedup, mean imputation, & IQR clamping
    const execResult = await executeRulesSafely(
      { rows, checksumSha256: sha256 },
      {
        rules,
        scope,
        schemaContext,
        ruleSetVersion: 'v3.0.0',
        batchSize: 1,
        preservedFileBytes: originalBytes,
        ledger,
        auditLogger,
      }
    );

    expect(execResult.status).toBe('completed');
    expect(execResult.preservedFileVerified).toBe(true);
    // Dedup kept row 1 (more complete than row 2) and dropped row 2 -> 5 rows remain
    expect(execResult.cleanedRowsCount).toBe(5);
    expect(execResult.duplicateGroups).toHaveLength(1);
    expect(execResult.duplicateGroups?.[0].survivorRowId).toBe('u1');
    expect(execResult.cleanedRows[0].values.joined_at).toBe('2026-04-03');
    // Missing row 3 got imputed with mean of active rows [10, 15, 12, 5000]
    expect(execResult.imputations?.length).toBeGreaterThanOrEqual(1);
    // Outlier row 6 got clamped via IQR below 5000
    expect(execResult.anomalies?.length).toBe(1);
    expect(Number(execResult.cleanedRows[4].values.amount)).toBeLessThan(5000);
    // Ensure original rows untouched
    expect(JSON.stringify(rows)).toBe(snapshotBefore);

    // 3. Privacy check on audit logger: zero raw emails in persisted audit events
    const auditEvents = await auditLogger.listAuditEvents({ scope });
    expect(auditEvents.length).toBeGreaterThan(0);
    expect(JSON.stringify(auditEvents)).not.toContain('jane.doe@corp.io');
  });

  it('rolls back atomically on commit failure and preserves all Phase 1/2/legacy pipeline contracts', async () => {
    const idb = new IDBFactory();
    const ledger = createIdempotencyLedger({ indexedDB: idb, dbName: `p3-rb-${Date.now()}` });

    const csvText = 'id,amount\n1,100\n2,N/A';
    const file = new File([csvText], 'sample.csv', { type: 'text/csv' });
    const preserved = await preserveUploadedFile(file, {
      indexedDB: idb,
      dbName: `p3-orig-${Date.now()}`,
    });

    const rows: RawRow[] = [
      { sourceRow: 1, values: { id: '1', amount: '100' } },
      { sourceRow: 2, values: { id: '2', amount: 'N/A' } },
    ];
    const rules: RuleConfig[] = [
      makeRule({
        ruleId: 'mv-fill',
        category: 'missing_values',
        targetFields: ['amount'],
        params: { strategy: 'fill_constant', constantValue: '0' },
      }),
    ];

    const rollbackOut = await executeRulesSafely(
      { rows, checksumSha256: preserved.checksumSha256 },
      {
        rules,
        scope,
        schemaContext: {
          schemaVersion: 'v1',
          columns: [
            { column: 'id', dataType: 'string', nullable: false },
            { column: 'amount', dataType: 'integer', nullable: true },
          ],
        },
        ledger,
        injectCommitFailure: () => {
          throw new Error('Simulated IDB write abort');
        },
      }
    );

    expect(rollbackOut.status).toBe('failed');
    expect(rollbackOut.rolledBack).toBe(true);
    expect(rollbackOut.cleanedRows).toHaveLength(0);
    expect(await ledger.listStagedRunKeys()).toEqual([]);

    // Confirm zero regression on legacy runCleaningPipeline + visualizationSelector + snapshots
    const dataset: PreservedDataset = {
      id: 'ds-leg',
      fileName: preserved.sanitizedName,
      fileExtension: 'csv',
      fileSizeBytes: preserved.sizeBytes,
      sheetName: 'Sheet1',
      availableSheets: ['Sheet1'],
      uploadedAt: preserved.preservedAt,
      sha256: preserved.checksumSha256,
      rawCsvText: csvText,
      headers: ['id', 'amount'],
      rows,
      validation: {
        valid: true,
        fileName: 'sample.csv',
        fileExtension: 'csv',
        fileSizeBytes: preserved.sizeBytes,
        sheetName: 'Sheet1',
        availableSheets: ['Sheet1'],
        encodingNote: 'UTF-8',
        checks: [],
      },
      sourceKind: 'upload',
    };
    const schema = inferSchemaRules(dataset.headers, dataset.rows);
    const defaultRules = buildDefaultRuleConfig(schema);
    const legacy = await runCleaningPipeline(dataset, schema, defaultRules);
    const viz = buildPipelineVisualizationPayload({
      rawRows: dataset.rows,
      processedRows: legacy.processedRows,
      activeRules: defaultRules,
      afterProfile: legacy.afterProfile,
      checksumSha256: preserved.checksumSha256,
    });
    expect(viz.kpis.total.count).toBe(2);

    const snap = createSnapshot({
      label: 'Phase 3 Regression',
      rules: defaultRules,
      schema,
      processedRows: legacy.processedRows,
      auditEvents: legacy.auditEvents,
      afterProfile: legacy.afterProfile,
      summary: null,
      changedCellCount: 0,
    });
    expect(compareSnapshots(snap, snap).isIdentical).toBe(true);
  });
});
