import type { RowDiffSummary } from './cellDiffEngine';
import { neutralizeFormulaInjection } from './cleaningRules';

export type RowDensity = 'compact' | 'comfortable' | 'spacious';

export type TextFilterOperator = 'contains' | 'equals' | 'startsWith';

export type EmptyFilterMode = 'any' | 'empty' | 'not_empty';

export interface ColumnFilter {
  type: 'text' | 'number';
  textOp?: TextFilterOperator;
  textValue?: string;
  min?: number;
  max?: number;
  emptyMode?: EmptyFilterMode;
}

export interface GridFilterState {
  columnFilters: Record<string, ColumnFilter>;
  changedOnly: boolean;
  hasNoteOnly: boolean;
}

export type SelectionFormat = 'tsv' | 'csv';

export interface ActiveFilterChip {
  id: string;
  kind: 'column' | 'changedOnly' | 'hasNoteOnly';
  column?: string;
  label: string;
}

export function createEmptyGridFilterState(): GridFilterState {
  return {
    columnFilters: {},
    changedOnly: false,
    hasNoteOnly: false,
  };
}

export function isColumnFilterActive(filter: ColumnFilter | undefined): boolean {
  if (!filter) return false;
  if (filter.emptyMode && filter.emptyMode !== 'any') return true;
  if (filter.type === 'number') {
    const hasMin = typeof filter.min === 'number' && Number.isFinite(filter.min);
    const hasMax = typeof filter.max === 'number' && Number.isFinite(filter.max);
    return hasMin || hasMax;
  }
  return Boolean(filter.textValue && filter.textValue.trim().length > 0);
}

