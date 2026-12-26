import { describe, expect, it } from 'vitest';
import {
  listRuleCategories,
  getRuleCategoryDefinition,
} from './ruleCategoriesRegistry';
import {
  getRuleConfigs,
  saveRuleConfig,
  deleteRuleConfig,
  validateRuleConfig,
  resetRuleConfigs,
  type RuleConfiguration,
} from './ruleConfigService';
import { previewRules } from './rulePreviewEngine';
import type { PreservedDataset } from '../types/pipeline';

const MOCK_DATASET: PreservedDataset = {
  id: 'ds-test-1',
  fileName: 'customers_2026.csv',
  fileExtension: 'csv',
  fileSizeBytes: 1024,
  sheetName: 'Sheet1',
  availableSheets: ['Sheet1'],
  uploadedAt: new Date().toISOString(),
  sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  rawCsvText: 'id,name,email,age\n1, Alice Smith , alice@example.com, 30 \n2, Bob Jones , bob@gamil.com, -5',
  headers: ['id', 'name', 'email', 'age'],
  rows: [
    { sourceRow: 1, values: { id: '1', name: ' Alice Smith ', email: 'alice@example.com', age: '30' } },
    { sourceRow: 2, values: { id: '2', name: ' Bob Jones ', email: 'bob@gamil.com', age: '-5' } },
  ],
  validation: {
    valid: true,
    fileName: 'customers_2026.csv',
    fileExtension: 'csv',
    fileSizeBytes: 1024,
    sheetName: 'Sheet1',
    availableSheets: ['Sheet1'],
    encodingNote: 'UTF-8',
    checks: [],
  },
  sourceKind: 'upload',
};

describe('Rules Engine Backend Suite', () => {
  it('1. Rule Categories Registry provides all 6 deterministic categories with parameter specs', () => {
    const categories = listRuleCategories();
    expect(categories).toHaveLength(6);
    expect(categories.map((c) => c.id)).toEqual([
      'formatting',
      'missing_values',
      'type_coercion',
      'deduplication',
      'constraints',
      'lookup_normalization',
    ]);

    const formattingDef = getRuleCategoryDefinition('formatting');
    expect(formattingDef).not.toBeNull();
    expect(formattingDef!.name).toBe('Universal & Text Formatting');
    expect(formattingDef!.allowedParameters.length).toBeGreaterThan(0);

    expect(getRuleCategoryDefinition('invalid_cat')).toBeNull();
  });

  it('2. Rule Configuration Service validates configs, detects priority conflicts, and handles CRUD persistence', () => {
    resetRuleConfigs([]);
    expect(getRuleConfigs()).toHaveLength(0);

    const validRule: RuleConfiguration = {
      ruleId: 'rule-trim-1',
      category: 'formatting',
      targetFields: ['name', 'email'],
      params: { trimWhitespace: true },
      enabled: true,
      priority: 10,
      severity: 'warning',
    };

    const val = validateRuleConfig(validRule);
    expect(val.valid).toBe(true);
    expect(val.errors).toHaveLength(0);

    saveRuleConfig(validRule);
    expect(getRuleConfigs()).toHaveLength(1);
    expect(getRuleConfigs()[0].ruleId).toBe('rule-trim-1');

    // Duplicate priority warning check
    const conflictingRule: RuleConfiguration = {
      ruleId: 'rule-other-2',
      category: 'missing_values',
      targetFields: ['*'],
      params: {},
      enabled: true,
      priority: 10, // Same priority
      severity: 'invalid',
    };
    const valConflict = validateRuleConfig(conflictingRule, getRuleConfigs());
    expect(valConflict.valid).toBe(true); // Valid configuration but triggers warning
    expect(valConflict.warnings.length).toBeGreaterThan(0);

    // Invalid config rejection
    const invalidRule: RuleConfiguration = {
      ruleId: '',
      category: 'formatting' as never,
      targetFields: [],
      params: {},
      enabled: true,
      priority: NaN,
      severity: 'bad' as never,
    };
    const valInvalid = validateRuleConfig(invalidRule);
    expect(valInvalid.valid).toBe(false);
    expect(valInvalid.errors.length).toBeGreaterThan(0);

    // Delete rule
    const deleted = deleteRuleConfig('rule-trim-1');
    expect(deleted).toBe(true);
    expect(getRuleConfigs()).toHaveLength(0);
    expect(deleteRuleConfig('non-existent')).toBe(false);
  });

  it('3. Before/After Preview Engine runs non-destructive dry-run, returns metrics, and masks PII', async () => {
    const sampleRules: RuleConfiguration[] = [
      {
        ruleId: 'r-1',
        category: 'formatting',
        targetFields: ['name', 'email'],
        params: { trimWhitespace: true },
        enabled: true,
        priority: 1,
        severity: 'warning',
      },
    ];

    const preview = await previewRules(MOCK_DATASET, sampleRules, { maxRows: 10 });

    expect(preview.totalTestedRows).toBe(2);
    expect(preview.checksumSha256).toBe(MOCK_DATASET.sha256);
    expect(preview.datasetName).toBe(MOCK_DATASET.fileName);
    expect(preview.beforeSample).toHaveLength(2);
    expect(preview.afterSample).toHaveLength(2);
    expect(preview.ruleMetrics.length).toBeGreaterThan(0);
    expect(preview.diagnosticsLog.length).toBeGreaterThan(0);

    // Verify PII masking in before/after samples (e.g. alice@example.com -> al***@example.com)
    const emailSample = preview.beforeSample[0].values['email'];
    expect(emailSample).not.toBe('alice@example.com');
    expect(emailSample).toContain('@example.com');

    // Verify original dataset rows remain pristine and unmutated
    expect(MOCK_DATASET.rows[0].values['name']).toBe(' Alice Smith ');
  });
});
