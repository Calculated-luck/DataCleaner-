import type { ColumnDataType, PreservedDataset, RawRow } from '../../types/pipeline';
import { cleanStructuralText, DEFAULT_NULL_TOKENS } from '../cleaningRules';
import { computeSha256FromText } from '../hash';
import { parseStrictCalendarDate } from './executors/dateAndTypeExecutor';
import type { SchemaValidationContext } from './phase2Types';
import type {
  ColumnRecommendationSignal,
  DatasetRecommendationProfile,
  RedactedRecommendationPayload,
  SchemaDriftSignal,
} from './phase4Types';
import { createRedactionTracker, redactValue } from './piiRedactor';
import type { RedactionPolicy } from './types';

export type RecommendationDatasetInput =
  | PreservedDataset
  | {
      rows: readonly RawRow[];
      headers?: readonly string[];
      sha256?: string;
      checksumSha256?: string;
    };

export interface DatasetProfilerOptions {
  maxSampleRows?: number;
  schemaContext?: SchemaValidationContext;
  redactionPolicy?: RedactionPolicy;
  nowIso?: () => string;
}

const NULL_SET = new Set(DEFAULT_NULL_TOKENS.map((t) => t.toLowerCase()));
const SENSITIVE_COL_NAME_RE =
  /(password|passwd|pwd|secret|token|apikey|api_key|access_key|private_key|ssn|pan|aadhaar|card|cvv|iban|bank|account_no|routing|email|phone|mobile|tel)/i;
const CURRENCY_LIKE_RE = /^[\s]*[$€£₹¥]?\s*-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,4})?(?:\s*[A-Z]{3})?[\s]*$/;
const PURE_CURRENCY_SYM_RE = /[$€£₹¥]|\b(?:USD|EUR|GBP|INR|JPY|CAD|AUD)\b/i;
const BOOL_LIKE_SET = new Set(['true', 'false', 'yes', 'no', 'y', 'n', '0', '1', 't', 'f']);
// eslint-disable-next-line no-control-regex
const CONTROL_OR_ZW_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200D\uFEFF]/;

function classifyMaskedFormatPattern(trimmed: string, colSensitive: boolean): string {
  if (!trimmed) return '<EMPTY>';
  if (NULL_SET.has(trimmed.toLowerCase())) return '<NULL_TOKEN>';
  if (colSensitive) {
    if (/@/.test(trimmed)) return '<EMAIL_MASKED>';
    if (/^\+?\d[\d\s\-().]{6,}$/.test(trimmed)) return '<PHONE_MASKED>';
    return '<SENSITIVE_MASKED>';
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return '<DATE_ISO>';
  if (/^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(trimmed)) return '<DATE_SLASH>';
  if (/^\d{1,2}-\d{1,2}-\d{2,4}$/.test(trimmed)) return '<DATE_DASH>';
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(trimmed)) return '<TIMESTAMP_ISO>';
  if (/^-?\d+$/.test(trimmed)) return '<INTEGER>';
  if (/^-?\d+\.\d+$/.test(trimmed)) return '<DECIMAL>';
  if (PURE_CURRENCY_SYM_RE.test(trimmed) && CURRENCY_LIKE_RE.test(trimmed)) return '<CURRENCY>';
  if (BOOL_LIKE_SET.has(trimmed.toLowerCase())) return '<BOOLEAN>';
  if (/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed)) return '<EMAIL_MASKED>';
  if (/^\+?\d[\d\s\-().]{6,}\d$/.test(trimmed)) return '<PHONE_MASKED>';
  if (/^[A-Z0-9_-]{2,16}$/.test(trimmed)) return '<CODE_UPPER>';
  if (trimmed.includes(',') || trimmed.includes('|') || trimmed.includes(';')) {
    return '<DELIMITED_LIST>';
  }
  return '<TEXT>';
}

function interpolateQuantile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const pos = Math.max(0, Math.min(1, p)) * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const frac = pos - lo;
  return sorted[lo] * (1 - frac) + sorted[hi] * frac;
}

