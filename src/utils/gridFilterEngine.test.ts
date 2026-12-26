import { describe, expect, it } from 'vitest';
import {
  createEmptyGridFilterState,
  filterGridRows,
  getActiveFilterChips,
  matchesColumnFilter,
  removeFilterChip,
  serializeSelection,
} from './gridFilterEngine';
import type { RowDiffSummary } from './cellDiffEngine';

interface SampleRow {
  sourceRow: number;
  values: Record<string, string>;
}

const SAMPLE_ROWS: SampleRow[] = [
  { sourceRow: 1, values: { name: 'Alice Smith', age: '32', city: 'Boston', email: 'alice@example.com' } },
  { sourceRow: 2, values: { name: 'Bob Jones', age: '45', city: 'Seattle', email: '' } },
  { sourceRow: 3, values: { name: 'Alicia Keys', age: '28', city: 'boston', email: 'alicia@example.com' } },
  { sourceRow: 4, values: { name: 'Carlos Diaz', age: '$1,250.50', city: 'Austin', email: 'carlos@example.com' } },
];

describe('gridFilterEngine', () => {
  it('supports text contains, equals, and startsWith filters', () => {
    expect(matchesColumnFilter('Alice Smith', { type: 'text', textOp: 'contains', textValue: 'ice' })).toBe(true);
    expect(matchesColumnFilter('Alice Smith', { type: 'text', textOp: 'equals', textValue: 'alice smith' })).toBe(true);
    expect(matchesColumnFilter('Alice Smith', { type: 'text', textOp: 'equals', textValue: 'Alice' })).toBe(false);
    expect(matchesColumnFilter('Alice Smith', { type: 'text', textOp: 'startsWith', textValue: 'ali' })).toBe(true);
    expect(matchesColumnFilter('Alice Smith', { type: 'text', textOp: 'startsWith', textValue: 'smith' })).toBe(false);
  });

  it('supports numeric range filtering including currency-formatted values', () => {
    expect(matchesColumnFilter('32', { type: 'number', min: 30, max: 40 })).toBe(true);
    expect(matchesColumnFilter('45', { type: 'number', min: 30, max: 40 })).toBe(false);
    expect(matchesColumnFilter('$1,250.50', { type: 'number', min: 1000 })).toBe(true);
    expect(matchesColumnFilter('not-a-number', { type: 'number', min: 0 })).toBe(false);
  });

  it('supports empty and non-empty presence checks', () => {
    expect(matchesColumnFilter('', { type: 'text', emptyMode: 'empty' })).toBe(true);
    expect(matchesColumnFilter('   ', { type: 'text', emptyMode: 'empty' })).toBe(true);
    expect(matchesColumnFilter('abc', { type: 'text', emptyMode: 'empty' })).toBe(false);
    expect(matchesColumnFilter('abc', { type: 'text', emptyMode: 'not_empty' })).toBe(true);
    expect(matchesColumnFilter('', { type: 'text', emptyMode: 'not_empty' })).toBe(false);
  });

  it('combines multi-column filters, search, changedOnly, and hasNoteOnly', () => {
    const diffs: Record<number, RowDiffSummary> = {
      1: { sourceRow: 1, matchKey: 'row:1', missingRawRow: false, quarantined: false, totalChangedCells: 1, changedColumns: ['city'], cells: {} },
      2: { sourceRow: 2, matchKey: 'row:2', missingRawRow: false, quarantined: false, totalChangedCells: 0, changedColumns: [], cells: {} },
      3: { sourceRow: 3, matchKey: 'row:3', missingRawRow: false, quarantined: false, totalChangedCells: 2, changedColumns: ['name', 'city'], cells: {} },
    };
    const notes: Record<number, string> = {
      1: 'Verified address',
      3: '   ',
    };

    const state = {
      columnFilters: {
        city: { type: 'text' as const, textOp: 'equals' as const, textValue: 'boston' },
        age: { type: 'number' as const, min: 25, max: 35 },
      },
      changedOnly: true,
      hasNoteOnly: true,
    };

    const filtered = filterGridRows(SAMPLE_ROWS, {
      state,
      search: 'alice',
      getSourceRow: (r) => r.sourceRow,
      getCellValue: (r, col) => r.values[col] ?? '',
      getSearchExtra: (r) => Object.values(r.values).join(' '),
      diffBySourceRow: diffs,
      rowNotes: notes,
    });

    expect(filtered.map((r) => r.sourceRow)).toEqual([1]);
  });

  it('generates and removes active filter chips cleanly', () => {
    const initial = {
      columnFilters: {
        city: { type: 'text' as const, textOp: 'startsWith' as const, textValue: 'Bos' },
        age: { type: 'number' as const, min: 20, max: 50 },
      },
      changedOnly: true,
      hasNoteOnly: true,
    };

    const chips = getActiveFilterChips(initial, ['age', 'city']);
    expect(chips).toHaveLength(4);

    const withoutCity = removeFilterChip(initial, { kind: 'column', column: 'city' });
    expect(withoutCity.columnFilters.city).toBeUndefined();
    expect(withoutCity.columnFilters.age).toBeDefined();

    const withoutChanged = removeFilterChip(withoutCity, { kind: 'changedOnly' });
    expect(withoutChanged.changedOnly).toBe(false);

    const empty = createEmptyGridFilterState();
    expect(getActiveFilterChips(empty, ['age', 'city'])).toEqual([]);
  });

  it('serializes selection as clean TSV and properly escaped RFC-4180 CSV', () => {
    const rows = [
      { name: 'Smith, "Alice"', note: 'line1\nline2\ttabbed', score: '10' },
      { name: '=SUM(A1)', note: 'plain', score: '20' },
    ];

    const csv = serializeSelection(rows, ['name', 'note', 'score'], 'csv', (r, col) => r[col as keyof typeof r]);
    expect(csv).toBe(
      [
        'name,note,score',
        '"Smith, ""Alice""","line1\nline2\ttabbed",10',
        '=SUM(A1),plain,20',
      ].join('\n')
    );

    const csvSafe = serializeSelection(
      rows,
      ['name', 'score'],
      'csv',
      (r, col) => r[col as keyof typeof r],
      { neutralizeFormulas: true }
    );
    expect(csvSafe).toContain("'=SUM(A1)");

    const tsv = serializeSelection(rows, ['name', 'note'], 'tsv', (r, col) => r[col as keyof typeof r]);
    expect(tsv).toBe('name\tnote\nSmith, "Alice"\tline1 line2 tabbed\n=SUM(A1)\tplain');
  });
});
