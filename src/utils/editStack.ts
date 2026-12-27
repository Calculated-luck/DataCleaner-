/**
 * Edit & History Engine for CleanData.
 * Implements an immutable undo/redo stack for cell edits and multi-column rule creations,
 * type validation, formula-injection guards, and rule previewing.
 */

import type { AuditEvent, ProcessedRow } from '../types/pipeline';
import { isNullToken } from './pipelineEngine';
import { redactValue } from './rulesEngine';

export interface CellEditAction {
  type: 'cell_edit';
  id: string;
  timestamp: string;
  sourceRow: number;
  column: string;
  beforeValue: string;
  afterValue: string;
  description?: string;
}

export type MultiColumnRuleOperator =
  | 'trim'
  | 'lowercase'
  | 'uppercase'
  | 'replace'
  | 'fill_null'
  | 'dedupe_key';

export interface MultiColumnRuleDefinition {
  id: string;
  name: string;
  columns: string[];
  operator: MultiColumnRuleOperator;
  parameters?: {
    findText?: string;
    replaceText?: string;
    fillValue?: string;
    matchCase?: boolean;
  };
  createdAt: string;
}

export interface RuleCreateAction {
  type: 'rule_create';
  id: string;
  timestamp: string;
  rule: MultiColumnRuleDefinition;
  affectedRowCount?: number;
  description?: string;
  previousRows?: ProcessedRow[];
  previousAuditEvents?: AuditEvent[];
}

export type EditStackAction = CellEditAction | RuleCreateAction;

export interface EditStackState {
  past: EditStackAction[];
  future: EditStackAction[];
  maxHistory: number;
}

export function createEditStack(maxHistory = 50): EditStackState {
  return {
    past: [],
    future: [],
    maxHistory: Math.max(1, maxHistory),
  };
}

export function pushAction(
  state: EditStackState,
  action: EditStackAction
): EditStackState {
  const newPast = [...state.past, action];
  const trimmedPast =
    newPast.length > state.maxHistory
      ? newPast.slice(newPast.length - state.maxHistory)
      : newPast;
  return {
    ...state,
    past: trimmedPast,
    future: [],
  };
}

export function canUndo(state: EditStackState): boolean {
  return state.past.length > 0;
}

export function canRedo(state: EditStackState): boolean {
  return state.future.length > 0;
}

export function undoAction(state: EditStackState): {
  nextState: EditStackState;
  action: EditStackAction | null;
} {
  if (!canUndo(state)) {
    return { nextState: state, action: null };
  }
  const actionToUndo = state.past[state.past.length - 1];
  const newPast = state.past.slice(0, -1);
  const newFuture = [actionToUndo, ...state.future];
  return {
    nextState: {
      ...state,
      past: newPast,
      future: newFuture,
    },
    action: actionToUndo,
  };
}

export function redoAction(state: EditStackState): {
  nextState: EditStackState;
  action: EditStackAction | null;
} {
  if (!canRedo(state)) {
    return { nextState: state, action: null };
  }
  const actionToRedo = state.future[0];
  const newFuture = state.future.slice(1);
  const newPast = [...state.past, actionToRedo];
  return {
    nextState: {
      ...state,
      past: newPast,
      future: newFuture,
    },
    action: actionToRedo,
  };
}

export function getDirtyCount(state: EditStackState): number {
  return state.past.filter((a) => a.type === 'cell_edit').length;
}

export function getUniqueDirtyCellsCount(state: EditStackState): number {
  const cellKeys = new Set<string>();
  for (const action of state.past) {
    if (action.type === 'cell_edit') {
      cellKeys.add(`${action.sourceRow}:${action.column}`);
    }
  }
  return cellKeys.size;
}

export interface CellValidationResult {
  isValid: boolean;
  typeError?: string;
  hasFormulaWarning: boolean;
  formulaWarningMessage?: string;
}

/**
 * Validates edited values against column type expectations and flags formula injection prefixes.
 */
