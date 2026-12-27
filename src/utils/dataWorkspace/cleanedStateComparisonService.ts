import { computeSha256FromText } from '../hash';
import {
  createQualityCacheService,
  resolveQualityContextAndAccess,
} from './qualityCacheAndGuards';
import { analyzeMissingAndDuplicates } from './missingAndDuplicateService';
import { computeDataQualityScore } from './dataQualityScoreService';
import type {
  CleanedStateComparisonReport,
  CleanedStateComparisonResponse,
  ColumnComparisonDelta,
  MetricDelta,
  QualityAnalysisOptions,
  QualityDimensionId,
  RuleRunAttribution,
} from './qualityAnalysisTypes';

const comparisonCache = createQualityCacheService<CleanedStateComparisonReport>();

function calcDelta(before: number, beforeIsBetterHigher: boolean, after: number): MetricDelta {
  const absoluteDelta = roundStat(after - before);
  const percentDelta = before !== 0 ? roundStat((absoluteDelta / Math.abs(before)) * 100, 2) : null;
  const improved = beforeIsBetterHigher ? after > before : after < before;
  const unchanged = absoluteDelta === 0;

  return {
    before,
    after,
    absoluteDelta,
    percentDelta,
    direction: unchanged ? 'unchanged' : improved ? 'improved' : 'regressed',
  };
}

function roundStat(val: number, decimals = 4): number {
  if (!Number.isFinite(val)) return 0;
  const f = Math.pow(10, decimals);
  return Math.round(val * f) / f;
}

/**
 * Before/After Cleaned State Comparison & Attribution Service.
 * Reconciles row counts strictly, computes overall and per-column metric deltas,
 * joins rule history telemetry for rule/run attribution, and generates plain-language
 * PII-free summary statements.
 */
