import { describe, expect, it } from 'vitest';
import type { PreservedDataset } from '../../../types/pipeline';
import { computeSha256FromBuffer } from '../../hash';
import { buildDefaultRuleConfig, inferSchemaRules, runCleaningPipeline } from '../../pipelineEngine';
import { createRuleHistoryService } from '../../rulesEngine';
import type { RuleConfig } from '../../rulesEngine/types';
import {
  createDataDashboardService,
  type DataWorkspaceDatasetRef,
  type ReadAuthContext,
} from '../index';

function auth(tenantId = 'tenant-1', actorId = 'user-1'): ReadAuthContext {
  return {
    tenantId,
    actorId,
    roles: ['analyst'],
    permissions: ['dataset:read'],
  };
}

async function createSampleFixture() {
  const csvText = 'id,name,amount\n1,alice,100\n2,BOB,200\n3,charlie,N/A\n';
  const csvBytes = new TextEncoder().encode(csvText).buffer;
  const sha = await computeSha256FromBuffer(csvBytes);
  const dataset: PreservedDataset = {
    id: 'ds-dash-1',
    fileName: 'sales.csv',
    fileExtension: 'csv',
    fileSizeBytes: csvBytes.byteLength,
    sheetName: 'CSV',
    availableSheets: ['CSV'],
    uploadedAt: '2026-01-01T00:00:00.000Z',
    sha256: sha,
    rawCsvText: csvText,
    headers: ['id', 'name', 'amount'],
    rows: [
      { sourceRow: 1, values: { id: '1', name: 'alice', amount: '100' } },
      { sourceRow: 2, values: { id: '2', name: 'BOB', amount: '200' } },
      { sourceRow: 3, values: { id: '3', name: 'charlie', amount: 'N/A' } },
    ],
    validation: {
      valid: true,
      fileName: 'sales.csv',
      fileExtension: 'csv',
      fileSizeBytes: csvBytes.byteLength,
      sheetName: 'CSV',
      availableSheets: ['CSV'],
      encodingNote: 'UTF-8',
      checks: [],
    },
    sourceKind: 'upload',
  };

  const schema = inferSchemaRules(dataset.headers, dataset.rows);
  const rules = buildDefaultRuleConfig(schema);
  const output = await runCleaningPipeline(dataset, schema, rules);

  const ruleConfigs: RuleConfig[] = [
    {
      ruleId: 'rule-trim',
      name: 'Trim Name',
      category: 'formatting',
      targetFields: ['name'],
      params: { trimWhitespace: true, casingMode: 'title_case' },
      enabled: true,
      priority: 10,
      severity: 'warning',
      scope: { tenantId: 'tenant-1', datasetId: 'ds-dash-1' },
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    {
      ruleId: 'rule-disabled-custom',
      name: 'Custom Amount Tag',
      category: 'constraints',
      targetFields: ['amount'],
      params: { customRule: { kind: 'expression', expression: 'amount > 0' } },
      enabled: false,
      priority: 20,
      severity: 'warning',
      tags: ['custom_rule', 'template:tpl-amount'],
      scope: { tenantId: 'tenant-1', datasetId: 'ds-dash-1' },
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
  ];

  const ref: DataWorkspaceDatasetRef = {
    dataset,
    checksumSha256: sha,
    preservedFileBytes: csvBytes,
    preservedMetadata: {
      checksumSha256: sha,
      storageKey: `cleandata:file:${sha}`,
      sanitizedName: 'sales.csv',
      sizeBytes: csvBytes.byteLength,
      preservedAt: dataset.uploadedAt,
      status: 'verified',
    },
    processedRows: output.processedRows,
    cleaningRules: rules,
    ruleConfigs,
    schemaRules: schema,
    beforeProfile: output.beforeProfile,
    afterProfile: output.afterProfile,
    latestRun: output.summary,
    tenantId: 'tenant-1',
    datasetId: 'ds-dash-1',
    ownerId: 'user-1',
    ruleSetVersion: rules.version,
  };

  return { ref, sha, output };
}

describe('Data Dashboard Aggregation & ETag Cache Service', () => {
  it('aggregates preserved file, schema drift, rules, history, and cleaning KPIs', async () => {
    const { ref, sha } = await createSampleFixture();
    const svc = createDataDashboardService({ maxEntries: 8 });

    const first = await svc.getDataDashboardSummary(ref, { authContext: auth() });
    expect(first.notModified).toBe(false);
    if (first.notModified) throw new Error('Expected full summary');

    expect(first.cacheHit).toBe(false);
    expect(first.etag).toMatch(/^W\/"[0-9a-f]{24}"$/);
    expect(first.snapshotVersion).toMatch(/^snap-[0-9a-f]{12}$/);
    expect(first.preservedFile.checksumSha256).toBe(sha);
    expect(first.preservedFile.checksumVerified).toBe(true);
    expect(first.rules.totalRules).toBe(2);
    expect(first.rules.enabledRules).toBe(1);
    expect(first.rules.disabledRules).toBe(1);
    expect(first.rules.customRules).toBe(1);
    expect(first.rules.templateRules).toBe(1);
    expect(first.cleaningProgress.totalRows).toBe(3);

    // Second read hits bounded LRU cache
    const second = await svc.getDataDashboardSummary(ref, { authContext: auth() });
    expect(second.notModified).toBe(false);
    if (second.notModified) throw new Error('Expected cache hit');
    expect(second.cacheHit).toBe(true);
    expect(second.etag).toBe(first.etag);

    // Conditional read with matching ETag returns notModified: true
    const cond = await svc.getDataDashboardSummary(ref, {
      authContext: auth(),
      ifNoneMatch: first.etag,
    });
    expect(cond.notModified).toBe(true);
    expect(cond.etag).toBe(first.etag);
  });

  it('invalidates cache automatically on ruleSetVersion/schema drift change and supports manual invalidation', async () => {
    const { ref } = await createSampleFixture();
    const svc = createDataDashboardService({ maxEntries: 2 });

    const resV1 = await svc.getDataDashboardSummary(ref, { authContext: auth() });
    if (resV1.notModified) throw new Error('Expected full summary');

    const resV2 = await svc.getDataDashboardSummary(
      {
        ...ref,
        ruleSetVersion: 'v2.0.0',
        schemaContext: {
          schemaVersion: 'v2.0.0',
          compareSchemasStatus: 'changed',
          columns: [{ column: 'id', dataType: 'integer' }],
          driftEntries: [{ column: 'legacy_col', kind: 'removed', previousType: 'string' }],
        },
      },
      { authContext: auth() }
    );
    if (resV2.notModified) throw new Error('Expected full summary');

    expect(resV2.cacheHit).toBe(false);
    expect(resV2.etag).not.toBe(resV1.etag);
    expect(resV2.schemaDrift.status).toBe('changed');
    expect(resV2.schemaDrift.removedCount).toBe(1);

    const cleared = svc.invalidateDashboardCache({ tenantId: 'tenant-1' });
    expect(cleared).toBe(2);
    expect(svc.getCacheStats().size).toBe(0);
  });

  it('enforces bounded LRU eviction and cross-tenant cache isolation', async () => {
    const { ref } = await createSampleFixture();
    const svc = createDataDashboardService({ maxEntries: 2 });

    await svc.getDataDashboardSummary({ ...ref, datasetId: 'ds-a' }, { authContext: auth('tenant-1') });
    await svc.getDataDashboardSummary({ ...ref, datasetId: 'ds-b' }, { authContext: auth('tenant-1') });
    await svc.getDataDashboardSummary({ ...ref, datasetId: 'ds-c' }, { authContext: auth('tenant-1') });

    expect(svc.getCacheStats().size).toBe(2);

    // Tenant 2 cannot reuse Tenant 1's entry and is blocked if dataset tenantId differs
    await expect(
      svc.getDataDashboardSummary(ref, { authContext: auth('tenant-2', 'user-1') })
    ).rejects.toMatchObject({ code: 'TENANT_MISMATCH' });
  });

  it('reconciles compensated/undone rule runs from ruleHistoryService cleanly', async () => {
    const { ref } = await createSampleFixture();
    const historyService = createRuleHistoryService({ indexedDB: null });
    const svc = createDataDashboardService();

    const scope = { tenantId: 'tenant-1', datasetId: 'ds-dash-1', schemaVersion: 'v1.0.0' };
    await historyService.recordSafeExecutionRun({
      scope,
      actor: 'user-1',
      rulesBeforeRun: ref.ruleConfigs!,
      totalInputRows: 3,
      executionResult: {
        runId: 'RUN-HIST-1',
        idempotencyKey: 'idem-hist-1',
        replayed: false,
        ruleSetVersion: 'v1.5.0',
        checksumSha256: ref.checksumSha256!,
        preservedFileVerified: true,
        errorPolicy: 'quarantine',
        status: 'completed',
        rolledBack: false,
        totalInputRows: 3,
        evaluatedRows: 3,
        cleanedRowsCount: 1,
        quarantinedCount: 0,
        skippedCount: 0,
        totalModifiedCells: 1,
        totalDurationMs: 2,
        cleanedRows: [
          { sourceRow: 1, values: { id: '1', name: 'Alice', amount: '100' } },
        ],
        quarantinedRecords: [],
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
        auditEventIds: [],
      },
    });

    await historyService.undoRuleRun({
      runId: 'RUN-HIST-1',
      actor: 'user-1',
      reason: 'Rollback bad formatting rule',
      scope,
    });

    const summary = await svc.getDataDashboardSummary(ref, {
      authContext: auth(),
      historyService,
    });
    if (summary.notModified) throw new Error('Expected full summary');

    expect(summary.history.integrityValid).toBe(true);
    expect(summary.history.isRestoredOrCompensated).toBe(true);
    expect(summary.history.compensatedRunId).toBe('RUN-HIST-1');
    expect(summary.history.lastUndoableRunId).toBeNull();
  });
});
