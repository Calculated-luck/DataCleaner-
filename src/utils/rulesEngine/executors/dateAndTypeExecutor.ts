import type { RawRow } from '../../../types/pipeline';
import { cleanStructuralText } from '../../cleaningRules';
import type { CellDiffRecord, RuleConfig } from '../types';
import { MISSING_EXECUTOR_NULL_TOKENS } from './missingValueExecutor';
import {
  createEmptyMetricsBucket,
  extractRowId,
  resolveRuleTargetColumns,
  type AnomalyRecord,
  type ExecutorResult,
  type RuleExecutor,
} from './types';

export type DateAmbiguousPolicy =
  | 'DMY'
  | 'dmy'
  | 'MDY'
  | 'mdy'
  | 'YMD'
  | 'ymd'
  | 'strict_reject'
  | 'strict_quarantine'
  | 'iso';

export type DateOutputFormat = 'iso_date' | 'iso_utc_timestamp';
export type TypeErrorPolicy = 'quarantine' | 'reject' | 'nullify' | 'flag_only';

export interface DateAndTypeExecutorParams {
  targetType?: 'integer' | 'float' | 'currency' | 'boolean' | 'date' | 'datetime' | 'enum' | 'string';
  strictMode?: boolean;
  onInvalid?: TypeErrorPolicy;
  // Date options
  dateFormat?: DateOutputFormat;
  ambiguousPolicy?: DateAmbiguousPolicy;
  locale?: DateAmbiguousPolicy;
  defaultSourceOffset?: string; // e.g. '+00:00', '+05:30', '-04:00', 'Z'
  excelSerialDates?: boolean;
  minYear?: number;
  maxYear?: number;
  // Number / Currency options
  roundingMode?: 'reject' | 'round' | 'floor' | 'ceil';
  decimalSeparator?: '.' | ',';
  thousandsSeparator?: ',' | '.' | ' ' | '';
  allowThousandsSeparator?: boolean;
  decimalPrecision?: number;
  allowedCurrencySymbols?: string[];
  extractCurrencyCode?: boolean;
  // Boolean options
  truthyTokens?: string[];
  falsyTokens?: string[];
  // Enum options
  allowedValues?: string[];
  enumMap?: Record<string, string>;
  caseInsensitive?: boolean;
  nullTokens?: string[];
}

