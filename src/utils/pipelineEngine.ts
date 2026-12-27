import type {
  AuditEvent,
  CellIssue,
  CleaningRuleConfig,
  ColumnDataType,
  ColumnProfile,
  ColumnSchemaRule,
  ConfirmedWarningRecord,
  DatasetProfile,
  DateDisambiguation,
  HumanActionType,
  IssueCode,
  PipelineRunSummary,
  PreservedDataset,
  ProcessedRow,
  RawRow,
  RuleRecipePreset,
} from '../types/pipeline';
import { computeSha256FromText } from './hash';
import {
  applyApprovedRecommendations,
  buildExecutionPlan,
  createApprovalPlan,
  createRuleHistoryService,
  createRuleTemplateService,
  executeRulesSafely,
  listCategories,
  previewRules,
  recommendRulesForDataset,
  validateRuleSet,
  type ApprovalGateToken,
  type CreateCustomRuleRequest,
  type CustomRuleValidationOutcome,
  type HistoryIntegrityReport,
  type PreviewOptions,
  type PreviewResult,
  type RecommendationBatchApplyResult,
  type RecommendationContext,
  type RecommendationResult,
  type RuleAuditLogger,
  type RuleCategoryDefinition,
  type RuleConfig,
  type RuleConfigService,
  type RuleEngineAuditEvent,
  type RuleEngineAuditFilter,
  type RuleExecutionPlan,
  type RuleHistoryEntry,
  type RuleHistoryService,
  type RuleScope,
  type RuleSetValidationResult,
  type RuleTemplate,
  type RuleTemplateService,
  type RuleToggleRequest,
  type RuleToggleResult,
  type RuleToggleService,
  type SafeExecutionContext,
  type SafeExecutionResult,
  type SchemaValidationContext,
  type TemplateInstantiationRequest,
  type TemplateInstantiationResult,
  type UndoRuleRunRequest,
  type UndoRuleRunResult,
} from './rulesEngine';
import {
  applyApprovedColumnCorrections,
  buildIssueAnnotations,
  computeDatasetStatistics,
  detectAndPlanTypeCorrections,
  executePlannedTypeCorrections,
  getDataDashboardSummary,
  profileDatasetColumns,
  queryDatasetTable,
  recommendColumnCorrections,
  sliceDatasetRows,
  type BoundedSliceOptions,
  type BoundedSliceResult,
  type ColumnCorrectionApprovalRequest,
  type ColumnCorrectionApprovalResult,
  type ColumnCorrectionContext,
  type ColumnCorrectionRecommendation,
  type ColumnProfileOptions,
  type CorrectionRecommendationResult,
  type DashboardReadOptions,
  type DataDashboardResponse,
  type DatasetColumnProfileReport,
  type DatasetStatisticsOptions,
  type DatasetStatisticsReport,
  type DataWorkspaceDatasetRef,
  type IssueHighlightingContext,
  type IssueHighlightingPayload,
  type TableQueryParams,
  type TableQueryResult,
  type TypeCorrectionExecutionOptions,
  type TypeCorrectionPlanItem,
  type TypeCorrectionPlanReport,
  type TypeDetectionOptions,
  analyzeMissingAndDuplicates,
  computeDataQualityScore,
  getQualityScoreHistory,
  recordQualityScoreHistory,
  compareCleanedDataState,
  compareDatasets,
  buildInteractiveChartPayloads,
  generateAiDataInsights,
  generateProfilingReport,
  getProfilingReport,
  listProfilingReports,
  cleanupExpiredProfilingArtifacts,
  type QualityAnalysisOptions,
  type MissingAndDuplicateResponse,
  type DataQualityScoreResponse,
  type CleanedStateComparisonResponse,
  type QualityScoreHistoryEntry,
  type DatasetComparisonOptions,
  type DatasetComparisonResponse,
  type InteractiveChartsOptions,
  type InteractiveChartsResponse,
  type AiDataInsightsOptions,
  type AiDataInsightsResult,
  type ProfilingReportOptions,
  type ProfilingReportEnvelope,
  type ProfilingReportArtifact,
  type ArtifactCleanupResult,
} from './dataWorkspace';

const NULL_TOKENS = new Set(['null', 'n/a', 'na', 'none', 'nil', 'nan', '??', '?', '--', 'missing', 'undefined']);

const MONTH_MAP: Record<string, number> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function isNullToken(raw: string): boolean {
  const trimmed = raw.trim().toLowerCase();
  return NULL_TOKENS.has(trimmed);
}

export function isMissingValue(raw: string): boolean {
  return raw.trim() === '' || isNullToken(raw);
}

function toTitleCase(input: string): string {
  return input
    .toLowerCase()
    .split(/\s+/)
    .map((word) =>
      word
        .split('-')
        .map((part) => (part ? part[0].toUpperCase() + part.slice(1) : ''))
        .join('-')
    )
    .join(' ');
}

function looksLikeOcrNumber(raw: string): { isSuspect: boolean; suggested?: string } {
  const s = raw.trim();
  if (!s) return { isSuspect: false };
  // Must contain at least one digit and one typical OCR letter (O, o, l, I)
  if (!/\d/.test(s) || !/[OolI]/.test(s)) return { isSuspect: false };
  // Only digits, OCR letters, dot, minus
  if (!/^-?[\dOolI.]+$/.test(s)) return { isSuspect: false };
  const candidate = s.replace(/[Oo]/g, '0').replace(/[lI]/g, '1');
  if (/^-?\d+(\.\d+)?$/.test(candidate)) {
    return { isSuspect: true, suggested: candidate };
  }
  return { isSuspect: false };
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day;
}

export interface ParsedDateResult {
  kind: 'iso' | 'parsed' | 'ambiguous' | 'invalid';
  iso?: string;
  note: string;
}

export function parseDateValue(raw: string, disambiguation: DateDisambiguation): ParsedDateResult {
  const s = raw.trim();
  // Already ISO YYYY-MM-DD
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (isoMatch) {
    const y = Number(isoMatch[1]);
    const m = Number(isoMatch[2]);
    const d = Number(isoMatch[3]);
    if (isValidCalendarDate(y, m, d)) {
      return { kind: 'iso', iso: `${y}-${pad2(m)}-${pad2(d)}`, note: 'Standard ISO 8601 format' };
    }
    return { kind: 'invalid', note: `Calendar date ${s} does not exist` };
  }

  // Named month formats: 13-Feb-26, 13 Feb 2026, 13-February-2026
  const dMonY = /^(\d{1,2})[\s\-/]+([A-Za-z]+)[\s\-/,]+(\d{2,4})$/.exec(s);
  if (dMonY) {
    const d = Number(dMonY[1]);
    const m = MONTH_MAP[dMonY[2].toLowerCase()];
    let y = Number(dMonY[3]);
    if (y < 100) y += y >= 70 ? 1900 : 2000;
    if (m && isValidCalendarDate(y, m, d)) {
      return {
        kind: 'parsed',
        iso: `${y}-${pad2(m)}-${pad2(d)}`,
        note: `Unambiguous named-month date normalized to ISO`,
      };
    }
    return { kind: 'invalid', note: `Invalid calendar date "${s}"` };
  }

  // Named month first: Feb 13, 2026
  const monDY = /^([A-Za-z]+)[\s\-/]+(\d{1,2})[\s\-/,]+(\d{2,4})$/.exec(s);
  if (monDY) {
    const m = MONTH_MAP[monDY[1].toLowerCase()];
    const d = Number(monDY[2]);
    let y = Number(monDY[3]);
    if (y < 100) y += y >= 70 ? 1900 : 2000;
    if (m && isValidCalendarDate(y, m, d)) {
      return {
        kind: 'parsed',
        iso: `${y}-${pad2(m)}-${pad2(d)}`,
        note: `Unambiguous named-month date normalized to ISO`,
      };
    }
    return { kind: 'invalid', note: `Invalid calendar date "${s}"` };
  }

  // Numeric slash/dash: AA/BB/YYYY or AA-BB-YYYY
  const slashMatch = /^(\d{1,2})[/\-](\d{1,2})[/\-](\d{2,4})$/.exec(s);
  if (slashMatch) {
    const a = Number(slashMatch[1]);
    const b = Number(slashMatch[2]);
    let y = Number(slashMatch[3]);
    if (y < 100) y += y >= 70 ? 1900 : 2000;

    if (a > 12 && b <= 12) {
      if (isValidCalendarDate(y, b, a)) {
        return { kind: 'parsed', iso: `${y}-${pad2(b)}-${pad2(a)}`, note: 'Unambiguous DD/MM date normalized to ISO' };
      }
      return { kind: 'invalid', note: `Invalid calendar date "${s}"` };
    }
    if (b > 12 && a <= 12) {
      if (isValidCalendarDate(y, a, b)) {
        return { kind: 'parsed', iso: `${y}-${pad2(a)}-${pad2(b)}`, note: 'Unambiguous MM/DD date normalized to ISO' };
      }
      return { kind: 'invalid', note: `Invalid calendar date "${s}"` };
    }
    if (a <= 12 && b <= 12) {
      if (disambiguation === 'strict_quarantine') {
        return {
          kind: 'ambiguous',
          note: `Ambiguous date "${s}" could be DD/MM (${pad2(b)}-${pad2(a)}) or MM/DD (${pad2(a)}-${pad2(b)})`,
        };
      }
      if (disambiguation === 'dmy' && isValidCalendarDate(y, b, a)) {
        return { kind: 'parsed', iso: `${y}-${pad2(b)}-${pad2(a)}`, note: 'Parsed using DD/MM rule policy' };
      }
      if (disambiguation === 'mdy' && isValidCalendarDate(y, a, b)) {
        return { kind: 'parsed', iso: `${y}-${pad2(a)}-${pad2(b)}`, note: 'Parsed using MM/DD rule policy' };
      }
    }
    return { kind: 'invalid', note: `Invalid calendar date "${s}"` };
  }

  return { kind: 'invalid', note: `Unrecognized date format "${s}"` };
}

export function inferColumnType(column: string, rawValues: string[]): ColumnDataType {
  const colLower = column.toLowerCase();
  const nonMissing = rawValues.map((v) => v.trim()).filter((v) => v !== '' && !isNullToken(v));
  if (nonMissing.length === 0) return 'string';

  if (colLower.includes('email') || nonMissing.filter((v) => v.includes('@')).length >= nonMissing.length * 0.5) {
    return 'email';
  }
  if (colLower.includes('date') || colLower.endsWith('_at') || colLower.includes('time')) {
    return 'date';
  }

  const boolHits = nonMissing.filter((v) => ['true', 'false', 'yes', 'no', '0', '1'].includes(v.toLowerCase())).length;
  if (boolHits === nonMissing.length && nonMissing.some((v) => ['true', 'false', 'yes', 'no'].includes(v.toLowerCase()))) {
    return 'boolean';
  }

  const numericOrOcrHits = nonMissing.filter(
    (v) => /^-?\d+(\.\d+)?$/.test(v) || looksLikeOcrNumber(v).isSuspect
  ).length;
  if (numericOrOcrHits >= nonMissing.length * 0.65) {
    const hasDecimal = nonMissing.some((v) => /^-?\d+\.\d+$/.test(v));
    const isMoneyOrRate = /cost|price|amount|rate|salary|weight|score|ratio|pct|percent/.test(colLower);
    return hasDecimal || isMoneyOrRate ? 'number' : 'integer';
  }

  const dateHits = nonMissing.filter((v) => parseDateValue(v, 'dmy').kind !== 'invalid').length;
  if (dateHits >= nonMissing.length * 0.6) return 'date';

  return 'string';
}

export function inferSchemaRules(headers: string[], rows: RawRow[]): ColumnSchemaRule[] {
  return headers.map((column) => {
    const colLower = column.toLowerCase();
    const values = rows.map((r) => r.values[column] ?? '');
    const inferredType = inferColumnType(column, values);
    const isId = colLower === 'id' || colLower === 'record_id' || colLower.endsWith('_id');
    const isNonNegativeMetric =
      (inferredType === 'integer' || inferredType === 'number') &&
      /qty|quantity|count|units|stock|amount|cost|price|age|score|total/.test(colLower);
    const isPlaceOrName =
      inferredType === 'string' && /city|state|country|region|department|dept|name|category|district/.test(colLower);

    return {
      column,
      expectedType: inferredType,
      required: isId || isPlaceOrName || colLower.includes('date') || /qty|quantity/.test(colLower),
      unique: isId,
      min: isNonNegativeMetric ? 0 : undefined,
      allowNegative: !isNonNegativeMetric,
      casingMode: isPlaceOrName ? 'title_case' : inferredType === 'email' ? 'lower_case' : 'none',
      trimWhitespace: true,
    };
  });
}

