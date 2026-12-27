import type { RawRow } from '../../types/pipeline';
import { cleanStructuralText, DEFAULT_NULL_TOKENS } from '../cleaningRules';
import { computeSha256FromText } from '../hash';
import { parseStrictCalendarDate } from '../rulesEngine/executors/dateAndTypeExecutor';
import {
  createRedactionTracker,
  redactDiagnosticMessage,
  redactValue,
} from '../rulesEngine/piiRedactor';
import { validateSafeRegexPattern } from '../rulesEngine/ruleEvaluators';
import type { RuleConfig } from '../rulesEngine/types';
import {
  assertDatasetReadAccess,
  DEFAULT_QUERY_TIMEOUT_MS,
  enforceTimeout,
  resolveDatasetChecksum,
  verifyPreservedReadOnly,
} from './accessAndSafetyGuards';
import type {
  CellIssueAnnotation,
  ColumnIssueSummary,
  IssueHighlightingContext,
  IssueHighlightingPayload,
  IssueSeverity,
  IssueSeverityRollup,
  IssueType,
  SemanticColumnType,
  TypeDetectionResult,
} from './profilingTypes';
import { detectColumnSemanticTypes } from './typeDetectionAndCorrectionService';
import type { DataScopeView, DataWorkspaceDatasetRef } from './types';

export const DEFAULT_MAX_ANNOTATIONS_TOTAL = 500;
export const DEFAULT_MAX_ANNOTATIONS_PER_COLUMN = 100;

const ALL_ISSUE_TYPES: readonly IssueType[] = [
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
];

const SEVERITY_WEIGHT: Record<IssueSeverity, number> = {
  info: 1,
  warning: 2,
  error: 3,
  critical: 4,
};

