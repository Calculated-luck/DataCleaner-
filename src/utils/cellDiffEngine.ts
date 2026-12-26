import type { ProcessedRow, RawRow } from '../types/pipeline';

export type CellDiffStatus = 'unchanged' | 'modified' | 'cleared' | 'filled';

export interface CellDiff {
  column: string;
  before: string;
  after: string;
  status: CellDiffStatus;
}

export interface RowDiffSummary {
  sourceRow: number;
  matchKey: string;
  missingRawRow: boolean;
  quarantined: boolean;
  totalChangedCells: number;
  changedColumns: string[];
  cells: Record<string, CellDiff>;
}

export interface DatasetDiffResult {
  rowsBySourceRow: Record<number, RowDiffSummary>;
  columnChangeCounts: Record<string, number>;
  totalModifiedCells: number;
  totalClearedCells: number;
  totalFilledCells: number;
  changedRowCount: number;
}

export interface ComputeDatasetDiffOptions {
  /** Optional ID column used as fallback when sourceRow is not found in rawRows. */
  idColumn?: string;
}

function normalizeCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value);
}

/**
 * Classifies a single cell transition between raw (before) and cleaned (after).
 */
export function classifyCellDiff(before: unknown, after: unknown): CellDiffStatus {
  const b = normalizeCell(before);
  const a = normalizeCell(after);
  if (b === a) return 'unchanged';
  if (b === '' && a !== '') return 'filled';
  if (b !== '' && a === '') return 'cleared';
  return 'modified';
}

/**
 * Compares raw parsed rows against cleaned/processed output rows by sourceRow
 * (with optional fallback matching by ID column). Safely handles missing raw rows,
 * quarantined rows, and mismatched column sets without throwing.
 */
export function computeDatasetDiff(
  rawRows: RawRow[] | null | undefined,
  processedRows: ProcessedRow[] | null | undefined,
  headers: string[] | null | undefined,
  options?: ComputeDatasetDiffOptions
): DatasetDiffResult {
  const safeRaw = Array.isArray(rawRows) ? rawRows : [];
  const safeProcessed = Array.isArray(processedRows) ? processedRows : [];
  const baseHeaders = Array.isArray(headers) ? headers : [];
  const idColumn = options?.idColumn?.trim() || '';

  const rawBySourceRow = new Map<number, RawRow>();
  const rawById = new Map<string, RawRow>();

  for (const raw of safeRaw) {
    if (!raw || typeof raw !== 'object') continue;
    rawBySourceRow.set(raw.sourceRow, raw);
    if (idColumn && raw.values && typeof raw.values === 'object') {
      const idVal = normalizeCell(raw.values[idColumn]).trim();
      if (idVal && !rawById.has(idVal)) {
        rawById.set(idVal, raw);
      }
    }
  }

  const rowsBySourceRow: Record<number, RowDiffSummary> = {};
  const columnChangeCounts: Record<string, number> = {};
  for (const h of baseHeaders) {
    columnChangeCounts[h] = 0;
  }

  let totalModifiedCells = 0;
  let totalClearedCells = 0;
  let totalFilledCells = 0;
  let changedRowCount = 0;

  for (const row of safeProcessed) {
    if (!row || typeof row !== 'object') continue;
    const cleanedVals = row.cleanedValues && typeof row.cleanedValues === 'object' ? row.cleanedValues : {};
    const origVals = row.originalValues && typeof row.originalValues === 'object' ? row.originalValues : {};

    let matchedRaw = rawBySourceRow.get(row.sourceRow);
    let matchKey = `row:${row.sourceRow}`;

    if (!matchedRaw && idColumn) {
      const candidateId = normalizeCell(cleanedVals[idColumn] ?? origVals[idColumn]).trim();
      if (candidateId) {
        const byId = rawById.get(candidateId);
        if (byId) {
          matchedRaw = byId;
          matchKey = `id:${candidateId}`;
        }
      }
    }

    const missingRawRow = !matchedRaw;
    const beforeSource = matchedRaw?.values && typeof matchedRaw.values === 'object'
      ? matchedRaw.values
      : origVals;

    // Union of declared headers + keys present on either side handles mismatched column counts safely
    const colSet = new Set<string>(baseHeaders);
    Object.keys(beforeSource).forEach((k) => colSet.add(k));
    Object.keys(cleanedVals).forEach((k) => colSet.add(k));

    const cells: Record<string, CellDiff> = {};
    const changedColumns: string[] = [];

    for (const col of colSet) {
      const before = normalizeCell(beforeSource[col]);
      const after = normalizeCell(cleanedVals[col]);
      const status = classifyCellDiff(before, after);

      cells[col] = { column: col, before, after, status };

      if (status !== 'unchanged') {
        changedColumns.push(col);
        columnChangeCounts[col] = (columnChangeCounts[col] ?? 0) + 1;
        if (status === 'modified') totalModifiedCells += 1;
        else if (status === 'cleared') totalClearedCells += 1;
        else if (status === 'filled') totalFilledCells += 1;
      }
    }

    if (changedColumns.length > 0) {
      changedRowCount += 1;
    }

    rowsBySourceRow[row.sourceRow] = {
      sourceRow: row.sourceRow,
      matchKey,
      missingRawRow,
      quarantined: row.status === 'quarantined',
      totalChangedCells: changedColumns.length,
      changedColumns,
      cells,
    };
  }

  return {
    rowsBySourceRow,
    columnChangeCounts,
    totalModifiedCells,
    totalClearedCells,
    totalFilledCells,
    changedRowCount,
  };
}