const MONTH_MAP: Readonly<Record<string, number>> = {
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

const CURRENCY_SYM_TO_ISO: Readonly<Record<string, string>> = {
  '$': 'USD',
  '€': 'EUR',
  '£': 'GBP',
  '₹': 'INR',
  '¥': 'JPY',
};

const DEFAULT_CURRENCY_CODES = ['USD', 'EUR', 'GBP', 'INR', 'JPY', 'CAD', 'AUD', 'CHF'];

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function isValidCalendarDate(
  year: number,
  month: number,
  day: number,
  minYear = 1800,
  maxYear = 2200
): boolean {
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    year < minYear ||
    year > maxYear ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return false;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day;
}

function parseTimezoneOffsetMinutes(offset: string | undefined): number | null {
  if (!offset) return 0;
  const trimmed = offset.trim().toUpperCase();
  if (trimmed === '' || trimmed === 'Z' || trimmed === 'UTC') return 0;
  const m = /^([+-])(\d{2}):?(\d{2})$/.exec(trimmed);
  if (!m) return null;
  const hh = Number(m[2]);
  const mm = Number(m[3]);
  if (hh > 23 || mm > 59) return null;
  const sign = m[1] === '-' ? -1 : 1;
  return sign * (hh * 60 + mm);
}

export interface ParsedStrictDateResult {
  ok: boolean;
  isoDate?: string;
  isoUtcTimestamp?: string;
  utcMs?: number;
  code?: string;
  reason?: string;
}

/**
 * Pure, host-timezone-independent calendar & timestamp parser.
 * Rejects impossible calendar dates (Feb 30, non-leap Feb 29) and ambiguous
 * slash/dash dates when policy is strict_reject/strict_quarantine.
 */
export function parseStrictCalendarDate(
  raw: string,
  opts: {
    ambiguousPolicy?: DateAmbiguousPolicy;
    defaultSourceOffset?: string;
    excelSerialDates?: boolean;
    minYear?: number;
    maxYear?: number;
  } = {}
): ParsedStrictDateResult {
  const s = cleanStructuralText(raw);
  if (!s) return { ok: false, code: 'EMPTY_DATE', reason: 'Empty date string.' };

  const minY = opts.minYear ?? 1800;
  const maxY = opts.maxYear ?? 2200;
  const policy = (opts.ambiguousPolicy ?? 'strict_reject').toLowerCase();
  const defaultOffsetMin = parseTimezoneOffsetMinutes(opts.defaultSourceOffset) ?? 0;

  // 1. Excel serial date (positive numeric integer or fractional serial)
  if (opts.excelSerialDates && /^\d{1,5}(?:\.\d+)?$/.test(s)) {
    const serial = Number(s);
    if (serial >= 1 && serial <= 109574) {
      const wholeDays = Math.floor(serial);
      if (wholeDays === 60) {
        return {
          ok: false,
          code: 'INVALID_DATE',
          reason: 'Excel serial 60 corresponds to non-existent 1900-02-29.',
        };
      }
      const adjustedSerial = wholeDays < 60 ? wholeDays - 1 : wholeDays - 2;
      const baseMs = Date.UTC(1900, 0, 1);
      const fracMs = Math.round((serial - wholeDays) * 86_400_000);
      const utcMs = baseMs + adjustedSerial * 86_400_000 + fracMs - defaultOffsetMin * 60_000;
      const dt = new Date(utcMs);
      const y = dt.getUTCFullYear();
      if (y < minY || y > maxY) {
        return { ok: false, code: 'INVALID_DATE', reason: `Excel serial date year ${y} out of bounds.` };
      }
      return {
        ok: true,
        isoDate: dt.toISOString().slice(0, 10),
        isoUtcTimestamp: dt.toISOString(),
        utcMs,
      };
    }
  }

  // 2. Full ISO-8601 timestamp with optional time & offset
  const isoTsMatch =
    /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?\s*(Z|[+-]\d{2}:?\d{2})?)?$/.exec(
      s
    );
  if (isoTsMatch) {
    const y = Number(isoTsMatch[1]);
    const m = Number(isoTsMatch[2]);
    const d = Number(isoTsMatch[3]);
    if (!isValidCalendarDate(y, m, d, minY, maxY)) {
      return {
        ok: false,
        code: 'INVALID_DATE',
        reason: `Impossible calendar date "${s}".`,
      };
    }
    const hr = isoTsMatch[4] !== undefined ? Number(isoTsMatch[4]) : 0;
    const min = isoTsMatch[5] !== undefined ? Number(isoTsMatch[5]) : 0;
    const sec = isoTsMatch[6] !== undefined ? Number(isoTsMatch[6]) : 0;
    const msStr = isoTsMatch[7] ? isoTsMatch[7].slice(0, 3).padEnd(3, '0') : '0';
    const ms = Number(msStr);
    if (hr > 23 || min > 59 || sec > 59) {
      return { ok: false, code: 'INVALID_DATE', reason: `Invalid time component in "${s}".` };
    }
    const explicitOffset = isoTsMatch[8];
    const offsetMin = explicitOffset
      ? parseTimezoneOffsetMinutes(explicitOffset)
      : defaultOffsetMin;
    if (offsetMin === null) {
      return { ok: false, code: 'INVALID_DATE', reason: `Invalid timezone offset in "${s}".` };
    }
    const utcMs = Date.UTC(y, m - 1, d, hr, min, sec, ms) - offsetMin * 60_000;
    const dt = new Date(utcMs);
    return {
      ok: true,
      isoDate: `${y}-${pad2(m)}-${pad2(d)}`,
      isoUtcTimestamp: dt.toISOString(),
      utcMs,
    };
  }

  // 3. YMD with slashes (YYYY/MM/DD)
  const ymdSlash = /^(\d{4})[/](\d{1,2})[/](\d{1,2})$/.exec(s);
  if (ymdSlash) {
    const y = Number(ymdSlash[1]);
    const m = Number(ymdSlash[2]);
    const d = Number(ymdSlash[3]);
    if (!isValidCalendarDate(y, m, d, minY, maxY)) {
      return { ok: false, code: 'INVALID_DATE', reason: `Impossible calendar date "${s}".` };
    }
    const utcMs = Date.UTC(y, m - 1, d) - defaultOffsetMin * 60_000;
    return {
      ok: true,
      isoDate: `${y}-${pad2(m)}-${pad2(d)}`,
      isoUtcTimestamp: new Date(utcMs).toISOString(),
      utcMs,
    };
  }

  // 4. Named month: DD-Mon-YYYY or DD Mon YYYY
  const dMonY = /^(\d{1,2})[\s\-/]+([A-Za-z]+)[\s\-/,]+(\d{2,4})$/.exec(s);
  if (dMonY) {
    const d = Number(dMonY[1]);
    const m = MONTH_MAP[dMonY[2].toLowerCase()];
    let y = Number(dMonY[3]);
    if (y < 100) y += y >= 70 ? 1900 : 2000;
    if (!m || !isValidCalendarDate(y, m, d, minY, maxY)) {
      return { ok: false, code: 'INVALID_DATE', reason: `Invalid calendar date "${s}".` };
    }
    const utcMs = Date.UTC(y, m - 1, d) - defaultOffsetMin * 60_000;
    return {
      ok: true,
      isoDate: `${y}-${pad2(m)}-${pad2(d)}`,
      isoUtcTimestamp: new Date(utcMs).toISOString(),
      utcMs,
    };
  }

  // 5. Named month first: Mon DD, YYYY
  const monDY = /^([A-Za-z]+)[\s\-/]+(\d{1,2})[\s\-/,]+(\d{2,4})$/.exec(s);
  if (monDY) {
    const m = MONTH_MAP[monDY[1].toLowerCase()];
    const d = Number(monDY[2]);
    let y = Number(monDY[3]);
    if (y < 100) y += y >= 70 ? 1900 : 2000;
    if (!m || !isValidCalendarDate(y, m, d, minY, maxY)) {
      return { ok: false, code: 'INVALID_DATE', reason: `Invalid calendar date "${s}".` };
    }
    const utcMs = Date.UTC(y, m - 1, d) - defaultOffsetMin * 60_000;
    return {
      ok: true,
      isoDate: `${y}-${pad2(m)}-${pad2(d)}`,
      isoUtcTimestamp: new Date(utcMs).toISOString(),
      utcMs,
    };
  }

  // 6. Numeric AA/BB/YYYY or AA-BB-YYYY
  const numeric = /^(\d{1,2})[/\-](\d{1,2})[/\-](\d{2,4})$/.exec(s);
  if (numeric) {
    const a = Number(numeric[1]);
    const b = Number(numeric[2]);
    let y = Number(numeric[3]);
    if (y < 100) y += y >= 70 ? 1900 : 2000;

    if (a > 12 && b <= 12) {
      if (!isValidCalendarDate(y, b, a, minY, maxY)) {
        return { ok: false, code: 'INVALID_DATE', reason: `Invalid calendar date "${s}".` };
      }
      const utcMs = Date.UTC(y, b - 1, a) - defaultOffsetMin * 60_000;
      return {
        ok: true,
        isoDate: `${y}-${pad2(b)}-${pad2(a)}`,
        isoUtcTimestamp: new Date(utcMs).toISOString(),
        utcMs,
      };
    }

    if (b > 12 && a <= 12) {
      if (!isValidCalendarDate(y, a, b, minY, maxY)) {
        return { ok: false, code: 'INVALID_DATE', reason: `Invalid calendar date "${s}".` };
      }
      const utcMs = Date.UTC(y, a - 1, b) - defaultOffsetMin * 60_000;
      return {
        ok: true,
        isoDate: `${y}-${pad2(a)}-${pad2(b)}`,
        isoUtcTimestamp: new Date(utcMs).toISOString(),
        utcMs,
      };
    }

    if (a <= 12 && b <= 12) {
      if (policy === 'dmy') {
        if (!isValidCalendarDate(y, b, a, minY, maxY)) {
          return { ok: false, code: 'INVALID_DATE', reason: `Invalid DMY date "${s}".` };
        }
        const utcMs = Date.UTC(y, b - 1, a) - defaultOffsetMin * 60_000;
        return {
          ok: true,
          isoDate: `${y}-${pad2(b)}-${pad2(a)}`,
          isoUtcTimestamp: new Date(utcMs).toISOString(),
          utcMs,
        };
      }
      if (policy === 'mdy') {
        if (!isValidCalendarDate(y, a, b, minY, maxY)) {
          return { ok: false, code: 'INVALID_DATE', reason: `Invalid MDY date "${s}".` };
        }
        const utcMs = Date.UTC(y, a - 1, b) - defaultOffsetMin * 60_000;
        return {
          ok: true,
          isoDate: `${y}-${pad2(a)}-${pad2(b)}`,
          isoUtcTimestamp: new Date(utcMs).toISOString(),
          utcMs,
        };
      }
      return {
        ok: false,
        code: 'AMBIGUOUS_DATE',
        reason: `Ambiguous date "${s}" under policy "${policy}".`,
      };
    }

    return { ok: false, code: 'INVALID_DATE', reason: `Invalid calendar date "${s}".` };
  }

  return { ok: false, code: 'INVALID_DATE', reason: `Unrecognized date value "${s}".` };
}

