import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import type { PreservedDataset, RawRow } from '../../../types/pipeline';
import { computeSha256FromBuffer } from '../../hash';
import {
  approveAndApplyPipelineRecommendations,
  buildDefaultRuleConfig,
  createPipelineCustomRule,
  executePipelineRulesSafely,
  inferSchemaRules,
  instantiatePipelineTemplate,
  listPipelineRuleTemplates,
  queryPipelineRuleHistory,
  recommendPipelineRulesForDataset,
  runCleaningPipeline,
  undoPipelineRuleRun,
} from '../../pipelineEngine';
import { preserveUploadedFile } from '../../preserveUploadedFile';
import { compareSnapshots, createSnapshot } from '../../snapshotTimeline';
import { buildPipelineVisualizationPayload } from '../../visualizationSelector';
import { createRuleTemplateService, createRulesEngineFacade } from '../index';

describe('Phase 4 End-to-End Lifecycle & Zero-Regression Integration', () => {
  it('completes recommend -> previewHook -> approve -> template/custom -> safeExecute -> verifyIntegrity -> compensatingUndo while keeping preserved file immutable', async () => {
    const idb = new IDBFactory();
    const csvText = 'id,email,amount,country\n1,  Alice@Corp.IO ,100,usa\n2,bob@corp.io,250,can';
    const file = new File([csvText], 'orders.csv', { type: 'text/csv' });
    const preserved = await preserveUploadedFile(file, {
      indexedDB: idb,
      dbName: `p4-orig-${Date.now()}`,
    });
    const fileBytes = await file.arrayBuffer();
    const fileSha = await computeSha256FromBuffer(fileBytes);
    expect(preserved.checksumSha256).toBe(fileSha);

    const rows: RawRow[] = [
      { sourceRow: 1, values: { id: '1', email: '  Alice@Corp.IO ', amount: '100', country: 'usa' } },
      { sourceRow: 2, values: { id: '2', email: 'bob@corp.io', amount: '250', country: 'can' } },
    ];
    Object.freeze(rows.map((r) => Object.freeze({ ...r, values: Object.freeze({ ...r.values }) })));

    const dataset: PreservedDataset = {
      id: 'ds-p4-e2e',
      fileName: preserved.sanitizedName,
      fileExtension: 'csv',
      fileSizeBytes: preserved.sizeBytes,
      sheetName: 'Sheet1',
      availableSheets: ['Sheet1'],
      uploadedAt: preserved.preservedAt,
      sha256: preserved.checksumSha256,
      rawCsvText: csvText,
      headers: ['id', 'email', 'amount', 'country'],
      rows,
      validation: {
        valid: true,
        fileName: 'orders.csv',
        fileExtension: 'csv',
        fileSizeBytes: preserved.sizeBytes,
        sheetName: 'Sheet1',
        availableSheets: ['Sheet1'],
        encodingNote: 'UTF-8',
        checks: [],
      },
      sourceKind: 'upload',
    };

    const scope = { tenantId: 'default', datasetId: dataset.id, schemaVersion: 'v1' };
    const schema = inferSchemaRules(dataset.headers, dataset.rows);

    const facade = createRulesEngineFacade({ indexedDB: idb, dbName: `p4-facade-${Date.now()}` });

    // 1. Profile & Recommend via pipeline adapter
    const recResult = await recommendPipelineRulesForDataset(dataset, schema, { scope });
    expect(recResult.recommendations.length).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(recResult.outboundPayloadRedacted)).not.toContain('Alice@Corp.IO');

    // 2. Preview recommendation read-only
    const firstRec = recResult.recommendations[0];
    const preview = await firstRec.previewHook({ maxRows: 10 });
    expect(preview.guard.readOnlyPreview).toBe(true);

    // 3. Explicitly approve & apply recommendation
    const { result: applyOut } = await approveAndApplyPipelineRecommendations({
      recommendationResult: recResult,
      approvedIds: [firstRec.recommendationId],
      actor: 'analyst@corp.io',
      configService: facade.configService,
      schema,
      auditLogger: facade.auditLogger,
      historyService: facade.historyService,
    });
    expect(applyOut.applied).toBe(true);

    // 4. List templates & instantiate + create a custom lookup rule
    const templates = await listPipelineRuleTemplates(facade.templateService);
    expect(templates).toHaveLength(8);
    const tplOut = await instantiatePipelineTemplate(
      facade.templateService,
      {
        templateId: 'tpl-numeric-range-guard',
        ruleId: 'tpl-amount-range',
        targetFields: ['amount'],
        scope,
        paramOverrides: { minValue: 0, maxValue: 200, action: 'quarantine' },
        persist: true,
        actor: 'analyst@corp.io',
      },
      schema
    );
    expect(tplOut.success).toBe(true);

    const customOut = await createPipelineCustomRule(
      facade.templateService,
      {
        ruleId: 'custom-country-norm',
        name: 'Normalize Country',
        targetFields: ['country'],
        scope,
        persist: true,
        definition: {
          kind: 'lookup_mapping',
          aliasMap: { usa: 'US', can: 'CA' },
          caseInsensitive: true,
        },
      },
      schema
    );
    expect(customOut.valid).toBe(true);

    // 5. Execute all active rules safely and record in append-only history
    const activeRules = await facade.configService.listRules(scope);
    const execResult = await facade.executeRulesSafely(
      { rows, checksumSha256: fileSha },
      {
        rules: activeRules,
        scope,
        ruleSetVersion: 'v1.0.0',
        preservedFileBytes: fileBytes,
        ledger: facade.idempotencyLedger,
        auditLogger: facade.auditLogger,
      }
    );
    expect(execResult.status).toBe('completed');
    expect(execResult.preservedFileVerified).toBe(true);
    expect(execResult.cleanedRowsCount).toBe(1);
    expect(execResult.cleanedRows[0].values.country).toBe('US');
    expect(execResult.quarantinedCount).toBe(1);

    await facade.historyService.recordSafeExecutionRun({
      executionResult: execResult,
      rulesBeforeRun: activeRules,
      rulesAfterRun: activeRules,
      scope,
      actor: 'analyst@corp.io',
    });

    // 6. Query history & verify integrity, then execute compensating undo
    const histBeforeUndo = await queryPipelineRuleHistory(facade.historyService, scope);
    expect(histBeforeUndo.integrity.valid).toBe(true);

    const undoResult = await undoPipelineRuleRun(facade.historyService, {
      runId: execResult.runId,
      scope,
      actor: 'analyst@corp.io',
      reason: 'Rollback E2E amount range quarantine',
      preservedFileBytes: fileBytes,
      configService: facade.configService,
      auditLogger: facade.auditLogger,
    });
    expect(undoResult.success).toBe(true);
    expect(undoResult.checksumVerified).toBe(true);
    expect(undoResult.reconciledState.quarantinedCount).toBe(0);

    const histAfterUndo = await queryPipelineRuleHistory(facade.historyService, scope);
    expect(histAfterUndo.integrity.valid).toBe(true);

    // 7. Confirm zero regression on legacy pipelineEngine, visualizationSelector, and snapshotTimeline
    const defaultConfig = buildDefaultRuleConfig(schema);
    const legacy = await runCleaningPipeline(dataset, schema, defaultConfig);
    expect(legacy.processedRows).toHaveLength(2);

    const viz = buildPipelineVisualizationPayload({
      rawRows: dataset.rows,
      processedRows: legacy.processedRows,
      activeRules: defaultConfig,
      afterProfile: legacy.afterProfile,
      checksumSha256: fileSha,
    });
    expect(viz.kpis.total.count).toBe(2);
    expect(viz.schemaComparison.status).toBe('none');

    const snap = createSnapshot({
      label: 'Phase 4 Regression',
      rules: defaultConfig,
      schema,
      processedRows: legacy.processedRows,
      auditEvents: legacy.auditEvents,
      afterProfile: legacy.afterProfile,
      summary: null,
      changedCellCount: 0,
    });
    expect(compareSnapshots(snap, snap).isIdentical).toBe(true);

    const directTemplateSvc = createRuleTemplateService({ indexedDB: null });
    expect((await directTemplateSvc.listTemplates()).length).toBe(8);

    const safeDirect = await executePipelineRulesSafely(dataset, defaultConfig, schema, {
      persistence: { indexedDB: null },
    });
    expect(safeDirect.status).toBe('completed');
  });
});
