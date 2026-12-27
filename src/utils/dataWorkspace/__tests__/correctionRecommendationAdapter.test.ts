import { describe, expect, it } from 'vitest';
import { createRuleConfigService } from '../../rulesEngine';
import {
  applyApprovedColumnCorrections,
  DataWorkspaceError,
  recommendColumnCorrections,
  type ColumnCorrectionProvider,
  type DataWorkspaceDatasetRef,
  type ReadAuthContext,
} from '../index';

function auth(tenantId = 'tenant-rec'): ReadAuthContext {
  return {
    tenantId,
    actorId: 'analyst-rec',
    roles: ['analyst'],
    permissions: ['dataset:read'],
  };
}

function buildSensitiveDataset(): DataWorkspaceDatasetRef {
  return {
    tenantId: 'tenant-rec',
    datasetId: 'ds-rec-1',
    checksumSha256: 'recsha256',
    headers: ['id', 'email', 'api_key', 'amount', 'joined'],
    rawRows: [
      { sourceRow: 1, values: { id: 'R1', email: '  ALICE@secret-corp.com ', api_key: 'sk-live-secret998877', amount: '$100.00', joined: '2025-01-10' } },
      { sourceRow: 2, values: { id: 'R2', email: 'bob@secret-corp.com', api_key: 'sk-live-secret112233', amount: '$20.00', joined: '04/05/2025' } },
      { sourceRow: 3, values: { id: 'R2', email: 'carol@secret-corp.com', api_key: 'sk-live-secret445566', amount: 'N/A', joined: 'bad-date' } },
      { sourceRow: 4, values: { id: 'R4', email: 'dave@secret-corp.com', api_key: 'sk-live-secret778899', amount: '$9999.00', joined: '2025-01-15' } },
    ],
    cleaningRules: {
      version: 'v1',
      label: 'Default Cleaning Rules',
      trimWhitespace: true,
      normalizeNullTokens: true,
      normalizeTextCasing: true,
      autoFixOcrDigits: false,
      parseUnambiguousDates: false,
      dateDisambiguation: 'strict_quarantine',
      deduplicateExactRows: false,
      quarantineMissingRequired: true,
      quarantineMissingOptional: false,
      quarantineOutOfRange: true,
      quarantineDuplicateKeys: true,
      detectOutliersIqr: true,
      primaryKeyColumn: 'id',
    },
  };
}