function parseNumericValue(raw: string): number | null {
  const cleaned = raw.trim().replace(/[$,\s]/g, '');
  if (cleaned === '') return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

export function matchesColumnFilter(value: unknown, filter: ColumnFilter | undefined): boolean {
  if (!filter || !isColumnFilterActive(filter)) return true;

  const str = value === null || value === undefined ? '' : String(value);
  const trimmed = str.trim();

  if (filter.emptyMode === 'empty') {
    return trimmed === '';
  }
  if (filter.emptyMode === 'not_empty' && trimmed === '') {
    return false;
  }

  if (filter.type === 'number') {
    const hasMin = typeof filter.min === 'number' && Number.isFinite(filter.min);
    const hasMax = typeof filter.max === 'number' && Number.isFinite(filter.max);
    if (!hasMin && !hasMax) return true;
    const num = parseNumericValue(str);
    if (num === null) return false;
    if (hasMin && num < (filter.min as number)) return false;
    if (hasMax && num > (filter.max as number)) return false;
    return true;
  }

  const needle = (filter.textValue ?? '').trim().toLowerCase();
  if (!needle) return true;
  const haystack = str.toLowerCase();
  const op = filter.textOp ?? 'contains';

  if (op === 'equals') return haystack.trim() === needle;
  if (op === 'startsWith') return haystack.trim().startsWith(needle);
  return haystack.includes(needle);
}

export interface FilterGridRowsOptions<T> {
  state: GridFilterState;
  search?: string;
  getSourceRow: (row: T) => number;
  getCellValue: (row: T, column: string) => string;
  getSearchExtra?: (row: T) => string;
  diffBySourceRow?: Record<number, RowDiffSummary>;
  rowNotes?: Record<number, string>;
}

/**
 * Applies multi-column typed filters, global search, "changed cells only",
 * and "has row note" filters deterministically in a single pass.
 */
export function filterGridRows<T>(rows: T[], options: FilterGridRowsOptions<T>): T[] {
  const {
    state,
    search = '',
    getSourceRow,
    getCellValue,
    getSearchExtra,
    diffBySourceRow,
    rowNotes,
  } = options;

  const q = search.trim().toLowerCase();
  const activeColFilters = Object.entries(state.columnFilters).filter(([, f]) =>
    isColumnFilterActive(f)
  );

  return rows.filter((row) => {
    const sourceRow = getSourceRow(row);

    if (state.changedOnly) {
      const diff = diffBySourceRow?.[sourceRow];
      if (!diff || diff.totalChangedCells === 0) return false;
    }

    if (state.hasNoteOnly) {
      const note = rowNotes?.[sourceRow];
      if (!note || note.trim().length === 0) return false;
    }

    for (const [col, filter] of activeColFilters) {
      if (!matchesColumnFilter(getCellValue(row, col), filter)) {
        return false;
      }
    }

    if (q) {
      const extra = getSearchExtra ? getSearchExtra(row).toLowerCase() : '';
      if (extra.includes(q)) return true;

      // Check all columns referenced by search (caller supplies searchable values via extra or getCellValue)
      return false;
    }

    return true;
  });
}

export function getActiveFilterChips(
  state: GridFilterState,
  headers: string[]
): ActiveFilterChip[] {
  const chips: ActiveFilterChip[] = [];

  if (state.changedOnly) {
    chips.push({
      id: '__changedOnly',
      kind: 'changedOnly',
      label: 'Changed cells only',
    });
  }

  if (state.hasNoteOnly) {
    chips.push({
      id: '__hasNoteOnly',
      kind: 'hasNoteOnly',
      label: 'Has row note',
    });
  }

  const orderedCols = [
    ...headers.filter((h) => h in state.columnFilters),
    ...Object.keys(state.columnFilters).filter((k) => !headers.includes(k)),
  ];

  for (const col of orderedCols) {
    const filter = state.columnFilters[col];
    if (!isColumnFilterActive(filter)) continue;

    const parts: string[] = [];
    if (filter.emptyMode === 'empty') parts.push('is empty');
    else if (filter.emptyMode === 'not_empty') parts.push('not empty');

    if (filter.type === 'number') {
      const hasMin = typeof filter.min === 'number' && Number.isFinite(filter.min);
      const hasMax = typeof filter.max === 'number' && Number.isFinite(filter.max);
      if (hasMin && hasMax) parts.push(`${filter.min}–${filter.max}`);
      else if (hasMin) parts.push(`≥ ${filter.min}`);
      else if (hasMax) parts.push(`≤ ${filter.max}`);
    } else if (filter.textValue && filter.textValue.trim()) {
      const op = filter.textOp ?? 'contains';
      const opLabel = op === 'equals' ? '=' : op === 'startsWith' ? 'starts with' : 'contains';
      parts.push(`${opLabel} "${filter.textValue.trim()}"`);
    }

    chips.push({
      id: `col:${col}`,
      kind: 'column',
      column: col,
      label: `${col}: ${parts.join(', ')}`,
    });
  }

  return chips;
}

export function removeFilterChip(
  state: GridFilterState,
  chip: Pick<ActiveFilterChip, 'kind' | 'column'>
): GridFilterState {
  if (chip.kind === 'changedOnly') {
    return { ...state, changedOnly: false };
  }
  if (chip.kind === 'hasNoteOnly') {
    return { ...state, hasNoteOnly: false };
  }
  if (chip.kind === 'column' && chip.column) {
    const nextFilters = { ...state.columnFilters };
    delete nextFilters[chip.column];
    return { ...state, columnFilters: nextFilters };
  }
  return state;
}

export function serializeFilterStateKey(state: GridFilterState): string {
  const activeCols = Object.keys(state.columnFilters)
    .sort()
    .filter((k) => isColumnFilterActive(state.columnFilters[k]))
    .map((k) => {
      const f = state.columnFilters[k];
      return `${k}:${f.type}:${f.textOp ?? ''}:${f.textValue ?? ''}:${f.min ?? ''}:${f.max ?? ''}:${f.emptyMode ?? ''}`;
    })
    .join(';');
  return `${state.changedOnly ? 1 : 0}|${state.hasNoteOnly ? 1 : 0}|${activeCols}`;
}

export interface SerializeSelectionOptions {
  includeHeader?: boolean;
  neutralizeFormulas?: boolean;
}

function escapeCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function escapeTsvCell(value: string): string {
  // Replace raw tabs and newlines so Excel/Sheets preserves exact column/row boundaries
  return value.replace(/\t/g, ' ').replace(/\r?\n/g, ' ');
}

/**
 * Formats selected rows and visible columns as clean TSV (for Excel/Sheets paste)
 * or RFC-4180 CSV with proper quote escaping.
 */
export function serializeSelection<T>(
  rows: T[],
  columns: string[],
  format: SelectionFormat,
  getCellValue: (row: T, column: string) => string,
  options?: SerializeSelectionOptions
): string {
  const includeHeader = options?.includeHeader ?? true;
  const neutralize = options?.neutralizeFormulas ?? false;
  const lines: string[] = [];

  const formatCell = (raw: string): string => {
    const safe = neutralize ? neutralizeFormulaInjection(raw) : raw;
    return format === 'csv' ? escapeCsvCell(safe) : escapeTsvCell(safe);
  };

  const sep = format === 'csv' ? ',' : '\t';

  if (includeHeader && columns.length > 0) {
    lines.push(columns.map((c) => formatCell(c)).join(sep));
  }

  for (const row of rows) {
    lines.push(
      columns
        .map((col) => {
          const val = getCellValue(row, col);
          return formatCell(val === null || val === undefined ? '' : String(val));
        })
        .join(sep)
    );
  }

  return lines.join('\n');
}
