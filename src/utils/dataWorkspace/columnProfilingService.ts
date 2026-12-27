import type { RawRow } from '../../types/pipeline';
import { cleanStructuralText, DEFAULT_NULL_TOKENS } from '../cleaningRules';
import { computeSha256FromText } from '../hash';
import { parseStrictCalendarDate } from '../rulesEngine/executors/dateAndTypeExecutor';
import { createRedactionTracker, redactValue } from '../rulesEngine/piiRedactor';
import type { RedactionPolicy } from '../rulesEngine/types';
import {
  assertDatasetReadAccess,
  DEFAULT_QUERY_TIMEOUT_MS,
  enforceTimeout,
  resolveDatasetChecksum,
  resolveDatasetId,
  verifyPreservedReadOnly,
} from './accessAndSafetyGuards';
import { computeDatasetStatistics } from './datasetStatisticsService';
import { buildIssueAnnotations } from './issueHighlightingService';
import type {
  CategoricalSkewProfile,
  ColumnDeepProfile,
  ColumnIssueSummary,
  ColumnProfileOptions,
  CompositeKeyCandidateHint,
  DatasetColumnProfileReport,
  DateConsistencyProfile,
  NumericDeepStats,
  PrimaryKeyCandidateReport,
  SemanticColumnType,
  StringShapeSignature,
  StringShapeStats,
  TopValueEntry,
} from './profilingTypes';
import { detectColumnSemanticTypes } from './typeDetectionAndCorrectionService';
import type { DataScopeView, DataWorkspaceDatasetRef } from './types';

export const DEFAULT_PROFILE_MAX_SAMPLE_ROWS = 10_000;
export const DEFAULT_PROFILE_MAX_COLUMNS = 150;
export const DEFAULT_PROFILE_CARDINALITY_THRESHOLD = 2_000;
export const DEFAULT_PROFILE_TOP_N = 10;