export function buildDefaultRuleConfig(schema: ColumnSchemaRule[]): CleaningRuleConfig {
  const pk = schema.find((s) => s.unique)?.column || '';
  return {
    version: 'v1.0.0',
    label: 'Safe Default Policy',
    trimWhitespace: true,
    normalizeNullTokens: true,
    normalizeTextCasing: true,
    parseUnambiguousDates: true,
    dateDisambiguation: 'strict_quarantine',
    deduplicateExactRows: true,
    quarantineDuplicateKeys: Boolean(pk),
    primaryKeyColumn: pk,
    autoFixOcrDigits: false,
    quarantineOutOfRange: true,
    quarantineMissingRequired: true,
    quarantineMissingOptional: false,
    detectOutliersIqr: false,
  };
}

export function profileDataset(
  headers: string[],
  rowValuesList: Array<Record<string, string>>,
  schema: ColumnSchemaRule[],
  rules: CleaningRuleConfig
): DatasetProfile {
  const rowCount = rowValuesList.length;
  const columnCount = headers.length;
  const totalCells = rowCount * columnCount;
  let missingCells = 0;
  let invalidIssueCount = 0;
  let warningIssueCount = 0;
  const issueCountsByCode: Record<string, number> = {};

  const recordIssue = (code: IssueCode, severity: 'invalid' | 'warning') => {
    issueCountsByCode[code] = (issueCountsByCode[code] ?? 0) + 1;
    if (severity === 'invalid') invalidIssueCount++;
    else warningIssueCount++;
  };

  // Duplicate checks
  const seenSignatures = new Set<string>();
  let exactDuplicateRows = 0;
  const keyFirstMap = new Map<string, string>();
  let duplicateKeyRows = 0;

  rowValuesList.forEach((vals) => {
    const sig = headers.map((h) => (vals[h] ?? '').trim().toLowerCase()).join('\u001F');
    if (seenSignatures.has(sig)) {
      exactDuplicateRows++;
      recordIssue('DUPLICATE_EXACT', 'invalid');
    } else {
      seenSignatures.add(sig);
      if (rules.primaryKeyColumn && headers.includes(rules.primaryKeyColumn)) {
        const keyVal = (vals[rules.primaryKeyColumn] ?? '').trim();
        if (keyVal && !isNullToken(keyVal)) {
          if (keyFirstMap.has(keyVal)) {
            duplicateKeyRows++;
            recordIssue('DUPLICATE_KEY', 'invalid');
          } else {
            keyFirstMap.set(keyVal, sig);
          }
        }
      }
    }
  });

  const columns: ColumnProfile[] = headers.map((column) => {
    const colRule = schema.find((s) => s.column === column);
    const rawVals = rowValuesList.map((r) => r[column] ?? '');
    let missingCount = 0;
    let nullTokenCount = 0;
    let invalidTypeCount = 0;
    const freq = new Map<string, number>();
    const nums: number[] = [];

    rawVals.forEach((raw) => {
      const trimmed = raw.trim();
      if (trimmed !== raw) {
        recordIssue('LEADING_TRAILING_SPACE', 'warning');
      }
      if (isNullToken(raw)) {
        nullTokenCount++;
        missingCount++;
        missingCells++;
        recordIssue('NULL_TOKEN', 'warning');
        recordIssue(colRule?.required ? 'MISSING_REQUIRED' : 'MISSING_OPTIONAL', colRule?.required ? 'warning' : 'warning');
        return;
      }
      if (trimmed === '') {
        missingCount++;
        missingCells++;
        recordIssue(colRule?.required ? 'MISSING_REQUIRED' : 'MISSING_OPTIONAL', 'warning');
        return;
      }

      const normFreqKey = trimmed;
      freq.set(normFreqKey, (freq.get(normFreqKey) ?? 0) + 1);

      if (colRule) {
        if (colRule.expectedType === 'integer' || colRule.expectedType === 'number') {
          const ocr = looksLikeOcrNumber(trimmed);
          if (ocr.isSuspect) {
            invalidTypeCount++;
            recordIssue('OCR_TYPO_SUSPECT', 'invalid');
            return;
          }
          const num = Number(trimmed);
          const isValidNum =
            Number.isFinite(num) && (colRule.expectedType === 'number' || Number.isInteger(num));
          if (!isValidNum) {
            invalidTypeCount++;
            recordIssue('INVALID_TYPE', 'invalid');
            return;
          }
          nums.push(num);
          if (colRule.min !== undefined && num < colRule.min) {
            recordIssue('OUT_OF_RANGE', 'invalid');
          } else if (colRule.max !== undefined && num > colRule.max) {
            recordIssue('OUT_OF_RANGE', 'invalid');
          }
        } else if (colRule.expectedType === 'date') {
          const d = parseDateValue(trimmed, rules.dateDisambiguation);
          if (d.kind === 'parsed') recordIssue('NON_ISO_DATE', 'warning');
          else if (d.kind === 'ambiguous') {
            invalidTypeCount++;
            recordIssue('AMBIGUOUS_DATE', 'warning');
          } else if (d.kind === 'invalid') {
            invalidTypeCount++;
            recordIssue('INVALID_DATE', 'invalid');
          }
        } else if (colRule.expectedType === 'email') {
          if (!EMAIL_RE.test(trimmed)) {
            invalidTypeCount++;
            recordIssue('INVALID_EMAIL', 'invalid');
          }
        } else if (colRule.expectedType === 'string' && colRule.casingMode === 'title_case') {
          const expectedCased = toTitleCase(trimmed);
          if (expectedCased !== trimmed) {
            recordIssue('INCONSISTENT_CASE', 'warning');
          }
        }
      }
    });

    let numericStats: ColumnProfile['numericStats'];
    if (nums.length > 0) {
      const sorted = [...nums].sort((a, b) => a - b);
      const min = sorted[0];
      const max = sorted[sorted.length - 1];
      const mean = nums.reduce((acc, n) => acc + n, 0) / nums.length;
      const mid = Math.floor(sorted.length / 2);
      const median = sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
      numericStats = { min, max, mean, median };
    }

    const topValues = Array.from(freq.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([value, count]) => ({ value, count }));

    return {
      column,
      inferredType: colRule?.expectedType ?? inferColumnType(column, rawVals),
      totalCount: rowCount,
      nonNullCount: rowCount - missingCount,
      missingCount,
      missingPct: rowCount > 0 ? (missingCount / rowCount) * 100 : 0,
      uniqueCount: freq.size,
      nullTokenCount,
      invalidTypeCount,
      numericStats,
      sampleValues: Array.from(freq.keys()).slice(0, 4),
      topValues,
    };
  });

  return {
    rowCount,
    columnCount,
    totalCells,
    missingCells,
    completenessPct: totalCells > 0 ? ((totalCells - missingCells) / totalCells) * 100 : 100,
    exactDuplicateRows,
    duplicateKeyRows,
    issueCountsByCode,
    invalidIssueCount,
    warningIssueCount,
    columns,
  };
}

export interface PipelineExecutionOutput {
  beforeProfile: DatasetProfile;
  afterProfile: DatasetProfile;
  processedRows: ProcessedRow[];
  auditEvents: AuditEvent[];
  summary: PipelineRunSummary;
}

