import { describe, expect, it } from 'vitest';
import type { RawRow } from '../../../types/pipeline';
import {
  deduplicationExecutor,
  dispatchRuleExecutor,
  missingValueExecutor,
} from '../executors';
import type { RuleConfig } from '../types';

function makeRule(
  partial: Partial<RuleConfig> & Pick<RuleConfig, 'ruleId' | 'category' | 'targetFields'>
): RuleConfig {
  return {
    ruleId: partial.ruleId,
    category: partial.category,
    name: partial.name ?? partial.ruleId,
    targetFields: partial.targetFields,
    params: partial.params ?? {},
    enabled: partial.enabled ?? true,
    priority: partial.priority ?? 10,
    severity: partial.severity ?? 'invalid',
    scope: partial.scope ?? { tenantId: 'default', datasetId: 'ds-test', schemaVersion: 'v1' },
    dependsOn: partial.dependsOn,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function deepFreezeRows(rows: RawRow[]): readonly RawRow[] {
  return Object.freeze(
    rows.map((r) =>
      Object.freeze({
        sourceRow: r.sourceRow,
        values: Object.freeze({ ...r.values }),
      })
    )
  );
}

describe('missingValueExecutor & deduplicationExecutor', () => {
  describe('missingValueExecutor', () => {
    it('drops rows containing null tokens cleanly with DroppedRowRecord audit without mutating inputs', async () => {
      const frozen = deepFreezeRows([
        { sourceRow: 1, values: { id: 'r1', city: 'Austin', amount: '10' } },
        { sourceRow: 2, values: { id: 'r2', city: 'N/A', amount: '20' } },
        { sourceRow: 3, values: { id: 'r3', city: 'TBD', amount: '30' } },
      ]);

      const rule = makeRule({
        ruleId: 'mv-drop',
        category: 'missing_values',
        targetFields: ['city'],
        params: { strategy: 'drop_row' },
      });

      const res = await dispatchRuleExecutor(rule, frozen);
      expect(res.evaluation.skippedSourceRows).toEqual([2, 3]);
      expect(res.droppedRows).toHaveLength(2);
      expect(res.droppedRows[0]).toMatchObject({
        rowIndex: 1,
        rowId: 'r2',
        triggeringColumns: ['city'],
      });
      expect(res.metrics.missingOrNull).toBe(2);
      expect(res.metrics.droppedRows).toBe(2);
      expect(res.metrics.validRows).toBe(1);
      expect(frozen[1].values.city).toBe('N/A');
    });

    it('fills constant and per-column defaults with extraNullTokens and logs ImputationRecords', async () => {
      const rows = deepFreezeRows([
        { sourceRow: 1, values: { id: '1', region: 'UNKNOWN', tier: '--' } },
        { sourceRow: 2, values: { id: '2', region: 'West', tier: 'Gold' } },
      ]);

      const rule = makeRule({
        ruleId: 'mv-default',
        category: 'missing_values',
        targetFields: ['region', 'tier'],
        params: {
          strategy: 'fill_default',
          extraNullTokens: ['unknown'],
          defaultMap: { region: 'North America', tier: 'Standard' },
        },
      });

      const res = await missingValueExecutor.execute(rule, rows, {});
      expect(res.nextRows[0].values).toEqual({
        id: '1',
        region: 'North America',
        tier: 'Standard',
      });
      expect(res.imputations).toHaveLength(2);
      expect(res.imputations[0]).toMatchObject({
        rowId: '1',
        column: 'region',
        strategy: 'fill_default',
        imputedValue: 'North America',
      });
      expect(res.metrics.imputedCells).toBe(2);
    });

    it('computes mean and median across active slice safely and handles all-null columns gracefully', async () => {
      const rows = deepFreezeRows([
        { sourceRow: 1, values: { score: '10', emptyCol: '' } },
        { sourceRow: 2, values: { score: '20', emptyCol: 'null' } },
        { sourceRow: 3, values: { score: 'N/A', emptyCol: '-' } },
        { sourceRow: 4, values: { score: '100', emptyCol: 'nil' } },
      ]);

      const meanRes = await dispatchRuleExecutor(
        makeRule({
          ruleId: 'mv-mean',
          category: 'missing_values',
          targetFields: ['score', 'emptyCol'],
          params: { strategy: 'impute_mean', precision: 2 },
        }),
        rows
      );
      // Mean of [10, 20, 100] = 43.33
      expect(meanRes.nextRows[2].values.score).toBe('43.33');
      // All-null column remains empty without crashing or producing NaN
      expect(meanRes.nextRows[0].values.emptyCol).toBe('');

      const medianRes = await dispatchRuleExecutor(
        makeRule({
          ruleId: 'mv-median',
          category: 'missing_values',
          targetFields: ['score'],
          params: { strategy: 'impute_median', precision: 1 },
        }),
        rows
      );
      // Median of [10, 20, 100] = 20
      expect(medianRes.nextRows[2].values.score).toBe('20');
      expect(medianRes.imputations[0].strategy).toBe('impute_median');
    });

    it('computes mode with deterministic tie-breaking (first_seen vs lexicographic)', async () => {
      const rows = deepFreezeRows([
        { sourceRow: 1, values: { status: 'Pending' } },
        { sourceRow: 2, values: { status: 'Active' } },
        { sourceRow: 3, values: { status: '' } },
      ]);

      const firstSeen = await dispatchRuleExecutor(
        makeRule({
          ruleId: 'mv-mode-1',
          category: 'missing_values',
          targetFields: ['status'],
          params: { strategy: 'impute_mode', modeTieBreak: 'first_seen' },
        }),
        rows
      );
      expect(firstSeen.nextRows[2].values.status).toBe('Pending');

      const lexi = await dispatchRuleExecutor(
        makeRule({
          ruleId: 'mv-mode-2',
          category: 'missing_values',
          targetFields: ['status'],
          params: { strategy: 'impute_mode', modeTieBreak: 'lexicographic' },
        }),
        rows
      );
      expect(lexi.nextRows[2].values.status).toBe('Active');
    });

    it('executes carry_forward (LOCF) respecting leadingNullPolicy and maxGap bounds', async () => {
      const rows = deepFreezeRows([
        { sourceRow: 1, values: { temp: '' } }, // leading null
        { sourceRow: 2, values: { temp: '72' } },
        { sourceRow: 3, values: { temp: 'null' } }, // gap 1 -> filled with 72
        { sourceRow: 4, values: { temp: '' } }, // gap 2 -> exceeds maxGap=1 -> quarantine
      ]);

      const res = await dispatchRuleExecutor(
        makeRule({
          ruleId: 'mv-locf',
          category: 'missing_values',
          targetFields: ['temp'],
          params: {
            strategy: 'carry_forward',
            maxGap: 1,
            leadingNullPolicy: 'fill_constant',
            constantValue: '0',
            exceededGapPolicy: 'quarantine',
          },
        }),
        rows
      );

      expect(res.nextRows[0].values.temp).toBe('0');
      expect(res.nextRows[2].values.temp).toBe('72');
      expect(res.imputations[1].sourceRowIndex).toBe(2);
      expect(res.evaluation.blockedSourceRows).toEqual([4]);
    });
  });

  describe('deduplicationExecutor', () => {
    it('supports normalized composite keys and all 4 survivor strategies with deterministic SHA-256 group IDs', async () => {
      const rows = deepFreezeRows([
        {
          sourceRow: 1,
          values: {
            id: 'r1',
            email: '  Alice.Smith@Corp.com ',
            dept: 'Sales ',
            city: '',
            updated_at: '2026-01-01',
          },
        },
        {
          sourceRow: 2,
          values: {
            id: 'r2',
            email: 'alice.smith@corp.com',
            dept: 'SALES',
            city: 'Austin',
            updated_at: '2026-03-10',
          },
        },
        {
          sourceRow: 3,
          values: {
            id: 'r3',
            email: 'alice.smith@corp.com',
            dept: 'sales',
            city: 'Austin',
            updated_at: '2026-02-01',
          },
        },
      ]);

      // Strategy: first -> keeps r1, drops r2 & r3
      const firstRes = await dispatchRuleExecutor(
        makeRule({
          ruleId: 'dedup-first',
          category: 'deduplication',
          targetFields: ['email', 'dept'],
          params: {
            keyFields: ['email', 'dept'],
            matchMode: 'normalized',
            survivorStrategy: 'first',
            duplicateAction: 'drop_duplicate',
          },
        }),
        rows
      );
      expect(firstRes.evaluation.skippedSourceRows).toEqual([2, 3]);
      expect(firstRes.duplicateGroups).toHaveLength(1);
      expect(firstRes.duplicateGroups[0].duplicateGroupId).toMatch(/^dup-[0-9a-f]{12}$/);
      expect(firstRes.duplicateGroups[0].survivorRowId).toBe('r1');
      // Key digest must never contain raw email
      expect(firstRes.duplicateGroups[0].keyDigestRedacted).not.toContain('alice.smith');

      // Strategy: last -> keeps r3, drops r1 & r2
      const lastRes = await dispatchRuleExecutor(
        makeRule({
          ruleId: 'dedup-last',
          category: 'deduplication',
          targetFields: ['email', 'dept'],
          params: {
            matchMode: 'normalized',
            survivorStrategy: 'last',
            duplicateAction: 'drop_duplicate',
          },
        }),
        rows
      );
      expect(lastRes.duplicateGroups[0].survivorRowId).toBe('r3');
      expect(lastRes.evaluation.skippedSourceRows).toEqual([1, 2]);

      // Strategy: latest_timestamp -> keeps r2 (2026-03-10)
      const tsRes = await dispatchRuleExecutor(
        makeRule({
          ruleId: 'dedup-ts',
          category: 'deduplication',
          targetFields: ['email', 'dept'],
          params: {
            matchMode: 'normalized',
            survivorStrategy: 'latest_timestamp',
            timestampColumn: 'updated_at',
            duplicateAction: 'drop_duplicate',
          },
        }),
        rows
      );
      expect(tsRes.duplicateGroups[0].survivorRowId).toBe('r2');
      expect(tsRes.evaluation.skippedSourceRows).toEqual([1, 3]);

      // Strategy: most_complete (tie between r2 & r3 solved by tieBreak='last')
      const compRes = await deduplicationExecutor.execute(
        makeRule({
          ruleId: 'dedup-comp',
          category: 'deduplication',
          targetFields: ['email', 'dept'],
          params: {
            matchMode: 'normalized',
            survivorStrategy: 'most_complete',
            tieBreak: 'last',
            duplicateAction: 'drop_duplicate',
          },
        }),
        rows,
        {}
      );
      expect(compRes.duplicateGroups[0].survivorRowId).toBe('r3');
    });

    it('supports full_row matching, quarantine_duplicate, and flag_only without dropping rows', async () => {
      const rows = deepFreezeRows([
        { sourceRow: 1, values: { a: 'X', b: '1' } },
        { sourceRow: 2, values: { a: 'X', b: '1' } },
        { sourceRow: 3, values: { a: 'Y', b: '2' } },
      ]);

      const flaggedOnly = await dispatchRuleExecutor(
        makeRule({
          ruleId: 'dedup-flag-only',
          category: 'deduplication',
          targetFields: ['*'],
          params: {
            matchScope: 'full_row',
            matchMode: 'exact',
            duplicateAction: 'flag_only',
          },
        }),
        rows
      );
      expect(flaggedOnly.evaluation.skippedSourceRows).toEqual([]);
      expect(flaggedOnly.evaluation.blockedSourceRows).toEqual([]);
      expect(flaggedOnly.metrics.duplicates).toBe(1);
      expect(flaggedOnly.metrics.flaggedCells).toBe(1);

      const quarantined = await dispatchRuleExecutor(
        makeRule({
          ruleId: 'dedup-q',
          category: 'deduplication',
          targetFields: ['*'],
          params: {
            matchScope: 'full_row',
            duplicateAction: 'quarantine_duplicate',
          },
        }),
        rows
      );
      expect(quarantined.evaluation.blockedSourceRows).toEqual([2]);
      expect(quarantined.metrics.quarantinedRows).toBe(1);
    });
  });
});
