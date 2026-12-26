import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it, vi } from 'vitest';
import type { RawRow } from '../../../types/pipeline';
import {
  applyApprovedRecommendations,
  createApprovalPlan,
  createRuleConfigService,
  profileDatasetForRecommendations,
  recommendRulesForDataset,
  type RuleRecommendationProvider,
  type SchemaValidationContext,
} from '../index';

describe('datasetProfilerForRecommendations & ruleRecommendationEngine (Phase 4 PII-Safe AI & Heuristic Fallback)', () => {
  const scope = { tenantId: 'default', datasetId: 'ds-rec', schemaVersion: 'v1' };
  const schemaContext: SchemaValidationContext = {
    schemaVersion: 'v1',
    columns: [
      { column: 'id', dataType: 'string', nullable: false },
      { column: 'contact_email', dataType: 'email', nullable: false },
      { column: 'ssn', dataType: 'string', nullable: true },
      { column: 'api_token', dataType: 'string', nullable: true },
      { column: 'signup_date', dataType: 'date', nullable: true },
      { column: 'amount', dataType: 'number', nullable: true },
    ],
    driftEntries: [{ column: 'contact_email', kind: 'renamed', previousColumn: 'email' }],
    compareSchemasStatus: 'changed',
  };

  const dirtyRows: RawRow[] = [
    {
      sourceRow: 1,
      values: {
        id: 'u1',
        contact_email: '  Alice.Secret@Example.COM ',
        ssn: '123-45-6789',
        api_token: 'sk-1234567890abcdefghijklmnop',
        signup_date: '14/02/2026',
        amount: '$100.00',
      },
    },
    {
      sourceRow: 2,
      values: {
        id: 'u1',
        contact_email: 'alice.secret@example.com',
        ssn: '987-65-4321',
        api_token: 'ghp_999999999999999999999999999999999999',
        signup_date: '02/15/2026',
        amount: '120',
      },
    },
    {
      sourceRow: 3,
      values: {
        id: 'u3',
        contact_email: 'bob.private@corp.io',
        ssn: 'N/A',
        api_token: '',
        signup_date: '2026-03-01',
        amount: '110',
      },
    },
    {
      sourceRow: 4,
      values: {
        id: 'u4',
        contact_email: 'carol@corp.io',
        ssn: '555-12-3456',
        api_token: '',
        signup_date: '45300',
        amount: '95000', // statistical outlier
      },
    },
    {
      sourceRow: 5,
      values: {
        id: 'u5',
        contact_email: 'dan@corp.io',
        ssn: '111-22-3333',
        api_token: '',
        signup_date: '2026-03-05',
        amount: '105',
      },
    },
  ];

  it('strips ALL PII, credentials, and raw row values from outboundPayloadRedacted', async () => {
    const { profile, outboundPayloadRedacted } = await profileDatasetForRecommendations(
      { rows: dirtyRows, checksumSha256: 'sha-pii-test' },
      { schemaContext }
    );

    expect(profile.sampledRowCount).toBe(5);
    expect(profile.candidateKeyColumns.some((k) => k.columns.includes('id') && k.duplicateGroupCount === 1)).toBe(true);
    expect(profile.schemaDriftSignals).toHaveLength(1);

    const serialized = JSON.stringify(outboundPayloadRedacted);
    expect(outboundPayloadRedacted.redactionReport.piiStripped).toBe(true);
    expect(outboundPayloadRedacted.redactionReport.rawRowsExcluded).toBe(true);
    // Synthetic emails, SSNs, and API tokens MUST NEVER leak into outbound payload
    expect(serialized).not.toContain('Alice.Secret@Example.COM');
    expect(serialized).not.toContain('bob.private@corp.io');
    expect(serialized).not.toContain('123-45-6789');
    expect(serialized).not.toContain('987-65-4321');
    expect(serialized).not.toContain('sk-1234567890');
    expect(serialized).not.toContain('ghp_9999999999');
  });

  it('generates deterministic heuristic recommendations when AI opt-in is off or provider fails/times out/aborts', async () => {
    // 1. Provider passed WITHOUT allowExternalProvider: true -> never invoked
    const uncalledProvider: RuleRecommendationProvider = {
      providerId: 'uncalled',
      suggestRules: vi.fn(async () => []),
    };

    const optOutResult = await recommendRulesForDataset(
      { rows: dirtyRows, checksumSha256: 'sha-optout' },
      {
        scope,
        schemaContext,
        provider: uncalledProvider,
        allowExternalProvider: false,
      }
    );
    expect(uncalledProvider.suggestRules).not.toHaveBeenCalled();
    expect(optOutResult.source).toBe('heuristic_fallback');
    expect(optOutResult.recommendations.length).toBeGreaterThanOrEqual(4);
    expect(optOutResult.recommendations.every((r) => r.requiresExplicitApproval && !r.autoApplied)).toBe(
      true
    );

    // 2. Provider throws -> graceful deterministic heuristic fallback
    const failingProvider: RuleRecommendationProvider = {
      providerId: 'failer',
      suggestRules: async () => {
        throw new Error('Upstream 503 for user alice.secret@example.com');
      },
    };
    const failFallback = await recommendRulesForDataset(
      { rows: dirtyRows, checksumSha256: 'sha-fail' },
      { scope, schemaContext, provider: failingProvider, allowExternalProvider: true }
    );
    expect(failFallback.source).toBe('heuristic_fallback');
    expect(failFallback.fallbackReason).not.toContain('alice.secret@example.com');
    expect(failFallback.recommendations.length).toBeGreaterThan(0);

    // 3. Provider times out -> deterministic heuristic fallback
    const slowProvider: RuleRecommendationProvider = {
      providerId: 'slow',
      suggestRules: () => new Promise((resolve) => setTimeout(() => resolve([]), 200)),
    };
    const timeoutFallback = await recommendRulesForDataset(
      { rows: dirtyRows, checksumSha256: 'sha-to' },
      { scope, schemaContext, provider: slowProvider, allowExternalProvider: true, timeoutMs: 10 }
    );
    expect(timeoutFallback.source).toBe('heuristic_fallback');
    expect(timeoutFallback.fallbackReason).toMatch(/timed out/i);

    // 4. Aborted AbortSignal -> deterministic heuristic fallback
    const ac = new AbortController();
    ac.abort();
    const abortFallback = await recommendRulesForDataset(
      { rows: dirtyRows, checksumSha256: 'sha-abort' },
      {
        scope,
        schemaContext,
        provider: slowProvider,
        allowExternalProvider: true,
        abortSignal: ac.signal,
      }
    );
    expect(abortFallback.source).toBe('heuristic_fallback');
    expect(abortFallback.fallbackReason).toMatch(/aborted/i);
  });

  it('invokes opted-in AI provider with redacted payload, filters invalid drafts via validateRuleConfig, and gates application on explicit confirmation', async () => {
    const seenPayloads: unknown[] = [];
    const provider: RuleRecommendationProvider = {
      providerId: 'mock-opted-in-llm',
      suggestRules: async (payload) => {
        seenPayloads.push(payload);
        return [
          {
            category: 'formatting',
            name: 'Trim & lowercase contact email',
            targetFields: ['contact_email'],
            params: { trimWhitespace: true, casingMode: 'lower_case' },
            confidence: 0.96,
            rationale: 'Normalize whitespace and casing on contact_email.',
          },
          {
            // Invalid target column hallucinated by AI -> MUST be rejected by validateRuleConfig
            category: 'formatting',
            name: 'Hallucinated column rule',
            targetFields: ['non_existent_column_xyz'],
            params: { trimWhitespace: true },
            confidence: 0.99,
          },
        ];
      },
    };

    const res = await recommendRulesForDataset(
      { rows: dirtyRows, checksumSha256: 'sha-ai' },
      {
        scope,
        schemaContext,
        provider,
        allowExternalProvider: true,
      }
    );

    expect(res.source).toBe('ai_provider');
    expect(seenPayloads).toHaveLength(1);
    expect(JSON.stringify(seenPayloads[0])).not.toContain('123-45-6789');
    expect(JSON.stringify(seenPayloads[0])).not.toContain('sk-1234567890');
    expect(res.rejectedProviderDraftsCount).toBe(1);
    expect(res.recommendations).toHaveLength(1);

    // Dry-run previewHook works read-only without mutating dirtyRows
    const beforeSnapshot = JSON.stringify(dirtyRows);
    const preview = await res.recommendations[0].previewHook({ maxRows: 10 });
    expect(preview.guard.readOnlyPreview).toBe(true);
    expect(JSON.stringify(dirtyRows)).toBe(beforeSnapshot);

    // Applying requires explicitConfirm: true and valid ApprovalGateToken
    const idb = new IDBFactory();
    const configService = createRuleConfigService({ indexedDB: idb, dbName: `cfg-rec-${Date.now()}` });
    expect(await configService.listRules(scope)).toHaveLength(0);

    const token = await createApprovalPlan(
      res,
      [res.recommendations[0].recommendationId],
      'reviewer@acme.io',
      'Reviewed preview diff'
    );

    await expect(
      applyApprovedRecommendations({
        recommendationResult: res,
        approvalToken: token,
        explicitConfirm: false,
        configService,
        schemaContext,
      })
    ).rejects.toThrow(/explicitConfirm/i);

    const applied = await applyApprovedRecommendations({
      recommendationResult: res,
      approvalToken: token,
      explicitConfirm: true,
      configService,
      schemaContext,
    });
    expect(applied.applied).toBe(true);
    expect(applied.appliedRuleIds).toEqual([res.recommendations[0].ruleDraft.ruleId]);
    expect(await configService.listRules(scope)).toHaveLength(1);
  });
});