function parseStrictNumericString(
  cleaned: string,
  decimalSep: '.' | ',',
  thousandsSep: ',' | '.' | ' ' | ''
): { ok: true; num: number } | { ok: false; reason: string } {
  let s = cleaned;
  if (thousandsSep) {
    const escapedT = thousandsSep.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const decEsc = decimalSep === '.' ? '\\.' : ',';
    const groupedRe = new RegExp(
      `^-?\\d{1,3}(?:${escapedT}\\d{3})+(?:${decEsc}\\d+)?$`
    );
    if (groupedRe.test(s)) {
      s = s.split(thousandsSep).join('');
    }
  }
  if (decimalSep === ',') {
    if (s.includes('.')) {
      return { ok: false, reason: `Unexpected "." in comma-decimal number "${cleaned}".` };
    }
    s = s.replace(',', '.');
  }
  if (!/^-?\d+(?:\.\d+)?$/.test(s)) {
    return { ok: false, reason: `Invalid numeric token "${cleaned}".` };
  }
  const num = Number(s);
  if (!Number.isFinite(num)) {
    return { ok: false, reason: `Non-finite numeric value "${cleaned}".` };
  }
  return { ok: true, num };
}

function parseStrictCurrencyValue(
  cleaned: string,
  params: DateAndTypeExecutorParams
): { ok: true; formatted: string; currencyCode?: string } | { ok: false; reason: string } {
  const allowedSymbols = params.allowedCurrencySymbols ?? ['$', '€', '£', '₹', '¥'];
  // Detect conflicting multiple distinct symbols or ISO codes (e.g. "$100 EUR" or "USD 50 GBP")
  const foundSymbols = Array.from(
    new Set(Array.from(cleaned).filter((ch) => ch in CURRENCY_SYM_TO_ISO))
  );
  const isoMatches = Array.from(
    new Set(
      (cleaned.toUpperCase().match(/\b(?:USD|EUR|GBP|INR|JPY|CAD|AUD|CHF)\b/g) ?? [])
    )
  );
  if (foundSymbols.length > 1 || isoMatches.length > 1) {
    return { ok: false, reason: `Conflicting currency indicators in "${cleaned}".` };
  }
  if (foundSymbols.length === 1 && isoMatches.length === 1) {
    const symIso = CURRENCY_SYM_TO_ISO[foundSymbols[0]];
    if (symIso !== isoMatches[0]) {
      return {
        ok: false,
        reason: `Mismatched currency symbol (${symIso}) and ISO code (${isoMatches[0]}) in "${cleaned}".`,
      };
    }
  }

  let body = cleaned;
  let capturedIso: string | undefined;

  if (foundSymbols.length === 1) {
    const sym = foundSymbols[0];
    if (!allowedSymbols.includes(sym)) {
      return { ok: false, reason: `Disallowed currency symbol "${sym}".` };
    }
    capturedIso = CURRENCY_SYM_TO_ISO[sym];
    body = body.split(sym).join('').trim();
  }
  if (isoMatches.length === 1) {
    capturedIso = isoMatches[0];
    const isoRe = new RegExp(`\\b${isoMatches[0]}\\b`, 'gi');
    body = body.replace(isoRe, '').trim();
  }
  // Reject unknown currency letters remaining
  const trailingWord = /[A-Za-z]{2,}/.exec(body);
  if (trailingWord && !DEFAULT_CURRENCY_CODES.includes(trailingWord[0].toUpperCase())) {
    return { ok: false, reason: `Unsupported currency or non-numeric token "${cleaned}".` };
  }

  const decimalSep = params.decimalSeparator ?? '.';
  const thousandsSep =
    params.thousandsSeparator !== undefined
      ? params.thousandsSeparator
      : params.allowThousandsSeparator === false
      ? ''
      : decimalSep === ','
      ? '.'
      : ',';
  const parsed = parseStrictNumericString(body, decimalSep, thousandsSep);
  if (!parsed.ok) return { ok: false, reason: parsed.reason };

  const formatted =
    typeof params.decimalPrecision === 'number' && Number.isFinite(params.decimalPrecision)
      ? parsed.num.toFixed(Math.max(0, Math.min(8, Math.floor(params.decimalPrecision))))
      : String(parsed.num);

  return { ok: true, formatted, currencyCode: capturedIso };
}

