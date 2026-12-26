import { describe, expect, it } from 'vitest';
import type { RawRow } from '../../../types/pipeline';
import {
  dateAndTypeExecutor,
  dispatchRuleExecutor,
  parseStrictCalendarDate,
  textCleaningExecutor,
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
    scope: partial.scope ?? { tenantId: 'default', datasetId: 'ds-types', schemaVersion: 'v1' },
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

describe('textCleaningExecutor & dateAndTypeExecutor', () => {
  describe('textCleaningExecutor', () => {
    it('strips control/zero-width chars, normalizes NFC/NFKC Unicode, cleans whitespace, and preserves acronyms', async () => {
      const rows = freezeRows([
        {
          sourceRow: 1,
          values: {
            title: '  \uFEFF\u200Bhello   USA  and   IBM\u0007 world  ',
            ligature: 'ﬁnance\u00A0e\u0301',
          },
        },
      ]);

      const titleRes = await textCleaningExecutor.execute(
        makeRule({
          ruleId: 'txt-title',
          category: 'formatting',
          targetFields: ['title'],
          params: {
            stripControlChars: true,
            trimWhitespace: true,
            collapseWhitespace: true,
            caseMode: 'title',
            preserveAcronyms: true,
          },
        }),
        rows,
        {}
      );
      expect(titleRes.nextRows[0].values.title).toBe('Hello USA And IBM World');

      const nfkcRes = await dispatchRuleExecutor(
        makeRule({
          ruleId: 'txt-nfkc',
          category: 'formatting',
          targetFields: ['ligature'],
          params: {
            unicodeForm: 'NFKC',
            collapseWhitespace: true,
            trimWhitespace: true,
          },
        }),
        rows
      );
      expect(nfkcRes.nextRows[0].values.ligature).toBe('finance é');
    });

    it('cleans, deduplicates, and sorts delimiter-separated tokens and enforces ReDoS-safe regex replacement', async () => {
      const rows = freezeRows([
        { sourceRow: 1, values: { tags: '  beta , alpha,  beta , gamma ,, ', code: 'ORD-001-002' } },
      ]);

      const delimRes = await dispatchRuleExecutor(
        makeRule({
          ruleId: 'txt-delim',
          category: 'formatting',
          targetFields: ['tags'],
          params: {
            delimiter: ',',
            outputDelimiter: ' | ',
            dedupeTokens: true,
            sortTokens: true,
          },
        }),
        rows
      );
      expect(delimRes.nextRows[0].values.tags).toBe('alpha | beta | gamma');

      const regexRes = await dispatchRuleExecutor(
        makeRule({
          ruleId: 'txt-regex-ok',
          category: 'formatting',
          targetFields: ['code'],
          params: {
            regexFind: '-\\d+',
            regexReplace: '-X',
            maxReplacements: 1,
          },
        }),
        rows
      );
      expect(regexRes.nextRows[0].values.code).toBe('ORD-X-002');

      // ReDoS catastrophic regex must be safely rejected with rowErrors rather than hanging
      const redosRes = await dispatchRuleExecutor(
        makeRule({
          ruleId: 'txt-redos',
          category: 'formatting',
          targetFields: ['code'],
          params: {
            regexFind: '(a+)+$',
            regexReplace: 'safe',
          },
        }),
        rows
      );
      expect(redosRes.evaluation.rowErrors.length).toBeGreaterThan(0);
      expect(redosRes.evaluation.rowErrors[0].message).toMatch(/unsafe|nested quantifier|rejected/i);
    });
  });

  describe('dateAndTypeExecutor & parseStrictCalendarDate', () => {
    it('validates leap years, rejects impossible calendar dates, and resolves ambiguous dates by policy', async () => {
      expect(parseStrictCalendarDate('2024-02-29', { ambiguousPolicy: 'DMY' }).isoDate).toBe(
        '2024-02-29'
      ); // valid leap year
      expect(parseStrictCalendarDate('2025-02-29', { ambiguousPolicy: 'DMY' }).ok).toBe(false); // non-leap year
      expect(parseStrictCalendarDate('2026-02-30', { ambiguousPolicy: 'DMY' }).ok).toBe(false); // Feb 30 impossible
      expect(parseStrictCalendarDate('2026-04-31', { ambiguousPolicy: 'DMY' }).ok).toBe(false); // Apr 31 impossible
      expect(parseStrictCalendarDate('03/04/2026', { ambiguousPolicy: 'DMY' }).isoDate).toBe(
        '2026-04-03'
      );
      expect(parseStrictCalendarDate('03/04/2026', { ambiguousPolicy: 'MDY' }).isoDate).toBe(
        '2026-03-04'
      );
      expect(
        parseStrictCalendarDate('03/04/2026', { ambiguousPolicy: 'strict_reject' }).ok
      ).toBe(false);
      expect(
        parseStrictCalendarDate('20/04/2026', { ambiguousPolicy: 'strict_reject' }).isoDate
      ).toBe('2026-04-20'); // Unambiguous DMY

      const rows = freezeRows([
        { sourceRow: 1, values: { d: '03/04/2026' } },
        { sourceRow: 2, values: { d: '2025-02-29' } },
        { sourceRow: 3, values: { d: '13-Feb-26' } },
      ]);

      const dmyRes = await dateAndTypeExecutor.execute(
        makeRule({
          ruleId: 'date-dmy',
          category: 'type_coercion',
          targetFields: ['d'],
          params: { targetType: 'date', ambiguousPolicy: 'DMY' },
        }),
        rows,
        {}
      );
      expect(dmyRes.nextRows[0].values.d).toBe('2026-04-03');
      expect(dmyRes.evaluation.blockedSourceRows).toEqual([2]);
      expect(dmyRes.nextRows[2].values.d).toBe('2026-02-13');
    });

    it('normalizes timestamps across explicit offsets to UTC ISO-8601 and handles Excel serial dates', async () => {
      const rows = freezeRows([
        { sourceRow: 1, values: { ts: '2026-06-15T14:30:00+02:00', xl: '46066' } },
        { sourceRow: 2, values: { ts: '2026-06-15 09:00:00', xl: '45351' } }, // 2024-02-29
      ]);

      const tsRes = await dispatchRuleExecutor(
        makeRule({
          ruleId: 'ts-utc',
          category: 'type_coercion',
          targetFields: ['ts'],
          params: {
            targetType: 'datetime',
            dateFormat: 'iso_utc_timestamp',
            defaultSourceOffset: '-04:00',
          },
        }),
        rows
      );
      expect(tsRes.nextRows[0].values.ts).toBe('2026-06-15T12:30:00.000Z');
      expect(tsRes.nextRows[1].values.ts).toBe('2026-06-15T13:00:00.000Z');

      const xlRes = await dispatchRuleExecutor(
        makeRule({
          ruleId: 'xl-dates',
          category: 'type_coercion',
          targetFields: ['xl'],
          params: {
            targetType: 'date',
            excelSerialDates: true,
          },
        }),
        rows
      );
      expect(xlRes.nextRows[0].values.xl).toBe('2026-02-13');
      expect(xlRes.nextRows[1].values.xl).toBe('2024-02-29');
    });

    it('coerces integer, float, currency, boolean, and enum strictly with quarantine, nullify, flag_only, and reject', async () => {
      const rows = freezeRows([
        { sourceRow: 1, values: { qty: '1,250', price: '$1,499.50', active: 'YES', plan: 'pro' } },
        { sourceRow: 2, values: { qty: '12.5', price: 'abc', active: 'maybe', plan: 'gold' } },
      ]);

      const intNullify = await dispatchRuleExecutor(
        makeRule({
          ruleId: 'cast-int',
          category: 'type_coercion',
          targetFields: ['qty'],
          params: { targetType: 'integer', onInvalid: 'nullify' },
        }),
        rows
      );
      expect(intNullify.nextRows[0].values.qty).toBe('1250');
      expect(intNullify.nextRows[1].values.qty).toBe(''); // nullified invalid float->int

      const currRes = await dispatchRuleExecutor(
        makeRule({
          ruleId: 'cast-curr',
          category: 'type_coercion',
          targetFields: ['price'],
          params: { targetType: 'currency', decimalPrecision: 2, onInvalid: 'reject' },
        }),
        rows
      );
      expect(currRes.nextRows[0].values.price).toBe('1499.50');
      expect(currRes.evaluation.rowErrors.map((e) => e.sourceRow)).toEqual([2]);

      const boolRes = await dispatchRuleExecutor(
        makeRule({
          ruleId: 'cast-bool',
          category: 'type_coercion',
          targetFields: ['active'],
          params: { targetType: 'boolean', onInvalid: 'flag_only' },
        }),
        rows
      );
      expect(boolRes.nextRows[0].values.active).toBe('true');
      expect(boolRes.metrics.flaggedCells).toBe(1);
      expect(boolRes.evaluation.blockedSourceRows).toEqual([]);

      const enumRes = await dispatchRuleExecutor(
        makeRule({
          ruleId: 'cast-enum',
          category: 'type_coercion',
          targetFields: ['plan'],
          params: {
            targetType: 'enum',
            enumMap: { pro: 'PRO', basic: 'BASIC' },
            allowedValues: ['PRO', 'BASIC'],
            onInvalid: 'quarantine',
          },
        }),
        rows
      );
      expect(enumRes.nextRows[0].values.plan).toBe('PRO');
      expect(enumRes.evaluation.blockedSourceRows).toEqual([2]);
    });
  });
});
