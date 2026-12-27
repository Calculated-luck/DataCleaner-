import type { ColumnDataType, RawRow } from '../../types/pipeline';
import { cleanStructuralText, DEFAULT_NULL_TOKENS } from '../cleaningRules';
import { computeSha256FromText } from '../hash';
import { parseStrictCalendarDate } from '../rulesEngine/executors/dateAndTypeExecutor';
import { createRedactionTracker, redactValue } from '../rulesEngine/piiRedactor';
import {
  assertDatasetReadAccess,
  DEFAULT_QUERY_TIMEOUT_MS,
  enforceTimeout,
  resolveDatasetChecksum,
  resolveDatasetId,
  verifyPreservedReadOnly,
} from './accessAndSafetyGuards';
import type {
  CategoricalBooleanColumnStats,
  ColumnStatsSummary,
  DataScopeView,
  DataWorkspaceDatasetRef,
  DatasetStatisticsOptions,
  DatasetStatisticsReport,
  DateTimeColumnStats,
  NumericColumnStats,
  TextColumnStats,
} from './types';

export const DEFAULT_STATS_MAX_SAMPLE_ROWS = 10_000;
export const DEFAULT_STATS_MAX_COLUMNS = 150;
export const DEFAULT_STATS_CARDINALITY_THRESHOLD = 2_000;
export const DEFAULT_STATS_TOP_K = 10;