export async function runCleaningPipeline(
  dataset: PreservedDataset,
  schema: ColumnSchemaRule[],
  rules: CleaningRuleConfig
): Promise<PipelineExecutionOutput> {
  const now = new Date().toISOString();
  const auditEvents: AuditEvent[] = [];
  let evCounter = 1;
  const pushAudit = (
    event: Omit<AuditEvent, 'id' | 'timestamp' | 'ruleVersion'>
  ) => {
    auditEvents.push({
      ...event,
      id: `EV-${String(evCounter++).padStart(4, '0')}`,
      timestamp: now,
      ruleVersion: rules.version,
    });
  };

  // Stage 3 provenance anchor event
  pushAudit({
    sourceRow: 0,
    column: '*',
    ruleId: 'PRESERVE_SHA256',
    actor: 'system',
    action: 'PRESERVE_ORIGINAL',
    beforeValue: dataset.fileName,
    afterValue: `sha256:${dataset.sha256.slice(0, 16)}…`,
    reason: `Original uploaded file preserved unaltered with SHA-256 verification (${dataset.rows.length} rows).`,
    statusAfter: 'preserved',
  });

  // Stage 4: Profile BEFORE any changes
  const beforeProfile = profileDataset(
    dataset.headers,
    dataset.rows.map((r) => r.values),
    schema,
    rules
  );

  // Stage 5-8: Apply explicit safe rules row by row, split Cleaned vs Quarantine
  const processedRows: ProcessedRow[] = [];
  const seenExactSig = new Map<string, number>(); // signature -> first sourceRow
  const keyOccurrences = new Map<string, number[]>(); // pk -> sourceRows[]

  // First pass: calculate cleaned values + cell-level issues (and exact duplicate tracking)
  const draftRows: Array<{
    row: RawRow;
    cleaned: Record<string, string>;
    issues: CellIssue[];
    isExactDup: boolean;
    dupOfRow?: number;
  }> = [];

  // Precompute IQR outlier bounds for numeric columns when enabled
  const iqrBounds = new Map<string, { lower: number; upper: number; q1: number; q3: number }>();
  if (rules.detectOutliersIqr) {
    for (const colRule of schema) {
      if (colRule.expectedType !== 'integer' && colRule.expectedType !== 'number') continue;
      const vals = dataset.rows
        .map((r) => Number((r.values[colRule.column] ?? '').trim()))
        .filter((n) => Number.isFinite(n) && (colRule.min === undefined || n >= colRule.min));
      if (vals.length >= 6) {
        vals.sort((a, b) => a - b);
        const q1 = vals[Math.floor((vals.length - 1) * 0.25)];
        const q3 = vals[Math.floor((vals.length - 1) * 0.75)];
        const iqr = q3 - q1;
        if (iqr > 0) {
          iqrBounds.set(colRule.column, {
            lower: q1 - 1.5 * iqr,
            upper: q3 + 1.5 * iqr,
            q1,
            q3,
          });
        }
      }
    }
  }

  for (const row of dataset.rows) {
    const cleaned: Record<string, string> = { ...row.values };
    const issues: CellIssue[] = [];

    for (const column of dataset.headers) {
      const colRule = schema.find((s) => s.column === column);
      const rawVal = row.values[column] ?? '';
      let current = rawVal;

      // Rule: Trim whitespace
      if (rules.trimWhitespace && (colRule?.trimWhitespace ?? true) && current !== current.trim()) {
        const trimmed = current.trim();
        pushAudit({
          sourceRow: row.sourceRow,
          column,
          ruleId: 'RULE_TRIM',
          actor: 'auto-rule',
          action: 'TRIM',
          beforeValue: current,
          afterValue: trimmed,
          reason: 'Removed leading/trailing whitespace safely.',
          statusAfter: 'normalized',
        });
        current = trimmed;
      }

      // Rule: Normalize NULL / N/A / ?? tokens
      if (rules.normalizeNullTokens && isNullToken(current)) {
        pushAudit({
          sourceRow: row.sourceRow,
          column,
          ruleId: 'RULE_NULL_STD',
          actor: 'auto-rule',
          action: 'NORMALIZE_NULL',
          beforeValue: current,
          afterValue: '',
          reason: `Standardized placeholder token "${current}" to canonical empty value.`,
          statusAfter: 'normalized',
        });
        current = '';
      }

      // Missing check
      if (current.trim() === '') {
        const isReq = Boolean(colRule?.required);
        if (isReq || rules.quarantineMissingOptional) {
          issues.push({
            column,
            code: isReq ? 'MISSING_REQUIRED' : 'MISSING_OPTIONAL',
            severity: isReq ? 'warning' : 'warning',
            rawValue: rawVal,
            message: isReq
              ? `Required field "${column}" is missing.`
              : `Optional field "${column}" is empty.`,
            autoFixable: false,
          });
        }
        cleaned[column] = '';
        continue;
      }

      if (colRule) {
        // String casing normalization
        if (colRule.expectedType === 'string' && rules.normalizeTextCasing && colRule.casingMode !== 'none') {
          let cased = current;
          if (colRule.casingMode === 'title_case') cased = toTitleCase(current);
          else if (colRule.casingMode === 'upper_case') cased = current.toUpperCase();
          else if (colRule.casingMode === 'lower_case') cased = current.toLowerCase();
          if (cased !== current) {
            pushAudit({
              sourceRow: row.sourceRow,
              column,
              ruleId: 'RULE_CASE_NORM',
              actor: 'auto-rule',
              action: 'NORMALIZE_CASE',
              beforeValue: current,
              afterValue: cased,
              reason: `Normalized text casing (${colRule.casingMode.replace('_', ' ')}).`,
              statusAfter: 'normalized',
            });
            current = cased;
          }
        }

        // Email check
        if (colRule.expectedType === 'email') {
          if (rules.normalizeTextCasing && current !== current.toLowerCase()) {
            const lower = current.toLowerCase();
            pushAudit({
              sourceRow: row.sourceRow,
              column,
              ruleId: 'RULE_EMAIL_LOWER',
              actor: 'auto-rule',
              action: 'NORMALIZE_CASE',
              beforeValue: current,
              afterValue: lower,
              reason: 'Lowercased email address.',
              statusAfter: 'normalized',
            });
            current = lower;
          }
          if (!EMAIL_RE.test(current)) {
            issues.push({
              column,
              code: 'INVALID_EMAIL',
              severity: 'invalid',
              rawValue: rawVal,
              message: `"${current}" is not a valid email address.`,
              autoFixable: false,
            });
          }
        }

        // Numeric / Integer validation & optional OCR fix
        if (colRule.expectedType === 'integer' || colRule.expectedType === 'number') {
          const ocr = looksLikeOcrNumber(current);
          if (ocr.isSuspect && ocr.suggested) {
            if (rules.autoFixOcrDigits) {
              pushAudit({
                sourceRow: row.sourceRow,
                column,
                ruleId: 'RULE_OCR_FIX',
                actor: 'auto-rule',
                action: 'OCR_FIX',
                beforeValue: current,
                afterValue: ocr.suggested,
                reason: `Replaced look-alike OCR character(s) with digits per enabled rule.`,
                statusAfter: 'normalized',
              });
              current = ocr.suggested;
            } else {
              issues.push({
                column,
                code: 'OCR_TYPO_SUSPECT',
                severity: 'invalid',
                rawValue: rawVal,
                message: `Likely OCR typo "${current}" (did you mean ${ocr.suggested}?). Quarantined for human confirmation.`,
                autoFixable: true,
                suggestedValue: ocr.suggested,
              });
            }
          }

          if (!ocr.isSuspect || rules.autoFixOcrDigits) {
            const num = Number(current);
            const validNum =
              Number.isFinite(num) && (colRule.expectedType === 'number' || Number.isInteger(num));
            if (!validNum) {
              issues.push({
                column,
                code: 'INVALID_TYPE',
                severity: 'invalid',
                rawValue: rawVal,
                message: `Expected ${colRule.expectedType} in "${column}", received "${current}".`,
                autoFixable: false,
              });
            } else if (rules.quarantineOutOfRange) {
              if (colRule.min !== undefined && num < colRule.min) {
                issues.push({
                  column,
                  code: 'OUT_OF_RANGE',
                  severity: 'invalid',
                  rawValue: rawVal,
                  message: `Value ${num} is below allowed minimum (${colRule.min}).`,
                  autoFixable: false,
                });
              } else if (colRule.max !== undefined && num > colRule.max) {
                issues.push({
                  column,
                  code: 'OUT_OF_RANGE',
                  severity: 'invalid',
                  rawValue: rawVal,
                  message: `Value ${num} exceeds allowed maximum (${colRule.max}).`,
                  autoFixable: false,
                });
              }
            }
            const bounds = iqrBounds.get(column);
            if (bounds && (num < bounds.lower || num > bounds.upper) && (colRule.min === undefined || num >= colRule.min)) {
              issues.push({
                column,
                code: 'OUTLIER_IQR',
                severity: 'warning',
                rawValue: rawVal,
                message: `Statistical outlier ${num} outside IQR fence [${bounds.lower.toFixed(1)}, ${bounds.upper.toFixed(1)}].`,
                autoFixable: false,
              });
            }
          }
        }

        // Optional Enum (allowedValues) & Regex Pattern validation
        if (colRule.allowedValues && colRule.allowedValues.length > 0) {
          const allowedLower = colRule.allowedValues.map((v) => v.trim().toLowerCase()).filter(Boolean);
          if (allowedLower.length > 0 && !allowedLower.includes(current.trim().toLowerCase())) {
            issues.push({
              column,
              code: 'SCHEMA_MISMATCH',
              severity: 'invalid',
              rawValue: rawVal,
              message: `"${current}" is not in allowed list (${colRule.allowedValues.join(', ')}).`,
              autoFixable: false,
            });
          }
        }
        if (colRule.pattern && colRule.pattern.trim() !== '') {
          try {
            const re = new RegExp(colRule.pattern.trim());
            if (!re.test(current)) {
              issues.push({
                column,
                code: 'SCHEMA_MISMATCH',
                severity: 'invalid',
                rawValue: rawVal,
                message: `"${current}" does not match pattern /${colRule.pattern.trim()}/.`,
                autoFixable: false,
              });
            }
          } catch {
            // ignore invalid user regex gracefully
          }
        }

        // Date parsing & ambiguity quarantine
        if (colRule.expectedType === 'date') {
          const parsed = parseDateValue(current, rules.dateDisambiguation);
          if (parsed.kind === 'parsed' && parsed.iso) {
            if (rules.parseUnambiguousDates) {
              pushAudit({
                sourceRow: row.sourceRow,
                column,
                ruleId: 'RULE_DATE_ISO',
                actor: 'auto-rule',
                action: 'FORMAT_DATE',
                beforeValue: current,
                afterValue: parsed.iso,
                reason: parsed.note,
                statusAfter: 'normalized',
              });
              current = parsed.iso;
            } else {
              issues.push({
                column,
                code: 'NON_ISO_DATE',
                severity: 'warning',
                rawValue: rawVal,
                message: `Date "${current}" is not in ISO YYYY-MM-DD format.`,
                autoFixable: true,
                suggestedValue: parsed.iso,
              });
            }
          } else if (parsed.kind === 'ambiguous') {
            issues.push({
              column,
              code: 'AMBIGUOUS_DATE',
              severity: 'warning',
              rawValue: rawVal,
              message: parsed.note,
              autoFixable: false,
            });
          } else if (parsed.kind === 'invalid') {
            issues.push({
              column,
              code: 'INVALID_DATE',
              severity: 'invalid',
              rawValue: rawVal,
              message: parsed.note,
              autoFixable: false,
            });
          }
        }
      }

      cleaned[column] = current;
    }

    // Check exact row signature on original values (trimmed case-insensitive)
    const sig = dataset.headers.map((h) => (row.values[h] ?? '').trim().toLowerCase()).join('\u001F');
    let isExactDup = false;
    let dupOfRow: number | undefined;
    if (seenExactSig.has(sig)) {
      isExactDup = true;
      dupOfRow = seenExactSig.get(sig);
    } else {
      seenExactSig.set(sig, row.sourceRow);
    }

    draftRows.push({ row, cleaned, issues, isExactDup, dupOfRow });
  }

  // Track primary key occurrences among non-exact-duplicate rows
  const pkCol = rules.primaryKeyColumn;
  if (pkCol && dataset.headers.includes(pkCol)) {
    for (const d of draftRows) {
      if (d.isExactDup && rules.deduplicateExactRows) continue;
      const keyVal = (d.cleaned[pkCol] ?? '').trim();
      if (!keyVal) continue;
      const list = keyOccurrences.get(keyVal) ?? [];
      list.push(d.row.sourceRow);
      keyOccurrences.set(keyVal, list);
    }
  }

  let deduplicatedCount = 0;

  for (const d of draftRows) {
    if (d.isExactDup) {
      if (rules.deduplicateExactRows) {
        deduplicatedCount++;
        pushAudit({
          sourceRow: d.row.sourceRow,
          column: '*',
          ruleId: 'RULE_DEDUPE_EXACT',
          actor: 'auto-rule',
          action: 'DEDUPLICATE',
          beforeValue: `Row ${d.row.sourceRow}`,
          afterValue: `Removed (matches Row ${d.dupOfRow})`,
          reason: `Exact duplicate of earlier source row ${d.dupOfRow}. Original file remains preserved.`,
          statusAfter: 'excluded',
        });
        processedRows.push({
          sourceRow: d.row.sourceRow,
          status: 'excluded',
          originalValues: { ...d.row.values },
          cleanedValues: { ...d.cleaned },
          issues: [
            {
              column: '*',
              code: 'DUPLICATE_EXACT',
              severity: 'invalid',
              rawValue: `Matches Row ${d.dupOfRow}`,
              message: `Exact duplicate of Row ${d.dupOfRow} (safely deduplicated).`,
              autoFixable: true,
            },
          ],
          reasonCodes: ['DUPLICATE_EXACT'],
          humanDecision: {
            action: 'exclude',
            note: `Auto-deduplicated exact match of Row ${d.dupOfRow}`,
            timestamp: now,
          },
        });
        continue;
      } else {
        d.issues.push({
          column: '*',
          code: 'DUPLICATE_EXACT',
          severity: 'invalid',
          rawValue: `Matches Row ${d.dupOfRow}`,
          message: `Exact duplicate of Row ${d.dupOfRow}.`,
          autoFixable: true,
        });
      }
    }

    // Duplicate key check (conflicting non-identical rows sharing same ID)
    if (pkCol && rules.quarantineDuplicateKeys && dataset.headers.includes(pkCol)) {
      const keyVal = (d.cleaned[pkCol] ?? '').trim();
      const rowsWithKey = keyOccurrences.get(keyVal) ?? [];
      if (keyVal && rowsWithKey.length > 1) {
        const others = rowsWithKey.filter((rn) => rn !== d.row.sourceRow);
        d.issues.push({
          column: pkCol,
          code: 'DUPLICATE_KEY',
          severity: 'invalid',
          rawValue: keyVal,
          message: `Conflicting duplicate key "${keyVal}" also seen in row(s) ${others.join(', ')}.`,
          autoFixable: false,
        });
      }
    }

    const shouldQuarantine = d.issues.some((issue) => {
      if (issue.code === 'MISSING_REQUIRED') return rules.quarantineMissingRequired;
      if (issue.code === 'MISSING_OPTIONAL') return rules.quarantineMissingOptional;
      return true;
    });

    const reasonCodes = Array.from(new Set(d.issues.map((i) => i.code)));
    if (shouldQuarantine) {
      pushAudit({
        sourceRow: d.row.sourceRow,
        column: d.issues.map((i) => i.column).join(', '),
        ruleId: 'RULE_QUARANTINE_GATE',
        actor: 'auto-rule',
        action: 'QUARANTINE',
        beforeValue: `Row ${d.row.sourceRow}`,
        afterValue: reasonCodes.join(', '),
        reason: d.issues.map((i) => i.message).join(' | '),
        statusAfter: 'quarantined',
      });
    }

    processedRows.push({
      sourceRow: d.row.sourceRow,
      status: shouldQuarantine ? 'quarantined' : 'cleaned',
      originalValues: { ...d.row.values },
      cleanedValues: { ...d.cleaned },
      issues: d.issues,
      reasonCodes,
    });
  }

  const cleanedActive = processedRows.filter((r) => r.status === 'cleaned' || r.status === 'approved_override');
  const afterProfile = profileDataset(
    dataset.headers,
    cleanedActive.map((r) => r.cleanedValues),
    schema,
    rules
  );

  // Compute deterministic repeatability fingerprint over outputs + rule version
  const fingerprintPayload = JSON.stringify({
    datasetSha256: dataset.sha256,
    ruleVersion: rules.version,
    rules,
    schema,
    rows: processedRows.map((r) => ({
      s: r.sourceRow,
      st: r.status,
      cv: r.cleanedValues,
      rc: r.reasonCodes,
    })),
  });
  const outputFingerprint = await computeSha256FromText(fingerprintPayload);

  const summary: PipelineRunSummary = {
    runId: `RUN-${Date.now().toString(36).toUpperCase()}`,
    timestamp: now,
    datasetName: dataset.fileName,
    datasetSha256: dataset.sha256,
    outputFingerprint,
    ruleVersion: rules.version,
    ruleConfig: { ...rules },
    schemaSnapshot: schema.map((s) => ({ ...s })),
    totalRows: dataset.rows.length,
    cleanedCount: processedRows.filter((r) => r.status === 'cleaned').length,
    quarantinedCount: processedRows.filter((r) => r.status === 'quarantined').length,
    excludedCount: processedRows.filter((r) => r.status === 'excluded').length,
    overrideCount: processedRows.filter((r) => r.status === 'approved_override').length,
    deduplicatedCount,
    auditEventCount: auditEvents.length,
    beforeCompletenessPct: beforeProfile.completenessPct,
    afterCompletenessPct: afterProfile.completenessPct,
    issueCountsBefore: beforeProfile.issueCountsByCode,
  };

  return {
    beforeProfile,
    afterProfile,
    processedRows,
    auditEvents,
    summary,
  };
}

