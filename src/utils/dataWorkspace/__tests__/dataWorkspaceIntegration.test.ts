import { describe, expect, it } from 'vitest';
import type { PreservedDataset } from '../../../types/pipeline';
import { computeSha256FromBuffer } from '../../hash';
import {
  buildDefaultRuleConfig,
  computeWorkspaceDatasetStatistics,
  getWorkspaceDashboardSummary,
  inferSchemaRules,
  queryWorkspaceDatasetTable,
  runCleaningPipeline,
  sliceWorkspaceDatasetRows,
} from '../../pipelineEngine';
import {
  createDataWorkspaceFacade,
  type DataWorkspaceDatasetRef,
  type ReadAuthContext,
} from '../index';

function auth(tenantId = 'tenant-int'): ReadAuthContext {
  return {
    tenantId,
    actorId: 'integrator-1',
    roles: ['analyst'],
    permissions: ['dataset:read'],
  };
}

describe('Data Workspace End-to-End Integration & Immutability', () => {
  it('reconciles dashboard, statistics, table queries, and slices end-to-end without mutating preserved input', async () => {
    const csv = 'id,name,email,score\n1, alice ,alice@acme.org,90\n2,bob,bob@acme.org,80\n';
    const bytes = new TextEncoder().encode(csv).buffer;
    const sha = await computeSha256FromBuffer(bytes);

    const dataset: PreservedDataset = {
      id: 'ds-int-1',
      fileName: 'members.csv',
      fileExtension: 'csv',
      fileSizeBytes: bytes.byteLength,
      sheetName: 'CSV',
      availableSheets: ['CSV'],
      uploadedAt: '2026-02-01T00:00:00.000Z',
      sha256: sha,
      rawCsvText: csv,
      headers: ['id', 'name', 'email', 'score'],
      rows: [
        { sourceRow: 1, values: { id: '1', name: ' alice ', email: 'alice@acme.org', score: '90' } },
        { sourceRow: 2, values: { id: '2', name: 'bob', email: 'bob@acme.org', score: '80' } },
      ],
      validation: {
        valid: true,
        fileName: 'members.csv',
        fileExtension: 'csv',
        fileSizeBytes: bytes.byteLength,
        sheetName: 'CSV',
        availableSheets: ['CSV'],
        encodingNote: 'UTF-8',
        checks: [],
      },
      sourceKind: 'upload',
    };

    const snapshotBefore = JSON.stringify(dataset);
    const schema = inferSchemaRules(dataset.headers, dataset.rows);
    const rules = buildDefaultRuleConfig(schema);
    const pipelineOut = await runCleaningPipeline(dataset, schema, rules);

    const ref: DataWorkspaceDatasetRef = {
      dataset,
      checksumSha256: sha,
      preservedFileBytes: bytes,
      processedRows: pipelineOut.processedRows,
      cleaningRules: rules,
      schemaRules: schema,
      beforeProfile: pipelineOut.beforeProfile,
      afterProfile: pipelineOut.afterProfile,
      latestRun: pipelineOut.summary,
      tenantId: 'tenant-int',
      datasetId: 'ds-int-1',
      ownerId: 'integrator-1',
    };

    const facade = createDataWorkspaceFacade();

    const dash = await facade.dashboard.getDataDashboardSummary(ref, { authContext: auth() });
    if (dash.notModified) throw new Error('Expected dashboard summary');
    expect(dash.preservedFile.checksumVerified).toBe(true);
    expect(dash.cleaningProgress.totalRows).toBe(2);

    const stats = await facade.computeDatasetStatistics(ref, {
      authContext: auth(),
      scopeView: 'current_cleaned',
    });
    expect(stats.totalRows).toBe(2);
    expect(stats.columns.find((c) => c.column === 'score')?.numeric?.mean).toBe(85);

    const table = await facade.queryDatasetTable(ref, {
      authContext: auth(),
      scopeView: 'current_cleaned',
      sort: [{ column: 'score', direction: 'desc' }],
    });
    expect(table.totalCount).toBe(dash.cleaningProgress.kpis.cleaned.count);
    expect(table.rows.map((r) => r.originalRowIndex)).toEqual([1, 2]);
    expect(table.rows[0].lineage.changedColumns).toContain('name');

    // Original preserved view retains untrimmed raw value
    const originalTable = await facade.queryDatasetTable(ref, {
      authContext: auth(),
      scopeView: 'original_preserved',
    });
    expect(originalTable.rows[0].values.name).toBe(' alice ');
    expect(originalTable.rows[0].lineage.isModified).toBe(false);

    // pipelineEngine thin adapters match facade outputs cleanly
    const adapterDash = await getWorkspaceDashboardSummary(dataset, rules, schema, {
      authContext: auth(),
      processedRows: pipelineOut.processedRows,
      tenantId: 'tenant-int',
      datasetId: 'ds-int-1',
      ownerId: 'integrator-1',
    });
    if (adapterDash.notModified) throw new Error('Expected full adapter summary');
    expect(adapterDash.cleaningProgress.totalRows).toBe(2);

    const adapterStats = await computeWorkspaceDatasetStatistics(ref, {
      authContext: auth(),
    });
    expect(adapterStats.totalRows).toBe(2);

    const adapterTable = await queryWorkspaceDatasetTable(ref, {
      authContext: auth(),
    });
    expect(adapterTable.totalCount).toBe(2);

    const adapterSlice = await sliceWorkspaceDatasetRows(ref, {
      authContext: auth(),
    });
    expect(adapterSlice.rowCount).toBe(2);
    expect(adapterSlice.preservedFileVerified).toBe(true);

    // Preserved dataset object remained 100% immutable
    expect(JSON.stringify(dataset)).toBe(snapshotBefore);
  });
});
