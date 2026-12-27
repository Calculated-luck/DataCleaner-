import type { RawRow } from '../../types/pipeline';
import { cleanStructuralText, DEFAULT_NULL_TOKENS } from '../cleaningRules';
import { computeSha256FromText } from '../hash';
import { parseStrictCalendarDate } from '../rulesEngine/executors/dateAndTypeExecutor';
import { redactValue } from '../rulesEngine/piiRedactor';
import {
  DEFAULT_CHUNK_SIZE,
  DEFAULT_MAX_COLUMNS,
  DEFAULT_MAX_SAMPLE_ROWS,
  createQualityCacheService,
  processInChunks,
  resolveQualityContextAndAccess,
  computeOptionsDigest,
} from './qualityCacheAndGuards';
import type {
  ColumnMissingAnalysis,
  DuplicateAnalysisSummary,
  DuplicateGroupDiagnostic,
  MissingAndDuplicateReport,
  MissingAndDuplicateResponse,
  MissingTokenBreakdown,
  MissingTokenFrequency,
  MissingnessPairCoOccurrence,
  MissingnessPattern,
  QualityAnalysisOptions,
  QualitySnapshotCacheKey,
} from './qualityAnalysisTypes';

const DEFAULT_NULL_SET = new Set(DEFAULT_NULL_TOKENS.map((t) => t.toLowerCase()));
const ZERO_WIDTH_RE = /[\u200B-\u200D\uFEFF]/;

function roundStat(val: number, decimals = 4): number {
  if (!Number.isFinite(val)) return 0;
  const f = Math.pow(10, decimals);
  return Math.round(val * f) / f;
}

function resolveRowsAndHeaders(
  datasetRef: any,
  scopeView: 'original_preserved' | 'current_cleaned'
): { rows: RawRow[]; headers: string[] } {
  const rawRows = [...(datasetRef.rawRows ?? datasetRef.dataset?.rows ?? [])];
  const rawMap = new Map<number, RawRow>(rawRows.map((r) => [r.sourceRow, r]));

  let rows: RawRow[];
  if (scopeView === 'original_preserved') {
    rows = rawRows;
  } else if (datasetRef.executionResult) {
    rows = [...datasetRef.executionResult.cleanedRows];
  } else if (Array.isArray(datasetRef.processedRows)) {
    rows = datasetRef.processedRows
      .filter((p: any) => p.status !== 'quarantined' && p.status !== 'excluded')
      .map((p: any) => ({ sourceRow: p.sourceRow, values: { ...p.cleanedValues } }));
  } else {
    rows = rawRows;
  }

  const seen = new Set<string>();
  const declared = datasetRef.headers ?? datasetRef.dataset?.headers ?? [];
  for (const h of declared) {
    if (typeof h === 'string' && h.trim()) seen.add(h);
  }
  for (const r of rows) {
    if (r?.values && typeof r.values === 'object') {
      for (const k of Object.keys(r.values)) {
        if (k.trim()) seen.add(k);
      }
    }
  }
  return { rows, headers: Array.from(seen) };
}

function classifyMissingCell(
  raw: unknown,
  customNullSet: Set<string>
): { isMissing: boolean; type?: 'trueNull' | 'emptyString' | 'whitespaceOnly' | 'nullLikeToken' | 'customNull'; token?: string } {
  if (raw === null || raw === undefined) {
    return { isMissing: true, type: 'trueNull' };
  }
  const s = String(raw);
  if (s === '') {
    return { isMissing: true, type: 'emptyString' };
  }
  const trimmed = s.trim();
  if (trimmed === '' || ZERO_WIDTH_RE.test(s)) {
    return { isMissing: true, type: 'whitespaceOnly' };
  }
  const low = trimmed.toLowerCase();
  if (DEFAULT_NULL_SET.has(low)) {
    return { isMissing: true, type: 'nullLikeToken', token: trimmed };
  }
  if (customNullSet.has(low)) {
    return { isMissing: true, type: 'customNull', token: trimmed };
  }
  return { isMissing: false };
}

const qualityCache = createQualityCacheService<MissingAndDuplicateReport>();

/**
 * Missing and Duplicate Analysis Service supporting read-only original_preserved
 * and current_cleaned views, mutually exclusive missing classification, co-occurrence
 * patterns, key-based duplicate grouping, PII-safe redaction, and caching.
 */
