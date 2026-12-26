import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { computeSha256FromBuffer } from '../../hash';
import {
  createRuleAuditLogger,
  createRuleConfigService,
  createRuleTemplateService,
  executeRulesSafely,
  previewRules,
  type SchemaValidationContext,
} from '../index';

describe('ruleTemplateService & customRuleExecutor (Phase 4 Versioned Templates & Custom Rules)', () => {
  const scope = { tenantId: 'acme', datasetId: 'ds-tpl', schemaVersion: 'v1' };
  const schemaContext: SchemaValidationContext = {
    schemaVersion: 'v1',
    columns: [
      { column: 'email', dataType: 'email', nullable: false },
      { column: 'price', dataType: 'number', nullable: false },
      { column: 'qty', dataType: 'integer', nullable: false },
      { column: 'total', dataType: 'number', nullable: false },
      { column: 'phone', dataType: 'string', nullable: true },
      { column: 'country', dataType: 'string', nullable: false },
    ],
  };

  it('lists all 8 curated built-in global templates and filters by category and column type', async () => {
    const svc = createRuleTemplateService({ indexedDB: null });
    const all = await svc.listTemplates({ scope: 'global' });
    expect(all).toHaveLength(8);
    expect(all.every((t) => t.builtIn && t.templateScope === 'global' && !t.deprecated)).toBe(true);

    const dateOrNum = await svc.listTemplates({ columnType: 'number', category: 'type_coercion' });
    expect(dateOrNum.some((t) => t.templateId === 'tpl-currency-coercion')).toBe(true);
  });

  it('persists immutable versioned tenant/global templates in IndexedDB and deprecates versions cleanly', async () => {
    const idb = new IDBFactory();
    const dbName = `tpl-idb-${Date.now()}`;
    const svc = createRuleTemplateService({ indexedDB: idb, dbName });

    const v1 = await svc.createTemplateVersion({
      templateId: 'tpl-tenant-amount-guard',
      version: '1.0.0',
      name: 'Acme Amount Guard v1',
      description: 'Validates transaction amounts.',
      category: 'constraints',
      templateScope: 'tenant',
      tenantId: 'acme',
      allowedColumnTypes: ['number', 'integer'],
      defaultParams: { minValue: 1, maxValue: 5000, action: 'quarantine' },
    });
    expect(v1.version).toBe('1.0.0');

    // Re-creating the exact same version must fail (immutability guarantee)
    await expect(
      svc.createTemplateVersion({
        templateId: 'tpl-tenant-amount-guard',
        version: '1.0.0',
        name: 'Overwrite attempt',
        description: 'Should fail',
        category: 'constraints',
        templateScope: 'tenant',
        tenantId: 'acme',
        allowedColumnTypes: ['number'],
        defaultParams: {},
      })
    ).rejects.toThrow(/immutable/i);

    const v2 = await svc.createTemplateVersion({
      templateId: 'tpl-tenant-amount-guard',
      name: 'Acme Amount Guard v2',
      description: 'Expanded range.',
      category: 'constraints',
      templateScope: 'tenant',
      tenantId: 'acme',
      allowedColumnTypes: ['number', 'integer'],
      defaultParams: { minValue: 0, maxValue: 10000, action: 'quarantine' },
    });
    expect(v2.version).toBe('1.1.0');

    await svc.deprecateTemplateVersion('tpl-tenant-amount-guard', '1.0.0', 'Replaced by 1.1.0');

    // Reload from a fresh service pointing at the same IndexedDB instance
    const reloaded = createRuleTemplateService({ indexedDB: idb, dbName });
    const latest = await reloaded.getTemplate('tpl-tenant-amount-guard');
    expect(latest?.version).toBe('1.1.0');
    const oldPinned = await reloaded.getTemplate('tpl-tenant-amount-guard', '1.0.0');
    expect(oldPinned?.deprecated).toBe(true);
    expect((await reloaded.listTemplates({ includeDeprecated: false, tenantId: 'acme' })).some(
      (t) => t.templateId === 'tpl-tenant-amount-guard' && t.version === '1.0.0'
    )).toBe(false);
  });

  it('enforces tenant isolation, column-type compatibility, and parameter validation during instantiateTemplate', async () => {
    const svc = createRuleTemplateService({ indexedDB: null });
    await svc.createTemplateVersion({
      templateId: 'tpl-acme-only',
      version: '1.0.0',
      name: 'Acme Confidential Lookup',
      description: 'Tenant specific',
      category: 'lookup_normalization',
      templateScope: 'tenant',
      tenantId: 'acme',
      allowedColumnTypes: ['string'],
      defaultParams: { aliasMap: { us: 'US' }, caseInsensitive: true },
    });

    // Wrong tenant denied
    const crossTenant = await svc.instantiateTemplate({
      templateId: 'tpl-acme-only',
      ruleId: 'r-cross',
      targetFields: ['country'],
      scope: { tenantId: 'other-tenant', datasetId: 'ds-tpl', schemaVersion: 'v1' },
      schemaContext,
    });
    expect(crossTenant.success).toBe(false);
    expect(crossTenant.errors.some((e) => e.code === 'TENANT_SCOPE_VIOLATION')).toBe(true);

    // Incompatible column type rejected (email template on numeric column)
    const badColType = await svc.instantiateTemplate({
      templateId: 'tpl-email-normalize',
      ruleId: 'r-bad-col',
      targetFields: ['price'],
      scope,
      schemaContext,
    });
    expect(badColType.success).toBe(false);
    expect(badColType.errors.some((e) => e.code === 'TEMPLATE_COLUMN_TYPE_INCOMPATIBLE')).toBe(true);

    // Invalid parameter override rejected
    const badOverride = await svc.instantiateTemplate({
      templateId: 'tpl-numeric-range-guard',
      ruleId: 'r-bad-param',
      targetFields: ['price'],
      scope,
      schemaContext,
      paramOverrides: { minValue: 'not-a-number' },
    });
    expect(badOverride.success).toBe(false);
    expect(badOverride.errors.some((e) => e.code === 'INVALID_PARAM_TYPE')).toBe(true);

    // Valid instantiation succeeds & routes through validateRuleConfig
    const good = await svc.instantiateTemplate({
      templateId: 'tpl-phone-cleanup',
      ruleId: 'r-phone',
      targetFields: ['phone'],
      scope,
      schemaContext,
    });
    expect(good.success).toBe(true);
    expect(good.rule?.tags).toContain('template:tpl-phone-cleanup@1.0.0');
  });

  it('validates, persists, previews, and executes sandboxed custom rules without mutating inputs', async () => {
    const idb = new IDBFactory();
    const configService = createRuleConfigService({ indexedDB: idb, dbName: `cfg-custom-${Date.now()}` });
    const auditLogger = createRuleAuditLogger({ indexedDB: idb, dbName: `aud-custom-${Date.now()}` });
    const svc = createRuleTemplateService({
      indexedDB: idb,
      dbName: `tpl-custom-${Date.now()}`,
      configService,
      auditLogger,
    });

    // Unsafe custom rule is rejected & audit-logged
    const rejected = await svc.createCustomRule({
      ruleId: 'custom-unsafe',
      name: 'Unsafe Eval Rule',
      targetFields: ['total'],
      scope,
      schemaContext,
      definition: {
        kind: 'declarative_expression',
        expression: 'eval("row.total")',
        mode: 'predicate_quarantine',
      },
    });
    expect(rejected.valid).toBe(false);
    expect(rejected.safetyReport?.safe).toBe(false);

    // 1. Declarative expression predicate (quarantines row when total != qty * price)
    const predRes = await svc.createCustomRule({
      ruleId: 'custom-total-check',
      name: 'Total equals qty * price',
      targetFields: ['total'],
      scope,
      priority: 10,
      schemaContext,
      persist: true,
      actor: 'engineer@acme.io',
      definition: {
        kind: 'declarative_expression',
        expression: 'toNumber(row.qty) * toNumber(row.price) == toNumber(value)',
        mode: 'predicate_quarantine',
        reasonCode: 'TOTAL_MISMATCH',
        reasonMessage: 'Row total does not equal qty * price.',
      },
    });
    expect(predRes.valid).toBe(true);

    // 2. Bounded transform on phone
    const txRes = await svc.createCustomRule({
      ruleId: 'custom-phone-clean',
      name: 'Strip parens from phone',
      targetFields: ['phone'],
      scope,
      priority: 20,
      schemaContext,
      persist: true,
      definition: {
        kind: 'bounded_transform',
        trimWhitespace: true,
        regexFind: '[().\\s]+',
        regexReplace: '-',
        maxReplacements: 8,
      },
    });
    expect(txRes.valid).toBe(true);

    // 3. Lookup mapping on country
    const lkpRes = await svc.createCustomRule({
      ruleId: 'custom-country-map',
      name: 'Normalize country codes',
      targetFields: ['country'],
      scope,
      priority: 30,
      schemaContext,
      persist: true,
      definition: {
        kind: 'lookup_mapping',
        aliasMap: { usa: 'US', 'united states': 'US', can: 'CA' },
        caseInsensitive: true,
        fallbackPolicy: 'keep',
      },
    });
    expect(lkpRes.valid).toBe(true);

    const savedCustom = await svc.listCustomRules(scope);
    expect(savedCustom.map((r) => r.ruleId).sort()).toEqual([
      'custom-country-map',
      'custom-phone-clean',
      'custom-total-check',
    ]);

    const rawBytes = new TextEncoder().encode('raw-dataset-immutable').buffer;
    const checksumSha256 = await computeSha256FromBuffer(rawBytes);

    const rows = [
      {
        sourceRow: 1,
        values: {
          email: 'a@example.com',
          price: '25',
          qty: '4',
          total: '100',
          phone: ' (555) 123 4567 ',
          country: 'USA',
        },
      },
      {
        sourceRow: 2,
        values: {
          email: 'b@example.com',
          price: '25',
          qty: '4',
          total: '999', // fails declarative expression
          phone: '555-999-0000',
          country: 'can',
        },
      },
    ];
    const frozenInput = JSON.stringify(rows);

    const activeRules = await configService.listRules(scope);

    // Preview routes all custom rules read-only
    const preview = await previewRules({ rows, sha256: checksumSha256 }, activeRules, { maxRows: 10 });
    expect(preview.guard.readOnlyPreview).toBe(true);
    expect(preview.guard.originalMutated).toBe(false);
    expect(JSON.stringify(rows)).toBe(frozenInput);

    // Execute runs all custom rules safely via executorRegistry
    const execOut = await executeRulesSafely(
      { rows, checksumSha256 },
      {
        rules: activeRules,
        scope,
        schemaContext,
        ruleSetVersion: 'v1.0.0',
        errorPolicy: 'quarantine',
        preservedFileBytes: rawBytes,
        persistence: { indexedDB: idb },
      }
    );

    expect(execOut.status).toBe('completed');
    expect(execOut.preservedFileVerified).toBe(true);
    expect(execOut.cleanedRowsCount).toBe(1);
    expect(execOut.cleanedRows[0].values.country).toBe('US');
    expect(execOut.cleanedRows[0].values.phone).not.toContain('(');
    expect(execOut.quarantinedCount).toBe(1);
    expect(execOut.quarantinedRecords[0].sourceRow).toBe(2);
    expect(execOut.quarantinedRecords[0].ruleId).toBe('custom-total-check');
    expect(JSON.stringify(rows)).toBe(frozenInput);
  });
});
