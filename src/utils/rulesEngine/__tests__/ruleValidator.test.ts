import { describe, expect, it } from 'vitest';
import {
  validateRuleConfig,
  validateRuleSet,
  type RuleConfig,
  type SchemaValidationContext,
} from '../index';

function baseRule(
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
    severity: partial.severity ?? 'warning',
    scope: partial.scope ?? { tenantId: 'default', datasetId: '*', schemaVersion: 'v1' },
    dependsOn: partial.dependsOn,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

const sampleSchemaContext: SchemaValidationContext = {
  schemaVersion: 'v2',
  compareSchemasReportId: 'cmp-100',
  compareSchemasStatus: 'changed',
  columns: [
    { column: 'customer_name', dataType: 'string', nullable: false, renamedFrom: 'full_name' },
    { column: 'age', dataType: 'integer', nullable: false },
    { column: 'is_active', dataType: 'boolean', nullable: false },
    { column: 'signup_date', dataType: 'date', nullable: true },
    { column: 'country_code', dataType: 'string', nullable: false },
  ],
  driftEntries: [
    {
      column: 'customer_name',
      previousColumn: 'full_name',
      kind: 'renamed',
      previousType: 'string',
      currentType: 'string',
    },
    {
      column: 'legacy_notes',
      kind: 'removed',
      previousType: 'string',
    },
  ],
};

describe('ruleValidator (Phase 2)', () => {
  it('validates valid rule parameters and returns clean flags with suggestedFix support', () => {
    const valid = validateRuleConfig(
      baseRule({
        ruleId: 'fmt-customer',
        category: 'formatting',
        targetFields: ['customer_name'],
        params: { trimWhitespace: true, casingMode: 'title_case' },
        scope: { tenantId: 'default', datasetId: '*', schemaVersion: 'v2' },
      }),
      sampleSchemaContext
    );

    expect(valid.isValid).toBe(true);
    expect(valid.canEnable).toBe(true);
    expect(valid.canExecute).toBe(true);
    expect(valid.errors).toHaveLength(0);
  });

  it('rejects bad bounds, unsafe ReDoS regexes, lookup key collisions, and invalid types', () => {
    const badBounds = validateRuleConfig(
      baseRule({
        ruleId: 'c-bounds',
        category: 'constraints',
        targetFields: ['age'],
        params: { minValue: 50, maxValue: 10 },
      }),
      sampleSchemaContext
    );
    expect(badBounds.isValid).toBe(false);
    expect(badBounds.errors.some((e) => e.code === 'CONTRADICTORY_BOUNDS')).toBe(true);
    expect(badBounds.errors[0].fieldPath).toBe('params.minValue');
    expect(badBounds.errors[0].suggestedFix.length).toBeGreaterThan(5);

    const redos = validateRuleConfig(
      baseRule({
        ruleId: 'c-redos',
        category: 'constraints',
        targetFields: ['customer_name'],
        params: { regexPattern: '([a-z]+)+$' },
      })
    );
    expect(redos.isValid).toBe(false);
    expect(redos.errors.some((e) => e.code === 'UNSAFE_REGEX')).toBe(true);

    const lookupCollision = validateRuleConfig(
      baseRule({
        ruleId: 'lk-collision',
        category: 'lookup_normalization',
        targetFields: ['country_code'],
        params: {
          caseInsensitive: true,
          aliasMap: { usa: 'US', USA: 'United States' },
        },
      }),
      sampleSchemaContext
    );
    expect(lookupCollision.isValid).toBe(false);
    expect(lookupCollision.errors.some((e) => e.code === 'LOOKUP_KEY_COLLISION')).toBe(true);
  });

  it('detects missing/renamed/removed columns, type mismatches, nullability warnings, and schema drift', () => {
    const renamed = validateRuleConfig(
      baseRule({
        ruleId: 'fmt-renamed',
        category: 'formatting',
        targetFields: ['full_name'],
      }),
      sampleSchemaContext
    );
    expect(renamed.isValid).toBe(false);
    expect(renamed.errors.some((e) => e.code === 'RENAMED_TARGET_COLUMN')).toBe(true);
    expect(renamed.errors.find((e) => e.code === 'RENAMED_TARGET_COLUMN')?.suggestedFix).toContain(
      'customer_name'
    );

    const removed = validateRuleConfig(
      baseRule({
        ruleId: 'fmt-removed',
        category: 'formatting',
        targetFields: ['legacy_notes'],
      }),
      sampleSchemaContext
    );
    expect(removed.isValid).toBe(false);
    expect(removed.errors.some((e) => e.code === 'REMOVED_TARGET_COLUMN')).toBe(true);

    const badCoerce = validateRuleConfig(
      baseRule({
        ruleId: 'coerce-bool-date',
        category: 'type_coercion',
        targetFields: ['is_active'],
        params: { targetType: 'date' },
      }),
      sampleSchemaContext
    );
    expect(badCoerce.isValid).toBe(false);
    expect(badCoerce.errors.some((e) => e.code === 'INCOMPATIBLE_COERCION_TARGET')).toBe(true);

    const nullabilityWarn = validateRuleConfig(
      baseRule({
        ruleId: 'missing-nonnull',
        category: 'missing_values',
        targetFields: ['customer_name'],
        params: { policy: 'standardize_empty' },
        scope: { tenantId: 'default', datasetId: '*', schemaVersion: 'v2' },
      }),
      sampleSchemaContext
    );
    expect(nullabilityWarn.isValid).toBe(true);
    expect(nullabilityWarn.warnings.some((w) => w.code === 'NULLABILITY_MISMATCH')).toBe(true);
  });

  it('detects dependency cycles, duplicate IDs, priority collisions, contradictory coercions, and unsafe cascading overwrites', () => {
    const scope = { tenantId: 't1', datasetId: 'ds1', schemaVersion: 'v2' };
    const result = validateRuleSet(
      [
        baseRule({
          ruleId: 'r-dup',
          category: 'type_coercion',
          targetFields: ['age'],
          params: { targetType: 'integer' },
          priority: 10,
          scope,
        }),
        baseRule({
          ruleId: 'r-dup',
          category: 'type_coercion',
          targetFields: ['age'],
          params: { targetType: 'float' },
          priority: 10,
          scope,
        }),
        baseRule({
          ruleId: 'r-cyc-a',
          category: 'formatting',
          targetFields: ['customer_name'],
          params: { trimWhitespace: true, casingMode: 'lower_case' },
          dependsOn: ['r-cyc-b'],
          priority: 20,
          scope,
        }),
        baseRule({
          ruleId: 'r-cyc-b',
          category: 'constraints',
          targetFields: ['customer_name'],
          params: { minLength: 2 },
          dependsOn: ['r-cyc-a'],
          priority: 20,
          scope,
        }),
      ],
      sampleSchemaContext
    );

    expect(result.isValid).toBe(false);
    expect(result.canExecute).toBe(false);
    expect(result.errors.some((e) => e.code === 'DUPLICATE_RULE_ID')).toBe(true);
    expect(result.errors.some((e) => e.code === 'CONTRADICTORY_COERCION')).toBe(true);
    expect(result.errors.some((e) => e.code === 'DEPENDENCY_CYCLE')).toBe(true);
    expect(result.warnings.some((w) => w.code === 'DUPLICATE_PRIORITY')).toBe(true);
    expect(result.warnings.some((w) => w.code === 'UNSAFE_CASCADING_OVERWRITE')).toBe(true);
  });
});
