import { computeSha256FromText } from '../hash';
import { redactValue } from '../rulesEngine/piiRedactor';
import {
  assertDatasetReadAccess,
  enforceTimeout,
  resolveDatasetChecksum,
  resolveDatasetId,
  verifyPreservedReadOnly,
} from './accessAndSafetyGuards';
import { analyzeMissingAndDuplicates } from './missingAndDuplicateService';
import { computeDataQualityScore } from './dataQualityScoreService';
import { createQualityCacheService, computeOptionsDigest } from './qualityCacheAndGuards';
import type {
  ComparisonMode,
  DatasetComparisonOptions,
  DatasetComparisonReport,
  DatasetComparisonResponse,
  KeyMutationRecord,
  KeyLevelDiffSummary,
  DuplicateShiftSummary,
  ColumnComparisonReportItem,
} from './analyticsPhaseTypes';
import type { RawRow } from '../../types/pipeline';
export interface SchemaComparisonSummary {
  status: 'match' | 'changed' | 'single_run' | 'none';
  label: string;
  detail: string;
  totalDriftCount: number;
  addedColumns: readonly string[];
  removedColumns: readonly string[];
  typeChangedColumns: readonly string[];
  nullabilityChangedColumns: readonly string[];
}

export function compareSchemas(
  baseline: { headers: readonly string[]; columnRules?: readonly any[] },
  target: { headers: readonly string[]; columnRules?: readonly any[] }
): SchemaComparisonSummary {
  const baseHeaders = new Set(baseline.headers);
  const targetHeaders = new Set(target.headers);
  const addedColumns = target.headers.filter((h) => !baseHeaders.has(h));
  const removedColumns = baseline.headers.filter((h) => !targetHeaders.has(h));

  const baseRules = new Map((baseline.columnRules || []).map((r: any) => [r.column, r]));
  const targetRules = new Map((target.columnRules || []).map((r: any) => [r.column, r]));

  const typeChangedColumns: string[] = [];
  const nullabilityChangedColumns: string[] = [];

  for (const h of baseline.headers) {
    if (targetHeaders.has(h)) {
      const bRule = baseRules.get(h);
      const tRule = targetRules.get(h);
      if (bRule && tRule) {
        if (bRule.expectedType && tRule.expectedType && bRule.expectedType !== tRule.expectedType) {
          typeChangedColumns.push(h);
        }
        if (bRule.required !== undefined && tRule.required !== undefined && bRule.required !== tRule.required) {
          nullabilityChangedColumns.push(h);
        }
      }
    }
  }

  const totalDriftCount = addedColumns.length + removedColumns.length + typeChangedColumns.length + nullabilityChangedColumns.length;
  const status: 'match' | 'changed' | 'none' = totalDriftCount === 0 ? 'match' : 'changed';
  const label = totalDriftCount === 0 ? 'Schema Match' : `${totalDriftCount} Schema Differences`;
  const detail = totalDriftCount === 0
    ? 'Baseline and target schemas match identically.'
    : `Drift detected: ${addedColumns.length} added, ${removedColumns.length} removed, ${typeChangedColumns.length} type changed, ${nullabilityChangedColumns.length} nullability changed.`;

  return {
    status,
    label,
    detail,
    totalDriftCount,
    addedColumns,
    removedColumns,
    typeChangedColumns,
    nullabilityChangedColumns,
  };
}

const comparisonCache = createQualityCacheService<DatasetComparisonReport>();

function roundStat(val: number, decimals = 4): number {
  if (!Number.isFinite(val)) return 0;
  const f = Math.pow(10, decimals);
  return Math.round(val * f) / f;
}