export const KEEP_BLOCKING_CODES: ReadonlySet<IssueCode> = new Set<IssueCode>([
  'MISSING_REQUIRED',
  'OUT_OF_RANGE',
  'DUPLICATE_KEY',
  'DUPLICATE_EXACT',
  'INVALID_TYPE',
  'INVALID_DATE',
  'INVALID_EMAIL',
  'SCHEMA_MISMATCH',
]);

export const KEEP_CONFIRMABLE_CODES: ReadonlySet<IssueCode> = new Set<IssueCode>([
  'OCR_TYPO_SUSPECT',
  'OUTLIER_IQR',
  'NON_ISO_DATE',
  'MISSING_OPTIONAL',
]);

export interface AmbiguousDateChoices {
  raw: string;
  dmyIso: string;
  mdyIso: string;
}

/**
 * Returns explicit DD/MM/YYYY and MM/DD/YYYY ISO conversions for an ambiguous
 * numeric date without guessing which one is right.
 */
export function getAmbiguousDateOptions(raw: string): AmbiguousDateChoices | null {
  const s = raw.trim();
  const match = /^(\d{1,2})[/\-](\d{1,2})[/\-](\d{2,4})$/.exec(s);
  if (!match) return null;
  const a = Number(match[1]);
  const b = Number(match[2]);
  let y = Number(match[3]);
  if (y < 100) y += y >= 70 ? 1900 : 2000;
  if (a > 12 || b > 12) return null;
  if (!isValidCalendarDate(y, b, a) || !isValidCalendarDate(y, a, b)) return null;
  return {
    raw: s,
    dmyIso: `${y}-${pad2(b)}-${pad2(a)}`,
    mdyIso: `${y}-${pad2(a)}-${pad2(b)}`,
  };
}

export interface KeepEligibility {
  canKeep: boolean;
  blockingIssues: CellIssue[];
  ambiguousDateIssues: CellIssue[];
  confirmableIssues: CellIssue[];
  summaryReason: string;
}

/**
 * Evaluates whether a quarantined row may be confirmed with "Keep":
 * - Hard-blocked: missing required, out-of-range, duplicate IDs/exact dups, invalid type/date/email, schema mismatch
 * - Ambiguous dates: require an explicit DD/MM or MM/DD choice (never blank Keep)
 * - Allowed: confirmable warnings (e.g., suspected OCR typo that is truly right, IQR outlier, non-ISO date, missing optional)
 */
export function evaluateKeepEligibility(row: ProcessedRow): KeepEligibility {
  const blockingIssues = row.issues.filter((i) => KEEP_BLOCKING_CODES.has(i.code));
  const ambiguousDateIssues = row.issues.filter((i) => i.code === 'AMBIGUOUS_DATE');
  const confirmableIssues = row.issues.filter((i) => KEEP_CONFIRMABLE_CODES.has(i.code));

  if (blockingIssues.length > 0 || ambiguousDateIssues.length > 0) {
    const parts: string[] = [];
    if (blockingIssues.length > 0) {
      const labels = Array.from(new Set(blockingIssues.map((i) => ISSUE_CODE_LABEL[i.code] || i.code)));
      parts.push(`Fix or exclude: ${labels.join(', ')}`);
    }
    if (ambiguousDateIssues.length > 0) {
      parts.push('Choose DD/MM/YYYY or MM/DD/YYYY for ambiguous date');
    }
    return {
      canKeep: false,
      blockingIssues,
      ambiguousDateIssues,
      confirmableIssues,
      summaryReason: parts.join(' · '),
    };
  }

  if (confirmableIssues.length === 0) {
    return {
      canKeep: false,
      blockingIssues: [],
      ambiguousDateIssues: [],
      confirmableIssues: [],
      summaryReason: 'No confirmable warning on this row.',
    };
  }

  const labels = Array.from(new Set(confirmableIssues.map((i) => ISSUE_CODE_LABEL[i.code] || i.code)));
  return {
    canKeep: true,
    blockingIssues: [],
    ambiguousDateIssues: [],
    confirmableIssues,
    summaryReason: `Can confirm warning: ${labels.join(', ')}`,
  };
}

function computeIqrBounds(
  rowsValues: Array<Record<string, string>>,
  schema: ColumnSchemaRule[],
  rules: CleaningRuleConfig
): Map<string, { lower: number; upper: number; q1: number; q3: number }> {
  const iqrBounds = new Map<string, { lower: number; upper: number; q1: number; q3: number }>();
  if (!rules.detectOutliersIqr) return iqrBounds;
  for (const colRule of schema) {
    if (colRule.expectedType !== 'integer' && colRule.expectedType !== 'number') continue;
    const vals = rowsValues
      .map((r) => Number((r[colRule.column] ?? '').trim()))
      .filter((n) => Number.isFinite(n) && (colRule.min === undefined || n >= colRule.min));
    if (vals.length >= 6) {
      vals.sort((a, b) => a - b);
      const q1 = vals[Math.floor((vals.length - 1) * 0.25)];
      const q3 = vals[Math.floor((vals.length - 1) * 0.75)];
      const iqr = q3 - q1;
      if (iqr > 0) {
        iqrBounds.set(colRule.column, {
          lower: q1 - 1.5 * iqr,
          upper: q3 + 1.5 * iqr,
          q1,
          q3,
        });
      }
    }
  }
  return iqrBounds;
}

/**
 * Human-in-the-loop review validation for a single row's cell values.
 * Note: Cross-row duplicate ID checks are performed by reconcileAllRows().
 */
export function validateSingleRowValues(
  headers: string[],
  values: Record<string, string>,
  schema: ColumnSchemaRule[],
  rules: CleaningRuleConfig,
  iqrBounds?: Map<string, { lower: number; upper: number; q1: number; q3: number }>
): CellIssue[] {
  const issues: CellIssue[] = [];
  for (const column of headers) {
    const colRule = schema.find((s) => s.column === column);
    const val = (values[column] ?? '').trim();
    if (!val || isNullToken(val)) {
      if (colRule?.required) {
        if (rules.quarantineMissingRequired) {
          issues.push({
            column,
            code: 'MISSING_REQUIRED',
            severity: 'warning',
            rawValue: val,
            message: `Required field "${column}" is missing.`,
            autoFixable: false,
          });
        }
      } else if (rules.quarantineMissingOptional) {
        issues.push({
          column,
          code: 'MISSING_OPTIONAL',
          severity: 'warning',
          rawValue: val,
          message: `Optional field "${column}" is empty.`,
          autoFixable: false,
        });
      }
      continue;
    }
    if (!colRule) continue;

    if (colRule.expectedType === 'integer' || colRule.expectedType === 'number') {
      const ocr = looksLikeOcrNumber(val);
      if (ocr.isSuspect && ocr.suggested) {
        issues.push({
          column,
          code: 'OCR_TYPO_SUSPECT',
          severity: 'warning',
          rawValue: val,
          message: `Likely OCR typo "${val}" (did you mean ${ocr.suggested}?). Correct to ${ocr.suggested} or confirm if truly right.`,
          autoFixable: true,
          suggestedValue: ocr.suggested,
        });
      } else {
        const num = Number(val);
        if (!Number.isFinite(num) || (colRule.expectedType === 'integer' && !Number.isInteger(num))) {
          issues.push({
            column,
            code: 'INVALID_TYPE',
            severity: 'invalid',
            rawValue: val,
            message: `Expected ${colRule.expectedType} in "${column}", received "${val}".`,
            autoFixable: false,
          });
        } else {
          if (rules.quarantineOutOfRange) {
            if (colRule.min !== undefined && num < colRule.min) {
              issues.push({
                column,
                code: 'OUT_OF_RANGE',
                severity: 'invalid',
                rawValue: val,
                message: `Value ${num} is below allowed minimum (${colRule.min}).`,
                autoFixable: false,
              });
            } else if (colRule.max !== undefined && num > colRule.max) {
              issues.push({
                column,
                code: 'OUT_OF_RANGE',
                severity: 'invalid',
                rawValue: val,
                message: `Value ${num} exceeds allowed maximum (${colRule.max}).`,
                autoFixable: false,
              });
            }
          }
          const bounds = iqrBounds?.get(column);
          if (
            bounds &&
            (num < bounds.lower || num > bounds.upper) &&
            (colRule.min === undefined || num >= colRule.min)
          ) {
            issues.push({
              column,
              code: 'OUTLIER_IQR',
              severity: 'warning',
              rawValue: val,
              message: `Statistical outlier ${num} outside IQR fence [${bounds.lower.toFixed(1)}, ${bounds.upper.toFixed(1)}].`,
              autoFixable: false,
            });
          }
        }
      }
    } else if (colRule.expectedType === 'date') {
      const parsed = parseDateValue(val, rules.dateDisambiguation);
      if (parsed.kind === 'parsed' && parsed.iso) {
        if (!rules.parseUnambiguousDates) {
          issues.push({
            column,
            code: 'NON_ISO_DATE',
            severity: 'warning',
            rawValue: val,
            message: `Date "${val}" is not in ISO YYYY-MM-DD format.`,
            autoFixable: true,
            suggestedValue: parsed.iso,
          });
        }
      } else if (parsed.kind === 'ambiguous') {
        issues.push({
          column,
          code: 'AMBIGUOUS_DATE',
          severity: 'warning',
          rawValue: val,
          message: parsed.note,
          autoFixable: false,
        });
      } else if (parsed.kind === 'invalid') {
        issues.push({
          column,
          code: 'INVALID_DATE',
          severity: 'invalid',
          rawValue: val,
          message: parsed.note,
          autoFixable: false,
        });
      }
    } else if (colRule.expectedType === 'email' && !EMAIL_RE.test(val)) {
      issues.push({
        column,
        code: 'INVALID_EMAIL',
        severity: 'invalid',
        rawValue: val,
        message: `"${val}" is not a valid email address.`,
        autoFixable: false,
      });
    }

    if (colRule.allowedValues && colRule.allowedValues.length > 0) {
      const allowedLower = colRule.allowedValues.map((v) => v.trim().toLowerCase()).filter(Boolean);
      if (allowedLower.length > 0 && !allowedLower.includes(val.toLowerCase())) {
        issues.push({
          column,
          code: 'SCHEMA_MISMATCH',
          severity: 'invalid',
          rawValue: val,
          message: `"${val}" is not in allowed list (${colRule.allowedValues.join(', ')}).`,
          autoFixable: false,
        });
      }
    }
    if (colRule.pattern && colRule.pattern.trim() !== '') {
      try {
        const re = new RegExp(colRule.pattern.trim());
        if (!re.test(val)) {
          issues.push({
            column,
            code: 'SCHEMA_MISMATCH',
            severity: 'invalid',
            rawValue: val,
            message: `"${val}" does not match pattern /${colRule.pattern.trim()}/.`,
            autoFixable: false,
          });
        }
      } catch {
        // ignore invalid user regex gracefully
      }
    }
  }
  return issues;
}

/**
 * Re-validates ALL non-excluded rows together, recomputes DUPLICATE_KEY conflicts
 * across sibling rows, releases rows whose duplicate conflict is gone, and ensures
 * rows with unresolved errors never leave Quarantine.
 */