const DEFAULT_NULL_SET = new Set(DEFAULT_NULL_TOKENS.map((t) => t.toLowerCase()));
const TRUTHY_TOKENS = new Set(['true', 'yes', 'y', 't', '1']);
const FALSY_TOKENS = new Set(['false', 'no', 'n', 'f', '0']);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const URL_RE = /^https?:\/\/[^\s/$.?#].[^\s]*$/i;
const TZ_RE = /(Z|[+-]\d{2}:?\d{2})$/i;

function roundStat(val: number, decimals = 6): number {
  if (!Number.isFinite(val)) return 0;
  const f = Math.pow(10, decimals);
  return Math.round(val * f) / f;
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

function parseLooseNumeric(cleaned: string): number | null {
  let body = cleaned
    .replace(/[$€£₹¥]/g, '')
    .replace(/\b(?:USD|EUR|GBP|INR|JPY|CAD|AUD|CHF)\b/gi, '')
    .trim();
  if (!body || /[A-Za-z]/.test(body)) return null;
  body = body.replace(/\s+/g, '');
  if (/^-?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(body)) {
    body = body.replace(/,/g, '');
  } else if (/^-?\d{1,3}(?:\.\d{3})+(?:,\d{1,4})$/.test(body)) {
    body = body.replace(/\./g, '').replace(',', '.');
  } else if (/^-?\d+,\d{1,4}$/.test(body)) {
    body = body.replace(',', '.');
  } else if (!/^-?\d+(?:\.\d+)?$/.test(body)) {
    return null;
  }
  const n = Number(body);
  return Number.isFinite(n) ? n : null;
}

function toSafeShapeSignature(
  cleaned: string,
  colName: string,
  isSensitiveCol: boolean,
  redactionPolicy?: RedactionPolicy
): string {
  if (EMAIL_RE.test(cleaned)) return '<EMAIL_SHAPE>';
  if (URL_RE.test(cleaned)) return '<URL_SHAPE>';
  if (isSensitiveCol) {
    // Never retain literal characters for sensitive columns; expose only structural length/class signature
    let out = '';
    for (let i = 0; i < Math.min(cleaned.length, 24); i++) {
      const ch = cleaned[i];
      if (/[A-Za-z]/.test(ch)) out += 'a';
      else if (/\d/.test(ch)) out += '9';
      else if (/\s/.test(ch)) out += ' ';
      else out += '-';
    }
    return cleaned.length > 24 ? `${out}…` : out;
  }

  const red = redactValue(cleaned, colName, redactionPolicy);
  if (red.redacted) {
    return '<REDACTED_SHAPE>';
  }

  let sig = '';
  for (let i = 0; i < Math.min(cleaned.length, 28); i++) {
    const ch = cleaned[i];
    if (ch >= 'A' && ch <= 'Z') sig += 'A';
    else if (ch >= 'a' && ch <= 'z') sig += 'a';
    else if (ch >= '0' && ch <= '9') sig += '9';
    else if (ch === '-' || ch === '/' || ch === '.' || ch === ':' || ch === ' ') sig += ch;
    else sig += '*';
  }
  return cleaned.length > 28 ? `${sig}…` : sig;
}

function resolveScopedRowsAndHeaders(
  datasetRef: DataWorkspaceDatasetRef,
  scopeView: Extract<DataScopeView, 'original_preserved' | 'current_cleaned'>
): { rows: RawRow[]; headers: string[] } {
  const rawRows = [...(datasetRef.rawRows ?? datasetRef.dataset?.rows ?? [])];
  let rows: RawRow[];
  if (scopeView === 'original_preserved') {
    rows = rawRows;
  } else if (datasetRef.executionResult) {
    rows = [...datasetRef.executionResult.cleanedRows];
  } else if (Array.isArray(datasetRef.processedRows)) {
    rows = datasetRef.processedRows
      .filter((p) => p.status !== 'quarantined' && p.status !== 'excluded')
      .map((p) => ({ sourceRow: p.sourceRow, values: { ...p.cleanedValues } }));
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

function computeNumericDeepStats(nums: readonly number[]): NumericDeepStats {
  if (nums.length === 0) {
    return {
      finiteCount: 0,
      zeroCount: 0,
      negativeCount: 0,
      min: null,
      max: null,
      mean: null,
      stdDev: null,
      p1: null,
      p5: null,
      p25: null,
      q1: null,
      p50: null,
      median: null,
      p75: null,
      q3: null,
      p95: null,
      p99: null,
      iqr: null,
      iqrOutlierCount: 0,
      zScoreOutlierCount: 0,
    };
  }

  const sorted = [...nums].sort((a, b) => a - b);
  const n = sorted.length;
  let zeroCount = 0;
  let negativeCount = 0;
  let sum = 0;
  for (const v of sorted) {
    sum += v;
    if (v === 0) zeroCount += 1;
    else if (v < 0) negativeCount += 1;
  }

  const mean = sum / n;
  let sqDiffSum = 0;
  for (const v of sorted) {
    const d = v - mean;
    sqDiffSum += d * d;
  }
  const stdDev = Math.sqrt(Math.max(0, sqDiffSum / n));

  const p1 = quantileSorted(sorted, 0.01);
  const p5 = quantileSorted(sorted, 0.05);
  const p25 = quantileSorted(sorted, 0.25);
  const p50 = quantileSorted(sorted, 0.5);
  const p75 = quantileSorted(sorted, 0.75);
  const p95 = quantileSorted(sorted, 0.95);
  const p99 = quantileSorted(sorted, 0.99);
  const iqr = Math.max(0, p75 - p25);

  let iqrOutlierCount = 0;
  let zScoreOutlierCount = 0;
  if (n >= 4) {
    if (iqr > 0) {
      const lo = p25 - 1.5 * iqr;
      const hi = p75 + 1.5 * iqr;
      iqrOutlierCount = sorted.filter((v) => v < lo || v > hi).length;
    }
    if (stdDev > 0) {
      zScoreOutlierCount = sorted.filter((v) => Math.abs((v - mean) / stdDev) > 3).length;
    }
  }

  return {
    finiteCount: n,
    zeroCount,
    negativeCount,
    min: sorted[0],
    max: sorted[n - 1],
    mean: roundStat(mean),
    stdDev: roundStat(stdDev),
    p1: roundStat(p1),
    p5: roundStat(p5),
    p25: roundStat(p25),
    q1: roundStat(p25),
    p50: roundStat(p50),
    median: roundStat(p50),
    p75: roundStat(p75),
    q3: roundStat(p75),
    p95: roundStat(p95),
    p99: roundStat(p99),
    iqr: roundStat(iqr),
    iqrOutlierCount,
    zScoreOutlierCount,
  };
}

function buildCompositeKeyHints(
  sampledRows: readonly RawRow[],
  columns: readonly ColumnDeepProfile[]
): CompositeKeyCandidateHint[] {
  if (sampledRows.length < 2) return [];
  // Focus on columns that are not already standalone unique primary keys and have < 10% nulls
  const eligible = columns
    .filter((c) => !c.uniqueKeyCandidate.isCandidate && c.effectiveMissingRate < 0.1 && c.distinctCount >= 2)
    .slice(0, 8);
  const hints: CompositeKeyCandidateHint[] = [];

  for (let i = 0; i < eligible.length; i++) {
    for (let j = i + 1; j < eligible.length; j++) {
      const colA = eligible[i].columnName;
      const colB = eligible[j].columnName;
      const seenPairs = new Map<string, number>();
      let validRows = 0;
      for (const row of sampledRows) {
        const va = cleanStructuralText(String(row.values?.[colA] ?? ''));
        const vb = cleanStructuralText(String(row.values?.[colB] ?? ''));
        if (!va || !vb) continue;
        validRows += 1;
        const key = `${va.toLowerCase()}\u001F${vb.toLowerCase()}`;
        seenPairs.set(key, (seenPairs.get(key) ?? 0) + 1);
      }
      if (validRows === 0) continue;
      let dupGroups = 0;
      for (const cnt of seenPairs.values()) {
        if (cnt > 1) dupGroups += 1;
      }
      const ratio = roundStat(seenPairs.size / sampledRows.length, 4);
      if (ratio >= 0.9) {
        hints.push({
          columns: [colA, colB],
          score: ratio,
          uniquenessRatio: ratio,
          duplicateGroupCount: dupGroups,
          reason:
            dupGroups === 0 && validRows === sampledRows.length
              ? `Columns [${colA}, ${colB}] form an exact unique composite key.`
              : `Columns [${colA}, ${colB}] achieve ${Math.round(ratio * 100)}% uniqueness across sampled rows.`,
        });
      }
    }
  }

  return hints.sort((a, b) => b.score - a.score).slice(0, 5);
}

/**
 * Deep Column Profiling Service supporting `original_preserved` and `current_cleaned`
 * read-only scoped views, reconciled with `computeDatasetStatistics`, semantic type inference,
 * percentiles without NaN/Infinity, PII-masked top values + `"other"` bucket, string pattern
 * shapes, date format/timezone consistency, categorical entropy, key hints, and optional
 * issue annotation rollups.
 */
export async function profileDatasetColumns(
  datasetRef: DataWorkspaceDatasetRef,
  options: ColumnProfileOptions
): Promise<DatasetColumnProfileReport> {
  const timeoutMs = Math.max(0, Math.floor(options.timeoutMs ?? DEFAULT_QUERY_TIMEOUT_MS));
  const deadlineMs = Date.now() + timeoutMs;
  const scopeView: Extract<DataScopeView, 'original_preserved' | 'current_cleaned'> =
    options.scopeView ?? 'current_cleaned';

  const auth = await assertDatasetReadAccess(datasetRef, options.authContext, {
    auditLogger: options.auditLogger,
    redactionPolicy: options.redactionPolicy,
    nowIso: options.nowIso,
  });
  enforceTimeout(deadlineMs, options.signal, 'column profiling auth');

  const verified = await verifyPreservedReadOnly(datasetRef);
  const checksumSha256 = verified.checksumSha256 || resolveDatasetChecksum(datasetRef);

  const maxSampleRows = Math.max(
    1,
    Math.floor(options.maxSampleRows ?? DEFAULT_PROFILE_MAX_SAMPLE_ROWS)
  );
  const maxColumns = Math.max(
    1,
    Math.floor(options.maxColumns ?? DEFAULT_PROFILE_MAX_COLUMNS)
  );
  const cardinalityThreshold = Math.max(
    10,
    Math.floor(options.cardinalityThreshold ?? DEFAULT_PROFILE_CARDINALITY_THRESHOLD)
  );
  const topN = Math.max(1, Math.floor(options.topN ?? DEFAULT_PROFILE_TOP_N));

  // Reconcile baseline dataset statistics & sampling metadata
  const baseStats = await computeDatasetStatistics(datasetRef, {
    authContext: options.authContext,
    scopeView,
    maxSampleRows,
    maxColumns,
    cardinalityThreshold,
    topK: topN,
    timeoutMs: Math.max(50, deadlineMs - Date.now()),
    signal: options.signal,
    auditLogger: options.auditLogger,
    logger: options.logger,
    redactionPolicy: options.redactionPolicy,
    nowIso: options.nowIso,
  });

  const { rows: allRows, headers } = resolveScopedRowsAndHeaders(datasetRef, scopeView);
  const sampledRows = allRows.slice(0, maxSampleRows);
  const profiledHeaders = headers.slice(0, maxColumns);
  const statsByCol = new Map(baseStats.columns.map((c) => [c.column, c]));

  const nullTokenSet = new Set(DEFAULT_NULL_SET);
  if (options.customNullTokens) {
    for (const tok of options.customNullTokens) {
      const t = String(tok ?? '').trim().toLowerCase();
      if (t) nullTokenSet.add(t);
    }
  }

  const semanticList = detectColumnSemanticTypes(sampledRows, profiledHeaders, {
    customNullTokens: options.customNullTokens,
    redactionPolicy: options.redactionPolicy,
  });
  const semanticByCol = new Map(semanticList.map((e) => [e.detection.columnName, e]));

  // Optional / summary issue annotations
  const issuePayload =
    options.includeIssueAnnotations === true || options.issueAnnotationOptions !== undefined
      ? await buildIssueAnnotations(datasetRef, {
          ...options.issueAnnotationOptions,
          authContext: options.authContext,
          scopeView,
          customNullTokens: options.customNullTokens,
          redactionPolicy: options.redactionPolicy,
          auditLogger: options.auditLogger,
          typeDetections: semanticList.map((e) => e.detection),
          timeoutMs: Math.max(50, deadlineMs - Date.now()),
          signal: options.signal,
          nowIso: options.nowIso,
        })
      : undefined;

  const issueSummaryByCol = new Map<string, ColumnIssueSummary>(
    (issuePayload?.columnSummaries ?? []).map((s) => [s.columnName, s])
  );

  const columns: ColumnDeepProfile[] = [];
  for (const col of profiledHeaders) {
    enforceTimeout(deadlineMs, options.signal, `deep profile ${col}`);
    const baseCol = statsByCol.get(col);
    const semantic = semanticByCol.get(col);
    const inferredSemanticType: SemanticColumnType =
      semantic?.detection.detectedType ?? 'string';
    const isSensitiveCol = baseCol?.isSensitiveColumn ?? false;
    const colLower = col.toLowerCase();

    let emptyCount = 0;
    let whitespaceOnlyCount = 0;
    let nullLikeTokenCount = 0;
    let nonMissingCount = 0;

    const freqMap = new Map<string, number>();
    let isDistinctEstimate = false;
    const nums: number[] = [];

    // String shape tracking
    let minLength = Number.POSITIVE_INFINITY;
    let maxLength = 0;
    let totalLength = 0;
    let totalChars = 0;
    let alphaChars = 0;
    let numericChars = 0;
    let whitespaceChars = 0;
    let punctuationChars = 0;
    let controlOrNonAsciiChars = 0;
    const signatureCounts = new Map<string, number>();

    // Date consistency tracking
    let parseableDateCount = 0;
    let unparseableDateCount = 0;
    let minUtcMs = Number.POSITIVE_INFINITY;
    let maxUtcMs = Number.NEGATIVE_INFINITY;
    let minIso: string | null = null;
    let maxIso: string | null = null;
    let isoDistCount = 0;
    let dmyDistCount = 0;
    let mdyDistCount = 0;
    let ymdDistCount = 0;
    let excelDistCount = 0;
    let ambiguousDateCount = 0;
    let zCount = 0;
    let explicitOffsetCount = 0;
    let missingOffsetCount = 0;
    const distinctOffsets = new Set<string>();

    // Boolean token consistency
    let boolTokenMatches = 0;

    for (const row of sampledRows) {
      const raw =
        row.values?.[col] === undefined || row.values?.[col] === null
          ? ''
          : String(row.values[col]);

      const cleaned = cleanStructuralText(raw);
      const low = cleaned.toLowerCase();

      if (cleaned === '') {
        if (raw.length === 0) emptyCount += 1;
        else whitespaceOnlyCount += 1;
        continue;
      }
      if (nullTokenSet.has(low)) {
        nullLikeTokenCount += 1;
        continue;
      }

      nonMissingCount += 1;

      if (freqMap.size < cardinalityThreshold || freqMap.has(cleaned)) {
        freqMap.set(cleaned, (freqMap.get(cleaned) ?? 0) + 1);
      } else {
        isDistinctEstimate = true;
      }

      if (TRUTHY_TOKENS.has(low) || FALSY_TOKENS.has(low)) {
        boolTokenMatches += 1;
      }

      // Numeric extraction
      if (
        inferredSemanticType === 'integer' ||
        inferredSemanticType === 'float' ||
        inferredSemanticType === 'currency' ||
        baseCol?.inferredType === 'integer' ||
        baseCol?.inferredType === 'number'
      ) {
        const parsedNum = parseLooseNumeric(cleaned);
        if (parsedNum !== null) nums.push(parsedNum);
      }

      // String shape extraction
      const len = raw.length;
      if (len < minLength) minLength = len;
      if (len > maxLength) maxLength = len;
      totalLength += len;

      for (let cIdx = 0; cIdx < raw.length; cIdx++) {
        const code = raw.charCodeAt(cIdx);
        const ch = raw[cIdx];
        totalChars += 1;
        if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) {
          alphaChars += 1;
        } else if (code >= 48 && code <= 57) {
          numericChars += 1;
        } else if (/\s/.test(ch)) {
          whitespaceChars += 1;
        } else if (code < 32 || code > 126) {
          controlOrNonAsciiChars += 1;
        } else {
          punctuationChars += 1;
        }
      }

      const sig = toSafeShapeSignature(cleaned, col, isSensitiveCol, options.redactionPolicy);
      signatureCounts.set(sig, (signatureCounts.get(sig) ?? 0) + 1);

      // Date consistency inspection
      const isDateCol =
        inferredSemanticType === 'iso_date' ||
        inferredSemanticType === 'iso_datetime' ||
        colLower.includes('date') ||
        colLower.endsWith('_at');

      if (isDateCol) {
        const isIsoTs = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(cleaned);
        const isIsoDate = /^\d{4}-\d{2}-\d{2}$/.test(cleaned);
        const isYmdSlash = /^\d{4}\/\d{1,2}\/\d{1,2}$/.test(cleaned);
        const slash = /^(\d{1,2})[/\-](\d{1,2})[/\-](\d{2,4})$/.exec(cleaned);
        const isExcel =
          /^\d{5}(?:\.\d+)?$/.test(cleaned) &&
          Number(cleaned) >= 20_000 &&
          Number(cleaned) <= 80_000;

        if (isIsoTs || isIsoDate) {
          const tzMatch = TZ_RE.exec(cleaned);
          if (tzMatch) {
            const tok = tzMatch[1].toUpperCase();
            distinctOffsets.add(tok);
            if (tok === 'Z') zCount += 1;
            else explicitOffsetCount += 1;
          } else {
            missingOffsetCount += 1;
            distinctOffsets.add('NONE');
          }
          const parsed = parseStrictCalendarDate(cleaned, { ambiguousPolicy: 'iso' });
          if (parsed.ok && parsed.utcMs !== undefined) {
            parseableDateCount += 1;
            isoDistCount += 1;
            const isoOut = parsed.isoUtcTimestamp ?? parsed.isoDate ?? null;
            if (parsed.utcMs < minUtcMs && isoOut) {
              minUtcMs = parsed.utcMs;
              minIso = isoOut;
            }
            if (parsed.utcMs > maxUtcMs && isoOut) {
              maxUtcMs = parsed.utcMs;
              maxIso = isoOut;
            }
          } else {
            unparseableDateCount += 1;
          }
        } else if (isYmdSlash) {
          missingOffsetCount += 1;
          distinctOffsets.add('NONE');
          const parsed = parseStrictCalendarDate(cleaned, { ambiguousPolicy: 'iso' });
          if (parsed.ok && parsed.utcMs !== undefined) {
            parseableDateCount += 1;
            ymdDistCount += 1;
            const isoOut = parsed.isoDate ?? null;
            if (parsed.utcMs < minUtcMs && isoOut) {
              minUtcMs = parsed.utcMs;
              minIso = isoOut;
            }
            if (parsed.utcMs > maxUtcMs && isoOut) {
              maxUtcMs = parsed.utcMs;
              maxIso = isoOut;
            }
          } else {
            unparseableDateCount += 1;
          }
        } else if (slash) {
          missingOffsetCount += 1;
          distinctOffsets.add('NONE');
          const a = Number(slash[1]);
          const b = Number(slash[2]);
          if (a > 12 && b <= 12) {
            const parsed = parseStrictCalendarDate(cleaned, { ambiguousPolicy: 'DMY' });
            if (parsed.ok && parsed.utcMs !== undefined) {
              parseableDateCount += 1;
              dmyDistCount += 1;
              const isoOut = parsed.isoDate ?? null;
              if (parsed.utcMs < minUtcMs && isoOut) {
                minUtcMs = parsed.utcMs;
                minIso = isoOut;
              }
              if (parsed.utcMs > maxUtcMs && isoOut) {
                maxUtcMs = parsed.utcMs;
                maxIso = isoOut;
              }
            } else {
              unparseableDateCount += 1;
            }
          } else if (b > 12 && a <= 12) {
            const parsed = parseStrictCalendarDate(cleaned, { ambiguousPolicy: 'MDY' });
            if (parsed.ok && parsed.utcMs !== undefined) {
              parseableDateCount += 1;
              mdyDistCount += 1;
              const isoOut = parsed.isoDate ?? null;
              if (parsed.utcMs < minUtcMs && isoOut) {
                minUtcMs = parsed.utcMs;
                minIso = isoOut;
              }
              if (parsed.utcMs > maxUtcMs && isoOut) {
                maxUtcMs = parsed.utcMs;
                maxIso = isoOut;
              }
            } else {
              unparseableDateCount += 1;
            }
          } else {
            ambiguousDateCount += 1;
            unparseableDateCount += 1;
          }
        } else if (isExcel) {
          const parsed = parseStrictCalendarDate(cleaned, { excelSerialDates: true });
          if (parsed.ok && parsed.utcMs !== undefined) {
            parseableDateCount += 1;
            excelDistCount += 1;
            const isoOut = parsed.isoDate ?? null;
            if (parsed.utcMs < minUtcMs && isoOut) {
              minUtcMs = parsed.utcMs;
              minIso = isoOut;
            }
            if (parsed.utcMs > maxUtcMs && isoOut) {
              maxUtcMs = parsed.utcMs;
              maxIso = isoOut;
            }
          } else {
            unparseableDateCount += 1;
          }
        } else {
          unparseableDateCount += 1;
        }
      }
    }

    const totalRowsCol = sampledRows.length;
    const nullCount = emptyCount + whitespaceOnlyCount + nullLikeTokenCount;
    const effectiveMissingRate =
      totalRowsCol > 0 ? roundStat(nullCount / totalRowsCol, 4) : 0;

    const distinctCount = isDistinctEstimate
      ? Math.round(freqMap.size * Math.max(1, nonMissingCount / Math.max(1, cardinalityThreshold)))
      : freqMap.size;
    const cardinalityRatio =
      nonMissingCount > 0 ? roundStat(Math.min(1, distinctCount / nonMissingCount), 4) : 0;
    const duplicateValueCount = Math.max(0, nonMissingCount - distinctCount);
    const duplicateFrequencyRate =
      nonMissingCount > 0 ? roundStat(duplicateValueCount / nonMissingCount, 4) : 0;

    // Primary Key Candidacy Report
    const nullBlocking = nullCount > 0;
    const isExactPrimaryKey =
      !nullBlocking &&
      nonMissingCount > 0 &&
      duplicateValueCount === 0 &&
      !isDistinctEstimate &&
      inferredSemanticType !== 'boolean' &&
      inferredSemanticType !== 'enum';

    let pkScore = 0;
    if (nonMissingCount > 0 && inferredSemanticType !== 'boolean') {
      pkScore = roundStat(
        Math.max(
          0,
          Math.min(
            1,
            cardinalityRatio * (nullBlocking ? 0.5 : 1) -
              (duplicateFrequencyRate > 0 ? duplicateFrequencyRate * 0.4 : 0)
          )
        ),
        4
      );
    }

    const uniqueKeyCandidate: PrimaryKeyCandidateReport = {
      isCandidate: isExactPrimaryKey,
      score: pkScore,
      reason: nullBlocking
        ? `Column "${col}" has ${nullCount} null/missing value(s), disqualifying it as a strict primary key.`
        : isExactPrimaryKey
        ? `Column "${col}" has 100% unique non-null values (${distinctCount}/${totalRowsCol}).`
        : `Column "${col}" has ${duplicateValueCount} duplicate value occurrence(s).`,
      nullBlocking,
      duplicateCount: duplicateValueCount,
    };

    // Top-N + "other" bucket with PII masking
    const sortedFreq = Array.from(freqMap.entries()).sort((a, b) =>
      b[1] !== a[1] ? b[1] - a[1] : a[0].localeCompare(b[0])
    );
    const tracker = createRedactionTracker();
    const topValues: TopValueEntry[] = sortedFreq.slice(0, topN).map(([val, count]) => {
      const red = redactValue(val, col, options.redactionPolicy, tracker);
      return {
        value: red.value,
        count,
        percentage: nonMissingCount > 0 ? roundStat((count / nonMissingCount) * 100, 2) : 0,
        masked: red.redacted || isSensitiveCol,
      };
    });

    if (sortedFreq.length > topN) {
      const otherCount = sortedFreq
        .slice(topN)
        .reduce((acc, [, cnt]) => acc + cnt, 0);
      if (otherCount > 0) {
        topValues.push({
          value: 'other',
          count: otherCount,
          percentage: nonMissingCount > 0 ? roundStat((otherCount / nonMissingCount) * 100, 2) : 0,
          masked: false,
          isOther: true,
        });
      }
    }

    // String shape stats
    const charTotal = Math.max(1, totalChars);
    const patternSignatures: StringShapeSignature[] = Array.from(signatureCounts.entries())
      .sort((a, b) => (b[1] !== a[1] ? b[1] - a[1] : a[0].localeCompare(b[0])))
      .slice(0, 8)
      .map(([signature, count]) => ({
        signature,
        count,
        percentage: nonMissingCount > 0 ? roundStat((count / nonMissingCount) * 100, 2) : 0,
      }));

    const stringShape: StringShapeStats = {
      minLength: nonMissingCount > 0 ? minLength : 0,
      maxLength,
      avgLength: nonMissingCount > 0 ? roundStat(totalLength / nonMissingCount, 2) : 0,
      charClassRatios: {
        alpha: totalChars > 0 ? roundStat(alphaChars / charTotal, 4) : 0,
        numeric: totalChars > 0 ? roundStat(numericChars / charTotal, 4) : 0,
        whitespace: totalChars > 0 ? roundStat(whitespaceChars / charTotal, 4) : 0,
        punctuation: totalChars > 0 ? roundStat(punctuationChars / charTotal, 4) : 0,
        controlOrNonAscii:
          totalChars > 0 ? roundStat(controlOrNonAsciiChars / charTotal, 4) : 0,
      },
      patternSignatures,
    };

    // Numeric deep stats (including percentiles p1,p5,p25,p50,p75,p95,p99)
    const numeric: NumericDeepStats | undefined =
      inferredSemanticType === 'integer' ||
      inferredSemanticType === 'float' ||
      inferredSemanticType === 'currency' ||
      nums.length > 0
        ? computeNumericDeepStats(nums)
        : undefined;

    // Date consistency profile
    const totalDateItems = parseableDateCount + unparseableDateCount;
    const dominantDateStyle = Math.max(
      isoDistCount,
      dmyDistCount,
      mdyDistCount,
      ymdDistCount,
      excelDistCount
    );
    const dateConsistency: DateConsistencyProfile | undefined =
      inferredSemanticType === 'iso_date' ||
      inferredSemanticType === 'iso_datetime' ||
      totalDateItems > 0
        ? {
            parseableCount: parseableDateCount,
            unparseableCount: unparseableDateCount,
            minIso,
            maxIso,
            formatDistribution: {
              ISO: isoDistCount,
              DMY: dmyDistCount,
              MDY: mdyDistCount,
              YMD: ymdDistCount,
              excel_serial: excelDistCount,
              unparseable: unparseableDateCount,
            },
            formatConsistencyRatio:
              totalDateItems > 0 ? roundStat(dominantDateStyle / totalDateItems, 4) : 0,
            ambiguousDateCount,
            timezoneConsistency: {
              zCount,
              explicitOffsetCount,
              missingOffsetCount,
              mixedOffsets: distinctOffsets.size > 1,
              distinctOffsets: Array.from(distinctOffsets).sort(),
            },
          }
        : undefined;

    // Categorical entropy & skew
    let entropy = 0;
    let singletonCount = 0;
    let rareCategoryCount = 0;
    for (const [, count] of sortedFreq) {
      if (count === 1) singletonCount += 1;
      if (nonMissingCount > 0 && count / nonMissingCount < 0.05 && count < 3) {
        rareCategoryCount += 1;
      }
      if (nonMissingCount > 0) {
        const p = count / nonMissingCount;
        entropy -= p * Math.log2(p);
      }
    }
    const maxPossibleEntropy = sortedFreq.length > 1 ? Math.log2(sortedFreq.length) : 0;
    const categoricalSkew: CategoricalSkewProfile = {
      entropyBits: roundStat(Math.max(0, entropy), 4),
      normalizedEntropy:
        maxPossibleEntropy > 0
          ? roundStat(Math.max(0, Math.min(1, entropy / maxPossibleEntropy)), 4)
          : 0,
      dominantValueSkewRatio:
        nonMissingCount > 0 && sortedFreq.length > 0
          ? roundStat(sortedFreq[0][1] / nonMissingCount, 4)
          : 0,
      singletonCount,
      rareCategoryCount,
      booleanTokenConsistency:
        boolTokenMatches > 0 && nonMissingCount > 0
          ? roundStat(boolTokenMatches / nonMissingCount, 4)
          : null,
    };

    columns.push({
      columnName: col,
      inferredSemanticType,
      isSensitiveColumn: isSensitiveCol,
      totalRows: totalRowsCol,
      nullCount,
      emptyCount,
      whitespaceOnlyCount,
      nullLikeTokenCount,
      effectiveMissingRate,
      nonMissingCount,
      distinctCount,
      isDistinctEstimate,
      cardinalityRatio,
      duplicateValueCount,
      duplicateFrequencyRate,
      uniqueKeyCandidate,
      topValues,
      numeric,
      stringShape,
      dateConsistency,
      categoricalSkew,
      ...(issueSummaryByCol.has(col) ? { issueSummary: issueSummaryByCol.get(col) } : {}),
    });
  }

  const compositeKeyHints = buildCompositeKeyHints(sampledRows, columns);
  const runId =
    datasetRef.executionResult?.runId ?? datasetRef.latestRun?.runId ?? 'no-run';
  const ruleSetVersion =
    datasetRef.ruleSetVersion ??
    datasetRef.executionResult?.ruleSetVersion ??
    datasetRef.cleaningRules?.version ??
    'v1.0.0';
  const snapHash = await computeSha256FromText(
    `${checksumSha256}:${scopeView}:${ruleSetVersion}:${runId}:${allRows.length}`
  );
  const profileDigest = await computeSha256FromText(
    `${auth.tenantId}:${resolveDatasetId(datasetRef)}:${snapHash}:${profiledHeaders.join(',')}`
  );

  return {
    profileId: `colprof-${profileDigest.slice(0, 12)}`,
    scopeView,
    snapshotVersion: `snap-${snapHash.slice(0, 12)}`,
    checksumSha256,
    preservedFileVerified: verified.verified,
    tenantId: auth.tenantId,
    datasetId: resolveDatasetId(datasetRef),
    generatedAt: (options.nowIso ?? (() => new Date().toISOString()))(),
    totalRows: allRows.length,
    columnCount: headers.length,
    samplingMetadata: baseStats.sampling,
    compositeKeyHints,
    columns,
    ...(issuePayload
      ? {
          issueSummary: issuePayload.columnSummaries,
          issueRollup: issuePayload.rollup,
          ...(options.includeIssueAnnotations ? { issueAnnotations: issuePayload } : {}),
        }
      : {}),
  };
}
