import { describe, expect, it } from 'vitest';
import type { CleaningRuleConfig, ColumnSchemaRule } from '../../types/pipeline';
import type { RuleConfig, SchemaValidationContext } from '../rulesEngine';
import {
  buildRecipeFileName,
  exportCleaningRecipe,
  importCleaningRecipe,
  RECIPE_BUNDLE_FORMAT,
  RECIPE_BUNDLE_SCHEMA_VERSION,
  serializeCleaningRecipe,
} from '../recipeBundle';

const SAMPLE_RULES: CleaningRuleConfig = {
  version: 'v2.3.0',
  label: 'Public Audit Safe Defaults',
  trimWhitespace: true,
  normalizeNullTokens: true,
  normalizeTextCasing: true,
  parseUnambiguousDates: true,
  dateDisambiguation: 'strict_quarantine',
  deduplicateExactRows: true,
  quarantineDuplicateKeys: true,
  primaryKeyColumn: 'record_id',
  autoFixOcrDigits: false,
  quarantineOutOfRange: true,
  quarantineMissingRequired: true,
  quarantineMissingOptional: false,
  detectOutliersIqr: true,
};

const SAMPLE_SCHEMA: ColumnSchemaRule[] = [
  {
    column: 'record_id',
    expectedType: 'integer',
    required: true,
    unique: true,
    casingMode: 'none',
    trimWhitespace: true,
  },
  {
    column: 'city',
    expectedType: 'string',
    required: true,
    unique: false,
    casingMode: 'title_case',
    trimWhitespace: true,
  },
  {
    column: 'amount',
    expectedType: 'number',
    required: true,
    unique: false,
    min: 0,
    allowNegative: false,
    casingMode: 'none',
    trimWhitespace: true,
  },
];

describe('recipeBundle', () => {
  it('exports deterministic schema-versioned bundle with checksum and zero raw dataset data', async () => {
    const exportedAt = '2026-12-27T00:00:00.000Z';
    const b1 = await exportCleaningRecipe(SAMPLE_RULES, SAMPLE_SCHEMA, {
      name: 'Audit Recipe',
      author: 'QA Team',
      tags: ['safe', 'audit', 'safe'],
      exportedAt,
    });
    const b2 = await exportCleaningRecipe(SAMPLE_RULES, [...SAMPLE_SCHEMA].reverse(), {
      name: 'Audit Recipe',
      author: 'QA Team',
      tags: ['audit', 'safe'],
      exportedAt,
    });

    expect(b1.format).toBe(RECIPE_BUNDLE_FORMAT);
    expect(b1.schemaVersion).toBe(RECIPE_BUNDLE_SCHEMA_VERSION);
    expect(b1.recipeChecksumSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(b1.recipeChecksumSha256).toBe(b2.recipeChecksumSha256);
    expect(buildRecipeFileName(b1)).toBe('cleandata_v2.3.0.cleandata.json');

    const json = serializeCleaningRecipe(b1);
    expect(json).not.toContain('rawCsvText');
    expect(json).not.toContain('"rows"');
  });

  it('round-trips a valid recipe and verifies matched columns', async () => {
    const bundle = await exportCleaningRecipe(SAMPLE_RULES, SAMPLE_SCHEMA, {
      name: 'Roundtrip Bundle',
      exportedAt: '2026-12-27T00:00:00.000Z',
    });
    const ctx: SchemaValidationContext = {
      schemaVersion: 'v2.3.0',
      columns: [
        { column: 'record_id', dataType: 'integer' },
        { column: 'city', dataType: 'string' },
        { column: 'amount', dataType: 'number' },
        { column: 'extra_note', dataType: 'string' },
      ],
    };

    const plan = await importCleaningRecipe(serializeCleaningRecipe(bundle), ctx);
    expect(plan.valid).toBe(true);
    expect(plan.canApply).toBe(true);
    expect(plan.checksumStatus).toBe('verified');
    expect(plan.compatibility.isFullyCompatible).toBe(true);
    expect(plan.compatibility.matchedColumns).toHaveLength(3);
    expect(plan.compatibility.missingColumns).toHaveLength(0);
    expect(plan.compatibility.typeMismatchedColumns).toHaveLength(0);
    expect(plan.compatibility.extraDatasetColumns).toEqual(['extra_note']);
    expect(plan.suggestedPreset?.rules.version).toBe('v2.3.0');
  });

  it('detects missing and type-mismatched columns cleanly', async () => {
    const bundle = await exportCleaningRecipe(SAMPLE_RULES, SAMPLE_SCHEMA);
    const ctx: SchemaValidationContext = {
      schemaVersion: 'v1.0.0',
      columns: [
        { column: 'record_id', dataType: 'string' }, // mismatch: integer vs string
        { column: 'city', dataType: 'string' }, // match
        // 'amount' missing
      ],
    };

    const plan = await importCleaningRecipe(serializeCleaningRecipe(bundle), ctx);
    expect(plan.valid).toBe(true);
    expect(plan.compatibility.isFullyCompatible).toBe(false);
    expect(plan.compatibility.matchedColumns.map((c) => c.column)).toEqual(['city']);
    expect(plan.compatibility.missingColumns.map((c) => c.column)).toContain('amount');
    expect(plan.compatibility.typeMismatchedColumns).toHaveLength(1);
    expect(plan.compatibility.typeMismatchedColumns[0].column).toBe('record_id');
  });

  it('rejects tampered checksums and unsafe embedded raw data', async () => {
    const bundle = await exportCleaningRecipe(SAMPLE_RULES, SAMPLE_SCHEMA);
    const tampered = { ...bundle, rules: { ...bundle.rules, autoFixOcrDigits: true } };
    const tamperedPlan = await importCleaningRecipe(JSON.stringify(tampered));
    expect(tamperedPlan.valid).toBe(false);
    expect(tamperedPlan.checksumStatus).toBe('mismatch');

    const withRawData = JSON.stringify({ ...bundle, rawCsvText: 'id,ssn\n1,123-45-6789' });
    const rawPlan = await importCleaningRecipe(withRawData);
    expect(rawPlan.valid).toBe(false);
    expect(rawPlan.errors.some((e) => e.includes('raw dataset'))).toBe(true);
  });

  it('rejects unsafe ReDoS regex and invalid RuleConfig entries via validateRuleConfig', async () => {
    const unsafeRule: RuleConfig = {
      ruleId: 'unsafe-regex-1',
      category: 'constraints',
      targetFields: ['city'],
      params: { regexPattern: '(a+)+$' },
      enabled: true,
      priority: 10,
      severity: 'invalid',
      scope: {},
      createdAt: '2026-12-27T00:00:00.000Z',
      updatedAt: '2026-12-27T00:00:00.000Z',
    };
    const bundle = await exportCleaningRecipe(SAMPLE_RULES, SAMPLE_SCHEMA, {
      ruleConfigs: [unsafeRule],
    });
    const plan = await importCleaningRecipe(serializeCleaningRecipe(bundle));
    expect(plan.valid).toBe(false);
    expect(plan.rejectedRules).toHaveLength(1);
    expect(plan.rejectedRules[0].ruleId).toBe('unsafe-regex-1');
  });
});
