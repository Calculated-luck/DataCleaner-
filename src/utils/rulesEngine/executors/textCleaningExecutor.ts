import type { RawRow } from '../../../types/pipeline';
import { validateSafeRegexPattern } from '../ruleEvaluators';
import type { CellDiffRecord, RuleConfig } from '../types';
import { MISSING_EXECUTOR_NULL_TOKENS } from './missingValueExecutor';
import {
  createEmptyMetricsBucket,
  resolveRuleTargetColumns,
  type ExecutorResult,
  type RuleExecutor,
} from './types';

export interface TextCleaningParams {
  trimWhitespace?: boolean;
  collapseWhitespace?: boolean;
  stripControlChars?: boolean;
  unicodeNormalize?: boolean;
  unicodeForm?: 'NFC' | 'NFKC' | 'none';
  casingMode?: 'preserve' | 'none' | 'lower' | 'lower_case' | 'upper' | 'upper_case' | 'title' | 'title_case' | 'sentence';
  caseMode?: 'preserve' | 'none' | 'lower' | 'lower_case' | 'upper' | 'upper_case' | 'title' | 'title_case' | 'sentence';
  preserveAcronyms?: boolean;
  stripPrefix?: string;
  stripSuffix?: string;
  stripPunctuation?: boolean;
  regexFind?: string;
  regexReplace?: string;
  maxReplacements?: number;
  delimiter?: string;
  outputDelimiter?: string;
  dedupeTokens?: boolean;
  sortTokens?: boolean;
  preserveNullTokens?: boolean;
  nullTokens?: string[];
}

const ZERO_WIDTH_AND_BOM_RE = /[\u200B-\u200D\uFEFF]/g;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

function isAcronymToken(token: string): boolean {
  return /^[A-Z]{2,6}$/.test(token);
}

function applyCaseTransform(
  input: string,
  mode: string,
  preserveAcronyms: boolean
): string {
  if (!input || mode === 'preserve' || mode === 'none') return input;

  if (mode === 'lower' || mode === 'lower_case') {
    if (!preserveAcronyms) return input.toLowerCase();
    return input
      .split(/\s+/)
      .map((w) => (isAcronymToken(w) ? w : w.toLowerCase()))
      .join(' ');
  }

  if (mode === 'upper' || mode === 'upper_case') {
    return input.toUpperCase();
  }

  if (mode === 'title' || mode === 'title_case') {
    return input
      .split(/\s+/)
      .map((word) =>
        word
          .split('-')
          .map((part) => {
            if (!part) return '';
            if (preserveAcronyms && isAcronymToken(part)) return part;
            const lower = part.toLowerCase();
            return lower[0].toUpperCase() + lower.slice(1);
          })
          .join('-')
      )
      .join(' ');
  }

  if (mode === 'sentence') {
    const words = input.split(/\s+/);
    return words
      .map((word, idx) => {
        if (preserveAcronyms && isAcronymToken(word)) return word;
        const lower = word.toLowerCase();
        if (idx === 0 && lower.length > 0) {
          return lower[0].toUpperCase() + lower.slice(1);
        }
        return lower;
      })
      .join(' ');
  }

  return input;
}

