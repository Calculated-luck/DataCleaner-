/**
 * Previewable Scoped Find & Replace Engine for CleanData.
 * Supports literal and safe regex search across selected columns with ReDoS guards
 * and dry-run preview before applying changes.
 */

import type { ProcessedRow, AuditEvent } from '../types/pipeline';
import { redactValue } from './rulesEngine';

export interface FindReplaceOptions {
  searchQuery: string;
  replaceValue: string;
  selectedColumns: readonly string[];
  matchCase?: boolean;
  matchWholeCell?: boolean;
  isRegex?: boolean;
}

export interface FindReplacePreviewMatch {
  sourceRow: number;
  column: string;
  beforeValue: string;
  afterValue: string;
}

export interface FindReplacePreviewResult {
  matchedCellCount: number;
  affectedRowCount: number;
  samples: FindReplacePreviewMatch[];
  regexError?: string;
}

const MAX_REGEX_LENGTH = 120;
const DANGEROUS_REGEX_PATTERNS = [
  /\(\s*\?\s*=/,
  /\(\s*\?\s*<=/,
  /\*\s*\+/,
  /\+\s*\*/,
  /\{\s*\d+\s*,\s*\}/,
  /\([^)]+\)\s*\+/,
];

function isSafeRegexPattern(pattern: string): boolean {
  if (pattern.length > MAX_REGEX_LENGTH) return false;
  for (const p of DANGEROUS_REGEX_PATTERNS) {
    if (p.test(pattern)) return false;
  }
  return true;
}

export function previewFindAndReplace(
  processedRows: readonly ProcessedRow[],
  options: FindReplaceOptions
): FindReplacePreviewResult {
  const {
    searchQuery,
    replaceValue,
    selectedColumns,
    matchCase = false,
    matchWholeCell = false,
    isRegex = false,
  } = options;

  if (!searchQuery) {
    return { matchedCellCount: 0, affectedRowCount: 0, samples: [] };
  }

  let regex: RegExp | null = null;
  if (isRegex) {
    if (!isSafeRegexPattern(searchQuery)) {
      return {
        matchedCellCount: 0,
        affectedRowCount: 0,
        samples: [],
        regexError: 'Regex pattern is too complex or potentially vulnerable to ReDoS (unsafe quantifier nesting).',
      };
    }
    try {
      regex = new RegExp(searchQuery, matchCase ? 'g' : 'gi');
    } catch (err) {
      return {
        matchedCellCount: 0,
        affectedRowCount: 0,
        samples: [],
        regexError: err instanceof Error ? err.message : 'Invalid regular expression.',
      };
    }
  }

  let matchedCellCount = 0;
  const affectedRowsSet = new Set<number>();
  const samples: FindReplacePreviewMatch[] = [];

  for (const row of processedRows) {
    if (row.status === 'excluded') continue;
    let rowMatched = false;

    for (const col of selectedColumns) {
      const val = row.cleanedValues[col];
      if (val === undefined) continue;

      let matched = false;
      let after = val;

      if (isRegex && regex) {
        // Test and replace safely
        regex.lastIndex = 0;
        if (regex.test(val)) {
          regex.lastIndex = 0;
          after = val.replace(regex, replaceValue);
          matched = after !== val;
        }
      } else {
        const sourceStr = matchCase ? val : val.toLowerCase();
        const queryStr = matchCase ? searchQuery : searchQuery.toLowerCase();

        if (matchWholeCell) {
          matched = sourceStr === queryStr;
          if (matched) after = replaceValue;
        } else {
          if (sourceStr.includes(queryStr)) {
            matched = true;
            if (matchCase) {
              after = val.split(searchQuery).join(replaceValue);
            } else {
              // case-insensitive literal replace
              const escaped = searchQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
              const litRegex = new RegExp(escaped, 'gi');
              after = val.replace(litRegex, replaceValue);
            }
          }
        }
      }

      if (matched) {
        matchedCellCount += 1;
        rowMatched = true;
        if (samples.length < 15) {
          samples.push({
            sourceRow: row.sourceRow,
            column: col,
            beforeValue: redactValue(val, col).value,
            afterValue: redactValue(after, col).value,
          });
        }
      }
    }

    if (rowMatched) {
      affectedRowsSet.add(row.sourceRow);
    }
  }

  return {
    matchedCellCount,
    affectedRowCount: affectedRowsSet.size,
    samples,
  };
}

export interface ApplyFindAndReplaceResult {
  updatedRows: ProcessedRow[];
  auditEvents: AuditEvent[];
  matchedCellCount: number;
  affectedRowCount: number;
}

export function applyFindAndReplace(
  processedRows: readonly ProcessedRow[],
  options: FindReplaceOptions,
  actor = 'human-review',
  nowIso = new Date().toISOString()
): ApplyFindAndReplaceResult {
  const now = nowIso;
  const {
    searchQuery,
    replaceValue,
    selectedColumns,
    matchCase = false,
    matchWholeCell = false,
    isRegex = false,
  } = options;

  if (!searchQuery) {
    return {
      updatedRows: [...processedRows],
      auditEvents: [],
      matchedCellCount: 0,
      affectedRowCount: 0,
    };
  }

  let regex: RegExp | null = null;
  if (isRegex) {
    if (!isSafeRegexPattern(searchQuery)) {
      throw new Error('Unsafe or complex regex pattern.');
    }
    regex = new RegExp(searchQuery, matchCase ? 'g' : 'gi');
  }

  let matchedCellCount = 0;
  const affectedRowsSet = new Set<number>();
  const updatedRows: ProcessedRow[] = [];
  const auditEvents: AuditEvent[] = [];

  for (const row of processedRows) {
    if (row.status === 'excluded') {
      updatedRows.push(row);
      continue;
    }

    const nextCleanedValues = { ...row.cleanedValues };
    let rowChanged = false;

    for (const col of selectedColumns) {
      const val = nextCleanedValues[col];
      if (val === undefined) continue;

      let matched = false;
      let after = val;

      if (isRegex && regex) {
        regex.lastIndex = 0;
        if (regex.test(val)) {
          regex.lastIndex = 0;
          after = val.replace(regex, replaceValue);
          matched = after !== val;
        }
      } else {
        const sourceStr = matchCase ? val : val.toLowerCase();
        const queryStr = matchCase ? searchQuery : searchQuery.toLowerCase();

        if (matchWholeCell) {
          matched = sourceStr === queryStr;
          if (matched) after = replaceValue;
        } else {
          if (sourceStr.includes(queryStr)) {
            matched = true;
            if (matchCase) {
              after = val.split(searchQuery).join(replaceValue);
            } else {
              const escaped = searchQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
              const litRegex = new RegExp(escaped, 'gi');
              after = val.replace(litRegex, replaceValue);
            }
          }
        }
      }

      if (matched) {
        matchedCellCount += 1;
        rowChanged = true;
        nextCleanedValues[col] = after;
        affectedRowsSet.add(row.sourceRow);

        auditEvents.push({
          id: `AUDIT-FR-${Date.now()}-${row.sourceRow}-${col}`,
          timestamp: now,
          sourceRow: row.sourceRow,
          column: col,
          ruleId: 'RULE_FIND_AND_REPLACE',
          ruleVersion: 'v1.0.0',
          actor: actor as AuditEvent['actor'],
          action: 'HUMAN_CORRECT',
          beforeValue: redactValue(val, col).value,
          afterValue: redactValue(after, col).value,
          reason: `Scoped Find & Replace ("${searchQuery}" → "${replaceValue}")`,
          statusAfter: row.status === 'cleaned' ? 'approved_override' : row.status,
        });
      }
    }

    updatedRows.push({
      ...row,
      ...(rowChanged
        ? {
            status: row.status === 'cleaned' ? 'approved_override' : row.status,
            cleanedValues: nextCleanedValues,
            humanDecision: {
              action: 'correct',
              note: `Find & Replace: "${searchQuery}" → "${replaceValue}"`,
              timestamp: now,
              previousValues: { ...row.cleanedValues },
            },
          }
        : {}),
    });
  }

  return {
    updatedRows,
    auditEvents,
    matchedCellCount,
    affectedRowCount: affectedRowsSet.size,
  };
}