export function reconcileAllRows(
  rows: ProcessedRow[],
  headers: string[],
  schema: ColumnSchemaRule[],
  rules: CleaningRuleConfig
): { rows: ProcessedRow[]; events: AuditEvent[]; releasedDuplicateRows: number[] } {
  const timestamp = new Date().toISOString();
  const events: AuditEvent[] = [];
  const releasedDuplicateRows: number[] = [];

  const activeRows = rows.filter((r) => r.status !== 'excluded');
  const iqrBounds = computeIqrBounds(
    activeRows.map((r) => r.cleanedValues),
    schema,
    rules
  );

  // Build primary key occurrence index across all non-excluded rows
  const pkCol = rules.primaryKeyColumn;
  const keyOccurrences = new Map<string, number[]>();
  if (pkCol && rules.quarantineDuplicateKeys && headers.includes(pkCol)) {
    for (const r of activeRows) {
      const keyVal = (r.cleanedValues[pkCol] ?? '').trim();
      if (!keyVal || isNullToken(keyVal)) continue;
      const list = keyOccurrences.get(keyVal) ?? [];
      list.push(r.sourceRow);
      keyOccurrences.set(keyVal, list);
    }
  }

  // Exact duplicate check across active rows only when auto-deduplicate is off
  const exactSigOccurrences = new Map<string, number[]>();
  if (!rules.deduplicateExactRows) {
    for (const r of activeRows) {
      const sig = headers.map((h) => (r.cleanedValues[h] ?? '').trim().toLowerCase()).join('\u001F');
      const list = exactSigOccurrences.get(sig) ?? [];
      list.push(r.sourceRow);
      exactSigOccurrences.set(sig, list);
    }
  }

  const nextRows = rows.map((row): ProcessedRow => {
    if (row.status === 'excluded') {
      return row;
    }

    const hadDuplicateKey = row.reasonCodes.includes('DUPLICATE_KEY');
    const prevStatus = row.status;

    const rawIssues = validateSingleRowValues(headers, row.cleanedValues, schema, rules, iqrBounds);

    // Cross-row exact duplicate detection (if auto-dedupe disabled)
    if (!rules.deduplicateExactRows) {
      const sig = headers.map((h) => (row.cleanedValues[h] ?? '').trim().toLowerCase()).join('\u001F');
      const matching = exactSigOccurrences.get(sig) ?? [];
      if (matching.length > 1) {
        const firstOther = matching.find((n) => n !== row.sourceRow);
        rawIssues.push({
          column: '*',
          code: 'DUPLICATE_EXACT',
          severity: 'invalid',
          rawValue: `Matches Row ${firstOther}`,
          message: `Exact duplicate of Row ${firstOther}.`,
          autoFixable: false,
        });
      }
    }

    // Cross-row duplicate primary key detection
    if (pkCol && rules.quarantineDuplicateKeys && headers.includes(pkCol)) {
      const keyVal = (row.cleanedValues[pkCol] ?? '').trim();
      const rowsWithKey = keyOccurrences.get(keyVal) ?? [];
      if (keyVal && rowsWithKey.length > 1) {
        const others = rowsWithKey.filter((rn) => rn !== row.sourceRow);
        rawIssues.push({
          column: pkCol,
          code: 'DUPLICATE_KEY',
          severity: 'invalid',
          rawValue: keyVal,
          message: `Conflicting duplicate key "${keyVal}" also seen in row(s) ${others.join(', ')}.`,
          autoFixable: false,
        });
      }
    }

    // Suppress ONLY confirmable warnings explicitly confirmed for the exact same cell value
    const confirmed = row.humanDecision?.confirmedWarnings ?? [];
    const unresolvedIssues: CellIssue[] = [];
    let activeConfirmedCount = 0;

    for (const issue of rawIssues) {
      const currentCellVal =
        issue.column === '*' ? issue.rawValue : (row.cleanedValues[issue.column] ?? '').trim();
      const isConfirmed =
        KEEP_CONFIRMABLE_CODES.has(issue.code) &&
        confirmed.some(
          (cw) =>
            cw.column === issue.column &&
            cw.code === issue.code &&
            cw.rawValue.trim() === currentCellVal
        );
      if (isConfirmed) {
        activeConfirmedCount++;
      } else {
        unresolvedIssues.push(issue);
      }
    }

    const reasonCodes = Array.from(new Set(unresolvedIssues.map((i) => i.code)));
    const nextStatus =
      unresolvedIssues.length > 0
        ? 'quarantined'
        : activeConfirmedCount > 0
        ? 'approved_override'
        : 'cleaned';

    // Keep confirmed warnings only if they still match an active issue
    const retainedConfirmed: ConfirmedWarningRecord[] = confirmed.filter((cw) =>
      rawIssues.some((issue) => {
        const currentCellVal =
          issue.column === '*' ? issue.rawValue : (row.cleanedValues[issue.column] ?? '').trim();
        return (
          KEEP_CONFIRMABLE_CODES.has(issue.code) &&
          cw.column === issue.column &&
          cw.code === issue.code &&
          cw.rawValue.trim() === currentCellVal
        );
      })
    );

    if (prevStatus === 'quarantined' && nextStatus !== 'quarantined' && hadDuplicateKey) {
      releasedDuplicateRows.push(row.sourceRow);
      events.push({
        id: `EV-R-${Date.now().toString(36).toUpperCase()}-${row.sourceRow}`,
        timestamp,
        sourceRow: row.sourceRow,
        column: pkCol || '*',
        ruleId: 'DUPLICATE_RECHECK',
        ruleVersion: rules.version,
        actor: 'system',
        action: 'SCHEMA_CHECK',
        beforeValue: 'quarantined (DUPLICATE_KEY)',
        afterValue: nextStatus,
        reason: `Duplicate ID conflict resolved — row #${row.sourceRow} re-validated and moved to Cleaned.`,
        statusAfter: nextStatus,
      });
    } else if (prevStatus !== 'quarantined' && nextStatus === 'quarantined') {
      events.push({
        id: `EV-Q-${Date.now().toString(36).toUpperCase()}-${row.sourceRow}`,
        timestamp,
        sourceRow: row.sourceRow,
        column: unresolvedIssues.map((i) => i.column).join(', '),
        ruleId: 'DUPLICATE_RECHECK',
        ruleVersion: rules.version,
        actor: 'system',
        action: 'QUARANTINE',
        beforeValue: prevStatus,
        afterValue: 'quarantined',
        reason: unresolvedIssues.map((i) => i.message).join(' | '),
        statusAfter: 'quarantined',
      });
    }

    const updatedDecision = row.humanDecision
      ? {
          ...row.humanDecision,
          confirmedWarnings: retainedConfirmed.length > 0 ? retainedConfirmed : undefined,
        }
      : undefined;

    return {
      ...row,
      status: nextStatus,
      issues: unresolvedIssues,
      reasonCodes,
      humanDecision: updatedDecision,
    };
  });

  return { rows: nextRows, events, releasedDuplicateRows };
}

export interface ReviewActionResult {
  rows: ProcessedRow[];
  newEvents: AuditEvent[];
  rejected: boolean;
  rejectionReason?: string;
  targetRowAfter: ProcessedRow;
  releasedDuplicateRows: number[];
}

/**
 * Performs a single human review decision (correct, keep_as_is, exclude) and
 * immediately reconciles all rows so duplicate ID conflicts propagate both ways.
 */
export function performReviewAction(
  allRows: ProcessedRow[],
  sourceRow: number,
  action: HumanActionType,
  note: string,
  editedValues: Record<string, string> | null,
  headers: string[],
  schema: ColumnSchemaRule[],
  rules: CleaningRuleConfig
): ReviewActionResult {
  const row = allRows.find((r) => r.sourceRow === sourceRow);
  if (!row) {
    throw new Error(`Row #${sourceRow} not found`);
  }

  const timestamp = new Date().toISOString();
  const baseEvents: AuditEvent[] = [];
  let updatedTarget: ProcessedRow = row;

  if (action === 'exclude') {
    const cleanNote = note.trim() || 'Excluded during human review';
    baseEvents.push({
      id: `EV-H-${Date.now().toString(36).toUpperCase()}-${sourceRow}`,
      timestamp,
      sourceRow: row.sourceRow,
      column: '*',
      ruleId: 'HUMAN_REVIEW',
      ruleVersion: rules.version,
      actor: 'human-review',
      action: 'HUMAN_EXCLUDE',
      beforeValue: row.status,
      afterValue: 'excluded',
      reason: cleanNote,
      statusAfter: 'excluded',
    });
    updatedTarget = {
      ...row,
      status: 'excluded',
      humanDecision: {
        action: 'exclude',
        note: cleanNote,
        timestamp,
      },
    };
  } else if (action === 'keep_as_is') {
    const eligibility = evaluateKeepEligibility(row);
    if (!eligibility.canKeep) {
      return {
        rows: allRows,
        newEvents: [],
        rejected: true,
        rejectionReason: eligibility.summaryReason,
        targetRowAfter: row,
        releasedDuplicateRows: [],
      };
    }

    const confirmedWarnings: ConfirmedWarningRecord[] = eligibility.confirmableIssues.map((i) => ({
      column: i.column,
      code: i.code,
      rawValue: i.column === '*' ? i.rawValue : (row.cleanedValues[i.column] ?? '').trim(),
    }));
    const cleanNote =
      note.trim() ||
      `Confirmed warning(s): ${eligibility.confirmableIssues.map((i) => ISSUE_CODE_LABEL[i.code] || i.code).join(', ')}`;

    baseEvents.push({
      id: `EV-H-${Date.now().toString(36).toUpperCase()}-${sourceRow}`,
      timestamp,
      sourceRow: row.sourceRow,
      column: confirmedWarnings.map((w) => w.column).join(', ') || '*',
      ruleId: 'HUMAN_REVIEW',
      ruleVersion: rules.version,
      actor: 'human-review',
      action: 'HUMAN_KEEP',
      beforeValue: row.reasonCodes.join(', ') || 'quarantined',
      afterValue: 'approved_override',
      reason: cleanNote,
      statusAfter: 'approved_override',
    });
    updatedTarget = {
      ...row,
      humanDecision: {
        action: 'keep_as_is',
        note: cleanNote,
        timestamp,
        confirmedWarnings,
      },
    };
  } else {
    // 'correct': trim edits and parse unambiguous dates without ever guessing ambiguous dates or missing values
    const prevValues = { ...row.cleanedValues };
    const nextValues: Record<string, string> = {};
    headers.forEach((h) => {
      const colRule = schema.find((s) => s.column === h);
      const rawEdit = editedValues ? (editedValues[h] ?? '') : (row.cleanedValues[h] ?? '');
      let val = rules.trimWhitespace ? rawEdit.trim() : rawEdit;
      if (colRule?.expectedType === 'date' && rules.parseUnambiguousDates && val !== '') {
        const parsed = parseDateValue(val, rules.dateDisambiguation);
        if (parsed.kind === 'parsed' && parsed.iso) {
          val = parsed.iso;
        }
      }
      nextValues[h] = val;
    });

    const cleanNote = note.trim() || 'Corrected manually during quarantine review.';
    headers.forEach((h, idx) => {
      const before = prevValues[h] ?? '';
      const after = nextValues[h] ?? '';
      if (before !== after) {
        baseEvents.push({
          id: `EV-H-${Date.now().toString(36).toUpperCase()}-${sourceRow}-${idx}`,
          timestamp,
          sourceRow: row.sourceRow,
          column: h,
          ruleId: 'HUMAN_REVIEW',
          ruleVersion: rules.version,
          actor: 'human-review',
          action: 'HUMAN_CORRECT',
          beforeValue: before,
          afterValue: after,
          reason: cleanNote,
          statusAfter: 'pending_revalidation',
        });
      }
    });

    if (baseEvents.length === 0) {
      baseEvents.push({
        id: `EV-H-${Date.now().toString(36).toUpperCase()}-${sourceRow}`,
        timestamp,
        sourceRow: row.sourceRow,
        column: '*',
        ruleId: 'HUMAN_REVIEW',
        ruleVersion: rules.version,
        actor: 'human-review',
        action: 'HUMAN_CORRECT',
        beforeValue: 'quarantined',
        afterValue: 'revalidated',
        reason: cleanNote,
        statusAfter: 'pending_revalidation',
      });
    }

    updatedTarget = {
      ...row,
      cleanedValues: nextValues,
      humanDecision: {
        action: 'correct',
        note: cleanNote,
        timestamp,
        previousValues: prevValues,
        // Preserve any previously confirmed warnings only if their cell values weren't changed
        confirmedWarnings: row.humanDecision?.confirmedWarnings,
      },
    };
  }

  const intermediateRows = allRows.map((r) => (r.sourceRow === sourceRow ? updatedTarget : r));
  const reconciled = reconcileAllRows(intermediateRows, headers, schema, rules);
  const targetRowAfter = reconciled.rows.find((r) => r.sourceRow === sourceRow) ?? updatedTarget;

  // Stamp exact final statusAfter on the edit events for this row
  const finalizedBaseEvents = baseEvents.map((ev) =>
    ev.statusAfter === 'pending_revalidation'
      ? {
          ...ev,
          statusAfter: targetRowAfter.status,
          reason:
            targetRowAfter.status === 'quarantined'
              ? `${ev.reason} (Stayed quarantined: ${targetRowAfter.reasonCodes.join(', ')})`
              : ev.reason,
        }
      : ev
  );

  // Deduplicate releasedDuplicateRows against target itself (only sibling rows)
  const siblingReleased = reconciled.releasedDuplicateRows.filter((n) => n !== sourceRow);

  return {
    rows: reconciled.rows,
    newEvents: [...finalizedBaseEvents, ...reconciled.events],
    rejected: false,
    targetRowAfter,
    releasedDuplicateRows: siblingReleased,
  };
}

