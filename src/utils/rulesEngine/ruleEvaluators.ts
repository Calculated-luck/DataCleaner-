import type { RawRow } from '../../types/pipeline';
import {
  cleanStructuralText,
  DEFAULT_NULL_TOKENS,
  normalizeUnicodeNfc,
  stripBomAndControlChars,
} from '../cleaningRules';
import { parseDateValue } from '../pipelineEngine';
import type {
  CellDiffRecord,
  RuleConfig,
  RuleEvaluationResult,
  RuleExecutionPlan,
} from './types';

export const MAX_SAFE_REGEX_LENGTH = 256;

export interface SafeRegexCheckResult {
  safe: boolean;
  reason?: string;
  regex?: RegExp;
}

/**
 * Guards against catastrophic backtracking (ReDoS) by validating pattern length,
 * syntax, nested quantifiers (e.g. `(a+)+`, `(.*)*`), overlapping alternations
 * under repetition, and quantified backreferences.
 */
export function validateSafeRegexPattern(pattern: string): SafeRegexCheckResult {
  if (typeof pattern !== 'string' || pattern.length === 0) {
    return { safe: false, reason: 'Regex pattern must be a non-empty string.' };
  }
  if (pattern.length > MAX_SAFE_REGEX_LENGTH) {
    return {
      safe: false,
      reason: `Regex pattern exceeds maximum allowed length of ${MAX_SAFE_REGEX_LENGTH} characters.`,
    };
  }

  // Detect quantified groups containing inner quantifiers: ( ... + ... )+ or ( ... * ... ){m,n}
  const nestedQuantifierRe = /\((?:[^()\\]|\\.)*[+*?{](?:[^()\\]|\\.)*\)[+*{]/;
  if (nestedQuantifierRe.test(pattern)) {
    return {
      safe: false,
      reason: 'Regex contains nested quantifiers that can cause catastrophic backtracking (ReDoS).',
    };
  }

  // Detect consecutive quantifiers like a++ or a+*
  if (/[+*}]\s*[+*?{]/.test(pattern)) {
    return {
      safe: false,
      reason: 'Regex contains adjacent quantifiers.',
    };
  }

  // Detect quantified alternation groups with wildcards or overlapping branches like (a|ab)+ or (.*|x)+
  const altRepeatedRe = /\((?:[^()\\]|\\.)*\|(?:[^()\\]|\\.)*\)[+*{]/;
  if (altRepeatedRe.test(pattern)) {
    return {
      safe: false,
      reason: 'Regex contains repeated alternation group prone to exponential backtracking.',
    };
  }

  // Reject backreferences combined with repetition
  if (/\\[1-9][+*{]?/.test(pattern)) {
    return {
      safe: false,
      reason: 'Regex backreferences are disallowed for deterministic bounded execution.',
    };
  }

  try {
    const regex = new RegExp(pattern);
    return { safe: true, regex };
  } catch (err) {
    return {
      safe: false,
      reason: err instanceof Error ? err.message : 'Invalid regular expression syntax.',
    };
  }
}

export function safeRegexTest(pattern: string, value: string): { matched: boolean; error?: string } {
  const check = validateSafeRegexPattern(pattern);
  if (!check.safe || !check.regex) {
    return { matched: false, error: check.reason ?? 'Unsafe regex pattern.' };
  }
  const boundedInput = value.length > 4096 ? value.slice(0, 4096) : value;
  return { matched: check.regex.test(boundedInput) };
}

function resolveTargetColumns(rows: readonly RawRow[], rule: RuleConfig): string[] {
  const headerSet = new Set<string>();
  for (const r of rows) {
    if (r?.values && typeof r.values === 'object') {
      Object.keys(r.values).forEach((k) => headerSet.add(k));
    }
  }
  if (rule.targetFields.includes('*')) {
    return Array.from(headerSet);
  }
  return rule.targetFields.filter((f) => typeof f === 'string' && f.trim().length > 0);
}

function toTitleCase(input: string): string {
  return input
    .toLowerCase()
    .split(/\s+/)
    .map((w) =>
      w
        .split('-')
        .map((p) => (p ? p[0].toUpperCase() + p.slice(1) : ''))
        .join('-')
    )
    .join(' ');
}

function normalizeNullTokenList(raw: unknown): Set<string> {
  if (Array.isArray(raw) && raw.length > 0) {
    return new Set(raw.map((v) => String(v ?? '').trim().toLowerCase()));
  }
  return new Set(DEFAULT_NULL_TOKENS);
}

function evaluateFormattingCell(
  rawValue: string,
  params: Record<string, unknown>
): { value: string; reasonCode?: string; reason?: string } {
  let next = rawValue;
  const unicodeNormalize = params.unicodeNormalize !== false;
  const trimWhitespace = params.trimWhitespace !== false;
  const collapseWhitespace = params.collapseWhitespace !== false;
  const stripPunctuation = params.stripPunctuation === true;
  const stripPrefix = typeof params.stripPrefix === 'string' ? params.stripPrefix : '';
  const stripSuffix = typeof params.stripSuffix === 'string' ? params.stripSuffix : '';
  const casingMode = typeof params.casingMode === 'string' ? params.casingMode : 'preserve';

  if (unicodeNormalize) {
    next = normalizeUnicodeNfc(stripBomAndControlChars(next));
  }
  if (trimWhitespace) {
    next = next.trim();
  }
  if (collapseWhitespace) {
    next = next.replace(/\s+/g, ' ');
    if (trimWhitespace) next = next.trim();
  }
  if (stripPrefix && next.startsWith(stripPrefix)) {
    next = next.slice(stripPrefix.length);
  }
  if (stripSuffix && next.endsWith(stripSuffix)) {
    next = next.slice(0, next.length - stripSuffix.length);
  }
  if (stripPunctuation) {
    next = next.replace(/^[^\w\s]+|[^\w\s]+$/g, '');
  }
  if (casingMode === 'lower_case') next = next.toLowerCase();
  else if (casingMode === 'upper_case') next = next.toUpperCase();
  else if (casingMode === 'title_case' && next) next = toTitleCase(next);

  if (next !== rawValue) {
    return { value: next, reasonCode: 'FORMATTING_NORMALIZED', reason: 'Applied formatting cleanup.' };
  }
  return { value: next };
}

function evaluateMissingValuesCell(
  rawValue: string,
  params: Record<string, unknown>
): {
  status: 'unchanged' | 'modified' | 'blocked' | 'skipped';
  value: string;
  reasonCode?: string;
  reason?: string;
} {
  const tokens = normalizeNullTokenList(params.nullTokens);
  const policy = typeof params.policy === 'string' ? params.policy : 'standardize_empty';
  const fillValue = typeof params.fillValue === 'string' ? params.fillValue : '';
  const standardizeEmpty = params.standardizeEmpty !== false;

  const trimmed = cleanStructuralText(rawValue);
  const isMissing = trimmed === '' || tokens.has(trimmed.toLowerCase());
  if (!isMissing) {
    return { status: 'unchanged', value: rawValue };
  }

  if (policy === 'preserve') {
    return { status: 'unchanged', value: rawValue };
  }
  if (policy === 'drop_row') {
    return {
      status: 'skipped',
      value: rawValue,
      reasonCode: 'MISSING_VALUE_SKIP',
      reason: 'Missing value matched drop_row policy.',
    };
  }
  if (policy === 'flag_quarantine') {
    return {
      status: 'blocked',
      value: standardizeEmpty ? '' : rawValue,
      reasonCode: 'MISSING_REQUIRED',
      reason: 'Missing value flagged for quarantine.',
    };
  }
  if (policy === 'fill_default') {
    return {
      status: fillValue !== rawValue ? 'modified' : 'unchanged',
      value: fillValue,
      reasonCode: fillValue !== rawValue ? 'MISSING_FILLED' : undefined,
      reason: fillValue !== rawValue ? `Filled missing value with "${fillValue}".` : undefined,
    };
  }

  // standardize_empty
  if (rawValue !== '') {
    return {
      status: 'modified',
      value: '',
      reasonCode: 'NULL_TOKEN',
      reason: 'Standardized null token to empty string.',
    };
  }
  return { status: 'unchanged', value: rawValue };
}

function evaluateTypeCoercionCell(
  rawValue: string,
  params: Record<string, unknown>
): {
  status: 'unchanged' | 'modified' | 'blocked';
  value: string;
  reasonCode?: string;
  reason?: string;
} {
  const cleaned = cleanStructuralText(rawValue);
  if (cleaned === '') return { status: 'unchanged', value: rawValue };

  const targetType = typeof params.targetType === 'string' ? params.targetType : 'string';
  const strictMode = params.strictMode !== false;
  const allowThousands = params.allowThousandsSeparator !== false;
  const locale = typeof params.locale === 'string' ? params.locale : 'strict_quarantine';

  switch (targetType) {
    case 'integer': {
      const normalized = allowThousands ? cleaned.replace(/,/g, '') : cleaned;
      if (!/^-?\d+$/.test(normalized)) {
        return strictMode
          ? { status: 'blocked', value: cleaned, reasonCode: 'INVALID_TYPE', reason: `Expected integer, got "${cleaned}".` }
          : { status: 'unchanged', value: rawValue };
      }
      const num = Number(normalized);
      if (!Number.isSafeInteger(num)) {
        return { status: 'blocked', value: cleaned, reasonCode: 'INVALID_TYPE', reason: 'Integer overflow or unsafe value.' };
      }
      const out = String(num);
      return {
        status: out !== rawValue ? 'modified' : 'unchanged',
        value: out,
        reasonCode: out !== rawValue ? 'COERCED_INTEGER' : undefined,
        reason: out !== rawValue ? 'Coerced value to canonical integer.' : undefined,
      };
    }

    case 'float':
    case 'currency': {
      let stripped = cleaned;
      if (targetType === 'currency') {
        stripped = stripped.replace(/^[₹$€£¥]\s*|\s*(USD|INR|EUR|GBP|JPY)$/gi, '').trim();
      }
      const numericCandidate = allowThousands && /^-?[\d,]+(\.\d+)?$/.test(stripped)
        ? stripped.replace(/,/g, '')
        : stripped;
      const num = Number(numericCandidate);
      if (!Number.isFinite(num) || numericCandidate === '') {
        return strictMode
          ? { status: 'blocked', value: cleaned, reasonCode: 'INVALID_TYPE', reason: `Invalid ${targetType} "${cleaned}".` }
          : { status: 'unchanged', value: rawValue };
      }
      const out = String(num);
      return {
        status: out !== rawValue ? 'modified' : 'unchanged',
        value: out,
        reasonCode: out !== rawValue ? 'COERCED_FLOAT' : undefined,
        reason: out !== rawValue ? `Coerced ${targetType} to numeric representation.` : undefined,
      };
    }

    case 'boolean': {
      const low = cleaned.toLowerCase();
      if (['true', '1', 'yes', 'y', 't'].includes(low)) {
        return {
          status: rawValue !== 'true' ? 'modified' : 'unchanged',
          value: 'true',
          reasonCode: rawValue !== 'true' ? 'COERCED_BOOLEAN' : undefined,
          reason: rawValue !== 'true' ? 'Mapped truthy token to "true".' : undefined,
        };
      }
      if (['false', '0', 'no', 'n', 'f'].includes(low)) {
        return {
          status: rawValue !== 'false' ? 'modified' : 'unchanged',
          value: 'false',
          reasonCode: rawValue !== 'false' ? 'COERCED_BOOLEAN' : undefined,
          reason: rawValue !== 'false' ? 'Mapped falsy token to "false".' : undefined,
        };
      }
      return strictMode
        ? { status: 'blocked', value: cleaned, reasonCode: 'INVALID_TYPE', reason: `Ambiguous boolean "${cleaned}".` }
        : { status: 'unchanged', value: rawValue };
    }

    case 'date':
    case 'datetime': {
      if (targetType === 'datetime') {
        const isoDt = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2})?)(Z|[+-]\d{2}:?\d{2})?$/.exec(cleaned);
        if (isoDt) {
          const dt = new Date(cleaned);
          if (!Number.isNaN(dt.getTime())) {
            const out = dt.toISOString();
            return {
              status: out !== rawValue ? 'modified' : 'unchanged',
              value: out,
              reasonCode: out !== rawValue ? 'COERCED_DATETIME' : undefined,
              reason: out !== rawValue ? 'Normalized datetime to ISO-8601 UTC.' : undefined,
            };
          }
        }
      }
      const disambiguation =
        locale === 'dmy' || locale === 'mdy' ? locale : 'strict_quarantine';
      const parsed = parseDateValue(cleaned, disambiguation);
      if (parsed.kind === 'iso' || parsed.kind === 'parsed') {
        const out = targetType === 'datetime' ? `${parsed.iso}T00:00:00.000Z` : (parsed.iso as string);
        return {
          status: out !== rawValue ? 'modified' : 'unchanged',
          value: out,
          reasonCode: out !== rawValue ? 'FORMAT_DATE' : undefined,
          reason: parsed.note,
        };
      }
      return {
        status: 'blocked',
        value: cleaned,
        reasonCode: parsed.kind === 'ambiguous' ? 'AMBIGUOUS_DATE' : 'INVALID_DATE',
        reason: parsed.note,
      };
    }

    default: {
      return {
        status: cleaned !== rawValue ? 'modified' : 'unchanged',
        value: cleaned,
        reasonCode: cleaned !== rawValue ? 'COERCED_STRING' : undefined,
        reason: cleaned !== rawValue ? 'Normalized string whitespace.' : undefined,
      };
    }
  }
}

function evaluateConstraintsCell(
  rawValue: string,
  column: string,
  rowValues: Record<string, string>,
  params: Record<string, unknown>
): { status: 'unchanged' | 'blocked'; value: string; reasonCode?: string; reason?: string } {
  const val = rawValue.trim();
  if (val === '') return { status: 'unchanged', value: rawValue };

  const minValue = typeof params.minValue === 'number' && Number.isFinite(params.minValue) ? params.minValue : undefined;
  const maxValue = typeof params.maxValue === 'number' && Number.isFinite(params.maxValue) ? params.maxValue : undefined;
  if (minValue !== undefined || maxValue !== undefined) {
    const num = Number(val.replace(/,/g, ''));
    if (!Number.isFinite(num)) {
      return {
        status: 'blocked',
        value: rawValue,
        reasonCode: 'INVALID_TYPE',
        reason: `Column "${column}" expects a numeric value for range validation.`,
      };
    }
    if ((minValue !== undefined && num < minValue) || (maxValue !== undefined && num > maxValue)) {
      return {
        status: 'blocked',
        value: rawValue,
        reasonCode: 'OUT_OF_RANGE',
        reason: `Value ${num} violates bounds [${minValue ?? '-∞'}, ${maxValue ?? '+∞'}].`,
      };
    }
  }

  const minLength = typeof params.minLength === 'number' && Number.isFinite(params.minLength) ? params.minLength : undefined;
  const maxLength = typeof params.maxLength === 'number' && Number.isFinite(params.maxLength) ? params.maxLength : undefined;
  if (minLength !== undefined && val.length < minLength) {
    return {
      status: 'blocked',
      value: rawValue,
      reasonCode: 'LENGTH_BOUNDS',
      reason: `Length ${val.length} is below minimum ${minLength}.`,
    };
  }
  if (maxLength !== undefined && val.length > maxLength) {
    return {
      status: 'blocked',
      value: rawValue,
      reasonCode: 'LENGTH_BOUNDS',
      reason: `Length ${val.length} exceeds maximum ${maxLength}.`,
    };
  }

  if (Array.isArray(params.enumAllowlist) && params.enumAllowlist.length > 0) {
    const allowed = params.enumAllowlist.map((v) => String(v));
    if (!allowed.includes(val)) {
      return {
        status: 'blocked',
        value: rawValue,
        reasonCode: 'SCHEMA_MISMATCH',
        reason: `Value "${val}" is not in allowed enum list.`,
      };
    }
  }

  if (typeof params.regexPattern === 'string' && params.regexPattern.length > 0) {
    const res = safeRegexTest(params.regexPattern, val);
    if (res.error) {
      throw new Error(res.error);
    }
    if (!res.matched) {
      return {
        status: 'blocked',
        value: rawValue,
        reasonCode: 'SCHEMA_MISMATCH',
        reason: `Value does not match required pattern.`,
      };
    }
  }

  const compareCol = typeof params.crossFieldColumn === 'string' ? params.crossFieldColumn.trim() : '';
  const op = typeof params.crossFieldOperator === 'string' ? params.crossFieldOperator : 'lte';
  if (compareCol && compareCol in rowValues) {
    const otherRaw = String(rowValues[compareCol] ?? '').trim();
    if (otherRaw !== '') {
      const leftNum = Number(val.replace(/,/g, ''));
      const rightNum = Number(otherRaw.replace(/,/g, ''));
      const bothNumeric = Number.isFinite(leftNum) && Number.isFinite(rightNum);
      const cmp = bothNumeric ? leftNum - rightNum : val.localeCompare(otherRaw);
      const pass =
        op === 'lt' ? cmp < 0 :
        op === 'lte' ? cmp <= 0 :
        op === 'gt' ? cmp > 0 :
        op === 'gte' ? cmp >= 0 :
        op === 'eq' ? cmp === 0 :
        cmp !== 0;

      if (!pass) {
        return {
          status: 'blocked',
          value: rawValue,
          reasonCode: 'OUT_OF_RANGE',
          reason: `Cross-field constraint failed: ${column} must be ${op} ${compareCol}.`,
        };
      }
    }
  }

  return { status: 'unchanged', value: rawValue };
}

function evaluateLookupCell(
  rawValue: string,
  params: Record<string, unknown>
): {
  status: 'unchanged' | 'modified' | 'blocked';
  value: string;
  reasonCode?: string;
  reason?: string;
} {
  const trimmed = rawValue.trim();
  if (trimmed === '') return { status: 'unchanged', value: rawValue };

  const aliasMap =
    params.aliasMap && typeof params.aliasMap === 'object' && !Array.isArray(params.aliasMap)
      ? (params.aliasMap as Record<string, unknown>)
      : {};
  const caseInsensitive = params.caseInsensitive !== false;
  const fallbackPolicy = typeof params.fallbackPolicy === 'string' ? params.fallbackPolicy : 'keep';
  const defaultValue = typeof params.defaultValue === 'string' ? params.defaultValue : '';

  let mapped: string | undefined;
  if (caseInsensitive) {
    const lowerTarget = trimmed.toLowerCase();
    for (const [k, v] of Object.entries(aliasMap)) {
      if (k.trim().toLowerCase() === lowerTarget) {
        mapped = String(v ?? '');
        break;
      }
    }
  } else if (trimmed in aliasMap) {
    mapped = String(aliasMap[trimmed] ?? '');
  }

  if (mapped !== undefined) {
    return {
      status: mapped !== rawValue ? 'modified' : 'unchanged',
      value: mapped,
      reasonCode: mapped !== rawValue ? 'LOOKUP_NORMALIZED' : undefined,
      reason: mapped !== rawValue ? `Mapped alias "${trimmed}" to "${mapped}".` : undefined,
    };
  }

  if (fallbackPolicy === 'quarantine') {
    return {
      status: 'blocked',
      value: rawValue,
      reasonCode: 'SCHEMA_MISMATCH',
      reason: `Unmapped lookup value "${trimmed}".`,
    };
  }
  if (fallbackPolicy === 'default') {
    return {
      status: defaultValue !== rawValue ? 'modified' : 'unchanged',
      value: defaultValue,
      reasonCode: defaultValue !== rawValue ? 'LOOKUP_FALLBACK_DEFAULT' : undefined,
      reason: defaultValue !== rawValue ? `Unmapped lookup replaced with "${defaultValue}".` : undefined,
    };
  }

  return { status: 'unchanged', value: rawValue };
}

function buildCompositeKey(
  values: Record<string, string>,
  keyFields: string[],
  matchMode: string
): string | null {
  const parts: string[] = [];
  for (const field of keyFields) {
    const raw = String(values[field] ?? '');
    const part = matchMode === 'normalized' ? raw.trim().toLowerCase() : raw;
    parts.push(part);
  }
  // If every key part is completely empty, do not treat blank keys as duplicate IDs
  if (parts.every((p) => p.trim() === '')) return null;
  return parts.join('\u0000');
}

function completenessScore(values: Record<string, string>): number {
  let score = 0;
  for (const val of Object.values(values)) {
    if (String(val ?? '').trim() !== '') score += 1;
  }
  return score;
}

export interface EvaluateRuleOptions {
  /** Optional time budget deadline in ms from performance.now(). */
  deadlineMs?: number;
}

/**
 * Pure, side-effect-free evaluator executing a single validated RuleConfig against
 * immutable input rows. Never mutates `rows`; returns working cloned row copies + diffs.
 */
export function evaluateRuleOnRows(
  rows: readonly RawRow[],
  rule: RuleConfig,
  _options: EvaluateRuleOptions = {}
): { result: RuleEvaluationResult; nextRows: RawRow[] } {
  const workingRows: RawRow[] = rows.map((r) => ({
    sourceRow: r.sourceRow,
    values: r?.values && typeof r.values === 'object' ? { ...r.values } : {},
  }));

  const targetColumns = resolveTargetColumns(workingRows, rule);
  const cellDiffs: CellDiffRecord[] = [];
  const rowErrors: Array<{ sourceRow: number; message: string }> = [];
  const matchedRowSet = new Set<number>();
  const blockedRowSet = new Set<number>();
  const skippedRowSet = new Set<number>();
  let modifiedCells = 0;
  let unchangedCells = 0;

  if (rule.category === 'deduplication') {
    const rawKeyFields = Array.isArray(rule.params.keyFields) && rule.params.keyFields.length > 0
      ? rule.params.keyFields.map(String)
      : targetColumns;
    const matchMode = typeof rule.params.matchMode === 'string' ? rule.params.matchMode : 'exact';
    const keepPolicy = typeof rule.params.keepPolicy === 'string' ? rule.params.keepPolicy : 'first';

    const groups = new Map<string, number[]>();
    for (let idx = 0; idx < workingRows.length; idx++) {
      try {
        const key = buildCompositeKey(workingRows[idx].values, rawKeyFields, matchMode);
        if (key === null) continue;
        const list = groups.get(key) ?? [];
        list.push(idx);
        groups.set(key, list);
      } catch (err) {
        rowErrors.push({
          sourceRow: workingRows[idx].sourceRow,
          message: err instanceof Error ? err.message : 'Deduplication key error.',
        });
      }
    }

    const winningIndexByGroup = new Map<string, number>();
    for (const [key, indices] of groups.entries()) {
      if (indices.length <= 1) continue;
      if (keepPolicy === 'last') {
        winningIndexByGroup.set(key, indices[indices.length - 1]);
      } else if (keepPolicy === 'most_complete') {
        let bestIdx = indices[0];
        let bestScore = completenessScore(workingRows[bestIdx].values);
        for (const candidateIdx of indices.slice(1)) {
          const score = completenessScore(workingRows[candidateIdx].values);
          if (score > bestScore) {
            bestScore = score;
            bestIdx = candidateIdx;
          }
        }
        winningIndexByGroup.set(key, bestIdx);
      } else {
        winningIndexByGroup.set(key, indices[0]);
      }
    }

    for (let idx = 0; idx < workingRows.length; idx++) {
      const row = workingRows[idx];
      const key = buildCompositeKey(row.values, rawKeyFields, matchMode);
      const group = key !== null ? groups.get(key) : undefined;
      const isDuplicateGroup = Boolean(group && group.length > 1);
      const keyCol = rawKeyFields.join(' + ') || '*';
      const keyVal = key ? key.split('\u0000').join(' | ') : '';

      if (!isDuplicateGroup) {
        unchangedCells += 1;
        cellDiffs.push({
          sourceRow: row.sourceRow,
          column: keyCol,
          ruleId: rule.ruleId,
          category: rule.category,
          status: 'unchanged',
          beforeValue: keyVal,
          afterValue: keyVal,
        });
        continue;
      }

      const winnerIdx = winningIndexByGroup.get(key!)!;
      const shouldFlagAll = keepPolicy === 'flag';
      const isNonWinner = idx !== winnerIdx;

      if (shouldFlagAll || isNonWinner) {
        matchedRowSet.add(row.sourceRow);
        const status = shouldFlagAll ? 'blocked' : 'skipped';
        if (status === 'blocked') blockedRowSet.add(row.sourceRow);
        else skippedRowSet.add(row.sourceRow);

        cellDiffs.push({
          sourceRow: row.sourceRow,
          column: keyCol,
          ruleId: rule.ruleId,
          category: rule.category,
          status,
          beforeValue: keyVal,
          afterValue: keyVal,
          reasonCode: 'DUPLICATE_EXACT',
          reason: shouldFlagAll
            ? `Duplicate key flagged under keepPolicy="flag".`
            : `Duplicate of row #${workingRows[winnerIdx].sourceRow} (keepPolicy="${keepPolicy}").`,
        });
      } else {
        unchangedCells += 1;
        cellDiffs.push({
          sourceRow: row.sourceRow,
          column: keyCol,
          ruleId: rule.ruleId,
          category: rule.category,
          status: 'unchanged',
          beforeValue: keyVal,
          afterValue: keyVal,
        });
      }
    }
  } else {
    // Cell-wise evaluation for formatting, missing_values, type_coercion, constraints, lookup_normalization
    for (const row of workingRows) {
      let rowHadError = false;
      try {
        for (const col of targetColumns) {
          const before = String(row.values[col] ?? '');
          let cellStatus: CellDiffRecord['status'] = 'unchanged';
          let after = before;
          let reasonCode: string | undefined;
          let reason: string | undefined;

          try {
            if (rule.category === 'formatting') {
              const res = evaluateFormattingCell(before, rule.params);
              after = res.value;
              cellStatus = after !== before ? 'modified' : 'unchanged';
              reasonCode = res.reasonCode;
              reason = res.reason;
            } else if (rule.category === 'missing_values') {
              const res = evaluateMissingValuesCell(before, rule.params);
              after = res.value;
              cellStatus = res.status;
              reasonCode = res.reasonCode;
              reason = res.reason;
            } else if (rule.category === 'type_coercion') {
              const res = evaluateTypeCoercionCell(before, rule.params);
              after = res.value;
              cellStatus = res.status;
              reasonCode = res.reasonCode;
              reason = res.reason;
            } else if (rule.category === 'constraints') {
              const res = evaluateConstraintsCell(before, col, row.values, rule.params);
              after = res.value;
              cellStatus = res.status;
              reasonCode = res.reasonCode;
              reason = res.reason;
            } else if (rule.category === 'lookup_normalization') {
              const res = evaluateLookupCell(before, rule.params);
              after = res.value;
              cellStatus = res.status;
              reasonCode = res.reasonCode;
              reason = res.reason;
            }
          } catch (cellErr) {
            rowHadError = true;
            cellStatus = 'errored';
            after = before;
            reasonCode = 'EVALUATION_ERROR';
            reason = cellErr instanceof Error ? cellErr.message : 'Cell evaluation error.';
            rowErrors.push({ sourceRow: row.sourceRow, message: reason });
          }

          if (cellStatus === 'modified') {
            row.values[col] = after;
            modifiedCells += 1;
            matchedRowSet.add(row.sourceRow);
          } else if (cellStatus === 'blocked') {
            blockedRowSet.add(row.sourceRow);
            matchedRowSet.add(row.sourceRow);
          } else if (cellStatus === 'skipped') {
            skippedRowSet.add(row.sourceRow);
            matchedRowSet.add(row.sourceRow);
          } else if (cellStatus === 'unchanged') {
            unchangedCells += 1;
          }

          cellDiffs.push({
            sourceRow: row.sourceRow,
            column: col,
            ruleId: rule.ruleId,
            category: rule.category,
            status: cellStatus,
            beforeValue: before,
            afterValue: after,
            reasonCode,
            reason,
          });
        }
      } catch (rowErr) {
        if (!rowHadError) {
          rowErrors.push({
            sourceRow: row.sourceRow,
            message: rowErr instanceof Error ? rowErr.message : 'Unexpected row evaluation failure.',
          });
        }
      }
    }
  }

  return {
    result: {
      ruleId: rule.ruleId,
      category: rule.category,
      evaluatedRows: workingRows.length,
      matchedRows: matchedRowSet.size,
      modifiedCells,
      skippedRows: skippedRowSet.size,
      unchangedCells,
      blockedRows: blockedRowSet.size,
      erroredRows: new Set(rowErrors.map((e) => e.sourceRow)).size,
      cellDiffs,
      rowErrors,
      blockedSourceRows: Array.from(blockedRowSet),
      skippedSourceRows: Array.from(skippedRowSet),
    },
    nextRows: workingRows,
  };
}

/**
 * Evaluates a validated execution plan cumulatively in deterministic topological order.
 */
export function evaluateExecutionPlan(
  rows: readonly RawRow[],
  plan: RuleExecutionPlan
): {
  perRuleResults: RuleEvaluationResult[];
  finalRows: RawRow[];
} {
  let currentRows: RawRow[] = rows.map((r) => ({
    sourceRow: r.sourceRow,
    values: r?.values && typeof r.values === 'object' ? { ...r.values } : {},
  }));
  const perRuleResults: RuleEvaluationResult[] = [];

  for (const rule of plan.orderedRules) {
    const { result, nextRows } = evaluateRuleOnRows(currentRows, rule);
    perRuleResults.push(result);
    currentRows = nextRows;
  }

  return { perRuleResults, finalRows: currentRows };
}
