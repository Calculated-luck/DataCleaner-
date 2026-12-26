import { describe, expect, it } from 'vitest';
import type { ProcessedRow, RawRow } from '../types/pipeline';
import { classifyCellDiff, computeDatasetDiff } from './cellDiffEngine';

describe('cellDiffEngine', () => {
  it('classifies unchanged, modified, filled, and cleared transitions', () => {
    expect(classifyCellDiff('abc', 'abc')).toBe('unchanged');
    expect(classifyCellDiff('abc', 'ABC')).toBe('modified');
    expect(classifyCellDiff('', 'filled')).toBe('filled');
    expect(classifyCellDiff('value', '')).toBe('cleared');
    expect(classifyCellDiff(null, undefined)).toBe('unchanged');
  });

  it('computes per-row and per-column change summaries accurately', () => {
    const raw: RawRow[] = [
      { sourceRow: 1, values: { id: '1', name: ' alice ', email: 'N/A', city: '' } },
      { sourceRow: 2, values: { id: '2', name: 'Bob', email: 'bob@example.com', city: 'LA' } },
    ];
    const processed: ProcessedRow[] = [
      {
        sourceRow: 1,
        status: 'cleaned',
        originalValues: raw[0].values,
        cleanedValues: { id: '1', name: 'Alice', email: '', city: 'Boston' },
        issues: [],
        reasonCodes: [],
      },
      {
        sourceRow: 2,
        status: 'quarantined',
        originalValues: raw[1].values,
        cleanedValues: { id: '2', name: 'Bob', email: 'bob@example.com', city: 'LA' },
        issues: [],
        reasonCodes: ['INVALID_EMAIL'],
      },
    ];

    const result = computeDatasetDiff(raw, processed, ['id', 'name', 'email', 'city']);
    expect(result.changedRowCount).toBe(1);
    expect(result.totalModifiedCells).toBe(1);
    expect(result.totalClearedCells).toBe(1);
    expect(result.totalFilledCells).toBe(1);
    expect(result.columnChangeCounts).toEqual({ id: 0, name: 1, email: 1, city: 1 });

    expect(result.rowsBySourceRow[1].cells.name.status).toBe('modified');
    expect(result.rowsBySourceRow[1].cells.email.status).toBe('cleared');
    expect(result.rowsBySourceRow[1].cells.city.status).toBe('filled');
    expect(result.rowsBySourceRow[2].quarantined).toBe(true);
    expect(result.rowsBySourceRow[2].totalChangedCells).toBe(0);
  });

  it('handles missing raw rows, ID fallback matching, and mismatched column counts safely', () => {
    const raw: RawRow[] = [
      { sourceRow: 99, values: { id: 'EMP-1', name: '  dana ' } },
    ];
    const processed: ProcessedRow[] = [
      {
        sourceRow: 1,
        status: 'cleaned',
        originalValues: { id: 'EMP-1', name: '  dana ', extra: 'old' },
        cleanedValues: { id: 'EMP-1', name: 'Dana', extra: 'new', added: 'yes' },
        issues: [],
        reasonCodes: [],
      },
      {
        sourceRow: 2,
        status: 'cleaned',
        originalValues: { id: 'EMP-2', name: 'evan' },
        cleanedValues: { id: 'EMP-2', name: 'Evan' },
        issues: [],
        reasonCodes: [],
      },
    ];

    const result = computeDatasetDiff(raw, processed, ['id', 'name'], { idColumn: 'id' });
    expect(result.rowsBySourceRow[1].matchKey).toBe('id:EMP-1');
    expect(result.rowsBySourceRow[1].missingRawRow).toBe(false);
    expect(result.rowsBySourceRow[1].cells.name.status).toBe('modified');
    expect(result.rowsBySourceRow[1].cells.added.status).toBe('filled');

    expect(result.rowsBySourceRow[2].missingRawRow).toBe(true);
    expect(result.rowsBySourceRow[2].cells.name.status).toBe('modified');
  });
});
