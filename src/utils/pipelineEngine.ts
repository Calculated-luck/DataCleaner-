import type {
  AuditEvent,
  CellIssue,
  CleaningRuleConfig,
  ColumnDataType,
  ColumnProfile,
  ColumnSchemaRule,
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

/**
 * Human-in-the-loop review validation for a manually edited row.
 */
export function validateSingleRowValues(
  headers: string[],
  values: Record<string, string>,
  schema: ColumnSchemaRule[],
  rules: CleaningRuleConfig
): CellIssue[] {
  const issues: CellIssue[] = [];
  for (const column of headers) {
    const colRule = schema.find((s) => s.column === column);
    const val = (values[column] ?? '').trim();
    if (!val || isNullToken(val)) {
      if (colRule?.required) {
        issues.push({
          column,
          code: 'MISSING_REQUIRED',
          severity: 'warning',
          rawValue: val,
          message: `Required field "${column}" is missing.`,
          autoFixable: false,
        });
      }
      continue;
    }
    if (!colRule) continue;

    if (colRule.expectedType === 'integer' || colRule.expectedType === 'number') {
      const num = Number(val);
      if (!Number.isFinite(num) || (colRule.expectedType === 'integer' && !Number.isInteger(num))) {
        issues.push({
          column,
          code: 'INVALID_TYPE',
          severity: 'invalid',
          rawValue: val,
          message: `Expected ${colRule.expectedType}.`,
          autoFixable: false,
        });
      } else if (colRule.min !== undefined && num < colRule.min) {
        issues.push({
          column,
          code: 'OUT_OF_RANGE',
          severity: 'invalid',
          rawValue: val,
          message: `Must be ≥ ${colRule.min}.`,
          autoFixable: false,
        });
      } else if (colRule.max !== undefined && num > colRule.max) {
        issues.push({
          column,
          code: 'OUT_OF_RANGE',
          severity: 'invalid',
          rawValue: val,
          message: `Must be ≤ ${colRule.max}.`,
          autoFixable: false,
        });
      }
    } else if (colRule.expectedType === 'date') {
      const parsed = parseDateValue(val, rules.dateDisambiguation);
      if (parsed.kind === 'ambiguous') {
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
        message: 'Enter a valid email address.',
        autoFixable: false,
      });
    }
  }
  return issues;
}

export function applyHumanReviewDecision(
  row: ProcessedRow,
  action: HumanActionType,
  note: string,
  editedValues: Record<string, string> | null,
  headers: string[],
  schema: ColumnSchemaRule[],
  rules: CleaningRuleConfig
): { updatedRow: ProcessedRow; newEvents: AuditEvent[] } {
  const timestamp = new Date().toISOString();
  const newEvents: AuditEvent[] = [];

  if (action === 'exclude') {
    newEvents.push({
      id: `EV-H-${Date.now().toString(36).toUpperCase()}`,
      timestamp,
      sourceRow: row.sourceRow,
      column: '*',
      ruleId: 'HUMAN_REVIEW',
      ruleVersion: rules.version,
      actor: 'human-review',
      action: 'HUMAN_EXCLUDE',
      beforeValue: row.status,
      afterValue: 'excluded',
      reason: note.trim() || 'Manually excluded during human review.',
      statusAfter: 'excluded',
    });
    return {
      updatedRow: {
        ...row,
        status: 'excluded',
        humanDecision: {
          action: 'exclude',
          note: note.trim() || 'Excluded during review',
          timestamp,
        },
      },
      newEvents,
    };
  }

  if (action === 'keep_as_is') {
    newEvents.push({
      id: `EV-H-${Date.now().toString(36).toUpperCase()}`,
      timestamp,
      sourceRow: row.sourceRow,
      column: '*',
      ruleId: 'HUMAN_REVIEW',
      ruleVersion: rules.version,
      actor: 'human-review',
      action: 'HUMAN_KEEP',
      beforeValue: row.reasonCodes.join(', ') || 'quarantined',
      afterValue: 'approved_override',
      reason: note.trim() || 'Approved as-is by human reviewer.',
      statusAfter: 'approved_override',
    });
    return {
      updatedRow: {
        ...row,
        status: 'approved_override',
        humanDecision: {
          action: 'keep_as_is',
          note: note.trim() || 'Kept as-is after review',
          timestamp,
        },
      },
      newEvents,
    };
  }

  // 'correct'
  const prevValues = { ...row.cleanedValues };
  const nextValues = editedValues ? { ...editedValues } : { ...row.cleanedValues };
  // Log every cell changed
  headers.forEach((h, idx) => {
    const before = prevValues[h] ?? '';
    const after = nextValues[h] ?? '';
    if (before !== after) {
      newEvents.push({
        id: `EV-H-${Date.now().toString(36).toUpperCase()}-${idx}`,
        timestamp,
        sourceRow: row.sourceRow,
        column: h,
        ruleId: 'HUMAN_REVIEW',
        ruleVersion: rules.version,
        actor: 'human-review',
        action: 'HUMAN_CORRECT',
        beforeValue: before,
        afterValue: after,
        reason: note.trim() || 'Corrected manually during quarantine review.',
        statusAfter: 'cleaned',
      });
    }
  });

  if (newEvents.length === 0) {
    newEvents.push({
      id: `EV-H-${Date.now().toString(36).toUpperCase()}`,
      timestamp,
      sourceRow: row.sourceRow,
      column: '*',
      ruleId: 'HUMAN_REVIEW',
      ruleVersion: rules.version,
      actor: 'human-review',
      action: 'HUMAN_CORRECT',
      beforeValue: 'quarantined',
      afterValue: 'cleaned',
      reason: note.trim() || 'Validated and promoted to cleaned dataset.',
      statusAfter: 'cleaned',
    });
  }

  const remainingIssues = validateSingleRowValues(headers, nextValues, schema, rules);
  return {
    updatedRow: {
      ...row,
      status: remainingIssues.length === 0 ? 'cleaned' : 'approved_override',
      cleanedValues: nextValues,
      issues: remainingIssues,
      reasonCodes: remainingIssues.map((i) => i.code),
      humanDecision: {
        action: 'correct',
        note: note.trim() || 'Corrected and verified',
        timestamp,
        previousValues: prevValues,
      },
    },
    newEvents,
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
    action: 'HUMAN_KEEP',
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