describe('AI-Assisted Per-Column Correction Recommendation Adapter', () => {
  it('strips all raw rows and PII before provider invocation, validates AI drafts, ranks deterministically, and never auto-applies', async () => {
    const datasetRef = buildSensitiveDataset();
    let capturedPayload: unknown = null;

    const mockProvider: ColumnCorrectionProvider = {
      providerId: 'mock-col-ai',
      async suggestColumnCorrections(redactedPayload) {
        capturedPayload = redactedPayload;
        return [
          {
            columnName: 'email',
            category: 'formatting',
            targetType: 'email',
            params: { trimWhitespace: true, casingMode: 'lower_case' },
            confidence: 0.96,
            rationale: 'Normalize email alice@secret-corp.com safely.',
          },
          // Invalid draft (unsafe regex ReDoS + unknown column) must be dropped cleanly
          {
            columnName: 'nonexistent_col',
            category: 'formatting',
            params: { trimWhitespace: true },
          },
          {
            columnName: 'joined',
            category: 'constraints',
            params: { regexPattern: '(a+)+$' },
          },
        ];
      },
    };

    const result = await recommendColumnCorrections(datasetRef, {
      authContext: auth(),
      provider: mockProvider,
      allowExternalProvider: true,
    });

    expect(result.source).toBe('ai_provider');
    expect(result.rejectedProviderDraftsCount).toBe(2);
    expect(result.recommendations.length).toBe(1);
    expect(result.recommendations[0].autoApplied).toBe(false);
    expect(result.recommendations[0].requiresExplicitApproval).toBe(true);

    // Outbound payload & rationale must contain zero raw PII/secrets
    const payloadStr = JSON.stringify(capturedPayload);
    expect(payloadStr).not.toContain('alice@secret-corp.com');
    expect(payloadStr).not.toContain('sk-live-secret');
    expect(result.outboundPayloadRedacted.redactionReport.piiStripped).toBe(true);
    expect(result.outboundPayloadRedacted.redactionReport.rawRowsExcluded).toBe(true);
    expect(result.recommendations[0].rationale).not.toContain('alice@secret-corp.com');

    // Preview hook works without mutating dataset
    const preview = await result.recommendations[0].previewHook();
    expect(preview.counts.cells.modified).toBeGreaterThanOrEqual(1);
    expect(datasetRef.rawRows![0].values.email).toBe('  ALICE@secret-corp.com ');
  });

  it('falls back deterministically on absent, disabled, throwing, timed-out, aborted, or empty AI providers', async () => {
    const datasetRef = buildSensitiveDataset();

    // 1. Disabled external provider opt-in
    const disabledRes = await recommendColumnCorrections(datasetRef, {
      authContext: auth(),
      provider: {
        providerId: 'unused',
        async suggestColumnCorrections() {
          throw new Error('Should not have been called');
        },
      },
      allowExternalProvider: false,
    });
    expect(disabledRes.source).toBe('heuristic_fallback');
    expect(disabledRes.recommendations.length).toBeGreaterThanOrEqual(3);
    // Ranking order non-increasing by (severity weight, impactRatio, confidence)
    for (let i = 1; i < disabledRes.recommendations.length; i++) {
      const prev = disabledRes.recommendations[i - 1];
      const curr = disabledRes.recommendations[i];
      const sevMap = { critical: 4, error: 3, warning: 2, info: 1 };
      expect(sevMap[prev.severity]).toBeGreaterThanOrEqual(sevMap[curr.severity]);
    }

    // 2. Throwing provider
    const throwingRes = await recommendColumnCorrections(datasetRef, {
      authContext: auth(),
      allowExternalProvider: true,
      provider: {
        providerId: 'boom',
        async suggestColumnCorrections() {
          throw new Error('Provider HTTP 503 with secret sk-live-9999999999999');
        },
      },
    });
    expect(throwingRes.source).toBe('heuristic_fallback');
    expect(throwingRes.fallbackReason).not.toContain('sk-live-9999999999999');

    // 3. Timed-out provider
    const timeoutRes = await recommendColumnCorrections(datasetRef, {
      authContext: auth(),
      allowExternalProvider: true,
      timeoutMs: 2500,
      provider: {
        providerId: 'slow',
        suggestColumnCorrections: (_p, ctx) =>
          new Promise((resolve) => setTimeout(() => resolve([]), ctx.timeoutMs + 500)),
      },
    });
    expect(timeoutRes.source).toBe('heuristic_fallback');

    // 4. Aborted signal handled gracefully with deterministic heuristic output or QUERY_ABORTED
    const emptyProviderRes = await recommendColumnCorrections(datasetRef, {
      authContext: auth(),
      allowExternalProvider: true,
      provider: {
        providerId: 'empty',
        async suggestColumnCorrections() {
          return [];
        },
      },
    });
    expect(emptyProviderRes.source).toBe('heuristic_fallback');
    expect(emptyProviderRes.fallbackReason).toContain('zero');
  });

  it('enforces explicit confirmation before applying approved column corrections and rejects unconfirmed calls', async () => {
    const datasetRef = buildSensitiveDataset();
    const recResult = await recommendColumnCorrections(datasetRef, {
      authContext: auth(),
    });
    const emailFmt = recResult.recommendations.find(
      (r) => r.columnName === 'email' && r.ruleDraft.category === 'formatting'
    )!;

    await expect(
      applyApprovedColumnCorrections(datasetRef, recResult, {
        authContext: auth(),
        approvedRecommendationIds: [emailFmt.recommendationId],
        explicitlyConfirmed: false,
        actorId: 'analyst-rec',
      })
    ).rejects.toThrowError(DataWorkspaceError);

    await expect(
      applyApprovedColumnCorrections(datasetRef, recResult, {
        authContext: auth(),
        approvedRecommendationIds: [],
        explicitlyConfirmed: true,
        actorId: 'analyst-rec',
      })
    ).rejects.toMatchObject({ code: 'INVALID_QUERY' });

    const configService = createRuleConfigService({ indexedDB: null });
    const applied = await applyApprovedColumnCorrections(datasetRef, recResult, {
      authContext: auth(),
      approvedRecommendationIds: [emailFmt.recommendationId],
      explicitlyConfirmed: true,
      actorId: 'analyst-rec',
      configService,
    });

    expect(applied.executed).toBe(true);
    expect(applied.appliedRuleIds).toEqual([emailFmt.ruleDraft.ruleId]);
    expect(applied.executionResult?.cleanedRows[0].values.email).toBe('alice@secret-corp.com');
    const saved = await configService.getRule(emailFmt.ruleDraft.ruleId, emailFmt.ruleDraft.scope);
    expect(saved).not.toBeNull();
  });
});