/**
 * Legacy single-row wrapper kept for compatibility; always validates strictly
 * and keeps failing rows in quarantine instead of forcing approved_override.
 */
export function applyHumanReviewDecision(
  row: ProcessedRow,
  action: HumanActionType,
  note: string,
  editedValues: Record<string, string> | null,
  headers: string[],
  schema: ColumnSchemaRule[],
  rules: CleaningRuleConfig
): { updatedRow: ProcessedRow; newEvents: AuditEvent[]; rejected?: boolean; rejectionReason?: string } {
  const result = performReviewAction([row], row.sourceRow, action, note, editedValues, headers, schema, rules);
  return {
    updatedRow: result.targetRowAfter,
    newEvents: result.newEvents,
    rejected: result.rejected,
    rejectionReason: result.rejectionReason,
  };
}

export function performBulkReviewAction(
  allRows: ProcessedRow[],
  sourceRows: number[],
  action: 'keep_as_is' | 'exclude' | 'apply_suggestions',
  headers: string[],
  schema: ColumnSchemaRule[],
  rules: CleaningRuleConfig,
  note?: string
): {
  rows: ProcessedRow[];
  newEvents: AuditEvent[];
  touchedCount: number;
  skippedCount: number;
  releasedDuplicateRows: number[];
} {
  const rowSet = new Set(sourceRows);
  const timestamp = new Date().toISOString();
  const baseEvents: AuditEvent[] = [];
  let touchedCount = 0;
  let skippedCount = 0;

  const updatedRows = allRows.map((row): ProcessedRow => {
    if (!rowSet.has(row.sourceRow) || row.status !== 'quarantined') return row;

    if (action === 'apply_suggestions') {
      const edits: Record<string, string> = { ...row.cleanedValues };
      let hasFix = false;
      row.issues.forEach((issue) => {
        if (issue.suggestedValue && issue.column !== '*') {
          edits[issue.column] = issue.suggestedValue;
          hasFix = true;
        }
      });
      if (!hasFix) {
        skippedCount++;
        return row;
      }
      touchedCount++;
      const cleanNote = note?.trim() || 'Batch applied suggested fix during review.';
      headers.forEach((h, idx) => {
        if ((row.cleanedValues[h] ?? '') !== (edits[h] ?? '')) {
          baseEvents.push({
            id: `EV-B-${Date.now().toString(36).toUpperCase()}-${row.sourceRow}-${idx}`,
            timestamp,
            sourceRow: row.sourceRow,
            column: h,
            ruleId: 'HUMAN_REVIEW',
            ruleVersion: rules.version,
            actor: 'human-review',
            action: 'HUMAN_CORRECT',
            beforeValue: row.cleanedValues[h] ?? '',
            afterValue: edits[h] ?? '',
            reason: cleanNote,
            statusAfter: 'pending_revalidation',
          });
        }
      });
      return {
        ...row,
        cleanedValues: edits,
        humanDecision: {
          action: 'correct',
          note: cleanNote,
          timestamp,
          previousValues: { ...row.cleanedValues },
          confirmedWarnings: row.humanDecision?.confirmedWarnings,
        },
      };
    }

    if (action === 'keep_as_is') {
      const eligibility = evaluateKeepEligibility(row);
      if (!eligibility.canKeep) {
        skippedCount++;
        return row;
      }
      touchedCount++;
      const confirmedWarnings: ConfirmedWarningRecord[] = eligibility.confirmableIssues.map((i) => ({
        column: i.column,
        code: i.code,
        rawValue: i.column === '*' ? i.rawValue : (row.cleanedValues[i.column] ?? '').trim(),
      }));
      const cleanNote =
        note?.trim() ||
        `Batch confirmed warning(s): ${eligibility.confirmableIssues.map((i) => ISSUE_CODE_LABEL[i.code] || i.code).join(', ')}`;
      baseEvents.push({
        id: `EV-B-${Date.now().toString(36).toUpperCase()}-${row.sourceRow}`,
        timestamp,
        sourceRow: row.sourceRow,
        column: confirmedWarnings.map((w) => w.column).join(', ') || '*',
        ruleId: 'HUMAN_REVIEW',
        ruleVersion: rules.version,
        actor: 'human-review',
        action: 'HUMAN_KEEP',
        beforeValue: row.reasonCodes.join(', ') || 'quarantined',
        afterValue: 'approved_override',
        reason: cleanNote,
        statusAfter: 'approved_override',
      });
      return {
        ...row,
        humanDecision: {
          action: 'keep_as_is',
          note: cleanNote,
          timestamp,
          confirmedWarnings,
        },
      };
    }

    // 'exclude'
    touchedCount++;
    const cleanNote = note?.trim() || 'Batch excluded during human review.';
    baseEvents.push({
      id: `EV-B-${Date.now().toString(36).toUpperCase()}-${row.sourceRow}`,
      timestamp,
      sourceRow: row.sourceRow,
      column: '*',
      ruleId: 'HUMAN_REVIEW',
      ruleVersion: rules.version,
      actor: 'human-review',
      action: 'HUMAN_EXCLUDE',
      beforeValue: row.status,
      afterValue: 'excluded',
      reason: cleanNote,
      statusAfter: 'excluded',
    });
    return {
      ...row,
      status: 'excluded',
      humanDecision: {
        action: 'exclude',
        note: cleanNote,
        timestamp,
      },
    };
  });

  if (touchedCount === 0) {
    return { rows: allRows, newEvents: [], touchedCount: 0, skippedCount, releasedDuplicateRows: [] };
  }

  const reconciled = reconcileAllRows(updatedRows, headers, schema, rules);
  const finalizedEvents = baseEvents.map((ev) => {
    if (ev.statusAfter !== 'pending_revalidation') return ev;
    const after = reconciled.rows.find((r) => r.sourceRow === ev.sourceRow);
    return {
      ...ev,
      statusAfter: after?.status ?? 'quarantined',
    };
  });

  return {
    rows: reconciled.rows,
    newEvents: [...finalizedEvents, ...reconciled.events],
    touchedCount,
    skippedCount,
    releasedDuplicateRows: reconciled.releasedDuplicateRows.filter((n) => !rowSet.has(n)),
  };
}

export const ISSUE_CODE_LABEL: Record<string, string> = {
  MISSING_REQUIRED: 'Missing required',
  MISSING_OPTIONAL: 'Missing optional',
  DUPLICATE_EXACT: 'Exact duplicate',
  DUPLICATE_KEY: 'Duplicate ID key',
  INVALID_TYPE: 'Invalid type',
  OCR_TYPO_SUSPECT: 'OCR digit typo',
  OUT_OF_RANGE: 'Out of range',
  INCONSISTENT_CASE: 'Inconsistent case',
  LEADING_TRAILING_SPACE: 'Extra whitespace',
  NON_ISO_DATE: 'Non-ISO date',
  AMBIGUOUS_DATE: 'Ambiguous date',
  INVALID_DATE: 'Invalid date',
  INVALID_EMAIL: 'Invalid email',
  SCHEMA_MISMATCH: 'Schema mismatch',
  OUTLIER_IQR: 'Statistical outlier',
  NULL_TOKEN: 'Null placeholder',
};

export function performRestoreRow(
  allRows: ProcessedRow[],
  sourceRow: number,
  headers: string[],
  schema: ColumnSchemaRule[],
  rules: CleaningRuleConfig
): { rows: ProcessedRow[]; newEvents: AuditEvent[]; targetRowAfter: ProcessedRow } {
  const row = allRows.find((r) => r.sourceRow === sourceRow);
  if (!row) {
    throw new Error(`Row #${sourceRow} not found`);
  }
  const timestamp = new Date().toISOString();
  const intermediateRows = allRows.map((r) =>
    r.sourceRow === sourceRow
      ? {
          ...r,
          status: 'quarantined' as const,
          humanDecision: undefined,
        }
      : r
  );
  const reconciled = reconcileAllRows(intermediateRows, headers, schema, rules);
  const targetRowAfter = reconciled.rows.find((r) => r.sourceRow === sourceRow) ?? row;

  const restoreEvent: AuditEvent = {
    id: `EV-U-${Date.now().toString(36).toUpperCase()}-${sourceRow}`,
    timestamp,
    sourceRow: row.sourceRow,
    column: '*',
    ruleId: 'HUMAN_RESTORE',
    ruleVersion: rules.version,
    actor: 'human-review',
    action: 'SCHEMA_CHECK',
    beforeValue: row.status,
    afterValue: targetRowAfter.status,
    reason: `Restored row #${row.sourceRow} from ${row.status} and re-validated against dataset rules.`,
    statusAfter: targetRowAfter.status,
  };

  return {
    rows: reconciled.rows,
    newEvents: [restoreEvent, ...reconciled.events],
    targetRowAfter,
  };
}

export function restoreRowToQuarantine(
  row: ProcessedRow,
  rules: CleaningRuleConfig
): { updatedRow: ProcessedRow; newEvent: AuditEvent } {
  const timestamp = new Date().toISOString();
  const newEvent: AuditEvent = {
    id: `EV-U-${Date.now().toString(36).toUpperCase()}`,
    timestamp,
    sourceRow: row.sourceRow,
    column: '*',
    ruleId: 'HUMAN_UNDO',
    ruleVersion: rules.version,
    actor: 'human-review',
    action: 'SCHEMA_CHECK',
    beforeValue: row.status,
    afterValue: 'quarantined',
    reason: 'Restored row back to Quarantine queue for re-review.',
    statusAfter: 'quarantined',
  };
  return {
    updatedRow: {
      ...row,
      status: 'quarantined',
      humanDecision: undefined,
    },
    newEvent,
  };
}

const PRESETS_KEY = 'cleandata-rule-presets-v1';

