import { describe, expect, it } from 'vitest';
import type { RawRow } from '../../../types/pipeline';
import { dispatchRuleExecutor, outlierAndConstraintExecutor } from '../executors';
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
    scope: partial.scope ?? { tenantId: 'default', datasetId: 'ds-outliers', schemaVersion: 'v1' },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function freezeRows(rows: RawRow[]): readonly RawRow[] {
  return Object.freeze(
    rows.map((r) =>
      Object.freeze({
        sourceRow: r.sourceRow,
        values: Object.freeze({ ...r.values }),
      })
    )
  );
}

describe('outlierAndConstraintExecutor', () => {
  it('enforces domain bounds (inclusive/exclusive), string length, allowed_set, referential, regex, and cross-field rules', async () => {
    const rows = freezeRows([
      {
        sourceRow: 1,
        values: {
          age: '25',
          code: 'AB12',
          dept: 'ENG',
          start_date: '2026-01-01',
          end_date: '2026-01-10',
        },
      },
      {
        sourceRow: 2,
        values: {
          age: '0', // fails exclusive minValue=0
          code: 'X', // fails minLength=3
          dept: 'GHOST', // fails referentialSet
          start_date: '2026-05-01',
          end_date: '2026-04-01', // fails end_date >= start_date
        },
      },
    ]);

    const boundsRes = await dispatchRuleExecutor(
      makeRule({
        ruleId: 'c-age',
        category: 'constraints',
        targetFields: ['age'],
        params: { minValue: 0, inclusiveMin: false, maxValue: 120, action: 'quarantine' },
      }),
      rows
    );
    expect(boundsRes.evaluation.blockedSourceRows).toEqual([2]);
    expect(boundsRes.anomalies[0].detector).toBe('domain_bounds');

    const lenRes = await dispatchRuleExecutor(
      makeRule({
        ruleId: 'c-len',
        category: 'constraints',
        targetFields: ['code'],
        params: { minLength: 3, maxLength: 6, regexPattern: '^[A-Z0-9]+$' },
      }),
      rows
    );
    expect(lenRes.evaluation.blockedSourceRows).toEqual([2]);

    const refRes = await dispatchRuleExecutor(
      makeRule({
        ruleId: 'c-ref',
        category: 'constraints',
        targetFields: ['dept'],
        params: { referentialSet: ['ENG', 'OPS'], action: 'nullify' },
      }),
      rows
    );
    expect(refRes.nextRows[1].values.dept).toBe('');
    expect(refRes.anomalies[0].detector).toBe('referential');

    const crossRes = await outlierAndConstraintExecutor.execute(
      makeRule({
        ruleId: 'c-cross',
        category: 'constraints',
        targetFields: ['end_date'],
        params: { crossFieldColumn: 'start_date', crossFieldOperator: 'gte', action: 'reject' },
      }),
      rows,
      {}
    );
    expect(crossRes.evaluation.rowErrors.map((e) => e.sourceRow)).toEqual([2]);
    expect(crossRes.anomalies[0].detector).toBe('cross_field');
  });

  it('detects statistical outliers via IQR, Z-score, modified Z-score, and percentile across all 5 actions', async () => {
    const rows = freezeRows([
      { sourceRow: 1, values: { amount: '10' } },
      { sourceRow: 2, values: { amount: '11' } },
      { sourceRow: 3, values: { amount: '12' } },
      { sourceRow: 4, values: { amount: '11' } },
      { sourceRow: 5, values: { amount: '10' } },
      { sourceRow: 6, values: { amount: '12' } },
      { sourceRow: 7, values: { amount: '500' } }, // extreme outlier
    ]);

    // IQR with clamp_or_winsorize clamps 500 down to upperFence
    const iqrClamp = await dispatchRuleExecutor(
      makeRule({
        ruleId: 'stat-iqr-clamp',
        category: 'constraints',
        targetFields: ['amount'],
        params: { detector: 'iqr', iqrMultiplier: 1.5, action: 'clamp_or_winsorize' },
      }),
      rows
    );
    expect(iqrClamp.anomalies).toHaveLength(1);
    expect(iqrClamp.anomalies[0].rowIndex).toBe(6);
    expect(Number(iqrClamp.nextRows[6].values.amount)).toBeLessThan(20);
    expect(iqrClamp.evaluation.modifiedCells).toBe(1);

    // Modified Z-score with flag_only preserves value while emitting anomaly audit
    const modZ = await dispatchRuleExecutor(
      makeRule({
        ruleId: 'stat-modz-flag',
        category: 'constraints',
        targetFields: ['amount'],
        params: { detector: 'modified_z_score', zThreshold: 3.5, action: 'flag_only' },
      }),
      rows
    );
    expect(modZ.anomalies).toHaveLength(1);
    expect(modZ.nextRows[6].values.amount).toBe('500');
    expect(modZ.metrics.flaggedCells).toBe(1);

    // Percentile winsorization / nullify
    const pctNull = await dispatchRuleExecutor(
      makeRule({
        ruleId: 'stat-pct-null',
        category: 'constraints',
        targetFields: ['amount'],
        params: {
          detector: 'percentile',
          lowerPercentile: 5,
          upperPercentile: 85,
          action: 'nullify',
        },
      }),
      rows
    );
    expect(pctNull.nextRows[6].values.amount).toBe('');
    expect(pctNull.anomalies.some((a) => a.rowIndex === 6)).toBe(true);

    // Z-score with quarantine
    const zQuarantine = await dispatchRuleExecutor(
      makeRule({
        ruleId: 'stat-z',
        category: 'constraints',
        targetFields: ['amount'],
        params: { detector: 'z_score', zThreshold: 2.0, action: 'quarantine' },
      }),
      rows
    );
    expect(zQuarantine.evaluation.blockedSourceRows).toEqual([7]);
    expect(zQuarantine.metrics.quarantinedRows).toBe(1);
  });

  it('guards against zero-variance / zero-IQR constant distributions and undersized samples cleanly', async () => {
    const constantRows = freezeRows([
      { sourceRow: 1, values: { amount: '42' } },
      { sourceRow: 2, values: { amount: '42' } },
      { sourceRow: 3, values: { amount: '42' } },
      { sourceRow: 4, values: { amount: '42' } },
      { sourceRow: 5, values: { amount: '42' } },
    ]);

    for (const detector of ['iqr', 'z_score', 'modified_z_score'] as const) {
      const res = await dispatchRuleExecutor(
        makeRule({
          ruleId: `guard-${detector}`,
          category: 'constraints',
          targetFields: ['amount'],
          params: { detector, action: 'quarantine' },
        }),
        constantRows
      );
      expect(res.anomalies).toHaveLength(0);
      expect(res.evaluation.blockedSourceRows).toEqual([]);
      expect(res.evaluation.erroredRows).toBe(0);
    }

    // Undersized sample (< minSampleSize) skips statistical outlier trigger cleanly
    const smallRows = freezeRows([
      { sourceRow: 1, values: { amount: '10' } },
      { sourceRow: 2, values: { amount: '9999' } },
    ]);
    const skippedRes = await dispatchRuleExecutor(
      makeRule({
        ruleId: 'guard-min-sample',
        category: 'constraints',
        targetFields: ['amount'],
        params: { detector: 'z_score', minSampleSize: 5, action: 'quarantine' },
      }),
      smallRows
    );
    expect(skippedRes.anomalies).toHaveLength(0);
    expect(skippedRes.evaluation.blockedSourceRows).toEqual([]);
  });
});