const DEFAULT_NULL_SET = new Set(DEFAULT_NULL_TOKENS.map((t) => t.toLowerCase()));
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const URL_RE = /^https?:\/\/[^\s/$.?#].[^\s]*$/i;
const PHONE_RE = /^\+?(?:\d[\d\s\-().]{6,}\d)$/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const ZERO_WIDTH_RE = /[\u200B-\u200D\uFEFF]/;
const MOJIBAKE_RE = /(?:Ã[\u0080-\u00BF]|â€™|â€œ|â€\u009D|â€”|\uFFFD)/;

function createEmptyIssueTypeCounts(): Record<IssueType, number> {
  const rec = {} as Record<IssueType, number>;
  for (const t of ALL_ISSUE_TYPES) rec[t] = 0;
  return rec;
}

function createEmptySeverityCounts(): Record<IssueSeverity, number> {
  return { info: 0, warning: 0, error: 0, critical: 0 };
}

function maxSeverity(a: IssueSeverity | null, b: IssueSeverity): IssueSeverity {
  if (!a) return b;
  return SEVERITY_WEIGHT[b] > SEVERITY_WEIGHT[a] ? b : a;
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

function resolveScopedRowsAndHeaders(
  datasetRef: DataWorkspaceDatasetRef,
  scopeView: DataScopeView
): { rows: RawRow[]; headers: string[] } {
  const rawRows = [...(datasetRef.rawRows ?? datasetRef.dataset?.rows ?? [])];
  const rawMap = new Map<number, RawRow>(rawRows.map((r) => [r.sourceRow, r]));

  let rows: RawRow[];
  if (scopeView === 'original_preserved') {
    rows = rawRows;
  } else if (datasetRef.executionResult) {
    rows =
      scopeView === 'current_cleaned'
        ? [...datasetRef.executionResult.cleanedRows]
        : datasetRef.executionResult.quarantinedRecords.map((rec) => {
            const orig = rawMap.get(rec.sourceRow);
            return orig
              ? { sourceRow: orig.sourceRow, values: { ...orig.values } }
              : { sourceRow: rec.sourceRow, values: {} };
          });
  } else if (Array.isArray(datasetRef.processedRows)) {
    rows =
      scopeView === 'current_cleaned'
        ? datasetRef.processedRows
            .filter((p) => p.status !== 'quarantined' && p.status !== 'excluded')
            .map((p) => ({ sourceRow: p.sourceRow, values: { ...p.cleanedValues } }))
        : datasetRef.processedRows
            .filter((p) => p.status === 'quarantined')
            .map((p) => ({ sourceRow: p.sourceRow, values: { ...p.cleanedValues } }));
  } else {
    rows = scopeView === 'quarantined' ? [] : rawRows;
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

function mapExpectedSemanticType(
  col: string,
  datasetRef: DataWorkspaceDatasetRef,
  context: IssueHighlightingContext,
  detectionsMap: ReadonlyMap<string, TypeDetectionResult>
): { expected: SemanticColumnType; required: boolean; isUniqueKey: boolean } {
  const schemaCtxCol = (context.schemaContext ?? datasetRef.schemaContext)?.columns.find(
    (c) => c.column === col
  );
  const schemaRuleCol = datasetRef.schemaRules?.find((c) => c.column === col);
  const det = detectionsMap.get(col);

  let expected: SemanticColumnType = 'string';
  if (schemaCtxCol) {
    switch (schemaCtxCol.dataType) {
      case 'integer':
        expected = 'integer';
        break;
      case 'number':
        expected = 'float';
        break;
      case 'boolean':
        expected = 'boolean';
        break;
      case 'date':
        expected = 'iso_date';
        break;
      case 'email':
        expected = 'email';
        break;
      default:
        expected =
          det && (det.confidence >= 0.6 || det.parseSuccessRatio >= 0.5)
            ? det.detectedType
            : 'string';
    }
  } else if (schemaRuleCol) {
    switch (schemaRuleCol.expectedType) {
      case 'integer':
        expected = 'integer';
        break;
      case 'number':
        expected = 'float';
        break;
      case 'boolean':
        expected = 'boolean';
        break;
      case 'date':
        expected = 'iso_date';
        break;
      case 'email':
        expected = 'email';
        break;
      default:
        expected =
          det && (det.confidence >= 0.6 || det.parseSuccessRatio >= 0.5)
            ? det.detectedType
            : 'string';
    }
  } else if (det && (det.confidence >= 0.55 || det.parseSuccessRatio >= 0.5)) {
    expected = det.detectedType;
  }

  const required = Boolean(
    schemaCtxCol?.nullable === false || schemaRuleCol?.required === true
  );
  const dedupKeyMatched = (context.ruleConfigs ?? datasetRef.ruleConfigs ?? []).some(
    (r) =>
      r.enabled &&
      r.category === 'deduplication' &&
      ((Array.isArray(r.params?.keyFields) && r.params.keyFields.includes(col)) ||
        r.targetFields.includes(col))
  );
  const isUniqueKey = Boolean(
    schemaRuleCol?.unique === true ||
      datasetRef.cleaningRules?.primaryKeyColumn === col ||
      dedupKeyMatched
  );

  return { expected, required, isUniqueKey };
}

/**
 * Deterministic cell-level Issue Highlighting Metadata Engine.
 * Detects missing tokens, empty/whitespace noise, mixed encodings, type mismatches,
 * format mismatches, ambiguous dates, duplicate values/rows, constraint violations,
 * and statistical outliers, masking all observed cell samples through `piiRedactor`.
 */
export async function buildIssueAnnotations(
  datasetRef: DataWorkspaceDatasetRef,
  context: IssueHighlightingContext = {}
): Promise<IssueHighlightingPayload> {
  const timeoutMs = Math.max(0, Math.floor(context.timeoutMs ?? DEFAULT_QUERY_TIMEOUT_MS));
  const deadlineMs = Date.now() + timeoutMs;

  if (
    context.authContext ||
    datasetRef.tenantId ||
    datasetRef.ownerId ||
    (datasetRef.allowedRoles && datasetRef.allowedRoles.length > 0)
  ) {
    await assertDatasetReadAccess(datasetRef, context.authContext, {
      auditLogger: context.auditLogger,
      redactionPolicy: context.redactionPolicy,
      nowIso: context.nowIso,
    });
  }
  enforceTimeout(deadlineMs, context.signal, 'issue highlighting auth');

  const verified = await verifyPreservedReadOnly(datasetRef);
  const checksumSha256 = verified.checksumSha256 || resolveDatasetChecksum(datasetRef);
  const scopeView: DataScopeView = context.scopeView ?? 'current_cleaned';
  const { rows, headers } = resolveScopedRowsAndHeaders(datasetRef, scopeView);

  const nullTokenSet = new Set(DEFAULT_NULL_SET);
  if (context.customNullTokens) {
    for (const t of context.customNullTokens) {
      const low = String(t ?? '').trim().toLowerCase();
      if (low) nullTokenSet.add(low);
    }
  }

  const maxAnnotationsTotal = Math.max(
    1,
    Math.floor(context.maxAnnotationsTotal ?? DEFAULT_MAX_ANNOTATIONS_TOTAL)
  );
  const maxAnnotationsPerColumn = Math.max(
    1,
    Math.floor(context.maxAnnotationsPerColumn ?? DEFAULT_MAX_ANNOTATIONS_PER_COLUMN)
  );

  // Detect semantic types if caller did not supply cached detections
  const detectionsList: readonly TypeDetectionResult[] =
    context.typeDetections ??
    detectColumnSemanticTypes(rows, headers, {
      customNullTokens: context.customNullTokens,
      redactionPolicy: context.redactionPolicy,
    }).map((e) => e.detection);
  const detectionsMap = new Map<string, TypeDetectionResult>(
    detectionsList.map((d) => [d.columnName, d])
  );

  const ruleConfigs: readonly RuleConfig[] =
    context.ruleConfigs ?? datasetRef.ruleConfigs ?? [];
  const enabledConstraintRules = ruleConfigs.filter(
    (r) => r.enabled && r.category === 'constraints'
  );

  // Precompile ReDoS-safe regexes from constraints/schema
  const compiledRegexCache = new Map<string, RegExp | null>();
  const getSafeRegex = (pattern: string): RegExp | null => {
    if (compiledRegexCache.has(pattern)) return compiledRegexCache.get(pattern) ?? null;
    const check = validateSafeRegexPattern(pattern);
    const rx = check.safe && check.regex ? check.regex : null;
    compiledRegexCache.set(pattern, rx);
    return rx;
  };

  // Precompute duplicate row index, duplicate key counts, and numeric outlier fences
  const rowSignatures = new Map<string, number[]>();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const sig = headers
      .map((h) => cleanStructuralText(String(row.values?.[h] ?? '')).toLowerCase())
      .join('\u001F');
    const list = rowSignatures.get(sig) ?? [];
    list.push(row.sourceRow);
    rowSignatures.set(sig, list);
  }

  const colMeta = new Map<
    string,
    {
      expected: SemanticColumnType;
      required: boolean;
      isUniqueKey: boolean;
      valueCounts: Map<string, number[]>;
      outlierLow?: number;
      outlierHigh?: number;
      mean?: number;
      stdDev?: number;
      median?: number;
      mad?: number;
    }
  >();

  for (const col of headers) {
    enforceTimeout(deadlineMs, context.signal, `issue precompute ${col}`);
    const meta = mapExpectedSemanticType(col, datasetRef, context, detectionsMap);
    const valueCounts = new Map<string, number[]>();
    const nums: number[] = [];

    for (const row of rows) {
      const cleaned = cleanStructuralText(String(row.values?.[col] ?? ''));
      const low = cleaned.toLowerCase();
      if (cleaned === '' || nullTokenSet.has(low)) continue;

      if (meta.isUniqueKey) {
        const list = valueCounts.get(low) ?? [];
        list.push(row.sourceRow);
        valueCounts.set(low, list);
      }

      if (
        meta.expected === 'integer' ||
        meta.expected === 'float' ||
        meta.expected === 'currency'
      ) {
        const n = parseLooseNumeric(cleaned);
        if (n !== null) nums.push(n);
      }
    }

    let outlierLow: number | undefined;
    let outlierHigh: number | undefined;
    let mean: number | undefined;
    let stdDev: number | undefined;
    let median: number | undefined;
    let mad: number | undefined;

    if (nums.length >= 4) {
      const sorted = [...nums].sort((a, b) => a - b);
      const q1 = quantileSorted(sorted, 0.25);
      median = quantileSorted(sorted, 0.5);
      const q3 = quantileSorted(sorted, 0.75);
      const iqr = q3 - q1;
      if (iqr > 0) {
        outlierLow = q1 - 1.5 * iqr;
        outlierHigh = q3 + 1.5 * iqr;
      }
      mean = nums.reduce((a, b) => a + b, 0) / nums.length;
      const variance = nums.reduce((a, b) => a + (b - mean!) * (b - mean!), 0) / nums.length;
      stdDev = Math.sqrt(Math.max(0, variance));
      const absDevs = nums.map((v) => Math.abs(v - median!)).sort((a, b) => a - b);
      mad = quantileSorted(absDevs, 0.5);
    }

    colMeta.set(col, {
      ...meta,
      valueCounts,
      outlierLow,
      outlierHigh,
      mean,
      stdDev,
      median,
      mad,
    });
  }

  // Track exact aggregate summaries across ALL detected issues while capping returned array
  const colSummaryMap = new Map<
    string,
    {
      totalIssues: number;
      byIssueType: Record<IssueType, number>;
      bySeverity: Record<IssueSeverity, number>;
      highestSeverity: IssueSeverity | null;
    }
  >();

  for (const col of headers) {
    colSummaryMap.set(col, {
      totalIssues: 0,
      byIssueType: createEmptyIssueTypeCounts(),
      bySeverity: createEmptySeverityCounts(),
      highestSeverity: null,
    });
  }

  const totalBySeverity = createEmptySeverityCounts();
  const totalByIssueType = createEmptyIssueTypeCounts();
  const affectedRows = new Set<number>();
  const returnedAnnotations: CellIssueAnnotation[] = [];
  const perColumnReturnedCount = new Map<string, number>();
  let totalAnnotationsDetected = 0;

  const tracker = createRedactionTracker();
  const maskSample = (raw: string, col: string): string =>
    redactValue(raw, col, context.redactionPolicy, tracker).value;
  const maskMsg = (msg: string): string =>
    redactDiagnosticMessage(msg, context.redactionPolicy, tracker).message;

  const recordAnnotation = (ann: CellIssueAnnotation): void => {
    totalAnnotationsDetected += 1;
    totalBySeverity[ann.severity] += 1;
    totalByIssueType[ann.issueType] += 1;
    affectedRows.add(ann.rowIndex);

    let cs = colSummaryMap.get(ann.columnName);
    if (!cs) {
      cs = {
        totalIssues: 0,
        byIssueType: createEmptyIssueTypeCounts(),
        bySeverity: createEmptySeverityCounts(),
        highestSeverity: null,
      };
      colSummaryMap.set(ann.columnName, cs);
    }
    cs.totalIssues += 1;
    cs.byIssueType[ann.issueType] += 1;
    cs.bySeverity[ann.severity] += 1;
    cs.highestSeverity = maxSeverity(cs.highestSeverity, ann.severity);

    const colRetCount = perColumnReturnedCount.get(ann.columnName) ?? 0;
    if (
      returnedAnnotations.length < maxAnnotationsTotal &&
      colRetCount < maxAnnotationsPerColumn
    ) {
      returnedAnnotations.push(ann);
      perColumnReturnedCount.set(ann.columnName, colRetCount + 1);
    }
  };

  const outlierMethod = context.outlierMethod ?? 'iqr';

  for (let rIdx = 0; rIdx < rows.length; rIdx++) {
    if (rIdx % 250 === 0) enforceTimeout(deadlineMs, context.signal, 'issue row scan');
    const row = rows[rIdx];
    const rowId = `row-${row.sourceRow}`;

    // Exact duplicate row check
    const rowSig = headers
      .map((h) => cleanStructuralText(String(row.values?.[h] ?? '')).toLowerCase())
      .join('\u001F');
    const dupRowList = rowSignatures.get(rowSig) ?? [];
    if (dupRowList.length > 1 && dupRowList[0] !== row.sourceRow) {
      recordAnnotation({
        columnName: '*',
        rowId,
        rowIndex: row.sourceRow,
        issueType: 'duplicate_row',
        severity: 'error',
        code: 'DUPLICATE_EXACT_ROW',
        message: maskMsg(`Row ${row.sourceRow} is an exact duplicate of row ${dupRowList[0]}.`),
        sampleValueMasked: '[DUPLICATE_ROW]',
      });
    }

    for (const col of headers) {
      const meta = colMeta.get(col)!;
      const raw = row.values?.[col] === undefined || row.values?.[col] === null ? '' : String(row.values[col]);
      const sampleMasked = maskSample(raw, col);

      // 1. Mixed encoding / hidden control / zero-width / mojibake checks
      if (CONTROL_CHAR_RE.test(raw) || ZERO_WIDTH_RE.test(raw) || MOJIBAKE_RE.test(raw)) {
        const hasSevere = CONTROL_CHAR_RE.test(raw) || raw.includes('\uFFFD');
        recordAnnotation({
          columnName: col,
          rowId,
          rowIndex: row.sourceRow,
          issueType: 'mixed_encoding',
          severity: hasSevere ? 'critical' : 'error',
          code: 'MIXED_ENCODING_NOISE',
          message: maskMsg(`Cell contains control, zero-width, or corrupted encoding characters in "${col}".`),
          sampleValueMasked: sampleMasked,
        });
      }

      const cleaned = cleanStructuralText(raw);
      const low = cleaned.toLowerCase();

      // 2. Empty/whitespace vs Missing placeholder token
      if (cleaned === '') {
        recordAnnotation({
          columnName: col,
          rowId,
          rowIndex: row.sourceRow,
          issueType: 'empty_or_whitespace',
          severity: meta.required ? 'error' : 'warning',
          code: raw.length > 0 ? 'WHITESPACE_ONLY' : 'EMPTY_VALUE',
          message: maskMsg(
            meta.required
              ? `Required column "${col}" is empty.`
              : `Column "${col}" has an empty or whitespace-only cell.`
          ),
          sampleValueMasked: '',
        });
        continue;
      }

      if (nullTokenSet.has(low)) {
        recordAnnotation({
          columnName: col,
          rowId,
          rowIndex: row.sourceRow,
          issueType: 'missing_token',
          severity: meta.required ? 'error' : 'warning',
          code: 'NULL_PLACEHOLDER_TOKEN',
          message: maskMsg(`Placeholder missing token in "${col}".`),
          sampleValueMasked: sampleMasked,
        });
        continue;
      }

      // 3. Formatting whitespace noise (leading/trailing or internal runs)
      if (raw !== raw.trim() || /\s{2,}/.test(cleaned)) {
        recordAnnotation({
          columnName: col,
          rowId,
          rowIndex: row.sourceRow,
          issueType: 'format_mismatch',
          severity: 'warning',
          code: 'WHITESPACE_NOISE',
          message: maskMsg(`Extra leading, trailing, or repeated internal whitespace in "${col}".`),
          sampleValueMasked: sampleMasked,
        });
      }

      // 4. Duplicate key value
      if (meta.isUniqueKey) {
        const keyRows = meta.valueCounts.get(low) ?? [];
        if (keyRows.length > 1) {
          recordAnnotation({
            columnName: col,
            rowId,
            rowIndex: row.sourceRow,
            issueType: 'duplicate_value',
            severity: 'error',
            code: 'DUPLICATE_KEY_VALUE',
            message: maskMsg(`Duplicate key value in unique column "${col}".`),
            sampleValueMasked: sampleMasked,
          });
        }
      }

      // 5. Semantic type, ambiguous date, format mismatch, and outlier checks
      let parsedNumeric: number | null = null;
      if (meta.expected === 'integer') {
        const n = parseLooseNumeric(cleaned);
        if (n === null || !Number.isInteger(n)) {
          recordAnnotation({
            columnName: col,
            rowId,
            rowIndex: row.sourceRow,
            issueType: 'type_mismatch',
            severity: 'error',
            code: 'EXPECTED_INTEGER',
            message: maskMsg(`Expected integer value in "${col}".`),
            sampleValueMasked: sampleMasked,
          });
        } else {
          parsedNumeric = n;
        }
      } else if (meta.expected === 'float' || meta.expected === 'currency') {
        const n = parseLooseNumeric(cleaned);
        if (n === null) {
          recordAnnotation({
            columnName: col,
            rowId,
            rowIndex: row.sourceRow,
            issueType: 'type_mismatch',
            severity: 'error',
            code: meta.expected === 'currency' ? 'EXPECTED_CURRENCY' : 'EXPECTED_NUMBER',
            message: maskMsg(`Expected ${meta.expected} numeric value in "${col}".`),
            sampleValueMasked: sampleMasked,
          });
        } else {
          parsedNumeric = n;
        }
      } else if (meta.expected === 'boolean') {
        if (!['true', 'false', 'yes', 'no', 'y', 'n', 't', 'f', '1', '0'].includes(low)) {
          recordAnnotation({
            columnName: col,
            rowId,
            rowIndex: row.sourceRow,
            issueType: 'type_mismatch',
            severity: 'error',
            code: 'EXPECTED_BOOLEAN',
            message: maskMsg(`Unrecognized boolean token in "${col}".`),
            sampleValueMasked: sampleMasked,
          });
        }
      } else if (meta.expected === 'email') {
        if (!EMAIL_RE.test(cleaned)) {
          recordAnnotation({
            columnName: col,
            rowId,
            rowIndex: row.sourceRow,
            issueType: 'type_mismatch',
            severity: 'error',
            code: 'INVALID_EMAIL',
            message: maskMsg(`Invalid email address in "${col}".`),
            sampleValueMasked: sampleMasked,
          });
        }
      } else if (meta.expected === 'url') {
        if (!URL_RE.test(cleaned)) {
          recordAnnotation({
            columnName: col,
            rowId,
            rowIndex: row.sourceRow,
            issueType: 'type_mismatch',
            severity: 'error',
            code: 'INVALID_URL',
            message: maskMsg(`Invalid URL in "${col}".`),
            sampleValueMasked: sampleMasked,
          });
        }
      } else if (meta.expected === 'phone') {
        if (!PHONE_RE.test(cleaned)) {
          recordAnnotation({
            columnName: col,
            rowId,
            rowIndex: row.sourceRow,
            issueType: 'type_mismatch',
            severity: 'error',
            code: 'INVALID_PHONE',
            message: maskMsg(`Invalid phone format in "${col}".`),
            sampleValueMasked: sampleMasked,
          });
        }
      } else if (meta.expected === 'iso_date' || meta.expected === 'iso_datetime') {
        const isStrictIso =
          meta.expected === 'iso_datetime'
            ? /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(cleaned)
            : /^\d{4}-\d{2}-\d{2}$/.test(cleaned);

        const parsedStrict = parseStrictCalendarDate(cleaned, {
          ambiguousPolicy: 'strict_reject',
          excelSerialDates: true,
        });

        if (!parsedStrict.ok) {
          if (parsedStrict.code === 'AMBIGUOUS_DATE') {
            recordAnnotation({
              columnName: col,
              rowId,
              rowIndex: row.sourceRow,
              issueType: 'ambiguous_date',
              severity: 'warning',
              code: 'AMBIGUOUS_DATE_FORMAT',
              message: maskMsg(`Ambiguous slash/dash date in "${col}" requires explicit DMY/MDY policy.`),
              sampleValueMasked: sampleMasked,
            });
          } else {
            recordAnnotation({
              columnName: col,
              rowId,
              rowIndex: row.sourceRow,
              issueType: 'type_mismatch',
              severity: 'error',
              code: parsedStrict.code ?? 'INVALID_DATE',
              message: maskMsg(`Invalid calendar date in "${col}".`),
              sampleValueMasked: sampleMasked,
            });
          }
        } else if (!isStrictIso) {
          recordAnnotation({
            columnName: col,
            rowId,
            rowIndex: row.sourceRow,
            issueType: 'format_mismatch',
            severity: 'warning',
            code: 'NON_ISO_DATE_FORMAT',
            message: maskMsg(`Date in "${col}" is parseable but not canonical ISO-8601 format.`),
            sampleValueMasked: sampleMasked,
          });
        }
      }

      // 6. Statistical outliers
      if (parsedNumeric !== null) {
        let isOutlier = false;
        if (
          outlierMethod === 'iqr' &&
          meta.outlierLow !== undefined &&
          meta.outlierHigh !== undefined
        ) {
          isOutlier = parsedNumeric < meta.outlierLow || parsedNumeric > meta.outlierHigh;
        } else if (
          outlierMethod === 'z_score' &&
          meta.mean !== undefined &&
          meta.stdDev !== undefined &&
          meta.stdDev > 0
        ) {
          isOutlier = Math.abs((parsedNumeric - meta.mean) / meta.stdDev) > 3;
        } else if (
          outlierMethod === 'modified_z_score' &&
          meta.median !== undefined &&
          meta.mad !== undefined &&
          meta.mad > 0
        ) {
          isOutlier = (0.6745 * Math.abs(parsedNumeric - meta.median)) / meta.mad > 3.5;
        }
        if (isOutlier) {
          recordAnnotation({
            columnName: col,
            rowId,
            rowIndex: row.sourceRow,
            issueType: 'statistical_outlier',
            severity: 'warning',
            code: 'STATISTICAL_OUTLIER',
            message: maskMsg(`Numeric statistical outlier detected in "${col}".`),
            sampleValueMasked: sampleMasked,
          });
        }
      }

      // 7. SchemaRule & RuleConfig constraint violations
      const schemaRule = datasetRef.schemaRules?.find((s) => s.column === col);
      if (schemaRule) {
        if (schemaRule.allowedValues && schemaRule.allowedValues.length > 0) {
          const allowed = schemaRule.allowedValues.map((v) => v.trim().toLowerCase());
          if (!allowed.includes(low)) {
            recordAnnotation({
              columnName: col,
              rowId,
              rowIndex: row.sourceRow,
              issueType: 'constraint_violation',
              severity: 'error',
              code: 'ENUM_CONSTRAINT_VIOLATION',
              message: maskMsg(`Value is outside allowed enum vocabulary for "${col}".`),
              sampleValueMasked: sampleMasked,
            });
          }
        }
        if (schemaRule.pattern && schemaRule.pattern.trim()) {
          const rx = getSafeRegex(schemaRule.pattern.trim());
          if (rx && !rx.test(cleaned)) {
            recordAnnotation({
              columnName: col,
              rowId,
              rowIndex: row.sourceRow,
              issueType: 'constraint_violation',
              severity: 'error',
              code: 'PATTERN_CONSTRAINT_VIOLATION',
              message: maskMsg(`Value violates pattern constraint on "${col}".`),
              sampleValueMasked: sampleMasked,
            });
          }
        }
        const nVal = parsedNumeric ?? parseLooseNumeric(cleaned);
        if (nVal !== null) {
          if (schemaRule.min !== undefined && nVal < schemaRule.min) {
            recordAnnotation({
              columnName: col,
              rowId,
              rowIndex: row.sourceRow,
              issueType: 'constraint_violation',
              severity: 'error',
              code: 'MIN_VALUE_VIOLATION',
              message: maskMsg(`Value is below schema minimum (${schemaRule.min}) on "${col}".`),
              sampleValueMasked: sampleMasked,
            });
          }
          if (schemaRule.max !== undefined && nVal > schemaRule.max) {
            recordAnnotation({
              columnName: col,
              rowId,
              rowIndex: row.sourceRow,
              issueType: 'constraint_violation',
              severity: 'error',
              code: 'MAX_VALUE_VIOLATION',
              message: maskMsg(`Value exceeds schema maximum (${schemaRule.max}) on "${col}".`),
              sampleValueMasked: sampleMasked,
            });
          }
        }
      }

      for (const rule of enabledConstraintRules) {
        if (!rule.targetFields.includes(col) && !rule.targetFields.includes('*')) continue;
        const p = rule.params ?? {};
        const nVal = parsedNumeric ?? parseLooseNumeric(cleaned);
        if (nVal !== null) {
          if (typeof p.minValue === 'number' && Number.isFinite(p.minValue) && nVal < p.minValue) {
            recordAnnotation({
              columnName: col,
              rowId,
              rowIndex: row.sourceRow,
              issueType: 'constraint_violation',
              severity: 'error',
              code: `RULE_MIN_${rule.ruleId}`,
              message: maskMsg(`Value violates minValue >= ${p.minValue} on "${col}".`),
              sampleValueMasked: sampleMasked,
            });
          }
          if (typeof p.maxValue === 'number' && Number.isFinite(p.maxValue) && nVal > p.maxValue) {
            recordAnnotation({
              columnName: col,
              rowId,
              rowIndex: row.sourceRow,
              issueType: 'constraint_violation',
              severity: 'error',
              code: `RULE_MAX_${rule.ruleId}`,
              message: maskMsg(`Value violates maxValue <= ${p.maxValue} on "${col}".`),
              sampleValueMasked: sampleMasked,
            });
          }
        }
        if (typeof p.minLength === 'number' && cleaned.length < p.minLength) {
          recordAnnotation({
            columnName: col,
            rowId,
            rowIndex: row.sourceRow,
            issueType: 'constraint_violation',
            severity: 'error',
            code: `RULE_MINLEN_${rule.ruleId}`,
            message: maskMsg(`Length is below minLength (${p.minLength}) on "${col}".`),
            sampleValueMasked: sampleMasked,
          });
        }
        if (typeof p.maxLength === 'number' && cleaned.length > p.maxLength) {
          recordAnnotation({
            columnName: col,
            rowId,
            rowIndex: row.sourceRow,
            issueType: 'constraint_violation',
            severity: 'error',
            code: `RULE_MAXLEN_${rule.ruleId}`,
            message: maskMsg(`Length exceeds maxLength (${p.maxLength}) on "${col}".`),
            sampleValueMasked: sampleMasked,
          });
        }
        if (Array.isArray(p.enumAllowlist) && p.enumAllowlist.length > 0) {
          const allowed = p.enumAllowlist.map((v) => String(v ?? '').trim().toLowerCase());
          if (!allowed.includes(low)) {
            recordAnnotation({
              columnName: col,
              rowId,
              rowIndex: row.sourceRow,
              issueType: 'constraint_violation',
              severity: 'error',
              code: `RULE_ENUM_${rule.ruleId}`,
              message: maskMsg(`Value is not in enum allowlist for "${col}".`),
              sampleValueMasked: sampleMasked,
            });
          }
        }
        if (typeof p.regexPattern === 'string' && p.regexPattern.trim()) {
          const rx = getSafeRegex(p.regexPattern.trim());
          if (rx && !rx.test(cleaned)) {
            recordAnnotation({
              columnName: col,
              rowId,
              rowIndex: row.sourceRow,
              issueType: 'constraint_violation',
              severity: 'error',
              code: `RULE_REGEX_${rule.ruleId}`,
              message: maskMsg(`Value violates pattern constraint on "${col}".`),
              sampleValueMasked: sampleMasked,
            });
          }
        }
      }
    }
  }

  const columnSummaries: ColumnIssueSummary[] = Array.from(colSummaryMap.entries()).map(
    ([columnName, info]) => ({
      columnName,
      totalIssues: info.totalIssues,
      byIssueType: info.byIssueType,
      bySeverity: info.bySeverity,
      highestSeverity: info.highestSeverity,
    })
  );

  const topOffendingColumns = columnSummaries
    .filter((c) => c.totalIssues > 0 && c.highestSeverity !== null)
    .sort((a, b) => {
      const wDiff =
        SEVERITY_WEIGHT[b.highestSeverity!] - SEVERITY_WEIGHT[a.highestSeverity!];
      if (wDiff !== 0) return wDiff;
      if (b.totalIssues !== a.totalIssues) return b.totalIssues - a.totalIssues;
      return a.columnName.localeCompare(b.columnName);
    })
    .slice(0, 10)
    .map((c) => ({
      columnName: c.columnName,
      totalIssues: c.totalIssues,
      highestSeverity: c.highestSeverity!,
    }));

  const rollup: IssueSeverityRollup = {
    totalAnnotationsDetected,
    returnedAnnotationsCount: returnedAnnotations.length,
    affectedRowCount: affectedRows.size,
    bySeverity: totalBySeverity,
    byIssueType: totalByIssueType,
    topOffendingColumns,
  };

  const runId =
    datasetRef.executionResult?.runId ?? datasetRef.latestRun?.runId ?? 'no-run';
  const ruleSetVersion =
    datasetRef.ruleSetVersion ??
    datasetRef.executionResult?.ruleSetVersion ??
    datasetRef.cleaningRules?.version ??
    'v1.0.0';
  const snapHash = await computeSha256FromText(
    `${checksumSha256}:${scopeView}:${ruleSetVersion}:${runId}:${rows.length}`
  );

  const omittedCount = Math.max(0, totalAnnotationsDetected - returnedAnnotations.length);

  return {
    scopeView,
    snapshotVersion: `snap-${snapHash.slice(0, 12)}`,
    checksumSha256,
    annotations: returnedAnnotations,
    columnSummaries,
    rollup,
    truncated: omittedCount > 0,
    omittedCount,
  };
}