function resolveDatasetRowsAndHeaders(datasetRef: any, scopeView: string): { rows: RawRow[]; headers: string[] } {
  const rawRows = [...(datasetRef.rawRows ?? datasetRef.dataset?.rows ?? [])];
  let rows: RawRow[];
  if (scopeView === 'original_preserved') {
    rows = rawRows;
  } else if (scopeView === 'quarantined' && datasetRef.executionResult) {
    rows = datasetRef.executionResult.processedRows
      .filter((p: any) => p.status === 'quarantined')
      .map((p: any) => ({ sourceRow: p.sourceRow, values: { ...p.cleanedValues } }));
  } else if (datasetRef.executionResult && scopeView === 'current_cleaned') {
    rows = [...datasetRef.executionResult.cleanedRows];
  } else if (Array.isArray(datasetRef.processedRows)) {
    rows = datasetRef.processedRows
      .filter((p: any) => (scopeView === 'quarantined' ? p.status === 'quarantined' : p.status !== 'excluded'))
      .map((p: any) => ({ sourceRow: p.sourceRow, values: { ...p.cleanedValues } }));
  } else {
    rows = rawRows;
  }

  const seenHeaders = new Set<string>();
  const declared = datasetRef.headers ?? datasetRef.dataset?.headers ?? [];
  for (const h of declared) {
    if (typeof h === 'string' && h.trim()) seenHeaders.add(h);
  }
  for (const r of rows) {
    if (r?.values && typeof r.values === 'object') {
      for (const k of Object.keys(r.values)) {
        if (k.trim()) seenHeaders.add(k);
      }
    }
  }
  return { rows, headers: Array.from(seenHeaders) };
}

