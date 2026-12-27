import { computeSha256FromText } from '../hash';
import { redactValue } from '../rulesEngine/piiRedactor';
import {
  assertDatasetReadAccess,
  enforceTimeout,
  resolveDatasetChecksum,
  resolveDatasetId,
  verifyPreservedReadOnly,
} from './accessAndSafetyGuards';
import { computeDatasetStatistics } from './datasetStatisticsService';
import { profileDatasetColumns } from './columnProfilingService';
import { buildIssueAnnotations } from './issueHighlightingService';
import { analyzeMissingAndDuplicates } from './missingAndDuplicateService';
import { computeDataQualityScore } from './dataQualityScoreService';
import { compareCleanedDataState } from './cleanedStateComparisonService';
import { compareDatasets } from './datasetComparisonService';
import { computeOptionsDigest } from './qualityCacheAndGuards';
import type {
  ProfilingReportOptions,
  ProfilingReportEnvelope,
  ProfilingReportArtifact,
  ArtifactCleanupResult,
  ProfilingReportSummarySection,
} from './analyticsPhaseTypes';

interface StoredReportRecord {
  reportId: string;
  tenantId: string;
  datasetId: string;
  checksumSha256: string;
  ruleSetVersion: string;
  runId: string;
  idempotencyKey: string;
  envelope: ProfilingReportEnvelope;
  artifacts: Record<string, ProfilingReportArtifact>;
  createdAtMs: number;
  expiresAtMs: number;
}

const reportStorage = new Map<string, StoredReportRecord>();
const artifactStorage = new Map<string, ProfilingReportArtifact>();

function canonicalJsonStringify(obj: any): string {
  return JSON.stringify(obj, (key, value) => {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return Object.keys(value)
        .sort()
        .reduce((sorted: any, k) => {
          sorted[k] = value[k];
          return sorted;
        }, {});
    }
    return value;
  });
}