export function validateEditedCell(
  value: string,
  expectedType?: string
): CellValidationResult {
  const trimmed = String(value ?? '').trim();
  const first = trimmed.charAt(0);

  let hasFormulaWarning = false;
  let formulaWarningMessage: string | undefined;

  if (first === '=' || first === '+' || first === '@') {
    hasFormulaWarning = true;
    formulaWarningMessage = `Formula prefix warning: cell starts with "${first}", which spreadsheet applications may execute.`;
  } else if (first === '-') {
    const isStandardNegativeNumber = /^-?\d+(\.\d+)?$/.test(trimmed);
    if (!isStandardNegativeNumber || expectedType === 'string' || expectedType === 'email') {
      hasFormulaWarning = true;
      formulaWarningMessage = `Formula prefix warning: cell starts with "-", which spreadsheet applications may evaluate as a formula or expression.`;
    }
  }

  let isValid = true;
  let typeError: string | undefined;

  if (expectedType && trimmed !== '') {
    const normalizedType = expectedType.toLowerCase();
    if (normalizedType === 'integer') {
      const num = Number(trimmed);
      if (!Number.isInteger(num)) {
        isValid = false;
        typeError = `Expected an integer value, received "${value}".`;
      }
    } else if (normalizedType === 'number' || normalizedType === 'numeric') {
      const num = Number(trimmed);
      if (!Number.isFinite(num)) {
        isValid = false;
        typeError = `Expected a numeric value, received "${value}".`;
      }
    } else if (normalizedType === 'boolean') {
      const lower = trimmed.toLowerCase();
      if (!['true', 'false', '1', '0', 'yes', 'no'].includes(lower)) {
        isValid = false;
        typeError = `Expected a boolean value (true/false, yes/no, 1/0), received "${value}".`;
      }
    } else if (normalizedType === 'email') {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed)) {
        isValid = false;
        typeError = `Expected a valid email address, received "${value}".`;
      }
    } else if (normalizedType === 'date') {
      const isDateLike =
        /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ||
        /^\d{1,2}[/\-]\d{1,2}[/\-]\d{2,4}$/.test(trimmed);
      if (!isDateLike) {
        isValid = false;
        typeError = `Expected a date (e.g. YYYY-MM-DD), received "${value}".`;
      }
    }
  }

  return {
    isValid,
    typeError,
    hasFormulaWarning,
    formulaWarningMessage,
  };
}

export interface MultiColumnRulePreviewResult {
  affectedRowCount: number;
  sampleTransformations: Array<{
    sourceRow: number;
    column: string;
    before: string;
    after: string;
  }>;
}

/**
 * Previews the effect of a multi-column rule without modifying any data.
 */
export function previewMultiColumnRule(
  rows: readonly ProcessedRow[],
  rule: Omit<MultiColumnRuleDefinition, 'id' | 'createdAt'>
): MultiColumnRulePreviewResult {
  const affectedRowSet = new Set<number>();
  const samples: Array<{
    sourceRow: number;
    column: string;
    before: string;
    after: string;
  }> = [];

  const { columns, operator, parameters } = rule;
  if (!columns.length) {
    return { affectedRowCount: 0, sampleTransformations: [] };
  }

  if (operator === 'dedupe_key') {
    const keyMap = new Map<string, number[]>();
    for (const row of rows) {
      if (row.status === 'excluded') continue;
      const keyVal = columns
        .map((col) => String(row.cleanedValues[col] ?? '').trim().toLowerCase())
        .join('||');
      if (keyVal && !keyVal.split('||').every((v) => !v || isNullToken(v))) {
        const existing = keyMap.get(keyVal) ?? [];
        existing.push(row.sourceRow);
        keyMap.set(keyVal, existing);
      }
    }

    for (const [_key, rowNums] of keyMap.entries()) {
      if (rowNums.length > 1) {
        // all but the first occurrence are duplicate keys
        for (let i = 1; i < rowNums.length; i++) {
          const rowNum = rowNums[i];
          affectedRowSet.add(rowNum);
          if (samples.length < 8) {
            samples.push({
              sourceRow: rowNum,
              column: columns.join(' + '),
              before: 'Active',
              after: `Duplicate of Row #${rowNums[0]}`,
            });
          }
        }
      }
    }

    return {
      affectedRowCount: affectedRowSet.size,
      sampleTransformations: samples,
    };
  }

  for (const row of rows) {
    if (row.status === 'excluded') continue;
    let rowAffected = false;

    for (const col of columns) {
      const val = row.cleanedValues[col] ?? '';
      let after = val;
      let matched = false;

      switch (operator) {
        case 'trim': {
          after = val.trim();
          matched = after !== val;
          break;
        }
        case 'lowercase': {
          after = val.toLowerCase();
          matched = after !== val;
          break;
        }
        case 'uppercase': {
          after = val.toUpperCase();
          matched = after !== val;
          break;
        }
        case 'replace': {
          const find = parameters?.findText ?? '';
          const replace = parameters?.replaceText ?? '';
          if (find) {
            if (parameters?.matchCase) {
              matched = val.includes(find);
              if (matched) after = val.split(find).join(replace);
            } else {
              matched = val.toLowerCase().includes(find.toLowerCase());
              if (matched) {
                const escaped = find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                after = val.replace(new RegExp(escaped, 'gi'), replace);
              }
            }
          }
          break;
        }
        case 'fill_null': {
          const fillVal = parameters?.fillValue ?? '';
          matched = val.trim() === '' || isNullToken(val);
          if (matched) after = fillVal;
          break;
        }
      }

      if (matched) {
        rowAffected = true;
        if (samples.length < 12) {
          samples.push({
            sourceRow: row.sourceRow,
            column: col,
            before: redactValue(val, col).value,
            after: redactValue(after, col).value,
          });
        }
      }
    }

    if (rowAffected) {
      affectedRowSet.add(row.sourceRow);
    }
  }

  return {
    affectedRowCount: affectedRowSet.size,
    sampleTransformations: samples,
  };
}

/**
 * Applies a multi-column rule to rows immutably and logs audit events.
 */