export const textCleaningExecutor: RuleExecutor<TextCleaningParams> = {
  id: 'text_cleaning_executor',
  category: 'formatting',
  description:
    'Composable, deterministic text cleaner: control/zero-width char removal, NFC/NFKC normalization, whitespace collapse, casing, ReDoS-safe regex replacement, and delimiter cleanup.',

  execute(
    rule: RuleConfig & { params: TextCleaningParams },
    rows: readonly RawRow[]
  ): ExecutorResult {
    const params = rule.params ?? {};
    const workingRows: RawRow[] = rows.map((r) => ({
      sourceRow: r.sourceRow,
      values: r?.values && typeof r.values === 'object' ? { ...r.values } : {},
    }));
    const targetCols = resolveRuleTargetColumns(workingRows, rule);

    const preserveNulls = params.preserveNullTokens !== false;
    const nullTokenSet = new Set(
      (params.nullTokens && params.nullTokens.length > 0
        ? params.nullTokens
        : MISSING_EXECUTOR_NULL_TOKENS
      ).map((t) => t.trim().toLowerCase())
    );

    const stripControl = params.stripControlChars !== false;
    const unicodeForm =
      params.unicodeForm ?? (params.unicodeNormalize === false ? 'none' : 'NFC');
    const trimWhitespace = params.trimWhitespace !== false;
    const collapseWhitespace = params.collapseWhitespace !== false;
    const caseMode = params.caseMode ?? params.casingMode ?? 'preserve';
    const preserveAcronyms = params.preserveAcronyms === true;
    const stripPrefix = typeof params.stripPrefix === 'string' ? params.stripPrefix : '';
    const stripSuffix = typeof params.stripSuffix === 'string' ? params.stripSuffix : '';
    const stripPunctuation = params.stripPunctuation === true;
    const delimiter = typeof params.delimiter === 'string' && params.delimiter.length > 0 ? params.delimiter : '';
    const outputDelimiter =
      typeof params.outputDelimiter === 'string' ? params.outputDelimiter : delimiter;
    const maxReplacements = Math.max(1, Math.min(1000, params.maxReplacements ?? 100));

    let compiledRegex: RegExp | null = null;
    let regexValidationError: string | undefined;
    if (typeof params.regexFind === 'string' && params.regexFind.length > 0) {
      const check = validateSafeRegexPattern(params.regexFind);
      if (!check.safe) {
        regexValidationError = check.reason ?? 'Unsafe regex pattern.';
      } else {
        compiledRegex = new RegExp(params.regexFind, 'g');
      }
    }

    const cellDiffs: CellDiffRecord[] = [];
    const rowErrors: Array<{ sourceRow: number; message: string }> = [];
    const matchedRowSet = new Set<number>();
    const erroredRowSet = new Set<number>();
    const metrics = createEmptyMetricsBucket();

    let modifiedCells = 0;
    let unchangedCells = 0;

    for (const row of workingRows) {
      for (const col of targetCols) {
        const before = String(row.values[col] ?? '');

        if (regexValidationError) {
          erroredRowSet.add(row.sourceRow);
          matchedRowSet.add(row.sourceRow);
          rowErrors.push({ sourceRow: row.sourceRow, message: regexValidationError });
          cellDiffs.push({
            sourceRow: row.sourceRow,
            column: col,
            ruleId: rule.ruleId,
            category: rule.category,
            status: 'errored',
            beforeValue: before,
            afterValue: before,
            reasonCode: 'UNSAFE_REGEX',
            reason: regexValidationError,
          });
          continue;
        }

        const trimmedLower = before.replace(ZERO_WIDTH_AND_BOM_RE, '').trim().toLowerCase();
        if (preserveNulls && (trimmedLower === '' || nullTokenSet.has(trimmedLower))) {
          if (trimmedLower === '' && trimWhitespace && before !== '') {
            // Still collapse whitespace-only string cleanly to ''
          } else {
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
        }

        let next = before;

        if (stripControl) {
          next = next.replace(ZERO_WIDTH_AND_BOM_RE, '').replace(CONTROL_CHARS_RE, ' ');
        }

        if (unicodeForm === 'NFC' || unicodeForm === 'NFKC') {
          if (typeof next.normalize === 'function') {
            next = next.normalize(unicodeForm);
          }
        }

        if (trimWhitespace) {
          next = next.trim();
        }

        if (collapseWhitespace) {
          next = next.replace(/[\s\r\n\t]+/g, ' ');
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

        if (compiledRegex) {
          const replacement = typeof params.regexReplace === 'string' ? params.regexReplace : '';
          let count = 0;
          compiledRegex.lastIndex = 0;
          next = next.replace(compiledRegex, (m) => {
            if (count >= maxReplacements) return m;
            count += 1;
            return replacement;
          });
          if (trimWhitespace) next = next.trim();
        }

        if (delimiter) {
          let parts = next
            .split(delimiter)
            .map((p) => (trimWhitespace ? p.trim() : p))
            .filter((p) => p.length > 0);
          if (params.dedupeTokens) {
            parts = Array.from(new Set(parts));
          }
          if (params.sortTokens) {
            parts = parts.slice().sort((a, b) => a.localeCompare(b));
          }
          next = parts.join(outputDelimiter);
        }

        next = applyCaseTransform(next, caseMode, preserveAcronyms);

        if (next !== before) {
          row.values[col] = next;
          modifiedCells += 1;
          matchedRowSet.add(row.sourceRow);
          cellDiffs.push({
            sourceRow: row.sourceRow,
            column: col,
            ruleId: rule.ruleId,
            category: rule.category,
            status: 'modified',
            beforeValue: before,
            afterValue: next,
            reasonCode: 'FORMATTING_NORMALIZED',
            reason: 'Applied text normalization pipeline.',
          });
        } else {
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
        }
      }
    }

    metrics.validRows = Math.max(0, workingRows.length - erroredRowSet.size);

    return {
      evaluation: {
        ruleId: rule.ruleId,
        category: rule.category,
        evaluatedRows: workingRows.length,
        matchedRows: matchedRowSet.size,
        modifiedCells,
        skippedRows: 0,
        unchangedCells,
        blockedRows: 0,
        erroredRows: erroredRowSet.size,
        cellDiffs,
        rowErrors,
        blockedSourceRows: [],
        skippedSourceRows: [],
      },
      nextRows: workingRows,
      imputations: [],
      droppedRows: [],
      duplicateGroups: [],
      anomalies: [],
      metrics,
    };
  },
};
