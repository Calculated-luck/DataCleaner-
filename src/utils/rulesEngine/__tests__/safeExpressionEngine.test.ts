import { describe, expect, it } from 'vitest';
import {
  analyzeExpressionSafety,
  compileSafeExpression,
  evaluateSafeExpression,
  validateCustomRuleDefinitionPayload,
} from '../index';

describe('safeExpressionEngine (Phase 4 Sandboxed AST Evaluator)', () => {
  it('evaluates arithmetic, comparisons, boolean short-circuiting, unary, and ternary operators', () => {
    const ctx = {
      value: '100',
      column: 'total',
      rowValues: { qty: '5', unit_price: '20', total: '100', status: 'ACTIVE', note: '' },
    };

    expect(evaluateSafeExpression('row.qty * row.unit_price == toNumber(value)', ctx)).toMatchObject({
      ok: true,
      value: true,
    });
    expect(evaluateSafeExpression('(row.qty > 2 && row.unit_price >= 20) || false', ctx)).toMatchObject({
      ok: true,
      value: true,
    });
    expect(evaluateSafeExpression('!isEmpty(row.note) ? row.note : "N/A"', ctx)).toMatchObject({
      ok: true,
      value: 'N/A',
    });
    expect(evaluateSafeExpression('-toNumber(row.qty) + +10', ctx)).toMatchObject({
      ok: true,
      value: 5,
    });
    expect(evaluateSafeExpression('10 % 3', ctx)).toMatchObject({ ok: true, value: 1 });
  });

  it('supports pure string, numeric, set, and safe-regex helper functions', () => {
    const ctx = {
      value: '  Acme-123  ',
      column: 'code',
      rowValues: { code: '  Acme-123  ', fallback: 'DEF', region: 'us' },
    };

    expect(evaluateSafeExpression('upper(trim(value))', ctx).value).toBe('ACME-123');
    expect(evaluateSafeExpression('lower(trim(value))', ctx).value).toBe('acme-123');
    expect(evaluateSafeExpression('len(trim(value))', ctx).value).toBe(8);
    expect(evaluateSafeExpression('contains(value, "Acme")', ctx).value).toBe(true);
    expect(evaluateSafeExpression('startsWith(trim(value), "Acme")', ctx).value).toBe(true);
    expect(evaluateSafeExpression('endsWith(trim(value), "123")', ctx).value).toBe(true);
    expect(evaluateSafeExpression('coalesce("", "   ", row.fallback)', ctx).value).toBe('DEF');
    expect(evaluateSafeExpression('abs(-42.5)', ctx).value).toBe(42.5);
    expect(evaluateSafeExpression('round(3.14159, 2)', ctx).value).toBe(3.14);
    expect(evaluateSafeExpression('floor(3.9)', ctx).value).toBe(3);
    expect(evaluateSafeExpression('ceil(3.1)', ctx).value).toBe(4);
    expect(evaluateSafeExpression('min(10, 3, 7)', ctx).value).toBe(3);
    expect(evaluateSafeExpression('max(10, 3, 7)', ctx).value).toBe(10);
    expect(evaluateSafeExpression('inSet(upper(row.region), ["US", "CA", "GB"])', ctx).value).toBe(true);
    expect(evaluateSafeExpression('matchesSafeRegex(trim(value), "^[A-Za-z]+-[0-9]+$")', ctx).value).toBe(
      true
    );
    expect(
      evaluateSafeExpression('replaceSafeRegex(trim(value), "[^A-Za-z0-9]", "_")', ctx).value
    ).toBe('Acme_123');
  });

  it('handles null/non-numeric coercions and reports division/modulo by zero cleanly without throwing', () => {
    const ctx = {
      value: 'not-a-number',
      column: 'amount',
      rowValues: { amount: 'not-a-number', zero: '0' },
    };

    const divZero = evaluateSafeExpression('100 / toNumber(row.zero)', ctx);
    expect(divZero.ok).toBe(false);
    expect(divZero.error).toMatch(/Division by zero/i);

    const modZero = evaluateSafeExpression('10 % 0', ctx);
    expect(modZero.ok).toBe(false);
    expect(modZero.error).toMatch(/Modulo by zero/i);

    const nullMath = evaluateSafeExpression('toNumber(value) + 5', ctx);
    expect(nullMath.ok).toBe(true);
    expect(nullMath.value).toBeNull();
  });

  it('blocks code injection, forbidden globals, prototype chains, assignments, loops, and unknown calls with offsets', () => {
    const dangerousExpressions = [
      'eval("1+1")',
      'Function("return 1")()',
      'fetch("https://evil.test")',
      'import("fs")',
      'require("child_process")',
      'window.location',
      'document.cookie',
      'process.env',
      'row.__proto__',
      'constructor',
      'prototype',
      'row["secret"]',
      'row.nested.field',
      'value = 123',
      'value === 1',
      'for (x)',
      'while (true)',
      '{ a: 1 }',
      'trim(value); 1',
      '`template ${value}`',
      'customEvilFunc(value)',
    ];

    for (const expr of dangerousExpressions) {
      const report = analyzeExpressionSafety(expr);
      expect(report.safe, `Expected "${expr}" to be rejected`).toBe(false);
      expect(report.violations.length).toBeGreaterThan(0);
      expect(typeof report.violations[0].offset).toBe('number');
      expect(report.violations[0].offset).toBeGreaterThanOrEqual(0);
    }
  });

  it('rejects ReDoS nested quantifiers inside regex helpers and non-literal regex arguments', () => {
    const redosReport = analyzeExpressionSafety('matchesSafeRegex(value, "(a+)+$")');
    expect(redosReport.safe).toBe(false);
    expect(redosReport.violations.some((v) => v.code === 'UNSAFE_REGEX')).toBe(true);

    const dynamicRegexReport = analyzeExpressionSafety('matchesSafeRegex(value, row.pattern)');
    expect(dynamicRegexReport.safe).toBe(false);
    expect(dynamicRegexReport.violations.some((v) => v.code === 'NON_LITERAL_REGEX_PATTERN')).toBe(true);
  });

  it('enforces expression length, AST depth, AST node count, and evaluation step caps', () => {
    const tooLong = analyzeExpressionSafety('1 + '.repeat(300) + '1', { maxExpressionLength: 64 });
    expect(tooLong.safe).toBe(false);
    expect(tooLong.violations[0].code).toBe('EXPRESSION_TOO_LONG');

    const tooDeep = analyzeExpressionSafety('1 + (2 * (3 + (4 * (5 + 6))))', { maxAstDepth: 3 });
    expect(tooDeep.safe).toBe(false);
    expect(tooDeep.violations.some((v) => v.code === 'AST_DEPTH_EXCEEDED')).toBe(true);

    const tooManyNodes = analyzeExpressionSafety('1 + 2 + 3 + 4 + 5 + 6', { maxAstNodes: 5 });
    expect(tooManyNodes.safe).toBe(false);
    expect(tooManyNodes.violations.some((v) => v.code === 'AST_NODES_EXCEEDED')).toBe(true);

    const compiled = compileSafeExpression('trim(upper(row.a)) + "-" + trim(lower(row.b))', {
      maxEvalSteps: 4,
    });
    expect(compiled.compiled).toBeDefined();
    const stepExceeded = evaluateSafeExpression(compiled.compiled!, {
      value: 'x',
      column: 'a',
      rowValues: { a: 'foo', b: 'BAR' },
    });
    expect(stepExceeded.ok).toBe(false);
    expect(stepExceeded.error).toMatch(/step limit/i);
  });

  it('validates declarative_expression, bounded_transform, and lookup_mapping payloads cleanly', () => {
    expect(
      validateCustomRuleDefinitionPayload({
        kind: 'declarative_expression',
        expression: 'toNumber(value) >= 0',
        mode: 'predicate_quarantine',
      }).valid
    ).toBe(true);

    expect(
      validateCustomRuleDefinitionPayload({
        kind: 'bounded_transform',
        regexFind: '[().\\s-]+',
        regexReplace: '-',
        maxReplacements: 10,
      }).valid
    ).toBe(true);

    expect(
      validateCustomRuleDefinitionPayload({
        kind: 'bounded_transform',
        regexFind: '(a+)+$',
      }).valid
    ).toBe(false);

    expect(
      validateCustomRuleDefinitionPayload({
        kind: 'lookup_mapping',
        aliasMap: { us: 'US', USA: 'US' },
        caseInsensitive: true,
      }).valid
    ).toBe(true);

    expect(
      validateCustomRuleDefinitionPayload({
        kind: 'lookup_mapping',
        aliasMap: { us: 'US', US: 'United States' },
        caseInsensitive: true,
      }).valid
    ).toBe(false);
  });
});