export async function compareDatasets(
  baselineDatasetRef: any,
  targetDatasetRef: any,
  options: DatasetComparisonOptions
): Promise<DatasetComparisonResponse> {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const deadlineMs = Date.now() + timeoutMs;
  const signal = options.signal;

  enforceTimeout(deadlineMs, signal, 'compareDatasets start');

  // 1. Access authorization on both datasets
  const baseAuth = await assertDatasetReadAccess(baselineDatasetRef, options.authContext, {
    auditLogger: (options as any).auditLogger,
    redactionPolicy: (options as any).redactionPolicy,
  });
  enforceTimeout(deadlineMs, signal, 'baseline access check');

  const targetAuth = await assertDatasetReadAccess(targetDatasetRef, options.authContext, {
    auditLogger: (options as any).auditLogger,
    redactionPolicy: (options as any).redactionPolicy,
  });
  enforceTimeout(deadlineMs, signal, 'target access check');

  if (baseAuth.tenantId !== targetAuth.tenantId) {
    throw new Error(`TENANT_MISMATCH: Baseline tenant ${baseAuth.tenantId} does not match target tenant ${targetAuth.tenantId}`);
  }

  // 2. Preserved read-only verification
  const baseChecksum = resolveDatasetChecksum(baselineDatasetRef);
  const targetChecksum = resolveDatasetChecksum(targetDatasetRef);

  if (baselineDatasetRef.preservedFileBytes) {
    await verifyPreservedReadOnly(baselineDatasetRef);
  }
  if (targetDatasetRef.preservedFileBytes) {
    await verifyPreservedReadOnly(targetDatasetRef);
  }

  const mode: ComparisonMode = options.mode ?? 'cross_upload';
  const baselineScopeView = options.baselineScopeView ?? 'original_preserved';
  const targetScopeView = options.targetScopeView ?? 'current_cleaned';

  const optionsDigest = await computeOptionsDigest({
    mode,
    baselineScopeView,
    targetScopeView,
    keyColumns: options.keyColumns ?? [],
    normalization: options.normalization ?? {},
    maxSampleMutations: options.maxSampleMutations ?? 50,
  });

  const cacheKey = {
    tenantId: baseAuth.tenantId,
    datasetId: `${resolveDatasetId(baselineDatasetRef)}__vs__${resolveDatasetId(targetDatasetRef)}`,
    checksumSha256: `${baseChecksum}__${targetChecksum}`,
    ruleSetVersion: baselineDatasetRef.ruleSetVersion || 'v1.0.0',
    runId: targetDatasetRef.executionResult?.runId || 'no-run',
    schemaVersion: targetDatasetRef.schemaContext?.schemaVersion || 'v1.0.0',
    historyHeadHash: '0'.repeat(64),
    scopeView: targetScopeView,
    operation: 'dataset_comparison',
    optionsDigest,
  };

  const cached = await comparisonCache.get(cacheKey, options.ifNoneMatch);
  if (cached && !options.forceRefresh) {
    if (cached.notModified) {
      return {
        notModified: true,
        etag: cached.etag,
        snapshotVersion: cached.snapshotVersion,
        checkedAt: (options as any).nowIso?.() ?? new Date().toISOString(),
      };
    }
    if (cached.cached) {
      return { ...cached.cached, cacheHit: true };
    }
  }

  enforceTimeout(deadlineMs, signal, 'loading comparison rows');
  const baseData = resolveDatasetRowsAndHeaders(baselineDatasetRef, baselineScopeView);
  const targetData = resolveDatasetRowsAndHeaders(targetDatasetRef, targetScopeView);

  const baselineRowCount = baseData.rows.length;
  const targetRowCount = targetData.rows.length;
  const netRowDelta = targetRowCount - baselineRowCount;
  const percentRowDelta = baselineRowCount > 0 ? roundStat((netRowDelta / baselineRowCount) * 100, 2) : 0;

  // Column reconciliation
  const baseHeadersSet = new Set(baseData.headers);
  const targetHeadersSet = new Set(targetData.headers);
  const commonColumns = baseData.headers.filter((h) => targetHeadersSet.has(h));
  const addedColumns = targetData.headers.filter((h) => !baseHeadersSet.has(h));
  const removedColumns = baseData.headers.filter((h) => !targetHeadersSet.has(h));

  // Schema drift via compareSchemas
  const schemaComp = compareSchemas(
    { headers: baseData.headers, columnRules: baselineDatasetRef.schemaRules || [] },
    { headers: targetData.headers, columnRules: targetDatasetRef.schemaRules || [] }
  );

  // Key-level diffing if keyColumns provided
  const keyCols = options.keyColumns && options.keyColumns.length > 0
    ? options.keyColumns
    : baselineDatasetRef.cleaningRules?.primaryKeyColumn
    ? [baselineDatasetRef.cleaningRules.primaryKeyColumn]
    : [];

  const normCfg = {
    trim: options.normalization?.trim ?? true,
    caseMode: options.normalization?.caseMode ?? 'lower',
    unicodeNormalize: options.normalization?.unicodeNormalize ?? true,
  };

  function normVal(v: unknown): string {
    let s = String(v ?? '');
    if (normCfg.unicodeNormalize && typeof s.normalize === 'function') s = s.normalize('NFC');
    if (normCfg.trim) s = s.trim();
    if (normCfg.caseMode === 'lower') s = s.toLowerCase();
    else if (normCfg.caseMode === 'upper') s = s.toUpperCase();
    return s;
  }

  let keyLevelDiff: KeyLevelDiffSummary | null = null;
  if (keyCols.length > 0 && commonColumns.some((c) => keyCols.includes(c))) {
    const baseKeyMap = new Map<string, RawRow>();
    for (const r of baseData.rows) {
      const parts = keyCols.map((k) => normVal(r.values[k]));
      if (parts.every((p) => !p)) continue;
      baseKeyMap.set(parts.join('\u0000'), r);
    }

    const targetKeyMap = new Map<string, RawRow>();
    for (const r of targetData.rows) {
      const parts = keyCols.map((k) => normVal(r.values[k]));
      if (parts.every((p) => !p)) continue;
      targetKeyMap.set(parts.join('\u0000'), r);
    }

    let addedCount = 0;
    let removedCount = 0;
    let mutatedCount = 0;
    let unchangedCount = 0;
    const mutationCountsByColumn: Record<string, number> = {};
    for (const c of commonColumns) mutationCountsByColumn[c] = 0;

    const sampleMutations: KeyMutationRecord[] = [];
    const maxSampleMutations = options.maxSampleMutations ?? 50;

    for (const [kStr, tRow] of targetKeyMap.entries()) {
      if (!baseKeyMap.has(kStr)) {
        addedCount += 1;
      } else {
        const bRow = baseKeyMap.get(kStr)!;
        const changedCols: string[] = [];
        const columnDiffsMasked: Record<string, { baselineValue: string; targetValue: string }> = {};

        for (const col of commonColumns) {
          const bVal = bRow.values[col] ?? '';
          const tVal = tRow.values[col] ?? '';
          if (bVal !== tVal) {
            changedCols.push(col);
            mutationCountsByColumn[col] = (mutationCountsByColumn[col] ?? 0) + 1;
            const redactedB = redactValue(bVal, col, (options as any).redactionPolicy).value;
            const redactedT = redactValue(tVal, col, (options as any).redactionPolicy).value;
            columnDiffsMasked[col] = { baselineValue: redactedB, targetValue: redactedT };
          }
        }

        if (changedCols.length > 0) {
          mutatedCount += 1;
          if (sampleMutations.length < maxSampleMutations) {
            const digest = await computeSha256FromText(kStr);
            sampleMutations.push({
              keyDigestRedacted: `key-digest-${digest.slice(0, 12)}`,
              changeType: 'mutated',
              changedColumns: changedCols,
              columnDiffsMasked,
            });
          }
        } else {
          unchangedCount += 1;
        }
      }
    }

    for (const kStr of baseKeyMap.keys()) {
      if (!targetKeyMap.has(kStr)) {
        removedCount += 1;
      }
    }

    keyLevelDiff = {
      keyColumns: keyCols,
      totalBaselineKeys: baseKeyMap.size,
      totalTargetKeys: targetKeyMap.size,
      addedKeysCount: addedCount,
      removedKeysCount: removedCount,
      mutatedKeysCount: mutatedCount,
      unchangedKeysCount: unchangedCount,
      mutationCountsByColumn,
      sampleMutations,
      truncated: addedCount + removedCount + mutatedCount > maxSampleMutations,
    };
  }

  enforceTimeout(deadlineMs, signal, 'duplicate and quality delta calculation');
  const baseMad: any = await analyzeMissingAndDuplicates(baselineDatasetRef, {
    authContext: options.authContext,
    scopeView: baselineScopeView as any,
  });
  const targetMad: any = await analyzeMissingAndDuplicates(targetDatasetRef, {
    authContext: options.authContext,
    scopeView: targetScopeView as any,
  });

  const duplicateShift: DuplicateShiftSummary = {
    baselineExactDuplicateCount: baseMad.exactRowDuplicates.duplicateRowCount,
    targetExactDuplicateCount: targetMad.exactRowDuplicates.duplicateRowCount,
    exactDuplicateDelta: targetMad.exactRowDuplicates.duplicateRowCount - baseMad.exactRowDuplicates.duplicateRowCount,
    baselineKeyDuplicateCount: baseMad.keyBasedDuplicates?.duplicateRowCount ?? 0,
    targetKeyDuplicateCount: targetMad.keyBasedDuplicates?.duplicateRowCount ?? 0,
    keyDuplicateDelta: (targetMad.keyBasedDuplicates?.duplicateRowCount ?? 0) - (baseMad.keyBasedDuplicates?.duplicateRowCount ?? 0),
  };

  // Column comparison item metrics
  const targetColsMap = new Map<string, any>(targetMad.missingByColumn.map((m: any) => [m.columnName, m]));
  const columnComparison: ColumnComparisonReportItem[] = baseMad.missingByColumn.map((bCol: any) => {
    const tCol: any = targetColsMap.get(bCol.columnName);
    const targetNullRate = tCol ? tCol.breakdown.missingRate : 0;
    const targetTrueNulls = tCol ? tCol.breakdown.trueNulls : 0;
    return {
      columnName: bCol.columnName,
      status: targetColsMap.has(bCol.columnName) ? 'common' : 'removed',
      baselineNullRate: bCol.breakdown.missingRate,
      targetNullRate,
      nullRateDelta: roundStat(targetNullRate - bCol.breakdown.missingRate, 4),
      baselineTrueNulls: bCol.breakdown.trueNulls,
      targetTrueNulls,
    };
  });

  for (const addedCol of addedColumns) {
    const tCol: any = targetColsMap.get(addedCol);
    columnComparison.push({
      columnName: addedCol,
      status: 'added',
      baselineNullRate: 0,
      targetNullRate: tCol ? tCol.breakdown.missingRate : 0,
      nullRateDelta: tCol ? tCol.breakdown.missingRate : 0,
      baselineTrueNulls: 0,
      targetTrueNulls: tCol ? tCol.breakdown.trueNulls : 0,
    });
  }

  // Quality score delta
  let qualityScoreDelta: DatasetComparisonReport['qualityScoreDelta'] = null;
  try {
    const baseScore = await computeDataQualityScore(baselineDatasetRef, {
      authContext: options.authContext,
      scopeView: baselineScopeView as any,
    });
    const targetScore = await computeDataQualityScore(targetDatasetRef, {
      authContext: options.authContext,
      scopeView: targetScopeView as any,
    });

    if (!baseScore.notModified && !targetScore.notModified) {
      const bScore = baseScore.overallScore;
      const tScore = targetScore.overallScore;
      const scoreDelta = roundStat(tScore - bScore, 2);
      const dimensionDeltas: Record<string, number> = {};
      const baseDimMap = new Map(baseScore.dimensions.map((d: any) => [d.dimension, d.score]));
      for (const d of targetScore.dimensions as any[]) {
        const bVal = baseDimMap.get(d.dimension) ?? 0;
        dimensionDeltas[d.dimension] = roundStat(d.score - bVal, 2);
      }

      qualityScoreDelta = {
        baselineOverallScore: bScore,
        targetOverallScore: tScore,
        scoreDelta,
        gradeTransition: `${baseScore.grade} -> ${targetScore.grade}`,
        dimensionDeltas,
      };
    }
  } catch {
    // optional score comparison failure handling
  }

  const summaries: string[] = [
    `Compared baseline (${baselineRowCount} rows, ${baseData.headers.length} cols) against target (${targetRowCount} rows, ${targetData.headers.length} cols) under mode "${mode}".`,
    `Row count delta: ${netRowDelta >= 0 ? '+' : ''}${netRowDelta} rows (${percentRowDelta}%).`,
    `Schema drift: ${schemaComp.label} (${schemaComp.totalDriftCount} changes).`,
    duplicateShift.exactDuplicateDelta !== 0
      ? `Exact duplicates changed by ${duplicateShift.exactDuplicateDelta} rows.`
      : 'Exact duplicate count remained stable.',
  ];

  const generatedAt = (options as any).nowIso?.() ?? new Date().toISOString();
  const reportHash = await computeSha256FromText(`${baseChecksum}:${targetChecksum}:${generatedAt}`);

  const report: DatasetComparisonReport = {
    notModified: false,
    reportId: `cmp-${reportHash.slice(0, 12)}`,
    comparisonMode: mode,
    baselineScopeView,
    targetScopeView,
    etag: `W/"cmp-${reportHash.slice(0, 20)}"`,
    snapshotVersion: `snap-${reportHash.slice(0, 10)}`,
    cacheHit: false,
    generatedAt,
    tenantId: baseAuth.tenantId,
    baselineDatasetId: resolveDatasetId(baselineDatasetRef),
    targetDatasetId: resolveDatasetId(targetDatasetRef),
    baselineChecksumSha256: baseChecksum,
    targetChecksumSha256: targetChecksum,
    rowReconciliation: {
      baselineRowCount,
      targetRowCount,
      netRowDelta,
      percentRowDelta,
    },
    columnReconciliation: {
      baselineColumnCount: baseData.headers.length,
      targetColumnCount: targetData.headers.length,
      commonColumns,
      addedColumns,
      removedColumns,
      schemaDriftSummary: schemaComp.detail,
    },
    keyLevelDiff,
    duplicateShift,
    columnComparison,
    qualityScoreDelta,
    plainLanguageSummaries: summaries,
    samplingMetadata: {
      sampled: true,
      maxSampleMutations: options.maxSampleMutations ?? 50,
      mutationsTruncated: keyLevelDiff?.truncated ?? false,
    },
  };

  await comparisonCache.set(cacheKey, report);
  return report;
}

export function invalidateDatasetComparisonCache(
  scope?: Partial<Pick<any, 'tenantId' | 'datasetId' | 'checksumSha256'>>
): number {
  return comparisonCache.invalidate(scope);
}