const NULL_TOKEN_SET = new Set(DEFAULT_NULL_TOKENS.map((t) => t.toLowerCase()));
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const URL_RE = /^https?:\/\/[^\s/$.?#].[^\s]*$/i;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PHONE_RE = /^\+?\d[\d\s\-().]{6,}\d$/;
const NUMERIC_RE = /^[$€£₹¥]?\s*-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/;
const TRUTHY_SET = new Set(['true', '1', 'yes', 'y', 't']);
const FALSY_SET = new Set(['false', '0', 'no', 'n', 'f']);

// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const ZERO_WIDTH_RE = /[\u200B-\u200D\uFEFF]/;
const TZ_EXPLICIT_RE = /(Z|[+-]\d{2}:?\d{2})$/i;

function resolveScopedRows(
  datasetRef: DataWorkspaceDatasetRef,
  scopeView: DataScopeView
): { rows: RawRow[]; quarantineCount: number; anomalyCount: number } {
  const rawRows = [...(datasetRef.rawRows ?? datasetRef.dataset?.rows ?? [])];
  const rawMap = new Map<number, RawRow>(rawRows.map((r) => [r.sourceRow, r]));

  if (scopeView === 'original_preserved') {
    const qCount =
      datasetRef.executionResult?.quarantinedCount ??
      datasetRef.processedRows?.filter((p) => p.status === 'quarantined').length ??
      0;
    const aCount =
      datasetRef.executionResult?.anomalies?.length ??
      datasetRef.processedRows?.reduce((acc, p) => acc + p.issues.length, 0) ??
      0;
    return { rows: rawRows, quarantineCount: qCount, anomalyCount: aCount };
  }

  if (datasetRef.executionResult) {
    const exec = datasetRef.executionResult;
    const aCount = exec.anomalies?.length ?? 0;
    if (scopeView === 'current_cleaned') {
      return {
        rows: [...exec.cleanedRows],
        quarantineCount: exec.quarantinedCount,
        anomalyCount: aCount,
      };
    }
    const qRows: RawRow[] = exec.quarantinedRecords.map((rec) => {
      const orig = rawMap.get(rec.sourceRow);
      return orig
        ? { sourceRow: orig.sourceRow, values: { ...orig.values } }
        : { sourceRow: rec.sourceRow, values: {} };
    });
    return {
      rows: qRows,
      quarantineCount: exec.quarantinedCount,
      anomalyCount: aCount,
    };
  }

  if (Array.isArray(datasetRef.processedRows)) {
    const qCount = datasetRef.processedRows.filter((p) => p.status === 'quarantined').length;
    const aCount = datasetRef.processedRows.reduce((acc, p) => acc + p.issues.length, 0);
    if (scopeView === 'current_cleaned') {
      return {
        rows: datasetRef.processedRows
          .filter((p) => p.status !== 'quarantined' && p.status !== 'excluded')
          .map((p) => ({ sourceRow: p.sourceRow, values: { ...p.cleanedValues } })),
        quarantineCount: qCount,
        anomalyCount: aCount,
      };
    }
    return {
      rows: datasetRef.processedRows
        .filter((p) => p.status === 'quarantined')
        .map((p) => ({ sourceRow: p.sourceRow, values: { ...p.cleanedValues } })),
      quarantineCount: qCount,
      anomalyCount: aCount,
    };
  }

  return {
    rows: scopeView === 'quarantined' ? [] : rawRows,
    quarantineCount: 0,
    anomalyCount: 0,
  };
}

function extractHeaders(datasetRef: DataWorkspaceDatasetRef, rows: readonly RawRow[]): string[] {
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
  return Array.from(seen);
}

function quantileSorted(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const pos = Math.max(0, Math.min(1, p)) * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const frac = pos - lo;
  return sorted[lo] * (1 - frac) + sorted[hi] * frac;
}

function roundStat(val: number, decimals = 6): number {
  if (!Number.isFinite(val)) return 0;
  const factor = Math.pow(10, decimals);
  return Math.round(val * factor) / factor;
}

function computeNumericStats(
  nums: readonly number[],
  includeOutliers: boolean
): NumericColumnStats {
  if (nums.length === 0) {
    return {
      finiteCount: 0,
      zeroCount: 0,
      negativeCount: 0,
      positiveCount: 0,
      min: null,
      max: null,
      mean: null,
      median: null,
      stdDevPopulation: null,
      stdDevSample: null,
      q1: null,
      q2: null,
      q3: null,
      iqr: null,
      iqrOutlierCount: 0,
      zScoreOutlierCount: 0,
    };
  }

  const sorted = [...nums].sort((a, b) => a - b);
  const n = sorted.length;
  let zeroCount = 0;
  let negativeCount = 0;
  let positiveCount = 0;
  let sum = 0;

  for (const v of sorted) {
    sum += v;
    if (v === 0) zeroCount += 1;
    else if (v < 0) negativeCount += 1;
    else positiveCount += 1;
  }

  const mean = sum / n;
  let sqDiffSum = 0;
  for (const v of sorted) {
    const d = v - mean;
    sqDiffSum += d * d;
  }
  const popVar = sqDiffSum / n;
  const stdDevPopulation = Math.sqrt(Math.max(0, popVar));
  const stdDevSample = n > 1 ? Math.sqrt(Math.max(0, sqDiffSum / (n - 1))) : null;

  const q1 = quantileSorted(sorted, 0.25);
  const q2 = quantileSorted(sorted, 0.5);
  const q3 = quantileSorted(sorted, 0.75);
  const iqr = q3 - q1;

  let iqrOutlierCount = 0;
  let zScoreOutlierCount = 0;
  if (includeOutliers && n >= 4) {
    if (iqr > 0) {
      const lo = q1 - 1.5 * iqr;
      const hi = q3 + 1.5 * iqr;
      iqrOutlierCount = sorted.filter((v) => v < lo || v > hi).length;
    }
    if (stdDevPopulation > 0) {
      zScoreOutlierCount = sorted.filter(
        (v) => Math.abs((v - mean) / stdDevPopulation) > 3
      ).length;
    }
  }

  return {
    finiteCount: n,
    zeroCount,
    negativeCount,
    positiveCount,
    min: sorted[0],
    max: sorted[n - 1],
    mean: roundStat(mean),
    median: roundStat(q2),
    stdDevPopulation: roundStat(stdDevPopulation),
    stdDevSample: stdDevSample !== null ? roundStat(stdDevSample) : null,
    q1: roundStat(q1),
    q2: roundStat(q2),
    q3: roundStat(q3),
    iqr: roundStat(iqr),
    iqrOutlierCount,
    zScoreOutlierCount,
  };
}

function isTitleCase(str: string): boolean {
  const words = str.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return false;
  return words.every((w) => {
    const first = w[0];
    const rest = w.slice(1);
    return (
      /[A-Z]/.test(first) &&
      first === first.toUpperCase() &&
      rest === rest.toLowerCase()
    );
  });
}

function computeCategoricalBooleanStats(
  freqMap: ReadonlyMap<string, number>,
  nonNullCount: number,
  colName: string,
  topK: number,
  redactionPolicy: DatasetStatisticsOptions['redactionPolicy']
): CategoricalBooleanColumnStats {
  const tracker = createRedactionTracker();
  const entries = Array.from(freqMap.entries()).sort((a, b) =>
    b[1] !== a[1] ? b[1] - a[1] : a[0].localeCompare(b[0])
  );

  let singletonCount = 0;
  let rareCount = 0;
  let truthyCount = 0;
  let falsyCount = 0;
  let otherCount = 0;
  let entropy = 0;

  for (const [val, count] of entries) {
    if (count === 1) singletonCount += 1;
    if (nonNullCount > 0 && count / nonNullCount < 0.05 && count < 3) rareCount += 1;

    const low = val.trim().toLowerCase();
    if (TRUTHY_SET.has(low)) truthyCount += count;
    else if (FALSY_SET.has(low)) falsyCount += count;
    else otherCount += count;

    if (nonNullCount > 0) {
      const p = count / nonNullCount;
      entropy -= p * Math.log2(p);
    }
  }

  const topValues = entries.slice(0, topK).map(([val, count]) => {
    const red = redactValue(val, colName, redactionPolicy, tracker);
    return {
      value: red.value,
      count,
      pct: nonNullCount > 0 ? roundStat((count / nonNullCount) * 100, 2) : 0,
      redacted: red.redacted,
    };
  });

  const maxCount = entries.length > 0 ? entries[0][1] : 0;
  const dominanceRatio = nonNullCount > 0 ? roundStat(maxCount / nonNullCount, 4) : 0;

  return {
    topValues,
    singletonCount,
    rareCount,
    truthyCount,
    falsyCount,
    otherCount,
    dominanceRatio,
    shannonEntropy: roundStat(Math.max(0, entropy), 4),
  };
}

/**
 * Pure, read-only Dataset & Column Statistics Engine supporting all 3 scoped views
 * (`original_preserved`, `current_cleaned`, `quarantined`), type-specific summaries,
 * wide-dataset sampling caps, PII-safe redaction, and strict tenant access guards.
 */
export async function computeDatasetStatistics(
  datasetRef: DataWorkspaceDatasetRef,
  options: DatasetStatisticsOptions
): Promise<DatasetStatisticsReport> {
  const timeoutMs = Math.max(0, Math.floor(options.timeoutMs ?? DEFAULT_QUERY_TIMEOUT_MS));
  const deadlineMs = Date.now() + timeoutMs;
  const scopeView: DataScopeView = options.scopeView ?? 'current_cleaned';

  const auth = await assertDatasetReadAccess(datasetRef, options.authContext, {
    auditLogger: options.auditLogger,
    redactionPolicy: options.redactionPolicy,
    nowIso: options.nowIso,
  });
  enforceTimeout(deadlineMs, options.signal, 'statistics auth');

  let checksumSha256 = resolveDatasetChecksum(datasetRef);
  if (datasetRef.preservedFileBytes) {
    const verified = await verifyPreservedReadOnly(datasetRef);
    checksumSha256 = verified.checksumSha256;
  }

  const { rows: scopedRows, quarantineCount, anomalyCount } = resolveScopedRows(
    datasetRef,
    scopeView
  );
  const allHeaders = extractHeaders(datasetRef, scopedRows);

  const maxSampleRows = Math.max(
    1,
    Math.floor(options.maxSampleRows ?? DEFAULT_STATS_MAX_SAMPLE_ROWS)
  );
  const maxColumns = Math.max(1, Math.floor(options.maxColumns ?? DEFAULT_STATS_MAX_COLUMNS));
  const cardinalityThreshold = Math.max(
    10,
    Math.floor(options.cardinalityThreshold ?? DEFAULT_STATS_CARDINALITY_THRESHOLD)
  );
  const topK = Math.max(1, Math.floor(options.topK ?? DEFAULT_STATS_TOP_K));
  const includeOutliers = options.includeOutliers !== false;

  const sampledRows = scopedRows.slice(0, maxSampleRows);
  const profiledHeaders = allHeaders.slice(0, maxColumns);
  const skippedColumns = allHeaders.slice(maxColumns);

  // Estimate memory footprint & compute exact row duplicate groups cleanly
  let estimatedMemoryBytes = 0;
  const rowSignatures = new Map<string, number>();
  for (let i = 0; i < sampledRows.length; i++) {
    if (i % 250 === 0) enforceTimeout(deadlineMs, options.signal, 'statistics row scan');
    const row = sampledRows[i];
    const sigParts: string[] = [];
    for (const h of profiledHeaders) {
      const val = String(row.values?.[h] ?? '');
      estimatedMemoryBytes += 32 + val.length * 2;
      sigParts.push(cleanStructuralText(val).toLowerCase());
    }
    const sig = sigParts.join('\u0000');
    rowSignatures.set(sig, (rowSignatures.get(sig) ?? 0) + 1);
  }
  if (scopedRows.length > sampledRows.length && sampledRows.length > 0) {
    estimatedMemoryBytes = Math.round(
      (estimatedMemoryBytes / sampledRows.length) * scopedRows.length
    );
  }

  let exactDuplicateGroupCount = 0;
  let exactDuplicateRowCount = 0;
  for (const count of rowSignatures.values()) {
    if (count > 1) {
      exactDuplicateGroupCount += 1;
      exactDuplicateRowCount += count - 1;
    }
  }

  let totalCells = 0;
  let nonNullCells = 0;
  let nullCells = 0;
  const columnSummaries: ColumnStatsSummary[] = [];

  for (const col of profiledHeaders) {
    enforceTimeout(deadlineMs, options.signal, `statistics column ${col}`);
    const tracker = createRedactionTracker();

    let nonNullCount = 0;
    let nullCount = 0;
    let nullLikeTokenCount = 0;

    // Numeric tracking
    const nums: number[] = [];
    // Text tracking
    let minLength = Number.POSITIVE_INFINITY;
    let maxLength = 0;
    let totalLength = 0;
    let leadingTrailingWhitespaceCount = 0;
    let internalWhitespaceNoiseCount = 0;
    let lowercaseCount = 0;
    let uppercaseCount = 0;
    let titlecaseCount = 0;
    let mixedCaseCount = 0;
    let otherCaseCount = 0;
    let controlCharCount = 0;
    let replacementCharCount = 0;
    let zeroWidthCharCount = 0;
    let emailLike = 0;
    let phoneLike = 0;
    let urlLike = 0;
    let numericLike = 0;
    let uuidLike = 0;

    // Date tracking
    let validDateCount = 0;
    let invalidDateCount = 0;
    let minUtcMs = Number.POSITIVE_INFINITY;
    let maxUtcMs = Number.NEGATIVE_INFINITY;
    let minIso: string | null = null;
    let maxIso: string | null = null;
    let isoCount = 0;
    let dmyOnlyCount = 0;
    let mdyOnlyCount = 0;
    let ambiguousSlashCount = 0;
    let excelSerialCount = 0;
    let missingOffsetCount = 0;
    let utcOrZCount = 0;
    let explicitOffsetCount = 0;
    const distinctOffsets = new Set<string>();

    // Boolean & cardinality tracking
    let boolLikeCount = 0;
    const freqMap = new Map<string, number>();
    let cardinalityIsEstimate = false;

    let colSensitive = false;
    const colLower = col.toLowerCase();

    for (const row of sampledRows) {
      totalCells += 1;
      const raw = row.values?.[col] === undefined || row.values?.[col] === null
        ? ''
        : String(row.values[col]);

      if (CONTROL_CHAR_RE.test(raw)) controlCharCount += 1;
      if (raw.includes('\uFFFD')) replacementCharCount += 1;
      if (ZERO_WIDTH_RE.test(raw)) zeroWidthCharCount += 1;
      if (raw !== raw.trim()) leadingTrailingWhitespaceCount += 1;
      if (/\s{2,}/.test(raw.trim())) internalWhitespaceNoiseCount += 1;

      const cleaned = cleanStructuralText(raw);
      const low = cleaned.toLowerCase();

      if (cleaned === '') {
        nullCount += 1;
        nullCells += 1;
        continue;
      }
      if (NULL_TOKEN_SET.has(low)) {
        nullCount += 1;
        nullLikeTokenCount += 1;
        nullCells += 1;
        continue;
      }

      nonNullCount += 1;
      nonNullCells += 1;

      // Length stats (non-null)
      const len = raw.length;
      if (len < minLength) minLength = len;
      if (len > maxLength) maxLength = len;
      totalLength += len;

      // Casing classification
      if (/[a-zA-Z]/.test(cleaned)) {
        if (cleaned === cleaned.toLowerCase()) lowercaseCount += 1;
        else if (cleaned === cleaned.toUpperCase()) uppercaseCount += 1;
        else if (isTitleCase(cleaned)) titlecaseCount += 1;
        else mixedCaseCount += 1;
      } else {
        otherCaseCount += 1;
      }

      // Pattern counts (strictly aggregate counts; zero raw values stored)
      if (EMAIL_RE.test(cleaned)) emailLike += 1;
      else if (URL_RE.test(cleaned)) urlLike += 1;
      else if (UUID_RE.test(cleaned)) uuidLike += 1;
      else if (PHONE_RE.test(cleaned)) phoneLike += 1;

      if (NUMERIC_RE.test(cleaned)) {
        numericLike += 1;
      }

      // Sensitivity check via shared piiRedactor
      const redCheck = redactValue(cleaned, col, options.redactionPolicy, tracker);
      if (redCheck.redacted) {
        colSensitive = true;
      }

      // Cardinality bounded tracking
      if (freqMap.size < cardinalityThreshold || freqMap.has(cleaned)) {
        freqMap.set(cleaned, (freqMap.get(cleaned) ?? 0) + 1);
      } else {
        cardinalityIsEstimate = true;
      }

      // Boolean check
      if (TRUTHY_SET.has(low) || FALSY_SET.has(low)) {
        boolLikeCount += 1;
      }

      // Numeric parsing
      const numCandidate = cleaned.replace(/[$€£₹¥,\s]/g, '');
      if (/^-?\d+(?:\.\d+)?$/.test(numCandidate)) {
        const parsedNum = Number(numCandidate);
        if (Number.isFinite(parsedNum)) {
          nums.push(parsedNum);
        }
      }

      // Date / time probing (ISO, slash, or Excel serial for date-like columns)
      const isIso = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/.test(
        cleaned
      );
      const slash = /^(\d{1,2})[/\-](\d{1,2})[/\-](\d{2,4})$/.exec(cleaned);
      const isExcel =
        (colLower.includes('date') || colLower.endsWith('_at')) &&
        /^\d{5}(?:\.\d+)?$/.test(cleaned) &&
        Number(cleaned) >= 20_000 &&
        Number(cleaned) <= 80_000;

      if (isIso) {
        const tzMatch = TZ_EXPLICIT_RE.exec(cleaned);
        if (tzMatch) {
          const tzTok = tzMatch[1].toUpperCase();
          distinctOffsets.add(tzTok);
          if (tzTok === 'Z') utcOrZCount += 1;
          else explicitOffsetCount += 1;
        } else {
          missingOffsetCount += 1;
          distinctOffsets.add('NONE');
        }
        const parsed = parseStrictCalendarDate(cleaned, { ambiguousPolicy: 'iso' });
        if (parsed.ok && parsed.utcMs !== undefined) {
          validDateCount += 1;
          isoCount += 1;
          const isoVal = parsed.isoUtcTimestamp ?? parsed.isoDate ?? null;
          if (parsed.utcMs < minUtcMs && isoVal) {
            minUtcMs = parsed.utcMs;
            minIso = isoVal;
          }
          if (parsed.utcMs > maxUtcMs && isoVal) {
            maxUtcMs = parsed.utcMs;
            maxIso = isoVal;
          }
        } else {
          invalidDateCount += 1;
        }
      } else if (slash) {
        missingOffsetCount += 1;
        distinctOffsets.add('NONE');
        const a = Number(slash[1]);
        const b = Number(slash[2]);
        if (a > 12 && b <= 12) {
          dmyOnlyCount += 1;
          const parsed = parseStrictCalendarDate(cleaned, { ambiguousPolicy: 'DMY' });
          if (parsed.ok && parsed.utcMs !== undefined) {
            validDateCount += 1;
            const isoVal = parsed.isoDate ?? null;
            if (parsed.utcMs < minUtcMs && isoVal) {
              minUtcMs = parsed.utcMs;
              minIso = isoVal;
            }
            if (parsed.utcMs > maxUtcMs && isoVal) {
              maxUtcMs = parsed.utcMs;
              maxIso = isoVal;
            }
          } else {
            invalidDateCount += 1;
          }
        } else if (b > 12 && a <= 12) {
          mdyOnlyCount += 1;
          const parsed = parseStrictCalendarDate(cleaned, { ambiguousPolicy: 'MDY' });
          if (parsed.ok && parsed.utcMs !== undefined) {
            validDateCount += 1;
            const isoVal = parsed.isoDate ?? null;
            if (parsed.utcMs < minUtcMs && isoVal) {
              minUtcMs = parsed.utcMs;
              minIso = isoVal;
            }
            if (parsed.utcMs > maxUtcMs && isoVal) {
              maxUtcMs = parsed.utcMs;
              maxIso = isoVal;
            }
          } else {
            invalidDateCount += 1;
          }
        } else {
          ambiguousSlashCount += 1;
          // Evaluate range strictly if non-ambiguous check fails; treat as date format anomaly
          const parsedStrict = parseStrictCalendarDate(cleaned, {
            ambiguousPolicy: 'strict_quarantine',
          });
          if (!parsedStrict.ok) {
            invalidDateCount += 1;
          }
        }
      } else if (isExcel) {
        excelSerialCount += 1;
        const parsed = parseStrictCalendarDate(cleaned, { excelSerialDates: true });
        if (parsed.ok && parsed.utcMs !== undefined) {
          validDateCount += 1;
          const isoVal = parsed.isoDate ?? null;
          if (parsed.utcMs < minUtcMs && isoVal) {
            minUtcMs = parsed.utcMs;
            minIso = isoVal;
          }
          if (parsed.utcMs > maxUtcMs && isoVal) {
            maxUtcMs = parsed.utcMs;
            maxIso = isoVal;
          }
        } else {
          invalidDateCount += 1;
        }
      }
    }

    // Dominant type inference (respect declared schemaContext/schemaRules first)
    const schemaCtxCol = datasetRef.schemaContext?.columns.find((c) => c.column === col);
    const schemaRuleCol = datasetRef.schemaRules?.find((c) => c.column === col);
    const totalDateHits = isoCount + dmyOnlyCount + mdyOnlyCount + ambiguousSlashCount + excelSerialCount;

    let inferredType: ColumnDataType =
      schemaCtxCol?.dataType ?? schemaRuleCol?.expectedType ?? 'string';
    if (!schemaCtxCol && !schemaRuleCol && nonNullCount > 0) {
      if (colLower.includes('email') || emailLike >= nonNullCount * 0.5) {
        inferredType = 'email';
      } else if (
        colLower.includes('date') ||
        colLower.endsWith('_at') ||
        totalDateHits >= nonNullCount * 0.5
      ) {
        inferredType = 'date';
      } else if (boolLikeCount === nonNullCount && nums.length < nonNullCount) {
        inferredType = 'boolean';
      } else if (nums.length >= nonNullCount * 0.65) {
        const hasDecimal = nums.some((v) => !Number.isInteger(v));
        inferredType = hasDecimal ? 'number' : 'integer';
      }
    }

    // Mixed-type rate calculation
    let dominantCount = nonNullCount;
    if (inferredType === 'integer' || inferredType === 'number') dominantCount = nums.length;
    else if (inferredType === 'date') dominantCount = validDateCount;
    else if (inferredType === 'email') dominantCount = emailLike;
    else if (inferredType === 'boolean') dominantCount = boolLikeCount;

    const mixedTypeRate =
      nonNullCount > 0
        ? roundStat(Math.max(0, Math.min(1, (nonNullCount - dominantCount) / nonNullCount)), 4)
        : 0;

    // Distinct count (exact up to threshold; bounded extrapolation estimate above threshold)
    const distinctCount = cardinalityIsEstimate
      ? Math.round(freqMap.size * Math.max(1, nonNullCount / Math.max(1, cardinalityThreshold)))
      : freqMap.size;

    const textStats: TextColumnStats = {
      minLength: nonNullCount > 0 ? minLength : 0,
      maxLength,
      avgLength: nonNullCount > 0 ? roundStat(totalLength / nonNullCount, 2) : 0,
      nullLikeTokenCount,
      leadingTrailingWhitespaceCount,
      internalWhitespaceNoiseCount,
      casingDistribution: {
        lowercase: lowercaseCount,
        uppercase: uppercaseCount,
        titlecase: titlecaseCount,
        mixed: mixedCaseCount,
        other: otherCaseCount,
      },
      encodingIssues: {
        controlCharCount,
        replacementCharCount,
        zeroWidthCharCount,
      },
      structuralPatternCounts: {
        emailLike,
        phoneLike,
        urlLike,
        numericLike,
        uuidLike,
      },
    };

    const numericStats =
      inferredType === 'integer' || inferredType === 'number' || nums.length > 0
        ? computeNumericStats(nums, includeOutliers)
        : undefined;

    const dateStyleVariants =
      (isoCount > 0 ? 1 : 0) +
      (dmyOnlyCount > 0 ? 1 : 0) +
      (mdyOnlyCount > 0 ? 1 : 0) +
      (ambiguousSlashCount > 0 ? 1 : 0) +
      (excelSerialCount > 0 ? 1 : 0);

    const dateTimeStats: DateTimeColumnStats | undefined =
      inferredType === 'date' || totalDateHits > 0
        ? {
            validCount: validDateCount,
            invalidCount: invalidDateCount,
            minIso,
            maxIso,
            timezoneAnomalies: {
              missingOffsetCount,
              utcOrZCount,
              explicitOffsetCount,
              mixedOffsets: distinctOffsets.size > 1,
              distinctOffsets: Array.from(distinctOffsets).sort(),
            },
            formatAnomalies: {
              isoCount,
              dmyOnlyCount,
              mdyOnlyCount,
              ambiguousSlashCount,
              excelSerialCount,
              mixedFormatCount: dateStyleVariants > 1 ? totalDateHits : 0,
            },
          }
        : undefined;

    const categoricalBooleanStats: CategoricalBooleanColumnStats | undefined =
      inferredType === 'string' ||
      inferredType === 'boolean' ||
      inferredType === 'email'
        ? computeCategoricalBooleanStats(
            freqMap,
            nonNullCount,
            col,
            topK,
            options.redactionPolicy
          )
        : undefined;

    const colRowCount = sampledRows.length;
    columnSummaries.push({
      column: col,
      inferredType,
      rowCount: colRowCount,
      nonNullCount,
      nullCount,
      nullLikeTokenCount,
      nullRate: colRowCount > 0 ? roundStat(nullCount / colRowCount, 4) : 0,
      mixedTypeRate,
      distinctCount,
      cardinalityIsEstimate,
      isSensitiveColumn: colSensitive,
      numeric: numericStats,
      text: textStats,
      dateTime: dateTimeStats,
      categoricalBoolean: categoricalBooleanStats,
    });
  }

  const datasetId = resolveDatasetId(datasetRef);
  const generatedAt = (options.nowIso ?? (() => new Date().toISOString()))();
  const reportHash = await computeSha256FromText(
    `${auth.tenantId}:${datasetId}:${scopeView}:${checksumSha256}:${scopedRows.length}`
  );

  return {
    reportId: `stats-${reportHash.slice(0, 12)}`,
    scopeView,
    tenantId: auth.tenantId,
    datasetId,
    checksumSha256,
    generatedAt,
    totalRows: scopedRows.length,
    columnCount: allHeaders.length,
    estimatedMemoryBytes,
    totalCells,
    nonNullCells,
    nullCells,
    nonNullRate: totalCells > 0 ? roundStat(nonNullCells / totalCells, 4) : 0,
    nullRate: totalCells > 0 ? roundStat(nullCells / totalCells, 4) : 0,
    exactDuplicateGroupCount,
    exactDuplicateRowCount,
    anomalyCount,
    quarantineCount,
    sampling: {
      sampled: scopedRows.length > sampledRows.length || skippedColumns.length > 0,
      sampleSize: sampledRows.length,
      totalRows: scopedRows.length,
      maxSampleRows,
      totalColumns: allHeaders.length,
      profiledColumns: profiledHeaders.length,
      skippedColumns,
    },
    columns: columnSummaries,
  };
}
