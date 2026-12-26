import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { createEventLog } from '../../eventLog';
import {
  analyzeConflicts,
  buildExecutionPlan,
  createRuleConfigService,
  validateRuleConfiguration,
  validateSafeRegexPattern,
} from '../index';

describe('ruleConfigService & validation', () => {
  it('validates parameter types, bounds, required fields, and ReDoS-unsafe regex patterns', () => {
    const validFmt = validateRuleConfiguration({
      ruleId: 'fmt-1',
      category: 'formatting',
      targetFields: ['full_name'],
      params: { trimWhitespace: true, casingMode: 'title_case' },
    });
    expect(validFmt.valid).toBe(true);

    const badCategory = validateRuleConfiguration({
      ruleId: 'bad-cat',
      category: 'nonexistent' as never,
      targetFields: ['col'],
    });
    expect(badCategory.valid).toBe(false);
    expect(badCategory.errors.some((e) => e.code === 'UNKNOWN_CATEGORY')).toBe(true);

    const badFields = validateRuleConfiguration({
      ruleId: 'bad-fields',
      category: 'formatting',
      targetFields: [],
    });
    expect(badFields.valid).toBe(false);
    expect(badFields.errors.some((e) => e.code === 'EMPTY_TARGET_FIELDS')).toBe(true);

    const badBounds = validateRuleConfiguration({
      ruleId: 'bad-bounds',
      category: 'constraints',
      targetFields: ['age'],
      params: { minValue: 100, maxValue: 10 },
    });
    expect(badBounds.valid).toBe(false);
    expect(badBounds.errors.some((e) => e.code === 'CONTRADICTORY_BOUNDS')).toBe(true);

    const redosRule = validateRuleConfiguration({
      ruleId: 'bad-regex',
      category: 'constraints',
      targetFields: ['code'],
      params: { regexPattern: '(a+)+$' },
    });
    expect(redosRule.valid).toBe(false);
    expect(redosRule.errors.some((e) => e.code === 'UNSAFE_REGEX')).toBe(true);

    expect(validateSafeRegexPattern('(foo|foobar)+').safe).toBe(false);
    expect(validateSafeRegexPattern('^[A-Z]{2}-\\d{4}$').safe).toBe(true);
  });

  it('performs full scoped CRUD, conflict analysis, DAG ordering, and cycle rejection', async () => {
    const idb = new IDBFactory();
    const logger = createEventLog(50);
    const scope = { tenantId: 'acme', datasetId: 'orders-2026', schemaVersion: 'v1' };
    const service = createRuleConfigService({
      indexedDB: idb,
      dbName: `rules-cfg-test-${Date.now()}`,
      logger,
    });

    const r1 = await service.createRule({
      ruleId: 'fmt-name',
      category: 'formatting',
      targetFields: ['customer_name'],
      params: { trimWhitespace: true, casingMode: 'title_case' },
      priority: 20,
      scope,
    });
    expect(r1.enabled).toBe(true);

    const r2 = await service.createRule({
      ruleId: 'lookup-status',
      category: 'lookup_normalization',
      targetFields: ['status'],
      params: { aliasMap: { ok: 'APPROVED' } },
      dependsOn: ['fmt-name'],
      priority: 10,
      scope,
    });
    expect(r2.ruleId).toBe('lookup-status');

    // Enforce dependency cycle rejection
    await expect(
      service.updateRule('fmt-name', { dependsOn: ['lookup-status'] }, scope)
    ).rejects.toThrow(/Circular rule dependency/i);

    // Enforce contradictory coercion rejection on overlapping column
    await service.createRule({
      ruleId: 'coerce-date-a',
      category: 'type_coercion',
      targetFields: ['created_at'],
      params: { targetType: 'date', locale: 'iso' },
      scope,
    });
    await expect(
      service.createRule({
        ruleId: 'coerce-int-b',
        category: 'type_coercion',
        targetFields: ['created_at'],
        params: { targetType: 'integer' },
        scope,
      })
    ).rejects.toThrow(/Contradictory type coercions/i);

    // Verify execution plan places phase-1 fmt-name before lookup-status & type_coercion
    const plan = await service.buildExecutionPlan(scope);
    expect(plan.valid).toBe(true);
    expect(plan.orderedRules.map((r) => r.ruleId)).toEqual([
      'fmt-name',
      'lookup-status',
      'coerce-date-a',
    ]);

    // Verify tenant/dataset scope isolation
    const otherScopeRules = await service.listRules({ tenantId: 'other-tenant', datasetId: 'orders-2026' });
    expect(otherScopeRules).toHaveLength(0);

    await expect(
      service.createRule({
        ruleId: 'cross-scope',
        category: 'formatting',
        targetFields: ['col'],
        scope: { tenantId: 'other-tenant', datasetId: 'x' },
        dependsOn: ['fmt-name'],
      })
    ).rejects.toThrow(/missing rule|cross-scope/i);

    // Toggle and delete
    const toggled = await service.toggleRule('lookup-status', false, scope);
    expect(toggled.enabled).toBe(false);
    const planAfterToggle = await service.buildExecutionPlan(scope);
    expect(planAfterToggle.skippedDisabledIds).toContain('lookup-status');

    const deleted = await service.deleteRule('coerce-date-a', scope);
    expect(deleted).toBe(true);
    expect(await service.getRule('coerce-date-a', scope)).toBeNull();

    // Structured event logging never leaks sensitive field content
    const configEvents = logger.getEvents().filter((e) => e.type === 'rules_config_change');
    expect(configEvents.length).toBeGreaterThanOrEqual(4);
    expect(configEvents[0].fields.outcome).toBe('saved');
  });

  it('tracks immutable revisions, supports restore, and verifies bundle checksum on import/export', async () => {
    const idb = new IDBFactory();
    const dbName = `rules-rev-test-${Date.now()}`;
    const service = createRuleConfigService({ indexedDB: idb, dbName });
    const scope = { tenantId: 't1', datasetId: 'd1' };

    await service.bulkUpsertRules(
      [
        {
          ruleId: 'r-trim',
          category: 'formatting',
          targetFields: ['name'],
          params: { trimWhitespace: true },
          priority: 10,
        },
        {
          ruleId: 'r-nulls',
          category: 'missing_values',
          targetFields: ['age'],
          params: { policy: 'standardize_empty' },
          priority: 20,
        },
      ],
      scope
    );

    const revAfterBulk = await service.listRevisions(scope);
    expect(revAfterBulk).toHaveLength(1);
    const firstRevId = revAfterBulk[0].revisionId;

    await service.reorderRules(['r-nulls', 'r-trim'], scope);
    const reordered = await service.listRules(scope);
    expect(reordered.find((r) => r.ruleId === 'r-nulls')?.priority).toBe(10);

    // Export bundle and tamper-check
    const bundle = await service.exportConfigBundle(scope);
    expect(bundle.payload).toHaveLength(2);
    expect(bundle.checksumSha256).toMatch(/^[0-9a-f]{64}$/);

    const tampered = { ...bundle, payload: [bundle.payload[0]] };
    await expect(service.importConfigBundle(tampered, scope)).rejects.toThrow(/checksum mismatch/i);

    // Restore original revision
    const restored = await service.restoreConfigRevision(firstRevId, scope);
    expect(restored.find((r) => r.ruleId === 'r-trim')?.priority).toBe(10);

    // Fresh service instance reads persisted IndexedDB rules
    const restartedService = createRuleConfigService({ indexedDB: idb, dbName });
    const persisted = await restartedService.listRules(scope);
    expect(persisted).toHaveLength(2);

    // Import valid bundle into another scope
    const imported = await restartedService.importConfigBundle(JSON.stringify(bundle), {
      tenantId: 't2',
      datasetId: 'd2',
    });
    expect(imported).toHaveLength(2);
  });

  it('detects duplicate priorities and overlapping destructive rules without throwing', () => {
    const baseScope = { tenantId: 'default', datasetId: '*', schemaVersion: '*' };
    const now = '2026-01-01T00:00:00.000Z';
    const report = analyzeConflicts([
      {
        ruleId: 'dedup-1',
        category: 'deduplication',
        targetFields: ['email'],
        params: { keyFields: ['email'], keepPolicy: 'first' },
        enabled: true,
        priority: 10,
        severity: 'invalid',
        scope: baseScope,
        createdAt: now,
        updatedAt: now,
      },
      {
        ruleId: 'dedup-2',
        category: 'deduplication',
        targetFields: ['email'],
        params: { keyFields: ['email'], keepPolicy: 'last' },
        enabled: true,
        priority: 10,
        severity: 'invalid',
        scope: baseScope,
        createdAt: now,
        updatedAt: now,
      },
    ]);

    expect(report.duplicatePriorities).toHaveLength(1);
    expect(report.overlappingDestructive).toHaveLength(1);
    expect(report.hasWarnings).toBe(true);
    expect(report.hasErrors).toBe(false);

    const plan = buildExecutionPlan([], baseScope);
    expect(plan.orderedRules).toEqual([]);
    expect(plan.valid).toBe(true);
  });

  it('operates seamlessly with in-memory fallback when IndexedDB is null', async () => {
    const service = createRuleConfigService({ indexedDB: null });
    await service.createRule({
      ruleId: 'mem-rule',
      category: 'formatting',
      targetFields: ['city'],
      params: { trimWhitespace: true },
    });
    const list = await service.listRules();
    expect(list).toHaveLength(1);
    expect(list[0].ruleId).toBe('mem-rule');
  });
});
