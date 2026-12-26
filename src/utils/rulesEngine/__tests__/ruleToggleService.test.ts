import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import {
  createRuleAuditLogger,
  createRuleConfigService,
  createRuleToggleService,
  OptimisticConcurrencyError,
  type SchemaValidationContext,
} from '../index';

describe('ruleToggleService (Phase 2)', () => {
  it('manages enable/disable state per scope, enforces optimistic concurrency, and records full audit metadata', async () => {
    const idb = new IDBFactory();
    const dbSuffix = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const configService = createRuleConfigService({
      indexedDB: idb,
      dbName: `tog-cfg-${dbSuffix}`,
    });
    const auditLogger = createRuleAuditLogger({
      indexedDB: idb,
      dbName: `tog-audit-${dbSuffix}`,
    });
    const schemaCtx: SchemaValidationContext = {
      schemaVersion: 'v1',
      columns: [{ column: 'city', dataType: 'string', nullable: true }],
    };
    const scope = { tenantId: 'acme', datasetId: 'customers', schemaVersion: 'v1' };

    await configService.createRule({
      ruleId: 'fmt-city',
      category: 'formatting',
      targetFields: ['city'],
      params: { trimWhitespace: true, casingMode: 'title_case' },
      enabled: true,
      scope,
    });

    const toggleService = createRuleToggleService({
      configService,
      auditLogger,
      defaultSchemaContext: schemaCtx,
      indexedDB: idb,
      dbName: `tog-state-${dbSuffix}`,
    });

    // Disable at expectedVersion: 1 -> v2
    const disabledRes = await toggleService.setRuleEnabled({
      ruleId: 'fmt-city',
      enabled: false,
      scope,
      expectedVersion: 1,
      updatedBy: 'analyst-1',
      reason: 'Temporarily pausing normalization',
    });
    expect(disabledRes.applied).toBe(true);
    expect(disabledRes.enabled).toBe(false);
    expect(disabledRes.previousVersion).toBe(1);
    expect(disabledRes.newVersion).toBe(2);
    expect(disabledRes.auditRecord?.updatedBy).toBe('analyst-1');
    expect(disabledRes.auditRecord?.schemaVersionAtUpdate).toBe('v1');

    // Stale expectedVersion: 1 triggers OptimisticConcurrencyError (VERSION_CONFLICT)
    let caughtErr: unknown;
    try {
      await toggleService.setRuleEnabled({
        ruleId: 'fmt-city',
        enabled: true,
        scope,
        expectedVersion: 1,
        updatedBy: 'analyst-2',
        reason: 'Stale re-enable',
      });
    } catch (err) {
      caughtErr = err;
    }
    expect(caughtErr).toBeInstanceOf(OptimisticConcurrencyError);
    expect((caughtErr as OptimisticConcurrencyError).code).toBe('VERSION_CONFLICT');
    expect((caughtErr as OptimisticConcurrencyError).actualVersion).toBe(2);

    // Conflict was logged cleanly
    const conflictLogs = await auditLogger.listAuditEvents({
      scope,
      eventType: 'optimistic_lock_conflict',
    });
    expect(conflictLogs).toHaveLength(1);

    // Re-enable with current version 2 -> v3
    const reenabledRes = await toggleService.setRuleEnabled({
      ruleId: 'fmt-city',
      enabled: true,
      scope,
      expectedVersion: 2,
      updatedBy: 'analyst-2',
      reason: 'Verified ready',
    });
    expect(reenabledRes.applied).toBe(true);
    expect(reenabledRes.newVersion).toBe(3);

    // Fresh service instance reloads persisted state & history from IndexedDB
    const reloadedToggleService = createRuleToggleService({
      configService,
      auditLogger,
      indexedDB: idb,
      dbName: `tog-state-${dbSuffix}`,
    });
    const state = await reloadedToggleService.getRuleToggleState('fmt-city', scope);
    expect(state?.version).toBe(3);
    expect(state?.enabled).toBe(true);

    const history = await reloadedToggleService.getRuleToggleHistory(scope, 'fmt-city');
    expect(history).toHaveLength(2);
    expect(history.map((h) => h.newVersion)).toEqual([2, 3]);
  });

  it('flags schema drift, blocks invalid re-enable with structured findings, and clears drift once schema aligns', async () => {
    const configService = createRuleConfigService({ indexedDB: null });
    const scope = { tenantId: 't1', datasetId: 'orders', schemaVersion: 'v1' };

    await configService.createRule({
      ruleId: 'fmt-region',
      category: 'formatting',
      targetFields: ['region'],
      params: { trimWhitespace: true },
      enabled: true,
      scope,
    });

    const toggleService = createRuleToggleService({
      configService,
      indexedDB: null,
    });

    // Simulate schema drift removing/renaming "region" -> "sales_region" in v2
    const driftedSchema: SchemaValidationContext = {
      schemaVersion: 'v2',
      columns: [{ column: 'sales_region', dataType: 'string', renamedFrom: 'region' }],
      driftEntries: [{ column: 'sales_region', previousColumn: 'region', kind: 'renamed' }],
    };

    const flagged = await toggleService.markRulesForSchemaDrift(scope, driftedSchema);
    expect(flagged).toHaveLength(1);
    expect(flagged[0].driftState.drifted).toBe(true);

    // Attempting to re-enable while rule still references old column "region" must block
    const blocked = await toggleService.setRuleEnabled({
      ruleId: 'fmt-region',
      enabled: true,
      scope,
      updatedBy: 'lead-eng',
      reason: 'Attempting re-enable without updating targetFields',
      schemaContext: driftedSchema,
    });
    expect(blocked.applied).toBe(false);
    expect(blocked.blockedByValidation).toBe(true);
    expect(blocked.enabled).toBe(false);
    expect(blocked.validation?.errors.some((e) => e.code === 'RENAMED_TARGET_COLUMN')).toBe(true);

    // Fix targetFields to "sales_region" and re-enable -> succeeds and clears drift flag
    await configService.updateRule('fmt-region', { targetFields: ['sales_region'] }, scope);
    const fixed = await toggleService.setRuleEnabled({
      ruleId: 'fmt-region',
      enabled: true,
      scope,
      updatedBy: 'lead-eng',
      reason: 'Target column updated to sales_region',
      schemaContext: driftedSchema,
    });
    expect(fixed.applied).toBe(true);
    expect(fixed.blockedByValidation).toBe(false);
    expect(fixed.driftState.drifted).toBe(false);
    expect(fixed.auditRecord?.driftCleared).toBe(true);
  });

  it('supports bulkToggleRules cleanly with in-memory fallback', async () => {
    const configService = createRuleConfigService({ indexedDB: null });
    const scope = { tenantId: 't-bulk', datasetId: 'ds' };
    await configService.bulkUpsertRules(
      [
        { ruleId: 'r1', category: 'formatting', targetFields: ['a'], params: { trimWhitespace: true } },
        { ruleId: 'r2', category: 'formatting', targetFields: ['b'], params: { trimWhitespace: true } },
      ],
      scope
    );

    const toggleService = createRuleToggleService({ configService, indexedDB: null });
    const results = await toggleService.bulkToggleRules([
      { ruleId: 'r1', enabled: false, scope, updatedBy: 'admin', reason: 'bulk off' },
      { ruleId: 'r2', enabled: false, scope, updatedBy: 'admin', reason: 'bulk off' },
    ]);
    expect(results).toHaveLength(2);
    expect(results.every((r) => r.applied && r.enabled === false)).toBe(true);
  });
});