export async function analyzeMissingAndDuplicates(
  datasetRef: any,
  options: QualityAnalysisOptions
): Promise<MissingAndDuplicateResponse> {
  const scopeView = options.scopeView ?? 'current_cleaned';
  const ctx = await resolveQualityContextAndAccess(datasetRef, options, {
    auditLogger: options.auditLogger,
    redactionPolicy: options.redactionPolicy,
    verifyPreservedBytes: options.verifyPreservedBytes,
    timeoutMs: options.timeoutMs,
    signal: options.signal,
    historyService: options.historyService,
  });

  const optionsDigest = await computeOptionsDigest({
    scopeView,
    requiredColumns: options.requiredColumns ?? [],
    candidateKeyColumns: options.candidateKeyColumns ?? [],
    customNullTokens: options.customNullTokens ?? [],
    normalization: options.normalization ?? {},
    survivorStrategy: options.survivorStrategy ?? 'first',
    topKCoOccurrences: options.topKCoOccurrences ?? 10,
    maxDuplicateGroups: options.maxDuplicateGroups ?? 50,
  });

  const cacheKey = {
    tenantId: ctx.tenantId,
    datasetId: ctx.datasetId,
    checksumSha256: ctx.checksumSha256,
    ruleSetVersion: ctx.ruleSetVersion,
    runId: ctx.runId,
    schemaVersion: ctx.schemaVersion,
    historyHeadHash: ctx.historyHeadHash,
    scopeView,
    operation: 'missing_and_duplicates',
    optionsDigest,
  };

  const cached = await qualityCache.get(cacheKey, options.ifNoneMatch);
  console.log('MAD CACHE GET:', { cacheKey, ifNoneMatch: options.ifNoneMatch, cached });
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

  const { rows: scopedRows, headers } = resolveRowsAndHeaders(datasetRef, scopeView);
  const maxSampleRows = Math.max(1, Math.floor(options.maxSampleRows ?? DEFAULT_MAX_SAMPLE_ROWS));
  const maxColumns = Math.max(1, Math.floor(options.maxColumns ?? DEFAULT_MAX_COLUMNS));
  const sampledRows = scopedRows.slice(0, maxSampleRows);
  const profiledHeaders = headers.slice(0, maxColumns);
  const skippedColumns = headers.slice(maxColumns);

  const customNullSet = new Set(
    (options.customNullTokens ?? []).map((t) => String(t ?? '').trim().toLowerCase()).filter(Boolean)
  );
  const requiredColsSet = new Set(
    (options.requiredColumns ?? []).map((c) => String(c ?? '').trim()).filter(Boolean)
  );

  let trueNulls = 0;
  let emptyStrings = 0;
  let whitespaceOnly = 0;
  let nullLikeTokens = 0;
  let customNulls = 0;
  let totalCellsAnalyzed = sampledRows.length * profiledHeaders.length;

  const colStatsMap = new Map<
    string,
    {
      trueNulls: number;
      emptyStrings: number;
      whitespaceOnly: number;
      nullLikeTokens: number;
      customNulls: number;
      tokenFreqs: Map<string, number>;
    }
  >();

  for (const h of profiledHeaders) {
    colStatsMap.set(h, {
      trueNulls: 0,
      emptyStrings: 0,
      whitespaceOnly: 0,
      nullLikeTokens: 0,
      customNulls: 0,
      tokenFreqs: new Map(),
    });
  }

  const missingPatternMap = new Map<string, { count: number; cols: string[] }>();
  const coOccurrenceCounts = new Map<string, number>(); // 'colA\u0000colB' -> count
  let rowsMissingZero = 0;
  let rowsMissingOne = 0;
  let rowsMissingTwoOrMore = 0;
  let rowsMissingTwoOrMoreRequired = 0;

  for (const row of sampledRows) {
    const missingColsInRow: string[] = [];
    let reqMissingCount = 0;

    for (const h of profiledHeaders) {
      const val = row.values?.[h];
      const res = classifyMissingCell(val, customNullSet);
      if (res.isMissing) {
        missingColsInRow.push(h);
        if (requiredColsSet.has(h)) reqMissingCount += 1;

        const stat = colStatsMap.get(h)!;
        if (res.type === 'trueNull') {
          trueNulls += 1;
          stat.trueNulls += 1;
        } else if (res.type === 'emptyString') {
          emptyStrings += 1;
          stat.emptyStrings += 1;
        } else if (res.type === 'whitespaceOnly') {
          whitespaceOnly += 1;
          stat.whitespaceOnly += 1;
        } else if (res.type === 'nullLikeToken' || res.type === 'customNull') {
          if (res.type === 'nullLikeToken') {
            nullLikeTokens += 1;
            stat.nullLikeTokens += 1;
          } else {
            customNulls += 1;
            stat.customNulls += 1;
          }
          if (res.token) {
            const tf = stat.tokenFreqs;
            tf.set(res.token, (tf.get(res.token) ?? 0) + 1);
          }
        }
      }
    }

    const mCount = missingColsInRow.length;
    if (mCount === 0) rowsMissingZero += 1;
    else if (mCount === 1) rowsMissingOne += 1;
    else {
      rowsMissingTwoOrMore += 1;
      if (reqMissingCount >= 2) rowsMissingTwoOrMoreRequired += 1;
    }

    if (mCount > 0) {
      missingColsInRow.sort();
      const sig = missingColsInRow.join(',');
      const entry = missingPatternMap.get(sig) ?? { count: 0, cols: missingColsInRow };
      entry.count += 1;
      missingPatternMap.set(sig, entry);

      // Pairwise co-occurrence
      for (let i = 0; i < missingColsInRow.length; i++) {
        for (let j = i + 1; j < missingColsInRow.length; j++) {
          const pairKey = `${missingColsInRow[i]}\u0000${missingColsInRow[j]}`;
          coOccurrenceCounts.set(pairKey, (coOccurrenceCounts.get(pairKey) ?? 0) + 1);
        }
      }
    }
  }

  const totalMissingCells = trueNulls + emptyStrings + whitespaceOnly + nullLikeTokens + customNulls;

  const missingByColumn: ColumnMissingAnalysis[] = profiledHeaders.map((colName) => {
    const s = colStatsMap.get(colName)!;
    const tMissing = s.trueNulls + s.emptyStrings + s.whitespaceOnly + s.nullLikeTokens + s.customNulls;
    const nonMissing = Math.max(0, sampledRows.length - tMissing);
    const tokenFreqs: MissingTokenFrequency[] = Array.from(s.tokenFreqs.entries())
      .map(([token, count]) => ({
        token,
        count,
        rate: sampledRows.length > 0 ? roundStat(count / sampledRows.length, 4) : 0,
      }))
      .sort((a, b) => b.count - a.count);

    return {
      columnName: colName,
      required: requiredColsSet.has(colName),
      totalRows: sampledRows.length,
      nonMissingCount: nonMissing,
      breakdown: {
        trueNulls: s.trueNulls,
        emptyStrings: s.emptyStrings,
        whitespaceOnly: s.whitespaceOnly,
        nullLikeTokens: s.nullLikeTokens,
        customNullTokens: s.customNulls,
        totalMissing: tMissing,
        missingRate: sampledRows.length > 0 ? roundStat(tMissing / sampledRows.length, 4) : 0,
        nullLikeTokenFrequencies: tokenFreqs,
      },
    };
  });

  const maxPatterns = 15;
  const sortedPatterns = Array.from(missingPatternMap.entries())
    .map(([sig, data], idx) => ({
      patternId: `pat-${idx + 1}`,
      missingColumns: data.cols,
      rowCount: data.count,
      rowRate: sampledRows.length > 0 ? roundStat(data.count / sampledRows.length, 4) : 0,
      includesRequiredFields: data.cols.some((c) => requiredColsSet.has(c)),
      missingRequiredCount: data.cols.filter((c) => requiredColsSet.has(c)).length,
    }))
    .sort((a, b) => b.rowCount - a.rowCount);

  const missingnessPatterns = sortedPatterns.slice(0, maxPatterns);
  const missingnessPatternsTruncated = sortedPatterns.length > maxPatterns;

  const topKPairs = Math.max(1, Math.floor(options.topKCoOccurrences ?? 10));
  const pairwiseCoOccurrence: MissingnessPairCoOccurrence[] = Array.from(coOccurrenceCounts.entries())
    .map(([pairKey, coMissingCount]) => {
      const [colA, colB] = pairKey.split('\u0000');
      const missA = sampledRows.filter((r) => classifyMissingCell(r.values?.[colA], customNullSet).isMissing).length;
      const missB = sampledRows.filter((r) => classifyMissingCell(r.values?.[colB], customNullSet).isMissing).length;
      return {
        columnA: colA,
        columnB: colB,
        coMissingCount,
        coMissingRate: sampledRows.length > 0 ? roundStat(coMissingCount / sampledRows.length, 4) : 0,
        conditionalRateAGivenB: missB > 0 ? roundStat(coMissingCount / missB, 4) : 0,
        conditionalRateBGivenA: missA > 0 ? roundStat(coMissingCount / missA, 4) : 0,
      };
    })
    .sort((a, b) => b.coMissingCount - a.coMissingCount)
    .slice(0, topKPairs);

  // Duplicate Analysis
  const normCfg = {
    trim: options.normalization?.trim ?? true,
    collapseWhitespace: options.normalization?.collapseWhitespace ?? true,
    caseMode: options.normalization?.caseMode ?? 'lower',
    unicodeNormalize: options.normalization?.unicodeNormalize ?? true,
    treatNullsAsEqual: options.normalization?.treatNullsAsEqual ?? false,
  };

  function normalizeVal(raw: unknown): string {
    let s = String(raw ?? '');
    if (normCfg.unicodeNormalize && typeof s.normalize === 'function') s = s.normalize('NFC');
    if (normCfg.trim) s = s.trim();
    if (normCfg.collapseWhitespace) s = s.replace(/\s+/g, ' ');
    if (normCfg.caseMode === 'lower') s = s.toLowerCase();
    else if (normCfg.caseMode === 'upper') s = s.toUpperCase();
    return s;
  }

  // 1. Exact full-row duplicates
  const exactGroups = new Map<string, number[]>();
  for (let i = 0; i < sampledRows.length; i++) {
    const row = sampledRows[i];
    const sigParts = profiledHeaders.map((h) => normalizeVal(row.values?.[h]));
    const sig = sigParts.join('\u001F');
    const list = exactGroups.get(sig) ?? [];
    list.push(i);
    exactGroups.set(sig, list);
  }

  let exactDupGroupsCount = 0;
  let exactDupRowCount = 0;
  for (const indices of exactGroups.values()) {
    if (indices.length > 1) {
      exactDupGroupsCount += 1;
      exactDupRowCount += indices.length - 1;
    }
  }

  const exactRowDuplicates: DuplicateAnalysisSummary = {
    matchScope: 'full_row',
    matchColumns: profiledHeaders,
    normalizationApplied: Object.entries(normCfg)
      .filter(([_, v]) => v)
      .map(([k]) => k),
    survivorStrategy: 'first',
    totalRowsEvaluated: sampledRows.length,
    uniqueRowCount: sampledRows.length - exactDupRowCount,
    duplicateGroupCount: exactDupGroupsCount,
    duplicateRowCount: exactDupRowCount,
    excessDuplicateCount: exactDupRowCount,
    affectedRowRate: sampledRows.length > 0 ? roundStat(exactDupRowCount / sampledRows.length, 4) : 0,
    groups: [],
    truncated: false,
    omittedGroupsCount: 0,
  };

  // 2. Key-based duplicates
  let keyBasedDuplicates: DuplicateAnalysisSummary | null = null;
  const candidateKeys =
    options.candidateKeyColumns && options.candidateKeyColumns.length > 0
      ? options.candidateKeyColumns.filter((c) => profiledHeaders.includes(c))
      : datasetRef.cleaningRules?.primaryKeyColumn
      ? [datasetRef.cleaningRules.primaryKeyColumn]
      : [];

  if (candidateKeys.length > 0) {
    const keyGroups = new Map<string, number[]>();
    for (let i = 0; i < sampledRows.length; i++) {
      const row = sampledRows[i];
      const keyParts = candidateKeys.map((k) => normalizeVal(row.values?.[k]));
      if (keyParts.every((p) => p === '' || DEFAULT_NULL_SET.has(p))) continue; // skip null keys
      const composite = keyParts.join('\u0000');
      const list = keyGroups.get(composite) ?? [];
      list.push(i);
      keyGroups.set(composite, list);
    }

    let keyDupGroupsCount = 0;
    let keyDupRowCount = 0;
    const diagnosticGroups: DuplicateGroupDiagnostic[] = [];
    const maxGroups = Math.max(1, Math.floor(options.maxDuplicateGroups ?? 50));

    for (const [compKey, indices] of keyGroups.entries()) {
      if (indices.length <= 1) continue;
      keyDupGroupsCount += 1;
      keyDupRowCount += indices.length - 1;

      if (diagnosticGroups.length < maxGroups) {
        const survivorIdx = indices[0];
        const dupIndices = indices.slice(1);
        const digest = await computeSha256FromText(`key-dup::${compKey}`);
        const duplicateGroupId = `dup-key-${digest.slice(0, 10)}`;
        const redactedDigest = redactValue(compKey, candidateKeys.join('_'), options.redactionPolicy).value;

        diagnosticGroups.push({
          duplicateGroupId,
          keyDigestRedacted: redactedDigest,
          matchColumns: candidateKeys,
          survivorRowId: String(sampledRows[survivorIdx]?.sourceRow ?? survivorIdx),
          survivorRowIndex: sampledRows[survivorIdx]?.sourceRow ?? survivorIdx,
          duplicateRowIds: dupIndices.map((i) => String(sampledRows[i]?.sourceRow ?? i)),
          duplicateRowIndices: dupIndices.map((i) => sampledRows[i]?.sourceRow ?? i),
          duplicateCount: dupIndices.length,
          totalGroupRows: indices.length,
          normalizationApplied: Object.entries(normCfg)
            .filter(([_, v]) => v)
            .map(([k]) => k),
        });
      }
    }

    const truncated = keyDupGroupsCount > maxGroups;
    const omittedGroupsCount = Math.max(0, keyDupGroupsCount - diagnosticGroups.length);

    keyBasedDuplicates = {
      matchScope: 'key_columns',
      matchColumns: candidateKeys,
      normalizationApplied: Object.entries(normCfg)
        .filter(([_, v]) => v)
        .map(([k]) => k),
      survivorStrategy: options.survivorStrategy ?? 'first',
      totalRowsEvaluated: sampledRows.length,
      uniqueRowCount: sampledRows.length - keyDupRowCount,
      duplicateGroupCount: keyDupGroupsCount,
      duplicateRowCount: keyDupRowCount,
      excessDuplicateCount: keyDupRowCount,
      affectedRowRate: sampledRows.length > 0 ? roundStat(keyDupRowCount / sampledRows.length, 4) : 0,
      groups: diagnosticGroups,
      truncated,
      omittedGroupsCount,
    };
  }

  const generatedAt = (options.nowIso ?? (() => new Date().toISOString()))();
  const reportHash = await computeSha256FromText(
    `${ctx.tenantId}:${ctx.datasetId}:${scopeView}:${ctx.checksumSha256}:${sampledRows.length}`
  );

  const report: MissingAndDuplicateReport = {
    notModified: false,
    reportId: `mad-${reportHash.slice(0, 12)}`,
    scopeView,
    snapshotVersion: `snap-${reportHash.slice(0, 10)}`,
    etag: `W/"mad-${reportHash.slice(0, 20)}"`,
    cacheHit: false,
    cacheKey,
    tenantId: ctx.tenantId,
    datasetId: ctx.datasetId,
    checksumSha256: ctx.checksumSha256,
    preservedFileVerified: ctx.preservedFileVerified,
    generatedAt,
    totalRows: sampledRows.length,
    columnCount: profiledHeaders.length,
    totalCells: totalCellsAnalyzed,
    datasetMissingBreakdown: {
      trueNulls,
      emptyStrings,
      whitespaceOnly,
      nullLikeTokens,
      customNullTokens: customNulls,
      totalMissing: totalMissingCells,
      missingRate: totalCellsAnalyzed > 0 ? roundStat(totalMissingCells / totalCellsAnalyzed, 4) : 0,
    },
    rowMissingnessSummary: {
      rowsMissingZero,
      rowsMissingOne,
      rowsMissingTwoOrMore,
      rowsMissingTwoOrMoreRequired,
      requiredColumnsEvaluated: Array.from(requiredColsSet),
    },
    missingByColumn,
    missingnessPatterns,
    missingnessPatternsTruncated,
    pairwiseCoOccurrence,
    exactRowDuplicates,
    keyBasedDuplicates,
    evaluatedCandidateKeyColumns: candidateKeys,
    samplingMetadata: {
      sampled: sampledRows.length < scopedRows.length || skippedColumns.length > 0,
      sampleSize: sampledRows.length,
      totalRows: scopedRows.length,
      maxSampleRows,
      totalColumns: headers.length,
      profiledColumns: profiledHeaders.length,
      chunksProcessed: 1,
      skippedColumns,
    },
  };

  await qualityCache.set(cacheKey, report);
  return report;
}

export function invalidateMissingAndDuplicatesCache(
  scope?: Partial<Pick<QualitySnapshotCacheKey, 'tenantId' | 'datasetId' | 'checksumSha256'>>
): number {
  return qualityCache.invalidate(scope);
}
