import { describe, expect, it } from 'vitest';
import type { PreservedDataset } from '../../../types/pipeline';
import { createEventLog } from '../../eventLog';
import { computeSha256FromText } from '../../hash';
import {
  buildDefaultRuleConfig,
  buildPipelineExecutionPlan,
  cleaningRulesToRuleConfigs,
  getPipelineRuleCategoryMetadata,
  inferSchemaRules,
  previewCleaningPipeline,
  runCleaningPipeline,
} from '../../pipelineEngine';
import { compareSnapshots, createSnapshot } from '../../snapshotTimeline';
import { buildPipelineVisualizationPayload } from '../../visualizationSelector';
import { previewRules, redactValue, type RuleConfig } from '../index';

function makeRule(partial: Partial<RuleConfig> & Pick<RuleConfig, 'ruleId' | 'category' | 'targetFields'>): RuleConfig {
  return {
    ruleId: partial.ruleId,
    category: partial.category,
    name: partial.name ?? partial.ruleId,
    targetFields: partial.targetFields,
    params: partial.params ?? {},
    enabled: partial.enabled ?? true,
    priority: partial.priority ?? 10,
    severity: partial.severity ?? 'warning',
    scope: partial.scope ?? { tenantId: 'default', datasetId: '*', schemaVersion: '*' },
    dependsOn: partial.dependsOn,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

describe('rulePreviewEngine & non-visual pipeline compatibility', () => {
  it('evaluates all 6 rule categories accurately in cumulative mode without mutating frozen inputs', async () => {
    const rawCsvText =
      'id,name,country,amount,joined,email,note\n101,  alice   smith ,usa,1250,13-Feb-26,alice@example.com,N/A';
    const sha256 = await computeSha256FromText(rawCsvText);
    const dataset: PreservedDataset = {
      id: 'ds-1',
      fileName: 'customers.csv',
      fileExtension: 'csv',
      fileSizeBytes: rawCsvText.length,
      sheetName: 'Sheet1',
      availableSheets: ['Sheet1'],
      uploadedAt: '2026-01-01T00:00:00.000Z',
      sha256,
      rawCsvText,
      headers: ['id', 'name', 'country', 'amount', 'joined', 'email', 'note'],
      rows: [
        {
          sourceRow: 1,
          values: {
            id: '101',
            name: '  alice   smith ',
            country: 'usa',
            amount: '1,250',
            joined: '13-Feb-26',
            email: 'alice@example.com',
            note: 'N/A',
          },
        },
        {
          sourceRow: 2,
          values: {
            id: '101',
            name: 'bob',
            country: 'uk',
            amount: '999999',
            joined: '2026-02-01',
            email: 'bob@example.com',
            note: 'ok',
          },
        },
      ],
      validation: {
        valid: true,
        fileName: 'customers.csv',
        fileExtension: 'csv',
        fileSizeBytes: rawCsvText.length,
        sheetName: 'Sheet1',
        availableSheets: ['Sheet1'],
        encodingNote: 'UTF-8',
        checks: [],
      },
      sourceKind: 'upload',
    };

    const snapshotBefore = JSON.stringify(dataset.rows);

    const rules: RuleConfig[] = [
      makeRule({
        ruleId: 'fmt-name',
        category: 'formatting',
        targetFields: ['name'],
        params: { trimWhitespace: true, collapseWhitespace: true, casingMode: 'title_case' },
        priority: 10,
      }),
      makeRule({
        ruleId: 'missing-note',
        category: 'missing_values',
        targetFields: ['note'],
        params: { policy: 'fill_default', fillValue: 'none' },
        priority: 20,
      }),
      makeRule({
        ruleId: 'lookup-country',
        category: 'lookup_normalization',
        targetFields: ['country'],
        params: { aliasMap: { usa: 'US', uk: 'GB' }, caseInsensitive: true },
        priority: 30,
      }),
      makeRule({
        ruleId: 'coerce-amount',
        category: 'type_coercion',
        targetFields: ['amount'],
        params: { targetType: 'integer', strictMode: true, allowThousandsSeparator: true },
        priority: 40,
      }),
      makeRule({
        ruleId: 'coerce-joined',
        category: 'type_coercion',
        targetFields: ['joined'],
        params: { targetType: 'date', locale: 'strict_quarantine' },
        priority: 45,
      }),
      makeRule({
        ruleId: 'constraint-amount',
        category: 'constraints',
        targetFields: ['amount'],
        params: { minValue: 0, maxValue: 50000 },
        priority: 50,
      }),
      makeRule({
        ruleId: 'dedup-id',
        category: 'deduplication',
        targetFields: ['id'],
        params: { keyFields: ['id'], matchMode: 'exact', keepPolicy: 'first' },
        priority: 60,
      }),
    ];

    const logger = createEventLog(20);
    const result = await previewRules(dataset, rules, {
      strategy: 'head',
      maxRows: 50,
      logger,
      compareSchemasReport: {
        reportId: 'cmp-42',
        status: 'changed',
        summary: '1 column added since baseline.',
      },
    });

    // Strict immutability guarantee
    expect(JSON.stringify(dataset.rows)).toBe(snapshotBefore);
    expect(result.guard).toEqual({
      readOnlyPreview: true,
      canCommitDirectly: false,
      originalMutated: false,
    });
    expect(result.checksumSha256).toBe(sha256);
    expect(result.checksumValidated).toBe(true);
    expect(result.compareSchemasContext).toEqual({
      reportId: 'cmp-42',
      status: 'changed',
      summary: '1 column added since baseline.',
    });

    expect(result.perRuleSummaries).toHaveLength(7);
    expect(result.counts.cells.modified).toBeGreaterThanOrEqual(5);
    expect(result.counts.cells.blocked).toBe(1); // 999999 exceeds 50000
    expect(result.counts.cells.skipped).toBe(1); // duplicate id=101 on row 2

    // Email PII in any sample or diagnostic is redacted deterministically
    expect(result.redactionReport.enabled).toBe(true);
    const emailSampleCheck = redactValue('alice@example.com', 'email');
    expect(emailSampleCheck.redacted).toBe(true);
    expect(emailSampleCheck.value).not.toContain('alice@');

    const previewEvents = logger.getEvents().filter((e) => e.type === 'rules_preview_executed');
    expect(previewEvents).toHaveLength(1);
    expect(previewEvents[0].fields.sampledCount).toBe(2);
  });

  it('redacts sensitive columns, API keys, JWTs, SSNs, and emails in preview samples and diagnostics', async () => {
    const rows = [
      {
        sourceRow: 1,
        values: {
          api_token: 'sk-superSecretToken123456',
          contact_email: '  Jane.Doe@Corp.io ',
          notes: 'Bearer eyJhbGciOiJIUzI1NiJ9.payloadvalue.sigvalue and SSN 123-45-6789',
        },
      },
    ];

    const rules: RuleConfig[] = [
      makeRule({
        ruleId: 'fmt-all',
        category: 'formatting',
        targetFields: ['api_token', 'contact_email', 'notes'],
        params: { trimWhitespace: true, casingMode: 'lower_case' },
      }),
    ];

    const res = await previewRules({ rows }, rules);
    const serialized = JSON.stringify(res.aggregateSamples);
    expect(serialized).not.toContain('sk-superSecretToken123456');
    expect(serialized).not.toContain('Jane.Doe@Corp.io');
    expect(serialized).not.toContain('123-45-6789');
    expect(res.redactionReport.redactedFieldCount).toBeGreaterThan(0);
    expect(res.redactionReport.redactedColumns).toContain('api_token');
    expect(res.redactionReport.redactedColumns).toContain('contact_email');
  });

  it('supports head, even_stride, and targeted_nulls_or_mismatches sampling strategies and enforces caps/timeouts', async () => {
    const manyRows = Array.from({ length: 30 }, (_, i) => ({
      sourceRow: i + 1,
      values: {
        name: i === 25 ? '  bad   spacing  ' : `User ${i + 1}`,
        status: i === 27 ? 'N/A' : 'active',
      },
    }));

    const rules: RuleConfig[] = [
      makeRule({
        ruleId: 'fmt-name',
        category: 'formatting',
        targetFields: ['name'],
        params: { trimWhitespace: true, collapseWhitespace: true },
      }),
      makeRule({
        ruleId: 'missing-status',
        category: 'missing_values',
        targetFields: ['status'],
        params: { policy: 'standardize_empty' },
      }),
    ];

    // Targeted strategy picks anomalous rows 26 and 28 within maxRows: 5
    const targeted = await previewRules({ rows: manyRows }, rules, {
      strategy: 'targeted_nulls_or_mismatches',
      maxRows: 5,
    });
    expect(targeted.sampledRowCount).toBe(5);
    expect(targeted.truncated).toBe(true);
    expect(targeted.perRuleSummaries.some((s) => s.samples.some((p) => p.sourceRow === 26))).toBe(true);

    // Stride strategy selects deterministic spaced subset
    const stride = await previewRules({ rows: manyRows }, rules, {
      strategy: 'even_stride',
      maxRows: 5,
    });
    expect(stride.sampledRowCount).toBe(5);
    expect(stride.strategy).toBe('even_stride');

    // Timeout cap maxDurationMs: 0 aborts safely with truncation reason
    const timedOut = await previewRules({ rows: manyRows }, rules, {
      maxDurationMs: 0,
    });
    expect(timedOut.truncated).toBe(true);
    expect(timedOut.truncationReasons.some((r) => /time budget/i.test(r))).toBe(true);
    expect(timedOut.perRuleSummaries).toHaveLength(0);
  });

  it('preserves existing runCleaningPipeline, snapshot comparison, visualization selector, and adapter wiring', async () => {
    const rawCsvText =
      'record_id,city,date,quantity,contact_email\n1,  Austin ,2026-01-05,10,ops@example.com\n2,Boston,14-Feb-26,5,team@example.com';
    const sha256 = await computeSha256FromText(rawCsvText);
    const dataset: PreservedDataset = {
      id: 'ds-compat',
      fileName: 'compat.csv',
      fileExtension: 'csv',
      fileSizeBytes: rawCsvText.length,
      sheetName: 'Sheet1',
      availableSheets: ['Sheet1'],
      uploadedAt: '2026-01-01T00:00:00.000Z',
      sha256,
      rawCsvText,
      headers: ['record_id', 'city', 'date', 'quantity', 'contact_email'],
      rows: [
        {
          sourceRow: 1,
          values: {
            record_id: '1',
            city: '  Austin ',
            date: '2026-01-05',
            quantity: '10',
            contact_email: 'ops@example.com',
          },
        },
        {
          sourceRow: 2,
          values: {
            record_id: '2',
            city: 'Boston',
            date: '14-Feb-26',
            quantity: '5',
            contact_email: 'team@example.com',
          },
        },
      ],
      validation: {
        valid: true,
        fileName: 'compat.csv',
        fileExtension: 'csv',
        fileSizeBytes: rawCsvText.length,
        sheetName: 'Sheet1',
        availableSheets: ['Sheet1'],
        encodingNote: 'UTF-8',
        checks: [],
      },
      sourceKind: 'sample',
    };

    const schema = inferSchemaRules(dataset.headers, dataset.rows);
    const defaultRules = buildDefaultRuleConfig(schema);
    const pipelineOut = await runCleaningPipeline(dataset, schema, defaultRules);

    // Existing visualization selector and snapshot comparison contracts stay intact
    const viz = buildPipelineVisualizationPayload({
      rawRows: dataset.rows,
      processedRows: pipelineOut.processedRows,
      activeRules: defaultRules,
      afterProfile: pipelineOut.afterProfile,
      checksumSha256: dataset.sha256,
    });
    expect(viz.kpis.total.count).toBe(dataset.rows.length);

    const snapA = createSnapshot({
      label: 'Baseline',
      rules: defaultRules,
      schema,
      processedRows: pipelineOut.processedRows,
      auditEvents: pipelineOut.auditEvents,
      afterProfile: pipelineOut.afterProfile,
      summary: null,
      changedCellCount: 0,
    });
    const snapB = createSnapshot({
      label: 'Baseline Copy',
      rules: defaultRules,
      schema,
      processedRows: pipelineOut.processedRows,
      auditEvents: pipelineOut.auditEvents,
      afterProfile: pipelineOut.afterProfile,
      summary: null,
      changedCellCount: 0,
    });
    expect(compareSnapshots(snapA, snapB).ruleChanges).toEqual([]);

    // New non-visual adapters work against the same dataset & rules
    const adaptedConfigs = cleaningRulesToRuleConfigs(defaultRules, schema);
    expect(adaptedConfigs.length).toBeGreaterThan(0);

    const plan = buildPipelineExecutionPlan(defaultRules, schema);
    expect(plan.valid).toBe(true);
    expect(getPipelineRuleCategoryMetadata()).toHaveLength(6);

    const preview = await previewCleaningPipeline(dataset, defaultRules, schema, {
      maxRows: 25,
    });
    expect(preview.guard.readOnlyPreview).toBe(true);
    expect(preview.sampledRowCount).toBeLessThanOrEqual(25);
  });
});
