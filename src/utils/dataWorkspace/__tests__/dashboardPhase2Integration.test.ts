import { describe, expect, it } from 'vitest';
import type { CleaningRuleConfig, PreservedDataset } from '../../../types/pipeline';
import { computeSha256FromBuffer } from '../../hash';
import {
  applyWorkspaceColumnCorrections,
  buildWorkspaceIssueAnnotations,
  detectAndPlanWorkspaceTypeCorrections,
  getWorkspaceDashboardSummary,
  profileWorkspaceDatasetColumns,
  recommendWorkspaceColumnCorrections,
  runCleaningPipeline,
} from '../../pipelineEngine';
import { buildPipelineVisualizationPayload } from '../../visualizationSelector';
import {
  createDataWorkspaceFacade,
  type DataWorkspaceDatasetRef,
  type ReadAuthContext,
} from '../index';

function auth(tenantId = 'tenant-int'): ReadAuthContext {
  return {
    tenantId,
    actorId: 'owner-int',
    roles: ['owner'],
    permissions: ['dataset:read'],
  };
}

describe('Data Dashboard Phase 2 End-to-End Integration', () => {
  it('supports facade, pipelineEngine adapters, preserved SHA-256 immutability, opt-in table issues, and legacy schema compatibility', async () => {
    const rawCsv = [
      'id,email,amount,joined',
      '1,  ALICE@example.com ,$45.50,2025-01-10',
      '2,bob@example.com,$120.00,15/01/2025',
      '3,bad-email,N/A,2025-02-30',
    ].join('\n');
    const rawBytes = new TextEncoder().encode(rawCsv).buffer;
    const sha256 = await computeSha256FromBuffer(rawBytes);

    const dataset: PreservedDataset = {
      id: 'ds-int-p2',
      fileName: 'orders.csv',
      fileExtension: 'csv',
      fileSizeBytes: rawBytes.byteLength,
      sheetName: 'Sheet1',
      availableSheets: ['Sheet1'],
      uploadedAt: '2025-01-20T00:00:00Z',
      sha256,
      headers: ['id', 'email', 'amount', 'joined'],
      rows: [
        { sourceRow: 1, values: { id: '1', email: '  ALICE@example.com ', amount: '$45.50', joined: '2025-01-10' } },
        { sourceRow: 2, values: { id: '2', email: 'bob@example.com', amount: '$120.00', joined: '15/01/2025' } },
        { sourceRow: 3, values: { id: '3', email: 'bad-email', amount: 'N/A', joined: '2025-02-30' } },
      ],
      rawCsvText: rawCsv,
      validation: {
        valid: true,
        fileName: 'orders.csv',
        fileExtension: 'csv',
        fileSizeBytes: rawBytes.byteLength,
        sheetName: 'Sheet1',
        availableSheets: ['Sheet1'],
        encodingNote: 'UTF-8',
        checks: [{ name: 'readable', passed: true, detail: 'ok' }],
      },
      sourceKind: 'upload',
    };

    const datasetRef: DataWorkspaceDatasetRef = {
      tenantId: 'tenant-int',
      datasetId: 'ds-int-p2',
      checksumSha256: sha256,
      dataset,
      preservedFileBytes: rawBytes,
      preservedMetadata: {
        sanitizedName: 'orders.csv',
        sizeBytes: rawBytes.byteLength,
        checksumSha256: sha256,
        status: 'preserved',
      },
    };

    const facade = createDataWorkspaceFacade();
    expect(facade.profiling.profileDatasetColumns).toBeTypeOf('function');
    expect(facade.issueHighlighting.buildIssueAnnotations).toBeTypeOf('function');
    expect(facade.typeDetection.detectAndPlanTypeCorrections).toBeTypeOf('function');
    expect(facade.correctionRecommendations.recommendColumnCorrections).toBeTypeOf('function');

    // 1. Profile + Issue Annotations + Type Planning via pipelineEngine thin adapters
    const [profileReport, issuesPayload, typePlan, recResult] = await Promise.all([
      profileWorkspaceDatasetColumns(datasetRef, {
        authContext: auth(),
        scopeView: 'original_preserved',
        includeIssueAnnotations: true,
      }),
      buildWorkspaceIssueAnnotations(datasetRef, {
        authContext: auth(),
        scopeView: 'original_preserved',
      }),
      detectAndPlanWorkspaceTypeCorrections(datasetRef, {
        authContext: auth(),
      }),
      recommendWorkspaceColumnCorrections(datasetRef, {
        authContext: auth(),
      }),
    ]);

    expect(profileReport.preservedFileVerified).toBe(true);
    expect(issuesPayload.rollup.totalAnnotationsDetected).toBeGreaterThanOrEqual(4);
    expect(typePlan.detections.find((d) => d.columnName === 'amount')?.detectedType).toBe('currency');

    // 2. Preview & Apply email formatting via adapter
    const emailRec = recResult.recommendations.find(
      (r) => r.columnName === 'email' && r.ruleDraft.category === 'formatting'
    )!;
    const previewRes = await emailRec.previewHook();
    expect(previewRes.counts.cells.modified).toBeGreaterThanOrEqual(1);

    const applied = await applyWorkspaceColumnCorrections(datasetRef, recResult, {
      authContext: auth(),
      approvedRecommendationIds: [emailRec.recommendationId],
      explicitlyConfirmed: true,
      actorId: 'owner-int',
    });
    expect(applied.executed).toBe(true);
    expect(applied.executionResult?.cleanedRows[0].values.email).toBe('alice@example.com');

    // 3. Query interactive table on cleaned result with includeIssues: true vs false
    const cleanedRef: DataWorkspaceDatasetRef = {
      ...datasetRef,
      executionResult: applied.executionResult,
    };

    const plainTable = await facade.queryDatasetTable(cleanedRef, {
      authContext: auth(),
      scopeView: 'current_cleaned',
    });
    expect(plainTable.rows[0].values.email).toBe('alice@example.com');
    expect(plainTable.issueRollup).toBeUndefined();

    const issueTable = await facade.queryDatasetTable(cleanedRef, {
      authContext: auth(),
      scopeView: 'current_cleaned',
      includeIssues: true,
    });
    expect(issueTable.issueRollup).toBeDefined();
    expect(issueTable.rows.find((r) => r.originalRowIndex === 3)?.cellIssues?.length).toBeGreaterThan(0);

    // 4. Confirm original preserved bytes/SHA-256 and legacy pipeline + schema comparison + dashboard summary remain intact
    expect(await computeSha256FromBuffer(rawBytes)).toBe(sha256);
    expect(dataset.rows[0].values.email).toBe('  ALICE@example.com ');

    const schemaRules = dataset.headers.map((col) => ({
      column: col,
      expectedType: 'string' as const,
      required: false,
      unique: false,
      allowNegative: false,
      casingMode: 'none' as const,
      trimWhitespace: true,
    }));
    const legacyRules: CleaningRuleConfig = {
      version: 'v1',
      label: 'Legacy Baseline',
      trimWhitespace: true,
      normalizeNullTokens: true,
      normalizeTextCasing: false,
      autoFixOcrDigits: false,
      parseUnambiguousDates: false,
      dateDisambiguation: 'strict_quarantine',
      deduplicateExactRows: false,
      quarantineMissingRequired: false,
      quarantineMissingOptional: false,
      quarantineOutOfRange: false,
      quarantineDuplicateKeys: false,
      detectOutliersIqr: false,
      primaryKeyColumn: 'id',
    };
    const legacyRun = await runCleaningPipeline(dataset, schemaRules, legacyRules);
    const viz = buildPipelineVisualizationPayload({
      rawRows: dataset.rows,
      processedRows: legacyRun.processedRows,
      activeRules: legacyRules,
      headers: dataset.headers,
      checksumSha256: sha256,
      latestRun: legacyRun.summary,
      previousRun: legacyRun.summary,
    });
    expect(viz.schemaComparison.status).toBe('match');

    const dashSummary = await getWorkspaceDashboardSummary(dataset, legacyRules, schemaRules, {
      authContext: auth(),
      tenantId: 'tenant-int',
      latestRun: legacyRun.summary,
      previousRun: legacyRun.summary,
    });
    expect(dashSummary.notModified).toBe(false);
    if (!dashSummary.notModified) {
      expect(dashSummary.schemaDrift.status).toBe('match');
    }
  });
});