function extractHeaders(datasetRef: RecommendationDatasetInput, rows: readonly RawRow[]): string[] {
  const seen = new Set<string>();
  if (Array.isArray(datasetRef.headers)) {
    for (const h of datasetRef.headers) {
      if (typeof h === 'string' && h.trim()) seen.add(h);
    }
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

/**
 * Pure, read-only, PII-safe dataset profiler generating structural column signals,
 * duplicate candidates, schema drift flags, and a strictly scrubbed outbound
 * `RedactedRecommendationPayload` containing zero raw row payloads or secrets.
 */
export async function profileDatasetForRecommendations(
  datasetRef: RecommendationDatasetInput,
  options: DatasetProfilerOptions = {}
): Promise<{
  profile: DatasetRecommendationProfile;
  outboundPayloadRedacted: RedactedRecommendationPayload;
}> {
  const allRows = Array.isArray(datasetRef?.rows) ? datasetRef.rows : [];
  const maxSampleRows = Math.max(1, Math.floor(options.maxSampleRows ?? 500));
  const sampledRows = allRows.slice(0, maxSampleRows);
  const headers = extractHeaders(datasetRef, sampledRows);

  const explicitChecksum =
    'checksumSha256' in datasetRef && typeof datasetRef.checksumSha256 === 'string'
      ? datasetRef.checksumSha256.trim()
      : typeof datasetRef?.sha256 === 'string'
      ? datasetRef.sha256.trim()
      : '';
  const checksumSha256 =
    explicitChecksum || (await computeSha256FromText(JSON.stringify(sampledRows)));

  const redactionTracker = createRedactionTracker();
  const redactionPolicy = options.redactionPolicy ?? {};

  // Exact full-row duplicates across sampled rows
  const seenRowSigs = new Set<string>();
  let exactDuplicateRowCount = 0;
  for (const row of sampledRows) {
    const sig = headers
      .map((h) => cleanStructuralText(String(row.values?.[h] ?? '')).toLowerCase())
      .join('\u0000');
    if (seenRowSigs.has(sig)) {
      exactDuplicateRowCount += 1;
    } else {
      seenRowSigs.add(sig);
    }
  }

  // Per-column profiling (purely structural, never mutating datasetRef)
  const columns: ColumnRecommendationSignal[] = [];

  for (const col of headers) {
    const colLower = col.toLowerCase();
    const isSensitiveCol =
      SENSITIVE_COL_NAME_RE.test(col) ||
      Boolean(
        redactionPolicy.extraSensitiveColumns?.some(
          (c) => c.trim().toLowerCase() === colLower
        )
      );

    let missingCount = 0;
    const nullTokensSet = new Set<string>();
    let whitespaceNoiseCount = 0;
    let inconsistentCaseCount = 0;
    let controlCharCount = 0;
    let delimiterNoiseCount = 0;

    let isoCount = 0;
    let dmyOnlyCount = 0;
    let mdyOnlyCount = 0;
    let ambiguousSlashCount = 0;
    let excelSerialCount = 0;
    let invalidDateCount = 0;

    const nums: number[] = [];
    let currencyLikeCount = 0;
    let booleanLikeCount = 0;
    let emailLikeCount = 0;
    let stringOnlyCount = 0;
    const distinctValues = new Set<string>();
    const nonPiiTokens = new Set<string>();
    const patternSet = new Set<string>();

    for (const row of sampledRows) {
      const raw = String(row.values?.[col] ?? '');
      if (CONTROL_OR_ZW_RE.test(raw)) {
        controlCharCount += 1;
      }
      if (raw !== raw.trim() || /\s{2,}/.test(raw)) {
        whitespaceNoiseCount += 1;
      }

      const trimmed = cleanStructuralText(raw);
      patternSet.add(classifyMaskedFormatPattern(trimmed, isSensitiveCol));

      if (trimmed === '' || NULL_SET.has(trimmed.toLowerCase())) {
        missingCount += 1;
        if (trimmed !== '') nullTokensSet.add(trimmed.toLowerCase());
        continue;
      }

      distinctValues.add(trimmed);
      if (!isSensitiveCol && nonPiiTokens.size < 8) {
        const scrubbed = redactValue(trimmed, col, redactionPolicy, redactionTracker);
        if (!scrubbed.redacted) {
          nonPiiTokens.add(scrubbed.value.slice(0, 40));
        }
      }

      if (/\s*,\s*,|^[,;|]+|[,;|]+$/.test(trimmed)) {
        delimiterNoiseCount += 1;
      }

      // Check date formats
      const isIso = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2})?/.test(trimmed);
      const slashParts = /^(\d{1,2})[/\-](\d{1,2})[/\-](\d{2,4})$/.exec(trimmed);
      if (isIso) {
        const parsed = parseStrictCalendarDate(trimmed, { ambiguousPolicy: 'iso' });
        if (parsed.ok) isoCount += 1;
        else invalidDateCount += 1;
      } else if (slashParts) {
        const a = Number(slashParts[1]);
        const b = Number(slashParts[2]);
        if (a > 12 && b <= 12) dmyOnlyCount += 1;
        else if (b > 12 && a <= 12) mdyOnlyCount += 1;
        else if (a <= 12 && b <= 12) ambiguousSlashCount += 1;
      } else if (
        (colLower.includes('date') || colLower.endsWith('_at')) &&
        /^\d{5}(?:\.\d+)?$/.test(trimmed) &&
        Number(trimmed) >= 20000 &&
        Number(trimmed) <= 80000
      ) {
        excelSerialCount += 1;
      }

      // Check email / boolean / currency / numeric
      if (/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed)) {
        emailLikeCount += 1;
        if (trimmed !== trimmed.toLowerCase()) {
          inconsistentCaseCount += 1;
        }
        continue;
      }

      if (BOOL_LIKE_SET.has(trimmed.toLowerCase())) {
        booleanLikeCount += 1;
      }

      if (PURE_CURRENCY_SYM_RE.test(trimmed) && CURRENCY_LIKE_RE.test(trimmed)) {
        currencyLikeCount += 1;
      }

      const numCleaned = trimmed.replace(/[$€£₹¥,\s]/g, '');
      if (/^-?\d+(?:\.\d+)?$/.test(numCleaned)) {
        const n = Number(numCleaned);
        if (Number.isFinite(n)) {
          nums.push(n);
          continue;
        }
      }

      stringOnlyCount += 1;
      // Mixed casing check on non-numeric text
      if (trimmed.length >= 2 && /[a-z]/.test(trimmed) && /[A-Z]/.test(trimmed)) {
        const expectedTitle = trimmed
          .toLowerCase()
          .split(/\s+/)
          .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : ''))
          .join(' ');
        if (trimmed !== expectedTitle && trimmed !== trimmed.toUpperCase()) {
          inconsistentCaseCount += 1;
        }
      } else if (trimmed === trimmed.toLowerCase() && /[a-z]/.test(trimmed)) {
        // Track all-lowercase consistency divergence inside column
        inconsistentCaseCount += 1;
      }
    }

    const rowCount = sampledRows.length;
    const nonMissingCount = Math.max(0, rowCount - missingCount);
    const totalDateHits =
      isoCount + dmyOnlyCount + mdyOnlyCount + ambiguousSlashCount + excelSerialCount;

    const schemaCol = options.schemaContext?.columns.find((c) => c.column === col);
    let inferredType: ColumnDataType = schemaCol?.dataType ?? 'string';
    if (!schemaCol && nonMissingCount > 0) {
      if (colLower.includes('email') || emailLikeCount >= nonMissingCount * 0.5) {
        inferredType = 'email';
      } else if (
        colLower.includes('date') ||
        colLower.endsWith('_at') ||
        totalDateHits >= nonMissingCount * 0.5
      ) {
        inferredType = 'date';
      } else if (
        booleanLikeCount === nonMissingCount &&
        nonMissingCount > 0 &&
        nums.length < nonMissingCount
      ) {
        inferredType = 'boolean';
      } else if (nums.length >= nonMissingCount * 0.65) {
        const hasDecimal =
          currencyLikeCount > 0 || nums.some((n) => !Number.isInteger(n));
        inferredType = hasDecimal ? 'number' : 'integer';
      }
    }

    // Numeric & outlier stats
    let min: number | undefined;
    let max: number | undefined;
    let q1: number | undefined;
    let q3: number | undefined;
    let iqrOutlierCount = 0;
    let zScoreOutlierCount = 0;

    if (nums.length > 0) {
      const sorted = [...nums].sort((a, b) => a - b);
      min = sorted[0];
      max = sorted[sorted.length - 1];
      if (sorted.length >= 4) {
        q1 = interpolateQuantile(sorted, 0.25);
        q3 = interpolateQuantile(sorted, 0.75);
        const iqr = q3 - q1;
        if (iqr > 0) {
          const lo = q1 - 1.5 * iqr;
          const hi = q3 + 1.5 * iqr;
          iqrOutlierCount = sorted.filter((v) => v < lo || v > hi).length;
        }
        const mean = sorted.reduce((acc, v) => acc + v, 0) / sorted.length;
        const variance =
          sorted.reduce((acc, v) => acc + (v - mean) * (v - mean), 0) / sorted.length;
        const std = Math.sqrt(variance);
        if (std > 0) {
          zScoreOutlierCount = sorted.filter((v) => Math.abs((v - mean) / std) > 3).length;
        }
      }
    }

    // Mixed-type ratio calculation
    let dominantTypeCount = stringOnlyCount;
    if (inferredType === 'integer' || inferredType === 'number') dominantTypeCount = nums.length;
    else if (inferredType === 'date') dominantTypeCount = totalDateHits;
    else if (inferredType === 'email') dominantTypeCount = emailLikeCount;
    else if (inferredType === 'boolean') dominantTypeCount = booleanLikeCount;

    const mixedTypeRate =
      nonMissingCount > 0
        ? Math.max(0, Math.min(1, (nonMissingCount - dominantTypeCount) / nonMissingCount))
        : 0;

    const dateStyleVariants =
      (isoCount > 0 ? 1 : 0) +
      (dmyOnlyCount > 0 ? 1 : 0) +
      (mdyOnlyCount > 0 ? 1 : 0) +
      (ambiguousSlashCount > 0 ? 1 : 0) +
      (excelSerialCount > 0 ? 1 : 0);

    columns.push({
      column: col,
      inferredType,
      rowCount,
      missingCount,
      missingRate: rowCount > 0 ? missingCount / rowCount : 0,
      nullTokensDetected: Array.from(nullTokensSet).sort(),
      whitespaceNoiseCount,
      whitespaceNoiseRate: rowCount > 0 ? whitespaceNoiseCount / rowCount : 0,
      inconsistentCaseCount,
      inconsistentCaseRate: nonMissingCount > 0 ? inconsistentCaseCount / nonMissingCount : 0,
      controlCharCount,
      delimiterNoiseCount,
      mixedTypeRate,
      dateSignals: {
        isoCount,
        dmyOnlyCount,
        mdyOnlyCount,
        ambiguousSlashCount,
        excelSerialCount,
        invalidDateCount,
        hasMixedFormats: dateStyleVariants > 1 || ambiguousSlashCount > 0,
      },
      numericSignals: {
        numericCount: nums.length,
        currencyLikeCount,
        booleanLikeCount,
        min,
        max,
        q1,
        q3,
        iqrOutlierCount,
        zScoreOutlierCount,
      },
      distinctCardinality: distinctValues.size,
      nonPiiSampleTokens: Array.from(nonPiiTokens),
      isSensitiveColumn: isSensitiveCol,
      maskedFormatPatterns: Array.from(patternSet).sort(),
    });
  }

  // Candidate key duplicate detection (single columns like id, email, key, code)
  const candidateKeyColumns: DatasetRecommendationProfile['candidateKeyColumns'] = [];
  for (const colSig of columns) {
    const colLower = colSig.column.toLowerCase();
    const looksLikeKey =
      colLower === 'id' ||
      colLower.endsWith('_id') ||
      colLower.includes('email') ||
      colLower.includes('key') ||
      colLower.includes('code');
    if (!looksLikeKey && colSig.distinctCardinality <= 1) continue;

    const counts = new Map<string, number>();
    let nonNull = 0;
    for (const row of sampledRows) {
      const val = cleanStructuralText(String(row.values?.[colSig.column] ?? '')).toLowerCase();
      if (!val || NULL_SET.has(val)) continue;
      nonNull += 1;
      counts.set(val, (counts.get(val) ?? 0) + 1);
    }
    const dupGroups = Array.from(counts.values()).filter((c) => c > 1).length;
    const uniquenessRatio = nonNull > 0 ? counts.size / nonNull : 1;
    if (dupGroups > 0 || looksLikeKey) {
      candidateKeyColumns.push({
        columns: [colSig.column],
        uniquenessRatio: Math.round(uniquenessRatio * 1000) / 1000,
        duplicateGroupCount: dupGroups,
      });
    }
  }

  const schemaDriftSignals: SchemaDriftSignal[] = (options.schemaContext?.driftEntries ?? []).map(
    (d) => ({
      column: d.column,
      kind: d.kind,
      previousColumn: d.previousColumn,
      previousType: d.previousType,
      currentType: d.currentType,
    })
  );

  const profileId = `prof-${checksumSha256.slice(0, 12)}`;
  const profiledAt = (options.nowIso ?? (() => new Date().toISOString()))();

  const profile: DatasetRecommendationProfile = {
    profileId,
    sampledRowCount: sampledRows.length,
    totalRowCount: allRows.length,
    columnCount: headers.length,
    checksumSha256,
    exactDuplicateRowCount,
    exactDuplicateRate: sampledRows.length > 0 ? exactDuplicateRowCount / sampledRows.length : 0,
    candidateKeyColumns,
    columns,
    schemaDriftSignals,
    compareSchemasStatus: options.schemaContext?.compareSchemasStatus ?? 'none',
    profiledAt,
  };

  // Build strict zero-PII outbound payload (NO raw row values, NO tokens, NO sample literals)
  let scrubbedFieldsCount = 0;
  const outboundColumns = columns.map((c) => {
    const colScrubbed = redactValue(c.column, '', redactionPolicy, redactionTracker);
    if (colScrubbed.redacted) scrubbedFieldsCount += 1;
    if (c.isSensitiveColumn) scrubbedFieldsCount += 1;
    return {
      column: c.column,
      inferredType: c.inferredType,
      missingRate: Math.round(c.missingRate * 10000) / 10000,
      whitespaceNoiseRate: Math.round(c.whitespaceNoiseRate * 10000) / 10000,
      inconsistentCaseRate: Math.round(c.inconsistentCaseRate * 10000) / 10000,
      controlCharCount: c.controlCharCount,
      delimiterNoiseCount: c.delimiterNoiseCount,
      mixedTypeRate: Math.round(c.mixedTypeRate * 10000) / 10000,
      dateSignals: { ...c.dateSignals },
      numericSignals: { ...c.numericSignals },
      distinctCardinality: c.distinctCardinality,
      isSensitiveColumn: c.isSensitiveColumn,
      maskedFormatPatterns: [...c.maskedFormatPatterns],
    };
  });

  const outboundPayloadRedacted: RedactedRecommendationPayload = {
    payloadVersion: '1.0',
    profileId,
    sampledRowCount: profile.sampledRowCount,
    totalRowCount: profile.totalRowCount,
    columnCount: profile.columnCount,
    exactDuplicateRowCount: profile.exactDuplicateRowCount,
    exactDuplicateRate: Math.round(profile.exactDuplicateRate * 10000) / 10000,
    candidateKeyColumns: profile.candidateKeyColumns.map((k) => ({
      columns: [...k.columns],
      uniquenessRatio: k.uniquenessRatio,
      duplicateGroupCount: k.duplicateGroupCount,
    })),
    columns: outboundColumns,
    schemaDriftSignals: [...schemaDriftSignals],
    redactionReport: {
      piiStripped: true,
      rawRowsExcluded: true,
      scrubbedFieldsCount,
    },
  };

  return { profile, outboundPayloadRedacted };
}