export async function generateProfilingReport(
  datasetRef: any,
  options: ProfilingReportOptions
): Promise<{ report: ProfilingReportEnvelope; artifacts: readonly ProfilingReportArtifact[] }> {
  const timeoutMs = options.timeoutMs ?? 20_000;
  const deadlineMs = Date.now() + timeoutMs;
  const signal = options.signal;

  enforceTimeout(deadlineMs, signal, 'generateProfilingReport start');

  const auth = await assertDatasetReadAccess(datasetRef, options.authContext, {
    auditLogger: (options as any).auditLogger,
    redactionPolicy: (options as any).redactionPolicy,
  });
  enforceTimeout(deadlineMs, signal, 'auth check passed');

  const checksumSha256 = resolveDatasetChecksum(datasetRef);
  const datasetId = resolveDatasetId(datasetRef);
  const scopeView = options.scopeView ?? 'current_cleaned';
  const ruleSetVersion = datasetRef.ruleSetVersion || 'v1.0.0';
  const runId = datasetRef.executionResult?.runId || 'no-run';
  const schemaVersion = datasetRef.schemaContext?.schemaVersion || 'v1.0.0';

  if (datasetRef.preservedFileBytes) {
    await verifyPreservedReadOnly(datasetRef);
  }

  const optionsDigest = await computeOptionsDigest({
    scopeView,
    ttlMs: options.ttlMs ?? 86_400_000,
    formats: options.includeArtifactFormats ?? ['json', 'markdown_summary'],
    hasBaseline: Boolean(options.baselineDatasetRef),
  });

  const idempotencyKey = `${auth.tenantId}:${datasetId}:${checksumSha256}:${ruleSetVersion}:${runId}:${scopeView}:${optionsDigest}`;
  const nowMs = Date.now();

  if (!options.forceRegenerate) {
    const existing = reportStorage.get(idempotencyKey);
    if (existing && existing.expiresAtMs > nowMs) {
      return {
        report: { ...existing.envelope, replayed: true },
        artifacts: Object.values(existing.artifacts),
      };
    }
  }

  enforceTimeout(deadlineMs, signal, 'computing underlying reports');
  const scopeView: any = options.scopeView ?? 'current_cleaned';
  const stats = await computeDatasetStatistics(datasetRef, { authContext: options.authContext, scopeView });
  const profiles = await profileDatasetColumns(datasetRef, { authContext: options.authContext, scopeView });
  const issues = await buildIssueAnnotations(datasetRef, { authContext: options.authContext, scopeView });
  const mad: any = await analyzeMissingAndDuplicates(datasetRef, { authContext: options.authContext, scopeView });
  const quality = await computeDataQualityScore(datasetRef, { authContext: options.authContext, scopeView });
  const comparison = await compareCleanedDataState(datasetRef, { authContext: options.authContext, scopeView });

  let baselineComparison: any = null;
  if (options.baselineDatasetRef) {
    baselineComparison = await compareDatasets(options.baselineDatasetRef, datasetRef, {
      authContext: options.authContext,
      targetScopeView: scopeView,
    });
  }

  const generatedAt = new Date(nowMs).toISOString();
  const reportHash = await computeSha256FromText(idempotencyKey);
  const reportId = `rep-${reportHash.slice(0, 12)}`;

  const executiveSummaries: ProfilingReportSummarySection[] = [
    {
      sectionId: 'sec-overview',
      title: 'Dataset Executive Overview',
      narrative: `Dataset "${datasetId}" compiled under scope "${scopeView}" contains ${stats.totalRows} rows and ${stats.columnCount} columns with an overall quality score of ${quality.notModified ? 'N/A' : quality.overallScore} (${quality.notModified ? 'N/A' : quality.grade}).`,
      keyMetrics: {
        totalRows: stats.totalRows,
        columnCount: stats.columnCount,
        nullRate: roundStat(stats.nullRate * 100, 2),
        overallScore: quality.notModified ? 0 : quality.overallScore,
      },
    },
    {
      sectionId: 'sec-missing-dupes',
      title: 'Missingness & Duplicate Diagnostics',
      narrative: `Identified ${mad.datasetMissingBreakdown.totalMissing} missing cells and ${mad.exactRowDuplicates.duplicateRowCount} exact duplicate rows.`,
      keyMetrics: {
        totalMissing: mad.datasetMissingBreakdown.totalMissing,
        exactDuplicates: mad.exactRowDuplicates.duplicateRowCount,
      },
    },
  ];

  const envelope: ProfilingReportEnvelope = {
    reportId,
    reportSchemaVersion: 'v1.0.0',
    idempotencyKey,
    tenantId: auth.tenantId,
    datasetId,
    checksumSha256,
    ruleSetVersion,
    runId,
    schemaVersion,
    generatedAt,
    sourceScopeView: scopeView,
    statistics: stats,
    columnProfiles: profiles,
    issueHighlightRollup: issues.rollup,
    missingAndDuplicates: mad,
    qualityScore: quality,
    comparisonDelta: comparison,
    baselineComparison,
    executiveSummaries,
  };

  const ttlMs = options.ttlMs ?? 86_400_000;
  const expiresAtMs = nowMs + ttlMs;
  const expiresAt = new Date(expiresAtMs).toISOString();

  const formats = options.includeArtifactFormats ?? ['json', 'markdown_summary'];
  const artifacts: ProfilingReportArtifact[] = [];
  const artifactMap: Record<string, ProfilingReportArtifact> = {};

  if (formats.includes('json')) {
    const canonicalStr = canonicalJsonStringify(envelope);
    const artHash = await computeSha256FromText(canonicalStr);
    const art: ProfilingReportArtifact = {
      artifactId: `art-json-${artHash.slice(0, 10)}`,
      reportId,
      format: 'json',
      mimeType: 'application/json',
      content: canonicalStr,
      sizeBytes: new TextEncoder().encode(canonicalStr).length,
      checksumSha256: artHash,
      createdAt: generatedAt,
      expiresAt,
      redacted: true,
    };
    artifacts.push(art);
    artifactMap[art.artifactId] = art;
    artifactStorage.set(art.artifactId, art);
  }

  if (formats.includes('markdown_summary')) {
    const mdLines = [
      `# Profiling Report: ${datasetId}`,
      `Generated At: ${generatedAt}`,
      `Tenant: ${auth.tenantId}`,
      `Rows: ${stats.totalRows} | Columns: ${stats.columnCount}`,
      `Quality Score: ${quality.notModified ? 'N/A' : quality.overallScore} (${quality.notModified ? 'N/A' : quality.grade})`,
      `## Executive Summaries`,
      ...executiveSummaries.map((s) => `### ${s.title}\n${s.narrative}`),
    ];
    const mdContent = mdLines.join('\n');
    const artHash = await computeSha256FromText(mdContent);
    const art: ProfilingReportArtifact = {
      artifactId: `art-md-${artHash.slice(0, 10)}`,
      reportId,
      format: 'markdown_summary',
      mimeType: 'text/markdown',
      content: mdContent,
      sizeBytes: new TextEncoder().encode(mdContent).length,
      checksumSha256: artHash,
      createdAt: generatedAt,
      expiresAt,
      redacted: true,
    };
    artifacts.push(art);
    artifactMap[art.artifactId] = art;
    artifactStorage.set(art.artifactId, art);
  }

  const record: StoredReportRecord = {
    reportId,
    tenantId: auth.tenantId,
    datasetId,
    checksumSha256,
    ruleSetVersion,
    runId,
    idempotencyKey,
    envelope,
    artifacts: artifactMap,
    createdAtMs: nowMs,
    expiresAtMs,
  };

  reportStorage.set(idempotencyKey, record);

  return { report: envelope, artifacts };
}