export function loadRulePresets(): RuleRecipePreset[] {
  try {
    const raw = localStorage.getItem(PRESETS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveRulePreset(preset: RuleRecipePreset): RuleRecipePreset[] {
  const existing = loadRulePresets();
  const next = [preset, ...existing.filter((p) => p.id !== preset.id)].slice(0, 15);
  try {
    localStorage.setItem(PRESETS_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota
  }
  return next;
}

export function deleteRulePreset(id: string): RuleRecipePreset[] {
  const existing = loadRulePresets();
  const next = existing.filter((p) => p.id !== id);
  try {
    localStorage.setItem(PRESETS_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota
  }
  return next;
}

const STORAGE_KEY = 'cleandata-saved-runs-v1';

export function loadSavedRuns(): PipelineRunSummary[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function savePipelineRun(run: PipelineRunSummary): PipelineRunSummary[] {
  const existing = loadSavedRuns();
  const next = [run, ...existing.filter((r) => r.runId !== run.runId)].slice(0, 20);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota
  }
  return next;
}

export function clearSavedRuns(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}

/**
 * Translates CleanData's pipeline CleaningRuleConfig and ColumnSchemaRule[] into
 * typed, dependency-aware RulesEngine RuleConfig[] entries without altering
 * runCleaningPipeline behavior.
 */
export function cleaningRulesToRuleConfigs(
  rules: CleaningRuleConfig,
  schema: readonly ColumnSchemaRule[],
  scope: RuleScope = {}
): RuleConfig[] {
  const now = '1970-01-01T00:00:00.000Z';
  const normalizedScope: RuleScope = {
    tenantId: scope.tenantId?.trim() || 'default',
    datasetId: scope.datasetId?.trim() || '*',
    schemaVersion: scope.schemaVersion?.trim() || rules.version || '*',
  };
  const configs: RuleConfig[] = [];
  let priority = 10;

  // 1. Formatting rules
  if (rules.trimWhitespace || rules.normalizeTextCasing) {
    if (schema.length > 0) {
      for (const col of schema) {
        const casing =
          !rules.normalizeTextCasing || col.casingMode === 'none'
            ? 'preserve'
            : col.casingMode;
        const trim = rules.trimWhitespace && col.trimWhitespace;
        if (trim || casing !== 'preserve') {
          configs.push({
            ruleId: `fmt:${col.column}`,
            category: 'formatting',
            name: `Format ${col.column}`,
            targetFields: [col.column],
            params: {
              trimWhitespace: trim,
              collapseWhitespace: trim,
              unicodeNormalize: true,
              casingMode: casing,
            },
            enabled: true,
            priority,
            severity: 'warning',
            scope: normalizedScope,
            createdAt: now,
            updatedAt: now,
          });
          priority += 10;
        }
      }
    } else if (rules.trimWhitespace) {
      configs.push({
        ruleId: 'fmt:all',
        category: 'formatting',
        name: 'Global whitespace formatting',
        targetFields: ['*'],
        params: {
          trimWhitespace: true,
          collapseWhitespace: true,
          unicodeNormalize: true,
          casingMode: 'preserve',
        },
        enabled: true,
        priority,
        severity: 'warning',
        scope: normalizedScope,
        createdAt: now,
        updatedAt: now,
      });
      priority += 10;
    }
  }

  // 2. Missing value policies
  if (rules.normalizeNullTokens || rules.quarantineMissingRequired || rules.quarantineMissingOptional) {
    const requiredCols = schema.filter((c) => c.required).map((c) => c.column);
    const optionalCols = schema.filter((c) => !c.required).map((c) => c.column);

    if (requiredCols.length > 0 && (rules.quarantineMissingRequired || rules.normalizeNullTokens)) {
      configs.push({
        ruleId: 'missing:required',
        category: 'missing_values',
        name: 'Required fields null policy',
        targetFields: requiredCols,
        params: {
          policy: rules.quarantineMissingRequired ? 'flag_quarantine' : 'standardize_empty',
          standardizeEmpty: rules.normalizeNullTokens,
        },
        enabled: true,
        priority,
        severity: rules.quarantineMissingRequired ? 'invalid' : 'warning',
        scope: normalizedScope,
        createdAt: now,
        updatedAt: now,
      });
      priority += 10;
    }

    if (optionalCols.length > 0 && (rules.quarantineMissingOptional || rules.normalizeNullTokens)) {
      configs.push({
        ruleId: 'missing:optional',
        category: 'missing_values',
        name: 'Optional fields null policy',
        targetFields: optionalCols,
        params: {
          policy: rules.quarantineMissingOptional ? 'flag_quarantine' : 'standardize_empty',
          standardizeEmpty: rules.normalizeNullTokens,
        },
        enabled: true,
        priority,
        severity: rules.quarantineMissingOptional ? 'invalid' : 'warning',
        scope: normalizedScope,
        createdAt: now,
        updatedAt: now,
      });
      priority += 10;
    }

    if (schema.length === 0 && rules.normalizeNullTokens) {
      configs.push({
        ruleId: 'missing:all',
        category: 'missing_values',
        name: 'Global null token normalization',
        targetFields: ['*'],
        params: {
          policy: 'standardize_empty',
          standardizeEmpty: true,
        },
        enabled: true,
        priority,
        severity: 'warning',
        scope: normalizedScope,
        createdAt: now,
        updatedAt: now,
      });
      priority += 10;
    }
  }

  // 3. Type coercion & constraints per schema column
  for (const col of schema) {
    const mappedType =
      col.expectedType === 'number'
        ? 'float'
        : col.expectedType === 'email'
        ? 'string'
        : col.expectedType;

    if (
      col.expectedType !== 'string' &&
      col.expectedType !== 'email' &&
      (col.expectedType !== 'date' || rules.parseUnambiguousDates)
    ) {
      configs.push({
        ruleId: `coerce:${col.column}`,
        category: 'type_coercion',
        name: `Coerce ${col.column} (${mappedType})`,
        targetFields: [col.column],
        params: {
          targetType: mappedType,
          strictMode: true,
          locale: col.expectedType === 'date' ? rules.dateDisambiguation : 'strict_quarantine',
          allowThousandsSeparator: true,
        },
        enabled: true,
        priority,
        severity: 'invalid',
        scope: normalizedScope,
        createdAt: now,
        updatedAt: now,
      });
      priority += 10;
    }

    const effectiveMin =
      col.allowNegative === false ? Math.max(col.min ?? 0, 0) : col.min;
    const hasConstraints =
      effectiveMin !== undefined ||
      col.max !== undefined ||
      (col.allowedValues && col.allowedValues.length > 0) ||
      Boolean(col.pattern) ||
      col.expectedType === 'email';

    if (hasConstraints) {
      configs.push({
        ruleId: `constraint:${col.column}`,
        category: 'constraints',
        name: `Validate ${col.column}`,
        targetFields: [col.column],
        params: {
          minValue: effectiveMin,
          maxValue: col.max,
          enumAllowlist: col.allowedValues && col.allowedValues.length > 0 ? [...col.allowedValues] : undefined,
          regexPattern:
            col.pattern || (col.expectedType === 'email' ? '^[^\\s@]+@[^\\s@]+\\.[^\\s@]{2,}$' : undefined),
        },
        enabled: true,
        priority,
        severity: rules.quarantineOutOfRange ? 'invalid' : 'warning',
        scope: normalizedScope,
        createdAt: now,
        updatedAt: now,
      });
      priority += 10;
    }
  }

  // 4. Deduplication rules
  if (rules.deduplicateExactRows) {
    const keyFields = schema.length > 0 ? schema.map((c) => c.column) : ['*'];
    configs.push({
      ruleId: 'dedup:exact_rows',
      category: 'deduplication',
      name: 'Exact duplicate row elimination',
      targetFields: keyFields,
      params: {
        keyFields: schema.length > 0 ? schema.map((c) => c.column) : [],
        matchMode: 'exact',
        keepPolicy: 'first',
      },
      enabled: true,
      priority,
      severity: 'invalid',
      scope: normalizedScope,
      createdAt: now,
      updatedAt: now,
    });
    priority += 10;
  }

  if (rules.quarantineDuplicateKeys && rules.primaryKeyColumn) {
    configs.push({
      ruleId: `dedup:pk:${rules.primaryKeyColumn}`,
      category: 'deduplication',
      name: `Primary key uniqueness (${rules.primaryKeyColumn})`,
      targetFields: [rules.primaryKeyColumn],
      params: {
        keyFields: [rules.primaryKeyColumn],
        matchMode: 'normalized',
        keepPolicy: 'flag',
      },
      enabled: true,
      priority,
      severity: 'invalid',
      scope: normalizedScope,
      createdAt: now,
      updatedAt: now,
    });
  }

  return configs;
}

export function buildPipelineExecutionPlan(
  rules: CleaningRuleConfig,
  schema: readonly ColumnSchemaRule[],
  scope?: RuleScope
): RuleExecutionPlan {
  const configs = cleaningRulesToRuleConfigs(rules, schema, scope);
  return buildExecutionPlan(configs, scope);
}

export async function previewCleaningPipeline(
  dataset: PreservedDataset,
  rules: CleaningRuleConfig,
  schema: readonly ColumnSchemaRule[],
  options: PreviewOptions = {}
): Promise<PreviewResult> {
  const configs = cleaningRulesToRuleConfigs(rules, schema, options.scope);
  return previewRules(dataset, configs, options);
}

export function getPipelineRuleCategoryMetadata(): RuleCategoryDefinition[] {
  return listCategories();
}

/**
 * Adapts CleanData's ColumnSchemaRule[] into a Phase 2 SchemaValidationContext
 * for strict pre-save, pre-enable, and pre-run schema verification.
 */
export function schemaRulesToValidationContext(
  schema: readonly ColumnSchemaRule[],
  schemaVersion = 'v1.0.0',
  compareSchemasReportId: string | null = null
): SchemaValidationContext {
  return {
    schemaVersion,
    compareSchemasReportId,
    compareSchemasStatus: compareSchemasReportId ? 'match' : 'none',
    columns: schema.map((col) => ({
      column: col.column,
      dataType: col.expectedType,
      nullable: !col.required,
    })),
  };
}

/**
 * Validates CleanData's current CleaningRuleConfig + ColumnSchemaRule[] through
 * the Phase 2 RuleValidator without mutating pipeline state.
 */
export function validatePipelineRules(
  rules: CleaningRuleConfig,
  schema: readonly ColumnSchemaRule[],
  scope?: RuleScope
): RuleSetValidationResult {
  const configs = cleaningRulesToRuleConfigs(rules, schema, scope);
  const schemaContext = schemaRulesToValidationContext(
    schema,
    scope?.schemaVersion ?? rules.version
  );
  return validateRuleSet(configs, schemaContext);
}

/**
 * Invokes atomic, idempotent, non-mutating Safe Rule Execution over a preserved
 * CleanData dataset while keeping existing runCleaningPipeline behavior intact.
 */
export async function executePipelineRulesSafely(
  dataset: PreservedDataset,
  rules: CleaningRuleConfig,
  schema: readonly ColumnSchemaRule[],
  overrides: Partial<Omit<SafeExecutionContext, 'rules'>> = {}
): Promise<SafeExecutionResult> {
  const configs = cleaningRulesToRuleConfigs(rules, schema, overrides.scope);
  const schemaContext =
    overrides.schemaContext ??
    schemaRulesToValidationContext(schema, overrides.scope?.schemaVersion ?? rules.version);
  return executeRulesSafely(dataset, {
    ...overrides,
    rules: configs,
    schemaContext,
    ruleSetVersion: overrides.ruleSetVersion ?? rules.version,
  });
}

/**
 * Forwards rule enable/disable requests with optimistic concurrency and
 * schema-drift re-validation gates through a RuleToggleService instance.
 */
export async function togglePipelineRule(
  toggleService: RuleToggleService,
  request: RuleToggleRequest
): Promise<RuleToggleResult> {
  return toggleService.setRuleEnabled(request);
}

/**
 * Queries bounded, PII-redacted Rules Engine audit events through a RuleAuditLogger.
 */
export async function queryPipelineAuditEvents(
  auditLogger: RuleAuditLogger,
  filter?: RuleEngineAuditFilter
): Promise<RuleEngineAuditEvent[]> {
  return auditLogger.listAuditEvents(filter);
}

/**
 * Lists built-in and tenant rule templates compatible with optional schema/category filters.
 */
export async function listPipelineRuleTemplates(
  templateService: RuleTemplateService = createRuleTemplateService({ indexedDB: null }),
  filter?: Parameters<RuleTemplateService['listTemplates']>[0]
): Promise<RuleTemplate[]> {
  return templateService.listTemplates(filter);
}

/**
 * Instantiates a versioned rule template against CleanData schema rules with pre-save validation.
 */
export async function instantiatePipelineTemplate(
  templateService: RuleTemplateService,
  request: TemplateInstantiationRequest,
  schema?: readonly ColumnSchemaRule[]
): Promise<TemplateInstantiationResult> {
  return templateService.instantiateTemplate({
    ...request,
    schemaContext:
      request.schemaContext ??
      (schema
        ? schemaRulesToValidationContext(schema, request.scope.schemaVersion ?? 'v1.0.0')
        : undefined),
  });
}

/**
 * Creates a sandboxed custom rule (declarative expression, bounded transform, or lookup)
 * validated strictly through `validateRuleConfig`.
 */
export async function createPipelineCustomRule(
  templateService: RuleTemplateService,
  request: CreateCustomRuleRequest,
  schema?: readonly ColumnSchemaRule[]
): Promise<CustomRuleValidationOutcome> {
  return templateService.createCustomRule({
    ...request,
    schemaContext:
      request.schemaContext ??
      (schema
        ? schemaRulesToValidationContext(schema, request.scope.schemaVersion ?? 'v1.0.0')
        : undefined),
  });
}

/**
 * Profiles a preserved dataset read-only and generates PII-safe, ranked rule recommendations
 * (via opted-in AI provider or deterministic heuristic fallback) with explicit approval gating.
 */
export async function recommendPipelineRulesForDataset(
  dataset: PreservedDataset,
  schema: readonly ColumnSchemaRule[],
  context: RecommendationContext = {}
): Promise<RecommendationResult> {
  return recommendRulesForDataset(dataset, {
    ...context,
    schemaContext:
      context.schemaContext ??
      schemaRulesToValidationContext(schema, context.scope?.schemaVersion ?? 'v1.0.0'),
  });
}

/**
 * Explicitly approves and applies selected rule recommendations into a RuleConfigService.
 */
export async function approveAndApplyPipelineRecommendations(params: {
  recommendationResult: RecommendationResult;
  approvedIds: readonly string[];
  actor: string;
  reason?: string;
  configService: RuleConfigService;
  schema?: readonly ColumnSchemaRule[];
  auditLogger?: RuleAuditLogger;
  historyService?: RuleHistoryService;
}): Promise<{ token: ApprovalGateToken; result: RecommendationBatchApplyResult }> {
  const token = await createApprovalPlan(
    params.recommendationResult,
    params.approvedIds,
    params.actor,
    params.reason
  );
  const result = await applyApprovedRecommendations({
    recommendationResult: params.recommendationResult,
    approvalToken: token,
    explicitConfirm: true,
    configService: params.configService,
    schemaContext: params.schema
      ? schemaRulesToValidationContext(params.schema)
      : undefined,
    auditLogger: params.auditLogger,
    historyService: params.historyService,
  });
  return { token, result };
}

/**
 * Queries append-only rule history or verifies hash-chain integrity via RuleHistoryService.
 */
export async function queryPipelineRuleHistory(
  historyService: RuleHistoryService,
  scope?: RuleScope
): Promise<{ entries: readonly RuleHistoryEntry[]; integrity: HistoryIntegrityReport }> {
  const [entries, integrity] = await Promise.all([
    historyService.listHistory({ scope }),
    historyService.verifyHistoryIntegrity(scope),
  ]);
  return { entries, integrity };
}

/**
 * Appends a compensating undo snapshot for a prior rule run without altering existing history.
 */
export async function undoPipelineRuleRun(
  historyService: RuleHistoryService = createRuleHistoryService({ indexedDB: null }),
  request: UndoRuleRunRequest
): Promise<UndoRuleRunResult> {
  return historyService.undoRuleRun(request);
}

/**
 * Thin typed adapter aggregating CleanData's Data Dashboard read model
 * without mutating preserved source records or UI state.
 */
export async function getWorkspaceDashboardSummary(
  dataset: PreservedDataset,
  rules: CleaningRuleConfig | null | undefined,
  schema: readonly ColumnSchemaRule[],
  options: DashboardReadOptions & Omit<DataWorkspaceDatasetRef, 'dataset' | 'cleaningRules' | 'schemaRules'>
): Promise<DataDashboardResponse> {
  const {
    rawRows,
    headers,
    checksumSha256,
    processedRows,
    executionResult,
    ruleConfigs,
    schemaContext,
    beforeProfile,
    afterProfile,
    preservedMetadata,
    preservedFileBytes,
    latestRun,
    previousRun,
    scope,
    tenantId,
    datasetId,
    ownerId,
    allowedRoles,
    ruleSetVersion,
    rowNotes,
    ...readOpts
  } = options;

  return getDataDashboardSummary(
    {
      dataset,
      rawRows,
      headers,
      checksumSha256,
      processedRows,
      executionResult,
      cleaningRules: rules ?? null,
      ruleConfigs,
      schemaRules: schema,
      schemaContext,
      beforeProfile,
      afterProfile,
      preservedMetadata,
      preservedFileBytes,
      latestRun,
      previousRun,
      scope,
      tenantId,
      datasetId,
      ownerId,
      allowedRoles,
      ruleSetVersion,
      rowNotes,
    },
    readOpts
  );
}

/**
 * Thin typed adapter computing read-only Dataset & Column Statistics
 * across preserved, cleaned, or quarantined scoped views.
 */
export async function computeWorkspaceDatasetStatistics(
  datasetRef: DataWorkspaceDatasetRef,
  options: DatasetStatisticsOptions
): Promise<DatasetStatisticsReport> {
  return computeDatasetStatistics(datasetRef, options);
}

/**
 * Thin typed adapter querying CleanData's Interactive Data Table read model
 * with strict access checks, parameterized filters, sorting, and cursor pagination.
 */
export async function queryWorkspaceDatasetTable(
  datasetRef: DataWorkspaceDatasetRef,
  params: TableQueryParams
): Promise<TableQueryResult> {
  return queryDatasetTable(datasetRef, params);
}

/**
 * Thin typed adapter returning a bounded, formula-safe row slice for copy/export flows.
 */
export async function sliceWorkspaceDatasetRows(
  datasetRef: DataWorkspaceDatasetRef,
  params: TableQueryParams,
  sliceOptions: BoundedSliceOptions = {}
): Promise<BoundedSliceResult> {
  return sliceDatasetRows(datasetRef, params, sliceOptions);
}

/**
 * Thin typed adapter running read-only Deep Column Profiling for the Data Dashboard.
 */
export async function profileWorkspaceDatasetColumns(
  datasetRef: DataWorkspaceDatasetRef,
  options: ColumnProfileOptions
): Promise<DatasetColumnProfileReport> {
  return profileDatasetColumns(datasetRef, options);
}

/**
 * Thin typed adapter building deterministic, PII-masked cell-level Issue Annotations.
 */
export async function buildWorkspaceIssueAnnotations(
  datasetRef: DataWorkspaceDatasetRef,
  context: IssueHighlightingContext = {}
): Promise<IssueHighlightingPayload> {
  return buildIssueAnnotations(datasetRef, context);
}

/**
 * Thin typed adapter performing Semantic Type Detection & Correction Planning.
 */
export async function detectAndPlanWorkspaceTypeCorrections(
  datasetRef: DataWorkspaceDatasetRef,
  schemaOrOptions?: SchemaValidationContext | TypeDetectionOptions
): Promise<TypeCorrectionPlanReport> {
  return detectAndPlanTypeCorrections(datasetRef, schemaOrOptions);
}

/**
 * Thin typed adapter executing explicitly approved type correction plan items safely.
 */
export async function executeWorkspaceTypeCorrections(
  datasetRef: DataWorkspaceDatasetRef,
  planItems: readonly TypeCorrectionPlanItem[],
  executionContext: TypeCorrectionExecutionOptions
): Promise<SafeExecutionResult> {
  return executePlannedTypeCorrections(datasetRef, planItems, executionContext);
}

/**
 * Thin typed adapter generating ranked, PII-safe per-column correction recommendations.
 */
export async function recommendWorkspaceColumnCorrections(
  datasetRef: DataWorkspaceDatasetRef,
  context: ColumnCorrectionContext
): Promise<CorrectionRecommendationResult> {
  return recommendColumnCorrections(datasetRef, context);
}

/**
 * Thin typed adapter applying ONLY explicitly approved per-column correction recommendations.
 */
export async function applyWorkspaceColumnCorrections(
  datasetRef: DataWorkspaceDatasetRef,
  recommendationResultOrList:
    | CorrectionRecommendationResult
    | readonly ColumnCorrectionRecommendation[],
  approvalRequest: ColumnCorrectionApprovalRequest
): Promise<ColumnCorrectionApprovalResult> {
  return applyApprovedColumnCorrections(datasetRef, recommendationResultOrList, approvalRequest);
}

/**
 * Thin typed adapter analyzing missing values and duplicate rows.
 */
export async function analyzeWorkspaceMissingAndDuplicates(
  datasetRef: DataWorkspaceDatasetRef,
  options: QualityAnalysisOptions
): Promise<MissingAndDuplicateResponse> {
  return analyzeMissingAndDuplicates(datasetRef, options);
}

/**
 * Thin typed adapter computing reproducible Data Quality Scores and dimension breakdown.
 */
export async function computeWorkspaceQualityScore(
  datasetRef: DataWorkspaceDatasetRef,
  options: QualityAnalysisOptions
): Promise<DataQualityScoreResponse> {
  return computeDataQualityScore(datasetRef, options);
}

/**
 * Thin typed adapter querying append-only quality score history entries.
 */
export async function getWorkspaceQualityHistory(
  scopeKey = 'default-scope'
): Promise<readonly QualityScoreHistoryEntry[]> {
  return getQualityScoreHistory(scopeKey);
}

/**
 * Thin typed adapter recording an immutable quality score history entry.
 */
export async function recordWorkspaceQualityHistory(
  entry: Omit<QualityScoreHistoryEntry, 'entryId' | 'compositeKey'>,
  scopeKey = 'default-scope'
): Promise<QualityScoreHistoryEntry> {
  return recordQualityScoreHistory(entry, scopeKey);
}

/**
 * Thin typed adapter comparing before/after cleaned dataset state and rule run attributions.
 */
export async function compareWorkspaceCleanedState(
  datasetRef: DataWorkspaceDatasetRef,
  options: QualityAnalysisOptions
): Promise<CleanedStateComparisonResponse> {
  return compareCleanedDataState(datasetRef, options);
}

/**
 * Thin typed adapter for cross-dataset, cross-upload, and run-vs-run comparison.
 */
export async function compareWorkspaceDatasets(
  baselineDatasetRef: DataWorkspaceDatasetRef,
  targetDatasetRef: DataWorkspaceDatasetRef,
  options: DatasetComparisonOptions
): Promise<DatasetComparisonResponse> {
  return compareDatasets(baselineDatasetRef, targetDatasetRef, options);
}

/**
 * Thin typed adapter for pre-aggregated interactive chart series payloads and drill-down tokens.
 */
export async function buildWorkspaceInteractiveCharts(
  datasetRef: DataWorkspaceDatasetRef,
  options: InteractiveChartsOptions
): Promise<InteractiveChartsResponse> {
  return buildInteractiveChartPayloads(datasetRef, options);
}

/**
 * Thin typed adapter for grounded, PII-safe AI and heuristic data insights.
 */
export async function generateWorkspaceAiDataInsights(
  datasetRef: DataWorkspaceDatasetRef,
  options: AiDataInsightsOptions
): Promise<AiDataInsightsResult> {
  return generateAiDataInsights(datasetRef, options);
}

/**
 * Thin typed adapter for generating versioned, idempotent profiling report envelopes and artifacts.
 */
export async function generateWorkspaceProfilingReport(
  datasetRef: DataWorkspaceDatasetRef,
  options: ProfilingReportOptions
): Promise<{ report: ProfilingReportEnvelope; artifacts: readonly ProfilingReportArtifact[] }> {
  return generateProfilingReport(datasetRef, options);
}

/**
 * Thin typed adapter for retrieving a non-expired profiling report by ID.
 */
export async function getWorkspaceProfilingReport(
  reportId: string,
  authContext: any
): Promise<ProfilingReportEnvelope> {
  return getProfilingReport(reportId, authContext);
}

/**
 * Thin typed adapter for listing active profiling reports within a tenant scope.
 */
export async function listWorkspaceProfilingReports(
  scope: { tenantId: string; datasetId?: string },
  authContext: any
): Promise<readonly ProfilingReportEnvelope[]> {
  return listProfilingReports(scope, authContext);
}

/**
 * Thin typed adapter for cleaning up expired temporary profiling artifacts.
 */
export function cleanupExpiredWorkspaceProfilingArtifacts(
  nowMs = Date.now()
): ArtifactCleanupResult {
  return cleanupExpiredProfilingArtifacts(nowMs);
}