export const dateAndTypeExecutor: RuleExecutor<DateAndTypeExecutorParams> = {
  id: 'date_and_type_executor',
  category: 'type_coercion',
  description:
    'Strict date/timestamp parser (timezone-safe, leap-year aware, Excel serial optional) and type coercion executor for integer, float, boolean, currency, and enum.',

  execute(
    rule: RuleConfig & { params: DateAndTypeExecutorParams },
    rows: readonly RawRow[],
    context
  ): ExecutorResult {
    const params = rule.params ?? {};
    const targetType = params.targetType ?? 'string';
    const strictMode = params.strictMode !== false;
    const onInvalid: TypeErrorPolicy =
      params.onInvalid ?? (strictMode ? 'quarantine' : 'flag_only');

    const nullTokenSet = new Set(
      (params.nullTokens && params.nullTokens.length > 0
        ? params.nullTokens
        : MISSING_EXECUTOR_NULL_TOKENS
      ).map((t) => t.trim().toLowerCase())
    );

    const truthySet = new Set(
      (params.truthyTokens && params.truthyTokens.length > 0
        ? params.truthyTokens
        : ['true', '1', 'yes', 'y', 't']
      ).map((t) => t.trim().toLowerCase())
    );
    const falsySet = new Set(
      (params.falsyTokens && params.falsyTokens.length > 0
        ? params.falsyTokens
        : ['false', '0', 'no', 'n', 'f']
      ).map((t) => t.trim().toLowerCase())
    );

    const workingRows: RawRow[] = rows.map((r) => ({
      sourceRow: r.sourceRow,
      values: r?.values && typeof r.values === 'object' ? { ...r.values } : {},
    }));
    const targetCols = resolveRuleTargetColumns(workingRows, rule);

    const cellDiffs: CellDiffRecord[] = [];
    const anomalies: AnomalyRecord[] = [];
    const rowErrors: Array<{ sourceRow: number; message: string }> = [];
    const matchedRowSet = new Set<number>();
    const blockedRowSet = new Set<number>();
    const erroredRowSet = new Set<number>();
    const metrics = createEmptyMetricsBucket();

    let modifiedCells = 0;
    let unchangedCells = 0;
    let anomalySeq = 0;

    for (let rowIdx = 0; rowIdx < workingRows.length; rowIdx++) {
      const row = workingRows[rowIdx];
      const rowId = extractRowId(row, rowIdx);

      for (const col of targetCols) {
        const before = String(row.values[col] ?? '');
        const cleaned = cleanStructuralText(before);

        if (cleaned === '' || nullTokenSet.has(cleaned.toLowerCase())) {
          unchangedCells += 1;
          cellDiffs.push({
            sourceRow: row.sourceRow,
            column: col,
            ruleId: rule.ruleId,
            category: rule.category,
            status: 'unchanged',
            beforeValue: before,
            afterValue: before,
          });
          continue;
        }

        let coercedValue: string | null = null;
        let reasonCode: string | undefined;
        let reason: string | undefined;
        let failCode = 'INVALID_TYPE';

        if (targetType === 'date' || targetType === 'datetime') {
          const parsed = parseStrictCalendarDate(cleaned, {
            ambiguousPolicy: params.ambiguousPolicy ?? params.locale ?? 'strict_reject',
            defaultSourceOffset: params.defaultSourceOffset,
            excelSerialDates: params.excelSerialDates,
            minYear: params.minYear,
            maxYear: params.maxYear,
          });
          if (parsed.ok) {
            const fmt =
              params.dateFormat ??
              (targetType === 'datetime' ? 'iso_utc_timestamp' : 'iso_date');
            coercedValue =
              fmt === 'iso_utc_timestamp' ? parsed.isoUtcTimestamp! : parsed.isoDate!;
            reasonCode = targetType === 'datetime' ? 'COERCED_DATETIME' : 'FORMAT_DATE';
            reason = `Canonicalized date to ${fmt}.`;
          } else {
            failCode = parsed.code ?? 'INVALID_DATE';
            reason = parsed.reason ?? `Invalid ${targetType} "${cleaned}".`;
          }
        } else if (targetType === 'integer') {
          const thousandsSep =
            params.thousandsSeparator !== undefined
              ? params.thousandsSeparator
              : params.allowThousandsSeparator === false
              ? ''
              : ',';
          const decimalSep = params.decimalSeparator ?? '.';
          const parsed = parseStrictNumericString(cleaned, decimalSep, thousandsSep);
          if (!parsed.ok) {
            reason = parsed.reason;
          } else {
            let n = parsed.num;
            if (!Number.isInteger(n)) {
              const mode = params.roundingMode ?? 'reject';
              if (mode === 'round') n = Math.round(n);
              else if (mode === 'floor') n = Math.floor(n);
              else if (mode === 'ceil') n = Math.ceil(n);
              else {
                reason = `Expected integer without fractional component, got "${cleaned}".`;
              }
            }
            if (!reason) {
              if (!Number.isSafeInteger(n)) {
                reason = `Integer overflow or unsafe integer "${cleaned}".`;
              } else {
                coercedValue = String(Object.is(n, -0) ? 0 : n);
                reasonCode = 'COERCED_INTEGER';
                reason = 'Coerced to canonical integer.';
              }
            }
          }
        } else if (targetType === 'float') {
          const decimalSep = params.decimalSeparator ?? '.';
          const thousandsSep =
            params.thousandsSeparator !== undefined
              ? params.thousandsSeparator
              : params.allowThousandsSeparator === false
              ? ''
              : decimalSep === ','
              ? '.'
              : ',';
          const parsed = parseStrictNumericString(cleaned, decimalSep, thousandsSep);
          if (!parsed.ok) {
            reason = parsed.reason;
          } else {
            coercedValue =
              typeof params.decimalPrecision === 'number'
                ? parsed.num.toFixed(Math.max(0, Math.min(8, Math.floor(params.decimalPrecision))))
                : String(parsed.num);
            reasonCode = 'COERCED_FLOAT';
            reason = 'Coerced to canonical float.';
          }
        } else if (targetType === 'currency') {
          const parsed = parseStrictCurrencyValue(cleaned, params);
          if (!parsed.ok) {
            reason = parsed.reason;
          } else {
            coercedValue = parsed.formatted;
            reasonCode = 'COERCED_CURRENCY';
            reason = parsed.currencyCode
              ? `Coerced currency (${parsed.currencyCode}) to numeric value.`
              : 'Coerced currency amount.';
          }
        } else if (targetType === 'boolean') {
          const low = cleaned.toLowerCase();
          if (truthySet.has(low)) {
            coercedValue = 'true';
            reasonCode = 'COERCED_BOOLEAN';
            reason = 'Mapped truthy token to "true".';
          } else if (falsySet.has(low)) {
            coercedValue = 'false';
            reasonCode = 'COERCED_BOOLEAN';
            reason = 'Mapped falsy token to "false".';
          } else {
            reason = `Unrecognized boolean token "${cleaned}".`;
          }
        } else if (targetType === 'enum') {
          const caseInsensitive = params.caseInsensitive !== false;
          const enumMap = params.enumMap ?? {};
          let resolved: string | undefined;
          if (caseInsensitive) {
            const low = cleaned.toLowerCase();
            for (const [k, v] of Object.entries(enumMap)) {
              if (k.trim().toLowerCase() === low) {
                resolved = v;
                break;
              }
            }
            if (resolved === undefined && Array.isArray(params.allowedValues)) {
              resolved = params.allowedValues.find((v) => v.trim().toLowerCase() === low);
            }
          } else {
            if (cleaned in enumMap) resolved = enumMap[cleaned];
            else if (params.allowedValues?.includes(cleaned)) resolved = cleaned;
          }

          if (resolved !== undefined) {
            coercedValue = resolved;
            reasonCode = 'COERCED_ENUM';
            reason = 'Mapped enum value to canonical token.';
          } else {
            failCode = 'SCHEMA_MISMATCH';
            reason = `Value "${cleaned}" is not in allowed enum vocabulary.`;
          }
        } else {
          coercedValue = cleaned;
          reasonCode = 'COERCED_STRING';
          reason = 'Normalized string value.';
        }

        if (coercedValue !== null) {
          const changed = coercedValue !== before;
          if (changed) {
            row.values[col] = coercedValue;
            modifiedCells += 1;
            matchedRowSet.add(row.sourceRow);
          } else {
            unchangedCells += 1;
          }
          cellDiffs.push({
            sourceRow: row.sourceRow,
            column: col,
            ruleId: rule.ruleId,
            category: rule.category,
            status: changed ? 'modified' : 'unchanged',
            beforeValue: before,
            afterValue: coercedValue,
            reasonCode: changed ? reasonCode : undefined,
            reason: changed ? reason : undefined,
          });
          continue;
        }

        // Handle unparseable / ambiguous failure according to onInvalid
        metrics.typeMismatches += 1;
        const safeObs = context.redactValue ? context.redactValue(before, col) : before;

        if (onInvalid === 'nullify') {
          row.values[col] = '';
          modifiedCells += 1;
          matchedRowSet.add(row.sourceRow);
          cellDiffs.push({
            sourceRow: row.sourceRow,
            column: col,
            ruleId: rule.ruleId,
            category: rule.category,
            status: before !== '' ? 'modified' : 'unchanged',
            beforeValue: before,
            afterValue: '',
            reasonCode: failCode,
            reason,
          });
        } else if (onInvalid === 'flag_only') {
          metrics.flaggedCells += 1;
          unchangedCells += 1;
          anomalySeq += 1;
          anomalies.push({
            anomalyId: `anom-${rule.ruleId}-${anomalySeq}`,
            ruleId: rule.ruleId,
            column: col,
            rowIndex: rowIdx,
            rowId,
            detector: 'regex',
            actionTaken: 'flag_only',
            reasonCode: failCode,
            message: reason ?? 'Unparseable type value.',
            observedValue: safeObs,
            beforeValue: safeObs,
            afterValue: safeObs,
          });
          cellDiffs.push({
            sourceRow: row.sourceRow,
            column: col,
            ruleId: rule.ruleId,
            category: rule.category,
            status: 'unchanged',
            beforeValue: before,
            afterValue: before,
            reasonCode: failCode,
            reason,
          });
        } else if (onInvalid === 'reject') {
          erroredRowSet.add(row.sourceRow);
          matchedRowSet.add(row.sourceRow);
          rowErrors.push({ sourceRow: row.sourceRow, message: reason ?? 'Strict type coercion rejected value.' });
          cellDiffs.push({
            sourceRow: row.sourceRow,
            column: col,
            ruleId: rule.ruleId,
            category: rule.category,
            status: 'errored',
            beforeValue: before,
            afterValue: before,
            reasonCode: failCode,
            reason,
          });
        } else {
          // quarantine
          blockedRowSet.add(row.sourceRow);
          matchedRowSet.add(row.sourceRow);
          cellDiffs.push({
            sourceRow: row.sourceRow,
            column: col,
            ruleId: rule.ruleId,
            category: rule.category,
            status: 'blocked',
            beforeValue: before,
            afterValue: before,
            reasonCode: failCode,
            reason,
          });
        }
      }
    }

    metrics.quarantinedRows = blockedRowSet.size + erroredRowSet.size;
    metrics.validRows = Math.max(0, workingRows.length - metrics.quarantinedRows);

    return {
      evaluation: {
        ruleId: rule.ruleId,
        category: rule.category,
        evaluatedRows: workingRows.length,
        matchedRows: matchedRowSet.size,
        modifiedCells,
        skippedRows: 0,
        unchangedCells,
        blockedRows: blockedRowSet.size,
        erroredRows: erroredRowSet.size,
        cellDiffs,
        rowErrors,
        blockedSourceRows: Array.from(blockedRowSet),
        skippedSourceRows: [],
      },
      nextRows: workingRows,
      imputations: [],
      droppedRows: [],
      duplicateGroups: [],
      anomalies,
      metrics,
    };
  },
};