export function applyMultiColumnRule(
  rows: readonly ProcessedRow[],
  rule: MultiColumnRuleDefinition,
  actor = 'human-review'
): {
  updatedRows: ProcessedRow[];
  affectedRowCount: number;
  auditEvents: AuditEvent[];
} {
  const { columns, operator, parameters } = rule;
  const now = new Date().toISOString();
  const auditEvents: AuditEvent[] = [];
  const affectedRowSet = new Set<number>();

  if (operator === 'dedupe_key') {
    const keyMap = new Map<string, number[]>();
    for (const row of rows) {
      if (row.status === 'excluded') continue;
      const keyVal = columns
        .map((col) => String(row.cleanedValues[col] ?? '').trim().toLowerCase())
        .join('||');
      if (keyVal && !keyVal.split('||').every((v) => !v || isNullToken(v))) {
        const existing = keyMap.get(keyVal) ?? [];
        existing.push(row.sourceRow);
        keyMap.set(keyVal, existing);
      }
    }

    const dupRowsSet = new Set<number>();
    for (const [_key, rowNums] of keyMap.entries()) {
      if (rowNums.length > 1) {
        for (let i = 1; i < rowNums.length; i++) {
          dupRowsSet.add(rowNums[i]);
          auditEvents.push({
            id: `AUDIT-MCR-${Date.now()}-${rowNums[i]}`,
            timestamp: now,
            sourceRow: rowNums[i],
            column: columns.join(', '),
            ruleId: `RULE_MULTI_COL_${rule.id}`,
            ruleVersion: 'v1.0.0',
            actor: actor as AuditEvent['actor'],
            action: 'QUARANTINE',
            beforeValue: 'cleaned',
            afterValue: 'quarantined',
            reason: `Multi-column dedupe key (${rule.name}) duplicate of Row #${rowNums[0]}`,
            statusAfter: 'quarantined',
          });
        }
      }
    }

    const updatedRows = rows.map((r) => {
      if (dupRowsSet.has(r.sourceRow)) {
        affectedRowSet.add(r.sourceRow);
        return {
          ...r,
          status: 'quarantined' as const,
          reasonCodes: [...r.reasonCodes, 'DUPLICATE_KEY' as const],
          issues: [
            ...r.issues,
            {
              column: columns.join(', '),
              code: 'DUPLICATE_KEY' as const,
              severity: 'invalid' as const,
              rawValue: columns.map((c) => r.cleanedValues[c]).join(', '),
              message: `Multi-column rule "${rule.name}" flagged duplicate key combination.`,
              autoFixable: false,
            },
          ],
        };
      }
      return r;
    });

    return {
      updatedRows,
      affectedRowCount: affectedRowSet.size,
      auditEvents,
    };
  }

  const updatedRows = rows.map((row) => {
    if (row.status === 'excluded') return row;
    const nextCleaned = { ...row.cleanedValues };
    let rowChanged = false;

    for (const col of columns) {
      const val = nextCleaned[col] ?? '';
      let after = val;
      let matched = false;

      switch (operator) {
        case 'trim': {
          after = val.trim();
          matched = after !== val;
          break;
        }
        case 'lowercase': {
          after = val.toLowerCase();
          matched = after !== val;
          break;
        }
        case 'uppercase': {
          after = val.toUpperCase();
          matched = after !== val;
          break;
        }
        case 'replace': {
          const find = parameters?.findText ?? '';
          const replace = parameters?.replaceText ?? '';
          if (find) {
            if (parameters?.matchCase) {
              matched = val.includes(find);
              if (matched) after = val.split(find).join(replace);
            } else {
              matched = val.toLowerCase().includes(find.toLowerCase());
              if (matched) {
                const escaped = find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                after = val.replace(new RegExp(escaped, 'gi'), replace);
              }
            }
          }
          break;
        }
        case 'fill_null': {
          const fillVal = parameters?.fillValue ?? '';
          matched = val.trim() === '' || isNullToken(val);
          if (matched) after = fillVal;
          break;
        }
      }

      if (matched) {
        rowChanged = true;
        nextCleaned[col] = after;
        auditEvents.push({
          id: `AUDIT-MCR-${Date.now()}-${row.sourceRow}-${col}`,
          timestamp: now,
          sourceRow: row.sourceRow,
          column: col,
          ruleId: `RULE_MULTI_COL_${rule.id}`,
          ruleVersion: 'v1.0.0',
          actor: actor as AuditEvent['actor'],
          action: 'HUMAN_CORRECT',
          beforeValue: redactValue(val, col).value,
          afterValue: redactValue(after, col).value,
          reason: `Multi-column rule "${rule.name}" (${operator})`,
          statusAfter: row.status === 'cleaned' ? 'approved_override' : row.status,
        });
      }
    }

    if (rowChanged) {
      affectedRowSet.add(row.sourceRow);
      return {
        ...row,
        status: row.status === 'cleaned' ? ('approved_override' as const) : row.status,
        cleanedValues: nextCleaned,
        humanDecision: {
          action: 'correct' as const,
          note: `Applied multi-column rule "${rule.name}"`,
          timestamp: now,
          previousValues: { ...row.cleanedValues },
        },
      };
    }

    return row;
  });

  return {
    updatedRows,
    affectedRowCount: affectedRowSet.size,
    auditEvents,
  };
}