export async function getProfilingReport(
  reportId: string,
  authContext: any
): Promise<ProfilingReportEnvelope> {
  for (const record of reportStorage.values()) {
    if (record.reportId === reportId) {
      if (record.tenantId !== authContext.tenantId) {
        throw new Error(`UNAUTHORIZED_ACCESS: Tenant mismatch for report ${reportId}`);
      }
      if (Date.now() > record.expiresAtMs) {
        throw new Error(`ARTIFACT_EXPIRED: Report ${reportId} has expired`);
      }
      return record.envelope;
    }
  }
  throw new Error(`ARTEFACT_NOT_FOUND: Profiling report ${reportId} not found`);
}

export async function listProfilingReports(
  scope: { tenantId: string; datasetId?: string },
  authContext: any
): Promise<readonly ProfilingReportEnvelope[]> {
  if (scope.tenantId !== authContext.tenantId) {
    throw new Error(`UNAUTHORIZED_ACCESS: Tenant mismatch in listProfilingReports`);
  }
  const results: ProfilingReportEnvelope[] = [];
  const nowMs = Date.now();
  for (const record of reportStorage.values()) {
    if (record.tenantId === scope.tenantId && record.expiresAtMs > nowMs) {
      if (!scope.datasetId || record.datasetId === scope.datasetId) {
        results.push(record.envelope);
      }
    }
  }
  return results;
}

export function cleanupExpiredProfilingArtifacts(nowMs = Date.now()): ArtifactCleanupResult {
  let removedCount = 0;
  let freedEstimatedBytes = 0;

  for (const [key, record] of reportStorage.entries()) {
    if (record.expiresAtMs <= nowMs) {
      for (const art of Object.values(record.artifacts)) {
        freedEstimatedBytes += art.sizeBytes;
        artifactStorage.delete(art.artifactId);
      }
      reportStorage.delete(key);
      removedCount += 1;
    }
  }

  return {
    removedCount,
    remainingCount: reportStorage.size,
    freedEstimatedBytes,
    cleanedAt: new Date(nowMs).toISOString(),
  };
}

function roundStat(val: number, decimals = 4): number {
  if (!Number.isFinite(val)) return 0;
  const f = Math.pow(10, decimals);
  return Math.round(val * f) / f;
}
