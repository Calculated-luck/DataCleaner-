import { describe, expect, it } from 'vitest';
import {
  buildIssueAnnotations,
  queryDatasetTable,
  type DataWorkspaceDatasetRef,
  type IssueType,
  type ReadAuthContext,
} from '../index';
import type { RuleConfig } from '../../rulesEngine/types';

function auth(tenantId = 'tenant-issue'): ReadAuthContext {
  return {
    tenantId,
    actorId: 'analyst-issue',
    roles: ['analyst'],
    permissions: ['dataset:read'],
  };
}

describe('Deterministic Issue Highlighting Metadata Engine', () => {
  it('detects all 10 IssueTypes, masks PII in samples, and reconciles exact totals under truncation caps', async () => {
    const rawRows = [
      { sourceRow: 1, values: { id: 'ID1', email: 'alice@secret.com', qty: '10', dt: '2025-01-10', note: 'ok' } },
      { sourceRow: 2, values: { id: 'ID2', email: 'bob@secret.com', qty: '12', dt: '04/05/2025', note: '  spaced  ' } },
      { sourceRow: 3, values: { id: 'ID2', email: 'not-an-email', qty: '9999', dt: '2025-02-30', note: 'bad\u0007bell' } },
      { sourceRow: 4, values: { id: 'ID4', email: 'carol@secret.com', qty: 'N/A', dt: '15/01/2025', note: '   ' } },
      { sourceRow: 5, values: { id: 'ID5', email: 'dave@secret.com', qty: '-5', dt: '2025-01-12', note: 'ok' } },
      { sourceRow: 6, values: { id: 'ID5', email: 'dave@secret.com', qty: '-5', dt: '2025-01-12', note: 'ok' } },
    ];

    const constraintRule: RuleConfig = {
      ruleId: 'c-min-qty',
      category: 'constraints',
      name: 'Non-negative qty',
      targetFields: ['qty'],
      params: { minValue: 0, action: 'quarantine' },
      enabled: true,
      priority: 10,
      severity: 'invalid',
      scope: { tenantId: 'tenant-issue', datasetId: 'ds-issue', schemaVersion: 'v1.0.0' },
      createdAt: '2025-01-01T00:00:00Z',
      updatedAt: '2025-01-01T00:00:00Z',
    };

    const datasetRef: DataWorkspaceDatasetRef = {
      tenantId: 'tenant-issue',
      datasetId: 'ds-issue',
      checksumSha256: 'issuesha',
      headers: ['id', 'email', 'qty', 'dt', 'note'],
      rawRows,
      cleaningRules: {
        version: 'v1',
        label: 'Issue Test Rules',
        trimWhitespace: true,
        normalizeNullTokens: true,
        normalizeTextCasing: false,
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
      schemaRules: [
        { column: 'id', expectedType: 'string', required: true, unique: true, allowNegative: false, casingMode: 'none', trimWhitespace: true },
        { column: 'email', expectedType: 'email', required: true, unique: false, allowNegative: false, casingMode: 'none', trimWhitespace: true },
        { column: 'qty', expectedType: 'integer', required: true, unique: false, allowNegative: true, casingMode: 'none', trimWhitespace: true },
        { column: 'dt', expectedType: 'date', required: true, unique: false, allowNegative: false, casingMode: 'none', trimWhitespace: true },
        { column: 'note', expectedType: 'string', required: false, unique: false, allowNegative: false, casingMode: 'none', trimWhitespace: true },
      ],
      ruleConfigs: [constraintRule],
    };

    const fullPayload = await buildIssueAnnotations(datasetRef, {
      authContext: auth(),
      scopeView: 'original_preserved',
    });

    const detectedTypes = new Set<IssueType>(
      Object.entries(fullPayload.rollup.byIssueType)
        .filter(([, count]) => count > 0)
        .map(([k]) => k as IssueType)
    );

    expect(detectedTypes).toEqual(
      new Set<IssueType>([
        'missing_token',
        'empty_or_whitespace',
        'type_mismatch',
        'format_mismatch',
        'mixed_encoding',
        'duplicate_value',
        'duplicate_row',
        'constraint_violation',
        'statistical_outlier',
        'ambiguous_date',
      ])
    );

    // Ensure PII never leaks unmasked in annotations or messages
    expect(JSON.stringify(fullPayload)).not.toContain('alice@secret.com');
    expect(JSON.stringify(fullPayload)).not.toContain('dave@secret.com');

    // Verify truncation keeps exact rollup counts intact
    const cappedPayload = await buildIssueAnnotations(datasetRef, {
      authContext: auth(),
      scopeView: 'original_preserved',
      maxAnnotationsTotal: 4,
      maxAnnotationsPerColumn: 2,
    });
    expect(cappedPayload.annotations.length).toBe(4);
    expect(cappedPayload.truncated).toBe(true);
    expect(cappedPayload.omittedCount).toBe(fullPayload.rollup.totalAnnotationsDetected - 4);
    expect(cappedPayload.rollup.totalAnnotationsDetected).toBe(
      fullPayload.rollup.totalAnnotationsDetected
    );
  });

  it('wires opt-in includeIssues cleanly into queryDatasetTable while preserving default-off parity', async () => {
    const datasetRef: DataWorkspaceDatasetRef = {
      tenantId: 'tenant-issue',
      checksumSha256: 'tblissuesha',
      headers: ['id', 'email', 'amt'],
      rawRows: [
        { sourceRow: 1, values: { id: '1', email: 'alice@example.com', amt: '10' } },
        { sourceRow: 2, values: { id: '2', email: 'bad-email', amt: 'N/A' } },
      ],
    };

    const defaultRes = await queryDatasetTable(datasetRef, {
      authContext: auth(),
    });
    expect(defaultRes.issueRollup).toBeUndefined();
    expect(defaultRes.rows[0].cellIssues).toBeUndefined();
    expect('cellIssues' in defaultRes.rows[0]).toBe(false);

    const optInRes = await queryDatasetTable(datasetRef, {
      authContext: auth(),
      includeIssues: true,
    });
    expect(optInRes.issueRollup).toBeDefined();
    expect(optInRes.issueRollup!.totalAnnotationsDetected).toBeGreaterThanOrEqual(2);
    expect(optInRes.rows[0].cellIssues).toEqual([]);
    expect(optInRes.rows[1].cellIssues?.length).toBeGreaterThanOrEqual(2);
  });
});