export async function compareCleanedDataState(
  datasetRef: any,
  options: QualityAnalysisOptions
): Promise<CleanedStateComparisonResponse> {
  const ctx = await resolveQualityContextAndAccess(datasetRef, options, {
    auditLogger: options.auditLogger,
    redactionPolicy: options.redactionPolicy,
    verifyPreservedBytes: options.verifyPreservedBytes,
    timeoutMs: options.timeoutMs,
    signal: options.signal,
    historyService: options.historyService,
  });

  const optionsDigest = await computeOptionsDigest({
    requiredColumns: options.requiredColumns ?? [],
    candidateKeyColumns: options.candidateKeyColumns ?? [],
  });

  const cacheKey = {
    tenantId: ctx.tenantId,
    datasetId: ctx.datasetId,
    checksumSha256: ctx.checksumSha256,
    ruleSetVersion: ctx.ruleSetVersion,
    runId: ctx.runId,
    schemaVersion: ctx.schemaVersion,
    historyHeadHash: ctx.historyHeadHash,
    scopeView: 'comparison',
    operation: 'cleaned_state_comparison',
    optionsDigest,
  };

  const cached = await comparisonCache.get(cacheKey, options.ifNoneMatch);
  if (cached && !options.forceRefresh) {
    if (cached.notModified) {
      return {
        notModified: true,
        etag: cached.etag,
        snapshotVersion: cached.snapshotVersion,
        cacheKey,
        tenantId: ctx.tenantId,
        datasetId: ctx.datasetId,
        checkedAt: (options.nowIso ?? (() => new Date().toISOString()))(),
      };
    }
    if (cached.cached) {
      return { ...cached.cached, cacheHit: true };
    }
  }

  // 1. Run analysis for both 'original_preserved' and 'current_cleaned'
  const [origMad, cleanMad, origScore, cleanScore] = await Promise.all([
    analyzeMissingAndDuplicates(datasetRef, { ...options, scopeView: 'original_preserved' }),
    analyzeMissingAndDuplicates(datasetRef, { ...options, scopeView: 'current_cleaned' }),
    computeDataQualityScore(datasetRef, { ...options, scopeView: 'original_preserved' }),
    computeDataQualityScore(datasetRef, { ...options, scopeView: 'current_cleaned' }),
  ]);

  const origM = origMad.notModified === false ? origMad : null;
  const cleanM = cleanMad.notModified === false ? cleanMad : null;
  const origS = origScore.notModified === false ? origScore : null;
  const cleanS = cleanScore.notModified === false ? cleanScore : null;

  const originalRowCount = origM ? origM.totalRows : 0;
  const exec = datasetRef.executionResult;
  const cleanedRowCount = cleanM ? cleanM.totalRows : 0;
  const quarantinedRowCount = exec?.quarantinedCount ?? datasetRef.processedRows?.filter((p: any) => p.status === 'quarantined').length ?? 0;
  const droppedRowCount = exec?.skippedCount ?? datasetRef.processedRows?.filter((p: any) => p.status === 'excluded').length ?? 0;

  const accountedSum = cleanedRowCount + quarantinedRowCount + droppedRowCount;
  const reconciliationBalanced = accountedSum === originalRowCount;
  const unaccountedDelta = originalRowCount - accountedSum;

  const beforeScore = origS ? origS.overallScore : 0;
  const afterScore = cleanS ? cleanS.overallScore : 0;
  const beforeGrade = origS ? origS.grade : 'F';
  const afterGrade = cleanS ? cleanS.grade : 'F';
  const gradeTransition = `${beforeGrade} -> ${afterGrade}`;

  const overallScoreDelta = calcDelta(beforeScore, true, afterScore);

  const dimensionDeltas: Record<QualityDimensionId, MetricDelta> = {
    completeness: calcDelta(origS?.dimensionMap.completeness.score ?? 0, true, cleanS?.dimensionMap.completeness.score ?? 0),
    validity: calcDelta(origS?.dimensionMap.validity.score ?? 0, true, cleanS?.dimensionMap.validity.score ?? 0),
    uniqueness: calcDelta(origS?.dimensionMap.uniqueness.score ?? 0, true, cleanS?.dimensionMap.uniqueness.score ?? 0),
    consistency: calcDelta(origS?.dimensionMap.consistency.score ?? 0, true, cleanS?.dimensionMap.consistency.score ?? 0),
    schema_conformance: calcDelta(origS?.dimensionMap.schema_conformance.score ?? 0, true, cleanS?.dimensionMap.schema_conformance.score ?? 0),
  };

  const origBrk = origM?.datasetMissingBreakdown ?? { trueNulls: 0, emptyStrings: 0, whitespaceOnly: 0, nullLikeTokens: 0, totalMissing: 0, missingRate: 0 };
  const cleanBrk = cleanM?.datasetMissingBreakdown ?? { trueNulls: 0, emptyStrings: 0, whitespaceOnly: 0, nullLikeTokens: 0, totalMissing: 0, missingRate: 0 };

  const overallDeltas = {
    missingCells: calcDelta(origBrk.totalMissing, false, cleanBrk.totalMissing),
    missingRate: calcDelta(origBrk.missingRate, false, cleanBrk.missingRate),
    trueNulls: calcDelta(origBrk.trueNulls, false, cleanBrk.trueNulls),
    emptyStrings: calcDelta(origBrk.emptyStrings, false, cleanBrk.emptyStrings),
    whitespaceOnly: calcDelta(origBrk.whitespaceOnly, false, cleanBrk.whitespaceOnly),
    nullLikeTokens: calcDelta(origBrk.nullLikeTokens, false, cleanBrk.nullLikeTokens),
    exactDuplicateRows: calcDelta(origM?.exactRowDuplicates.duplicateRowCount ?? 0, false, cleanM?.exactRowDuplicates.duplicateRowCount ?? 0),
    exactDuplicateRate: calcDelta(origM?.exactRowDuplicates.affectedRowRate ?? 0, false, cleanM?.exactRowDuplicates.affectedRowRate ?? 0),
    keyDuplicateRows: calcDelta(origM?.keyBasedDuplicates?.duplicateRowCount ?? 0, false, cleanM?.keyBasedDuplicates?.duplicateRowCount ?? 0),
    keyDuplicateRate: calcDelta(origM?.keyBasedDuplicates?.affectedRowRate ?? 0, false, cleanM?.keyBasedDuplicates?.affectedRowRate ?? 0),
    typeAndSchemaMismatches: calcDelta(origS?.penaltiesByColumn.length ?? 0, false, cleanS?.penaltiesByColumn.length ?? 0),
    encodingIssues: calcDelta(0, false, 0),
    outlierAndConstraintViolations: calcDelta(0, false, 0),
  };

  // Column level deltas
  const origColsMap = new Map(origM?.missingByColumn.map((c) => [c.columnName, c]) ?? []);
  const cleanColsMap = new Map(cleanM?.missingByColumn.map((c) => [c.columnName, c]) ?? []);
  const allColNames = Array.from(new Set([...origColsMap.keys(), ...cleanColsMap.keys()]));

  const columnDeltas: ColumnComparisonDelta[] = allColNames.map((colName) => {
    const ob = origColsMap.get(colName)?.breakdown ?? { trueNulls: 0, emptyStrings: 0, whitespaceOnly: 0, nullLikeTokens: 0, totalMissing: 0, missingRate: 0 };
    const cb = cleanColsMap.get(colName)?.breakdown ?? { trueNulls: 0, emptyStrings: 0, whitespaceOnly: 0, nullLikeTokens: 0, totalMissing: 0, missingRate: 0 };

    return {
      columnName: colName,
      missingCount: calcDelta(ob.totalMissing, false, cb.totalMissing),
      missingRate: calcDelta(ob.missingRate, false, cb.missingRate),
      trueNulls: calcDelta(ob.trueNulls, false, cb.trueNulls),
      emptyStrings: calcDelta(ob.emptyStrings, false, cb.emptyStrings),
      whitespaceOnly: calcDelta(ob.whitespaceOnly, false, cb.whitespaceOnly),
      nullLikeTokens: calcDelta(ob.nullLikeTokens, false, cb.nullLikeTokens),
      duplicateValueCount: calcDelta(0, false, 0),
      typeAndFormatIssues: calcDelta(0, false, 0),
      encodingIssues: calcDelta(0, false, 0),
      outlierAndConstraintIssues: calcDelta(0, false, 0),
      totalIssues: calcDelta(ob.totalMissing, false, cb.totalMissing),
    };
  });

  // Rule & Run Attributions
  const attributions: RuleRunAttribution[] = [];
  let isRestoredOrCompensated = false;
  let compensatedRunId: string | null = null;

  if (options.historyService) {
    try {
      const historyEntries = await options.historyService.listHistory({
        scope: { tenantId: ctx.tenantId, datasetId: ctx.datasetId, schemaVersion: ctx.schemaVersion },
      });
      for (const entry of historyEntries) {
        if (entry.entityType === 'rule_run') {
          const telemetry = (entry.metadata?.telemetry as unknown as any[]) ?? [];
          attributions.push({
            ruleId: entry.entityId || 'run_execution',
            runId: entry.runId || 'run-unknown',
            changeType: entry.status === 'compensated' ? 'undo_compensation' : 'rule_execution',
            impactSummary: entry.diffRedacted || `Executed rule run ${entry.runId}`,
            affectedColumns: telemetry.map((t: any) => t.ruleId) ?? [],
            affectedRows: (entry.metadata?.cleanedCount as number) ?? cleanedRowCount,
            modifiedCells: (entry.metadata?.totalModifiedCells as number) ?? 0,
            quarantinedRows: (entry.metadata?.quarantinedCount as number) ?? quarantinedRowCount,
            scoreDeltaEstimate: overallScoreDelta.absoluteDelta,
            timestamp: entry.timestamp,
            compensatesRunId: entry.compensatesRunId,
          });
          if (entry.status === 'compensated' || entry.compensatesRunId) {
            isRestoredOrCompensated = true;
            compensatedRunId = entry.compensatesRunId || entry.runId || null;
          }
        }
      }
    } catch {
      // ignore history read errors
    }
  }

  if (attributions.length === 0) {
    attributions.push({
      ruleId: 'unattributed_baseline',
      runId: ctx.runId,
      changeType: 'unattributed',
      impactSummary: 'Baseline comparison state with no explicit history record linked.',
      affectedColumns: [],
      affectedRows: originalRowCount,
      scoreDeltaEstimate: overallScoreDelta.absoluteDelta,
    });
  }

  const summaryStatements = [
    {
      statementId: 'stmt-1',
      category: 'headline' as const,
      message: `Quality score moved from ${beforeScore} (${beforeGrade}) to ${afterScore} (${afterGrade}) [Delta: ${overallScoreDelta.absoluteDelta >= 0 ? '+' : ''}${overallScoreDelta.absoluteDelta}].`,
    },
    {
      statementId: 'stmt-2',
      category: 'quarantine' as const,
      message: `Quarantine captured ${quarantinedRowCount} row(s) out of ${originalRowCount} total source records.`,
    },
    {
      statementId: 'stmt-3',
      category: 'rollback' as const,
      message: isRestoredOrCompensated
        ? `State reflects compensating rollback (runId: ${compensatedRunId}).`
        : 'Pipeline execution is active and uncompensated.',
    },
  ];

  const generatedAt = (options.nowIso ?? (() => new Date().toISOString()))();
  const reportHash = await computeSha256FromText(
    `${ctx.tenantId}:${ctx.datasetId}:${ctx.checksumSha256}:${overallScoreDelta.absoluteDelta}`
  );

  const report: CleanedStateComparisonReport = {
    notModified: false,
    reportId: `csc-${reportHash.slice(0, 12)}`,
    snapshotVersion: `snap-${reportHash.slice(0, 10)}`,
    etag: `W/"csc-${reportHash.slice(0, 20)}"`,
    cacheHit: false,
    cacheKey,
    tenantId: ctx.tenantId,
    datasetId: ctx.datasetId,
    checksumSha256: ctx.checksumSha256,
    preservedFileVerified: ctx.preservedFileVerified,
    ruleSetVersion: ctx.ruleSetVersion,
    runId: ctx.runId,
    schemaVersion: ctx.schemaVersion,
    generatedAt,
    reconciliation: {
      originalRowCount,
      cleanedRowCount,
      quarantinedRowCount,
      droppedRowCount,
      reconciliationBalanced,
      unaccountedDelta,
      retentionRate: originalRowCount > 0 ? roundStat(cleanedRowCount / originalRowCount, 4) : 0,
      quarantineRate: originalRowCount > 0 ? roundStat(quarantinedRowCount / originalRowCount, 4) : 0,
      dropRate: originalRowCount > 0 ? roundStat(droppedRowCount / originalRowCount, 4) : 0,
    },
    beforeScore,
    afterScore,
    beforeGrade,
    afterGrade,
    gradeTransition,
    overallScoreDelta,
    dimensionDeltas,
    overallDeltas,
    schemaDrift: {
      status: datasetRef.schemaContext?.compareSchemasStatus ?? 'none',
      totalDriftCount: datasetRef.schemaContext?.driftEntries?.length ?? 0,
      schemaVersionBefore: ctx.schemaVersion,
      schemaVersionAfter: ctx.schemaVersion,
    },
    quarantineDelta: {
      beforeQuarantinedCount: 0,
      afterQuarantinedCount: quarantinedRowCount,
      netDelta: quarantinedRowCount,
      beforeQuarantineRate: 0,
      afterQuarantineRate: originalRowCount > 0 ? roundStat(quarantinedRowCount / originalRowCount, 4) : 0,
      byReasonCode: [],
    },
    columnDeltas,
    attributions,
    isRestoredOrCompensated,
    compensatedRunId,
    remainingRiskCount: quarantinedRowCount,
    summaryStatements,
  };

  await comparisonCache.set(cacheKey, report);
  return report;
}

async function computeOptionsDigest(opts: Record<string, unknown>): Promise<string> {
  const canonical = JSON.stringify(opts, Object.keys(opts).sort());
  const h = await computeSha256FromText(canonical);
  return h.slice(0, 16);
}

export function invalidateCleanedStateComparisonCache(
  scope?: Partial<Pick<CleanedStateComparisonReport['cacheKey'], 'tenantId' | 'datasetId' | 'checksumSha256'>>
): number {
  return comparisonCache.invalidate(scope);
}
