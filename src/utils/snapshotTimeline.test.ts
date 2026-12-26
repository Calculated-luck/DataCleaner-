import { describe, expect, it } from 'vitest';
import type { CleaningRuleConfig, ProcessedRow } from '../types/pipeline';
import {
  addSnapshot,
  compareSnapshots,
  createSnapshot,
  restoreSnapshot,
} from './snapshotTimeline';

const BASE_RULES: CleaningRuleConfig = {
  version: 'v2.0.0',
  label: 'Safe Default',
  trimWhitespace: true,
  normalizeNullTokens: true,
  normalizeTextCasing: false,
  parseUnambiguousDates: true,
  dateDisambiguation: 'strict_quarantine',
  deduplicateExactRows: true,
  quarantineDuplicateKeys: true,
  primaryKeyColumn: 'id',
  autoFixOcrDigits: false,
  quarantineOutOfRange: true,
  quarantineMissingRequired: true,
  quarantineMissingOptional: false,
  detectOutliersIqr: true,
};

function makeRows(statuses: ProcessedRow['status'][]): ProcessedRow[] {
  return statuses.map((status, idx) => ({
    sourceRow: idx + 1,
    status,
    originalValues: { id: String(idx + 1), name: 'raw' },
    cleanedValues: { id: String(idx + 1), name: 'clean' },
    issues: [],
    reasonCodes: status === 'quarantined' ? ['INVALID_TYPE'] : [],
  }));
}

describe('snapshotTimeline', () => {
  it('creates strictly immutable snapshots immune to external mutation', () => {
    const rows = makeRows(['cleaned', 'quarantined']);
    const rules = { ...BASE_RULES };
    const notes: Record<number, string> = { 2: 'Check value' };

    const snap = createSnapshot({
      label: 'Baseline',
      rules,
      schema: [],
      processedRows: rows,
      auditEvents: [],
      afterProfile: null,
      summary: null,
      changedCellCount: 3,
      rowNotes: notes,
    });

    // Mutate inputs after snapshot creation
    rows[0].cleanedValues.name = 'MUTATED';
    rules.trimWhitespace = false;
    notes[2] = 'MUTATED';

    expect(snap.processedRows[0].cleanedValues.name).toBe('clean');
    expect(snap.rules.trimWhitespace).toBe(true);
    expect(snap.rowNotes[2]).toBe('Check value');
    expect(snap.cleanedCount).toBe(1);
    expect(snap.quarantinedCount).toBe(1);
  });

  it('compares two snapshots and reports metric deltas plus rule changes', () => {
    const snapA = createSnapshot({
      id: 'a',
      label: 'Initial',
      rules: BASE_RULES,
      schema: [],
      processedRows: makeRows(['cleaned', 'quarantined', 'quarantined']),
      auditEvents: [],
      afterProfile: null,
      summary: null,
      changedCellCount: 2,
      rowNotes: { 2: 'Needs review' },
    });

    const snapB = createSnapshot({
      id: 'b',
      label: 'After review',
      rules: { ...BASE_RULES, version: 'v2.1.0', normalizeTextCasing: true },
      schema: [],
      processedRows: makeRows(['cleaned', 'cleaned', 'approved_override']),
      auditEvents: [],
      afterProfile: null,
      summary: null,
      changedCellCount: 5,
      rowNotes: { 2: 'Needs review', 3: 'Approved' },
    });

    const diff = compareSnapshots(snapA, snapB);
    expect(diff.isIdentical).toBe(false);
    expect(diff.cleanedDelta).toBe(2);
    expect(diff.quarantinedDelta).toBe(-2);
    expect(diff.modifiedCellsDelta).toBe(3);
    expect(diff.notesDelta).toBe(1);
    expect(diff.ruleChanges.map((r) => r.field)).toEqual(['normalizeTextCasing', 'version']);

    const same = compareSnapshots(snapA, snapA);
    expect(same.isIdentical).toBe(true);
  });

  it('restores a deep-cloned state by id and returns null for unknown ids', () => {
    const snap1 = createSnapshot({
      id: 'baseline',
      label: 'Baseline',
      rules: BASE_RULES,
      schema: [],
      processedRows: makeRows(['cleaned']),
      auditEvents: [],
      afterProfile: null,
      summary: null,
      changedCellCount: 1,
      rowNotes: { 1: 'Keep note' },
    });

    let timeline = addSnapshot([], snap1);
    const snap2 = createSnapshot({
      id: 'later',
      label: 'Later',
      rules: { ...BASE_RULES, normalizeTextCasing: true },
      schema: [],
      processedRows: makeRows(['quarantined']),
      auditEvents: [],
      afterProfile: null,
      summary: null,
      changedCellCount: 4,
    });
    timeline = addSnapshot(timeline, snap2);

    const restored = restoreSnapshot(timeline, 'baseline');
    expect(restored).not.toBeNull();
    expect(restored!.rules.normalizeTextCasing).toBe(false);
    expect(restored!.rowNotes[1]).toBe('Keep note');

    // Mutate restored output and confirm snapshot remains clean
    restored!.rowNotes[1] = 'Changed after restore';
    expect(timeline[0].rowNotes[1]).toBe('Keep note');

    expect(restoreSnapshot(timeline, 'missing-id')).toBeNull();
  });

  it('preserves baseline snapshot when capping timeline length', () => {
    let timeline = [
      createSnapshot({
        id: 'base',
        label: 'Baseline',
        rules: BASE_RULES,
        schema: [],
        processedRows: makeRows(['cleaned']),
        auditEvents: [],
        afterProfile: null,
        summary: null,
        changedCellCount: 0,
      }),
    ];

    for (let i = 1; i <= 5; i++) {
      timeline = addSnapshot(
        timeline,
        createSnapshot({
          id: `s-${i}`,
          label: `S${i}`,
          rules: BASE_RULES,
          schema: [],
          processedRows: makeRows(['cleaned']),
          auditEvents: [],
          afterProfile: null,
          summary: null,
          changedCellCount: i,
        }),
        3
      );
    }

    expect(timeline.map((s) => s.id)).toEqual(['base', 's-4', 's-5']);
  });
});
