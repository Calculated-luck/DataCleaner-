import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import type { PreservedDataset } from '../../../types/pipeline';
import { computeSha256FromBuffer, computeSha256FromText } from '../../hash';
import {
  buildDefaultRuleConfig,
  executePipelineRulesSafely,
  inferSchemaRules,
  queryPipelineAuditEvents,
  runCleaningPipeline,
  validatePipelineRules,
} from '../../pipelineEngine';
import { preserveUploadedFile } from '../../preserveUploadedFile';
import { compareSnapshots, createSnapshot } from '../../snapshotTimeline';
import { buildPipelineVisualizationPayload } from '../../visualizationSelector';
import {
  createIdempotencyLedger,
  createRuleAuditLogger,
  executeRulesSafely,
  previewRules,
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
    scope: partial.scope ?? { tenantId: 'default', datasetId: 'ds-safe', schemaVersion: 'v1' },
    dependsOn: partial.dependsOn,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

describe('safeRuleExecutor & idempotencyLedger (Phase 2)', () => {
  const scope = { tenantId: 'default', datasetId: 'ds-safe', schemaVersion: 'v1' };
  const schemaContext: SchemaValidationContext = {
    schemaVersion: 'v1',
    columns: [
      { column: 'name', dataType: 'string', nullable: false },
      { column: 'amount', dataType: 'integer', nullable: false },
    ],
  };

  it('executes strictly enabled/valid rules, quarantines bad rows with telemetry, verifies preserved file immutability, and replays completed runs', async () => {
    const idb = new IDBFactory();
    const ledger = createIdempotencyLedger({ indexedDB: idb, dbName: `ledger-exec-${Date.now()}` });
    const auditLogger = createRuleAuditLogger({ indexedDB: idb, dbName: `audit-exec-${Date.now()}` });

    const originalBytes = new TextEncoder().encode('name,amount\n  alice ,100\nbob,999999').buffer;
    const sha256 = await computeSha256FromBuffer(originalBytes);

    const rows = [
      { sourceRow: 1, values: { name: '  alice ', amount: '100' } },
      { sourceRow: 2, values: { name: 'bob', amount: '999999' } },
    ];
    const beforeSnapshot = JSON.stringify(rows);

    const rules: RuleConfig[] = [
      makeRule({
        ruleId: 'fmt-name',
        category: 'formatting',
        targetFields: ['name'],
        params: { trimWhitespace: true, casingMode: 'title_case' },
        priority: 10,
      }),
      makeRule({
        ruleId: 'c-amount',
        category: 'constraints',
        targetFields: ['amount'],
        params: { minValue: 0, maxValue: 5000 },
        priority: 20,
      }),
      makeRule({
        ruleId: 'disabled-invalid',
        category: 'formatting',
        targetFields: ['nonexistent_col'],
        enabled: false,
      }),
    ];

    const first = await executeRulesSafely(
      { rows, checksumSha256: sha256 },
      {
        rules,
        scope,
        schemaContext,
        ruleSetVersion: 'v1.0.0',
        errorPolicy: 'quarantine',
        batchSize: 1,
        preservedFileBytes: originalBytes,
        ledger,
        auditLogger,
      }
    );

    expect(first.status).toBe('completed');
    expect(first.replayed).toBe(false);
    expect(first.rolledBack).toBe(false);
    expect(first.preservedFileVerified).toBe(true);
    expect(first.cleanedRowsCount).toBe(1);
    expect(first.cleanedRows[0].values.name).toBe('Alice');
    expect(first.quarantinedCount).toBe(1);
    expect(first.quarantinedRecords[0].sourceRow).toBe(2);
    expect(first.quarantinedRecords[0].ruleId).toBe('c-amount');
    expect(first.telemetry).toHaveLength(2); // Disabled rule never executed
    expect(first.telemetry[0].batchesProcessed).toBe(2);
    expect(first.telemetry[1].status).toBe('succeeded_with_quarantines');
    expect(JSON.stringify(rows)).toBe(beforeSnapshot);

    // Re-running identical parameters replays cached ledger entry idempotently
    const replay = await executeRulesSafely(
      { rows, checksumSha256: sha256 },
      {
        rules,
        scope,
        schemaContext,
        ruleSetVersion: 'v1.0.0',
        errorPolicy: 'quarantine',
        batchSize: 1,
        preservedFileBytes: originalBytes,
        ledger,
        auditLogger,
      }
    );

    expect(replay.replayed).toBe(true);
    expect(replay.runId).toBe(first.runId);
    expect(replay.cleanedRowsCount).toBe(1);
    const replayEvents = await queryPipelineAuditEvents(auditLogger, {
      scope,
      eventType: 'idempotent_replay',
    });
    expect(replayEvents).toHaveLength(1);
  });

  it('enforces abort and skip (row & rule) policies cleanly', async () => {
    const rows = [
      { sourceRow: 1, values: { name: ' alice ', amount: '100' } },
      { sourceRow: 2, values: { name: ' bob ', amount: '99999' } },
    ];
    const rules: RuleConfig[] = [
      makeRule({
        ruleId: 'fmt-name',
        category: 'formatting',
        targetFields: ['name'],
        params: { trimWhitespace: true },
        priority: 10,
      }),
      makeRule({
        ruleId: 'c-amount',
        category: 'constraints',
        targetFields: ['amount'],
        params: { minValue: 0, maxValue: 5000 },
        priority: 20,
      }),
    ];

    // 1. Abort policy rolls back all staged outputs
    const aborted = await executeRulesSafely(
      { rows },
      {
        rules,
        scope,
        schemaContext,
        errorPolicy: 'abort',
        persistence: { indexedDB: null },
      }
    );
    expect(aborted.status).toBe('aborted');
    expect(aborted.rolledBack).toBe(true);
    expect(aborted.cleanedRows).toHaveLength(0);

    // 2. Skip policy with skipScope: 'row' keeps both rows and logs skipped record
    const skippedRow = await executeRulesSafely(
      { rows },
      {
        rules,
        scope,
        schemaContext,
        errorPolicy: 'skip',
        skipScope: 'row',
        persistence: { indexedDB: null },
      }
    );
    expect(skippedRow.status).toBe('completed');
    expect(skippedRow.skippedCount).toBe(1);
    expect(skippedRow.cleanedRowsCount).toBe(2);

    // 3. Skip policy with skipScope: 'rule' marks failing rule skipped cleanly
    const skippedRule = await executeRulesSafely(
      { rows },
      {
        rules,
        scope,
        schemaContext,
        errorPolicy: 'skip',
        skipScope: 'rule',
        persistence: { indexedDB: null },
      }
    );
    expect(skippedRule.status).toBe('completed');
    expect(skippedRule.telemetry.find((t) => t.ruleId === 'c-amount')?.status).toBe('skipped');
  });

  it('rejects concurrent in_progress executions, permits retry after failure, and rolls back atomically on commit error', async () => {
    const idb = new IDBFactory();
    const ledger = createIdempotencyLedger({ indexedDB: idb, dbName: `ledger-atom-${Date.now()}` });
    const rows = [{ sourceRow: 1, values: { name: '  alice ', amount: '42' } }];
    const rules = [
      makeRule({
        ruleId: 'fmt-name',
        category: 'formatting',
        targetFields: ['name'],
        params: { trimWhitespace: true },
      }),
    ];

    const key = await ledger.deriveIdempotencyKey({
      checksumSha256: 'abc123',
      ruleSetVersion: 'v1',
      ruleConfigs: rules,
      scope,
      errorPolicy: 'quarantine',
    });

    // Simulate active concurrent in_progress slot
    await ledger.acquireRunSlot({
      idempotencyKey: key,
      runId: 'run-active',
      checksumSha256: 'abc123',
      ruleSetVersion: 'v1',
      scopeKey: 'default::ds-safe::v1',
      errorPolicy: 'quarantine',
    });

    await expect(
      executeRulesSafely(
        { rows, checksumSha256: 'abc123' },
        { rules, scope, schemaContext, ruleSetVersion: 'v1', ledger }
      )
    ).rejects.toThrow(/Concurrent execution already in progress/i);

    // Roll back active slot -> retries are permitted cleanly, then inject commit failure -> atomic rollback
    await ledger.rollbackStagedRun({ idempotencyKey: key, reasonRedacted: 'simulated cancel' });

    const failedCommit = await executeRulesSafely(
      { rows, checksumSha256: 'abc123' },
      {
        rules,
        scope,
        schemaContext,
        ruleSetVersion: 'v1',
        ledger,
        injectCommitFailure: () => {
          throw new Error('Disk quota exceeded during atomic commit');
        },
      }
    );
    expect(failedCommit.status).toBe('failed');
    expect(failedCommit.rolledBack).toBe(true);
    expect(await ledger.getCommittedRun(key)).toBeNull();
    expect(await ledger.listStagedRunKeys()).toEqual([]);

    // Retry after failed/rolled_back commits cleanly
    const recovered = await executeRulesSafely(
      { rows, checksumSha256: 'abc123' },
      { rules, scope, schemaContext, ruleSetVersion: 'v1', ledger }
    );
    expect(recovered.status).toBe('completed');
    expect((await ledger.getCommittedRun(key))?.cleanedRows[0].values.name).toBe('alice');
  });

  it('enforces timeoutMs, AbortSignal, maxEstimatedBytes, and blocks invalid rules pre-run', async () => {
    const rows = [{ sourceRow: 1, values: { name: 'alice', amount: '10' } }];
    const validRules = [
      makeRule({
        ruleId: 'fmt-name',
        category: 'formatting',
        targetFields: ['name'],
        params: { trimWhitespace: true },
      }),
    ];

    const controller = new AbortController();
    controller.abort();
    const aborted = await executeRulesSafely(
      { rows },
      { rules: validRules, scope, schemaContext, abortSignal: controller.signal, persistence: { indexedDB: null } }
    );
    expect(aborted.status).toBe('aborted');
    expect(aborted.rolledBack).toBe(true);

    const timedOut = await executeRulesSafely(
      { rows },
      { rules: validRules, scope, schemaContext, timeoutMs: 0, persistence: { indexedDB: null } }
    );
    expect(timedOut.status).toBe('timed_out');
    expect(timedOut.rolledBack).toBe(true);

    const oomGuarded = await executeRulesSafely(
      { rows },
      {
        rules: validRules,
        scope,
        schemaContext,
        maxEstimatedBytes: 1024,
        persistence: { indexedDB: null },
      }
    );
    // Single tiny row (~100B) succeeds, while a multi-row dataset exceeding 1024B triggers guard cleanly
    expect(oomGuarded.status).toBe('completed');

    const bigRows = Array.from({ length: 40 }, (_, i) => ({
      sourceRow: i + 1,
      values: { name: 'Long Name Value '.repeat(4), amount: '10' },
    }));
    const memoryAborted = await executeRulesSafely(
      { rows: bigRows },
      {
        rules: validRules,
        scope,
        schemaContext,
        maxEstimatedBytes: 1024,
        persistence: { indexedDB: null },
      }
    );
    expect(memoryAborted.status).toBe('failed');
    expect(memoryAborted.rolledBack).toBe(true);

    // Pre-run validation blocks invalid enabled rule without executing it
    const invalidBlocked = await executeRulesSafely(
      { rows },
      {
        rules: [
          makeRule({
            ruleId: 'bad-target',
            category: 'formatting',
            targetFields: ['missing_col'],
            params: { trimWhitespace: true },
          }),
        ],
        scope,
        schemaContext,
        persistence: { indexedDB: null },
      }
    );
    expect(invalidBlocked.status).toBe('validation_rejected');
    expect(invalidBlocked.telemetry).toHaveLength(0);
    expect(invalidBlocked.validationSummary.errors.length).toBeGreaterThan(0);
  });

  it('guarantees zero regression across preserveUploadedFile, previewRules, runCleaningPipeline, snapshotTimeline, and visualizationSelector', async () => {
    const idb = new IDBFactory();
    const csvText = 'record_id,city,amount\n1,  Austin ,100\n2,Boston,200';
    const file = new File([csvText], 'compat.csv', { type: 'text/csv' });
    const preservedMeta = await preserveUploadedFile(file, {
      indexedDB: idb,
      dbName: `orig-compat-${Date.now()}`,
    });

    const sha256 = await computeSha256FromText(csvText);
    expect(preservedMeta.checksumSha256).toBe(sha256);

    const dataset: PreservedDataset = {
      id: 'ds-z',
      fileName: preservedMeta.sanitizedName,
      fileExtension: 'csv',
      fileSizeBytes: preservedMeta.sizeBytes,
      sheetName: 'Sheet1',
      availableSheets: ['Sheet1'],
      uploadedAt: preservedMeta.preservedAt,
      sha256,
      rawCsvText: csvText,
      headers: ['record_id', 'city', 'amount'],
      rows: [
        { sourceRow: 1, values: { record_id: '1', city: '  Austin ', amount: '100' } },
        { sourceRow: 2, values: { record_id: '2', city: 'Boston', amount: '200' } },
      ],
      validation: {
        valid: true,
        fileName: 'compat.csv',
        fileExtension: 'csv',
        fileSizeBytes: preservedMeta.sizeBytes,
        sheetName: 'Sheet1',
        availableSheets: ['Sheet1'],
        encodingNote: 'UTF-8',
        checks: [],
      },
      sourceKind: 'upload',
    };

    const schema = inferSchemaRules(dataset.headers, dataset.rows);
    const rules = buildDefaultRuleConfig(schema);
    const legacyOut = await runCleaningPipeline(dataset, schema, rules);
    const viz = buildPipelineVisualizationPayload({
      rawRows: dataset.rows,
      processedRows: legacyOut.processedRows,
      activeRules: rules,
      afterProfile: legacyOut.afterProfile,
      checksumSha256: sha256,
    });
    expect(viz.kpis.total.count).toBe(2);

    const snap = createSnapshot({
      label: 'Baseline',
      rules,
      schema,
      processedRows: legacyOut.processedRows,
      auditEvents: legacyOut.auditEvents,
      afterProfile: legacyOut.afterProfile,
      summary: null,
      changedCellCount: 0,
    });
    expect(compareSnapshots(snap, snap).isIdentical).toBe(true);

    // Phase 1 preview & Phase 2 adapters
    const validationRes = validatePipelineRules(rules, schema);
    expect(validationRes.isValid).toBe(true);

    const safeExec = await executePipelineRulesSafely(dataset, rules, schema, {
      persistence: { indexedDB: null },
    });
    expect(safeExec.status).toBe('completed');
    expect(safeExec.cleanedRowsCount).toBe(2);

    const preview = await previewRules(dataset, [], { maxRows: 10 });
    expect(preview.guard.readOnlyPreview).toBe(true);
  });
});
