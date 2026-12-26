import type {
  CompiledSafeExpression,
  CustomRuleDefinition,
  CustomRuleSafetyReport,
  ExpressionAstNode,
  ExpressionLiteralValue,
  ExpressionSafetyLimits,
  ExpressionSafetyViolation,
  SafeExpressionEvalResult,
} from './phase4Types';
import { validateSafeRegexPattern } from './ruleEvaluators';

export const DEFAULT_EXPRESSION_LIMITS: Required<ExpressionSafetyLimits> = {
  maxExpressionLength: 1024,
  maxAstDepth: 16,
  maxAstNodes: 128,
  maxEvalSteps: 256,
};

const FORBIDDEN_IDENTIFIERS = new Set([
  'eval',
  'function',
  'asyncfunction',
  'generatorfunction',
  'settimeout',
  'setinterval',
  'setimmediate',
  'import',
  'require',
  'fetch',
  'xmlhttprequest',
  'websocket',
  'window',
  'document',
  'globalthis',
  'self',
  'top',
  'parent',
  'process',
  'fs',
  'child_process',
  '__proto__',
  'constructor',
  'prototype',
  'reflect',
  'proxy',
  'for',
  'while',
  'do',
  'var',
  'let',
  'const',
  'class',
  'new',
  'return',
  'throw',
  'try',
  'catch',
  'this',
  'super',
]);

const ALLOWED_FUNCTIONS = new Set([
  'trim',
  'lower',
  'upper',
  'len',
  'contains',
  'startsWith',
  'endsWith',
  'coalesce',
  'isEmpty',
  'toNumber',
  'abs',
  'round',
  'floor',
  'ceil',
  'min',
  'max',
  'inSet',
  'matchesSafeRegex',
  'replaceSafeRegex',
]);

type TokenKind =
  | 'number'
  | 'string'
  | 'boolean'
  | 'null'
  | 'ident'
  | 'op'
  | 'paren_open'
  | 'paren_close'
  | 'bracket_open'
  | 'bracket_close'
  | 'comma'
  | 'dot'
  | 'question'
  | 'colon'
  | 'eof';

interface Token {
  kind: TokenKind;
  value: string;
  offset: number;
}

class ExpressionParseError extends Error {
  public readonly code: string;
  public readonly offset: number;

  constructor(code: string, offset: number, message: string) {
    super(message);
    this.name = 'ExpressionParseError';
    this.code = code;
    this.offset = offset;
  }
}

function tokenizeExpression(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;

  while (i < source.length) {
    const ch = source[i];

    // Whitespace
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    // Disallowed characters / statement delimiters / template literals / braces
    if (ch === ';' || ch === '{' || ch === '}' || ch === '`') {
      throw new ExpressionParseError(
        'DISALLOWED_SYNTAX',
        i,
        `Disallowed syntax character "${ch}" at offset ${i}.`
      );
    }

    // Comments
    if ((ch === '/' && source[i + 1] === '/') || (ch === '/' && source[i + 1] === '*')) {
      throw new ExpressionParseError(
        'DISALLOWED_SYNTAX',
        i,
        `Comments are not permitted in rule expressions (offset ${i}).`
      );
    }

    // String literals ('...' or "...")
    if (ch === "'" || ch === '"') {
      const quote = ch;
      const start = i;
      i += 1;
      let str = '';
      let closed = false;
      while (i < source.length) {
        const c = source[i];
        if (c === '\\') {
          const next = source[i + 1];
          if (next === undefined) {
            throw new ExpressionParseError('UNTERMINATED_STRING', start, 'Unterminated string escape.');
          }
          if (next === 'n') str += '\n';
          else if (next === 't') str += '\t';
          else if (next === 'r') str += '\r';
          else str += next;
          i += 2;
          continue;
        }
        if (c === quote) {
          closed = true;
          i += 1;
          break;
        }
        str += c;
        i += 1;
      }
      if (!closed) {
        throw new ExpressionParseError(
          'UNTERMINATED_STRING',
          start,
          `Unterminated string literal starting at offset ${start}.`
        );
      }
      tokens.push({ kind: 'string', value: str, offset: start });
      continue;
    }

    // Numbers
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(source[i + 1] ?? ''))) {
      const start = i;
      let numStr = '';
      let seenDot = false;
      while (i < source.length) {
        const c = source[i];
        if (/[0-9]/.test(c)) {
          numStr += c;
          i += 1;
        } else if (c === '.' && !seenDot) {
          seenDot = true;
          numStr += c;
          i += 1;
        } else {
          break;
        }
      }
      if (!/^\d*(?:\.\d+)?$/.test(numStr) || numStr === '.') {
        throw new ExpressionParseError('INVALID_NUMBER', start, `Invalid numeric literal "${numStr}".`);
      }
      tokens.push({ kind: 'number', value: numStr, offset: start });
      continue;
    }

    // Two-char operators
    const two = source.slice(i, i + 2);
    if (two === '==' || two === '!=' || two === '<=' || two === '>=' || two === '&&' || two === '||') {
      if (source[i + 2] === '=') {
        throw new ExpressionParseError(
          'DISALLOWED_OPERATOR',
          i,
          `Strict JS operator "${two}=" is not supported; use "${two}".`
        );
      }
      tokens.push({ kind: 'op', value: two, offset: i });
      i += 2;
      continue;
    }

    // Single '=' assignment is explicitly forbidden
    if (ch === '=') {
      throw new ExpressionParseError(
        'DISALLOWED_ASSIGNMENT',
        i,
        `Assignment operator "=" is disallowed at offset ${i}; use "==" for equality.`
      );
    }

    if ('+-*/%<>!'.includes(ch)) {
      tokens.push({ kind: 'op', value: ch, offset: i });
      i += 1;
      continue;
    }

    if (ch === '(') {
      tokens.push({ kind: 'paren_open', value: ch, offset: i });
      i += 1;
      continue;
    }
    if (ch === ')') {
      tokens.push({ kind: 'paren_close', value: ch, offset: i });
      i += 1;
      continue;
    }
    if (ch === '[') {
      tokens.push({ kind: 'bracket_open', value: ch, offset: i });
      i += 1;
      continue;
    }
    if (ch === ']') {
      tokens.push({ kind: 'bracket_close', value: ch, offset: i });
      i += 1;
      continue;
    }
    if (ch === ',') {
      tokens.push({ kind: 'comma', value: ch, offset: i });
      i += 1;
      continue;
    }
    if (ch === '.') {
      tokens.push({ kind: 'dot', value: ch, offset: i });
      i += 1;
      continue;
    }
    if (ch === '?') {
      tokens.push({ kind: 'question', value: ch, offset: i });
      i += 1;
      continue;
    }
    if (ch === ':') {
      tokens.push({ kind: 'colon', value: ch, offset: i });
      i += 1;
      continue;
    }

    // Identifiers & keywords
    if (/[A-Za-z_$]/.test(ch)) {
      const start = i;
      let ident = '';
      while (i < source.length && /[A-Za-z0-9_$]/.test(source[i])) {
        ident += source[i];
        i += 1;
      }
      const lower = ident.toLowerCase();
      if (FORBIDDEN_IDENTIFIERS.has(lower)) {
        throw new ExpressionParseError(
          'FORBIDDEN_IDENTIFIER',
          start,
          `Identifier "${ident}" is forbidden in sandboxed expressions (offset ${start}).`
        );
      }
      if (ident === 'true' || ident === 'false') {
        tokens.push({ kind: 'boolean', value: ident, offset: start });
      } else if (ident === 'null') {
        tokens.push({ kind: 'null', value: ident, offset: start });
      } else {
        tokens.push({ kind: 'ident', value: ident, offset: start });
      }
      continue;
    }

    throw new ExpressionParseError(
      'UNEXPECTED_CHARACTER',
      i,
      `Unexpected character "${ch}" at offset ${i}.`
    );
  }

  tokens.push({ kind: 'eof', value: '', offset: source.length });
  return tokens;
}

class RecursiveDescentParser {
  private readonly tokens: Token[];
  private pos = 0;

  constructor(tokens: Token[]) {
    this.tokens = tokens;
  }

  private peek(): Token {
    return this.tokens[this.pos] ?? this.tokens[this.tokens.length - 1];
  }

  private consume(): Token {
    const t = this.peek();
    if (t.kind !== 'eof') this.pos += 1;
    return t;
  }

  private matchOp(...ops: string[]): Token | null {
    const t = this.peek();
    if (t.kind === 'op' && ops.includes(t.value)) {
      return this.consume();
    }
    return null;
  }

  parse(): ExpressionAstNode {
    if (this.peek().kind === 'eof') {
      throw new ExpressionParseError('EMPTY_EXPRESSION', 0, 'Expression cannot be empty.');
    }
    const expr = this.parseConditional();
    if (this.peek().kind !== 'eof') {
      const extra = this.peek();
      throw new ExpressionParseError(
        'UNEXPECTED_TOKEN',
        extra.offset,
        `Unexpected token "${extra.value}" at offset ${extra.offset}.`
      );
    }
    return expr;
  }

  private parseConditional(): ExpressionAstNode {
    const test = this.parseLogicalOr();
    if (this.peek().kind === 'question') {
      const q = this.consume();
      const consequent = this.parseConditional();
      if (this.peek().kind !== 'colon') {
        throw new ExpressionParseError(
          'EXPECTED_COLON',
          this.peek().offset,
          'Expected ":" in ternary conditional expression.'
        );
      }
      this.consume();
      const alternate = this.parseConditional();
      return { type: 'Conditional', test, consequent, alternate, offset: q.offset };
    }
    return test;
  }

  private parseLogicalOr(): ExpressionAstNode {
    let left = this.parseLogicalAnd();
    let op: Token | null;
    while ((op = this.matchOp('||')) !== null) {
      const right = this.parseLogicalAnd();
      left = { type: 'Binary', operator: '||', left, right, offset: op.offset };
    }
    return left;
  }

  private parseLogicalAnd(): ExpressionAstNode {
    let left = this.parseEquality();
    let op: Token | null;
    while ((op = this.matchOp('&&')) !== null) {
      const right = this.parseEquality();
      left = { type: 'Binary', operator: '&&', left, right, offset: op.offset };
    }
    return left;
  }

  private parseEquality(): ExpressionAstNode {
    let left = this.parseRelational();
    let op: Token | null;
    while ((op = this.matchOp('==', '!=')) !== null) {
      const right = this.parseRelational();
      left = {
        type: 'Binary',
        operator: op.value as '==' | '!=',
        left,
        right,
        offset: op.offset,
      };
    }
    return left;
  }

  private parseRelational(): ExpressionAstNode {
    let left = this.parseAdditive();
    let op: Token | null;
    while ((op = this.matchOp('<', '<=', '>', '>=')) !== null) {
      const right = this.parseAdditive();
      left = {
        type: 'Binary',
        operator: op.value as '<' | '<=' | '>' | '>=',
        left,
        right,
        offset: op.offset,
      };
    }
    return left;
  }

  private parseAdditive(): ExpressionAstNode {
    let left = this.parseMultiplicative();
    let op: Token | null;
    while ((op = this.matchOp('+', '-')) !== null) {
      const right = this.parseMultiplicative();
      left = {
        type: 'Binary',
        operator: op.value as '+' | '-',
        left,
        right,
        offset: op.offset,
      };
    }
    return left;
  }

  private parseMultiplicative(): ExpressionAstNode {
    let left = this.parseUnary();
    let op: Token | null;
    while ((op = this.matchOp('*', '/', '%')) !== null) {
      const right = this.parseUnary();
      left = {
        type: 'Binary',
        operator: op.value as '*' | '/' | '%',
        left,
        right,
        offset: op.offset,
      };
    }
    return left;
  }

  private parseUnary(): ExpressionAstNode {
    const op = this.matchOp('!', '-', '+');
    if (op) {
      const argument = this.parseUnary();
      return {
        type: 'Unary',
        operator: op.value as '!' | '-' | '+',
        argument,
        offset: op.offset,
      };
    }
    return this.parsePrimary();
  }

  private parsePrimary(): ExpressionAstNode {
    const t = this.peek();

    if (t.kind === 'number') {
      this.consume();
      const num = Number(t.value);
      if (!Number.isFinite(num)) {
        throw new ExpressionParseError('INVALID_NUMBER', t.offset, `Non-finite number "${t.value}".`);
      }
      return { type: 'Literal', value: num, offset: t.offset };
    }

    if (t.kind === 'string') {
      this.consume();
      return { type: 'Literal', value: t.value, offset: t.offset };
    }

    if (t.kind === 'boolean') {
      this.consume();
      return { type: 'Literal', value: t.value === 'true', offset: t.offset };
    }

    if (t.kind === 'null') {
      this.consume();
      return { type: 'Literal', value: null, offset: t.offset };
    }

    if (t.kind === 'paren_open') {
      this.consume();
      const inner = this.parseConditional();
      if (this.peek().kind !== 'paren_close') {
        throw new ExpressionParseError(
          'UNMATCHED_PAREN',
          this.peek().offset,
          'Expected closing ")" parenthesis.'
        );
      }
      this.consume();
      return inner;
    }

    if (t.kind === 'bracket_open') {
      const start = this.consume();
      const elements: ExpressionAstNode[] = [];
      if (this.peek().kind !== 'bracket_close') {
        elements.push(this.parseConditional());
        while (this.peek().kind === 'comma') {
          this.consume();
          elements.push(this.parseConditional());
        }
      }
      if (this.peek().kind !== 'bracket_close') {
        throw new ExpressionParseError(
          'UNMATCHED_BRACKET',
          this.peek().offset,
          'Expected closing "]" bracket.'
        );
      }
      this.consume();
      return { type: 'ArrayLiteral', elements, offset: start.offset };
    }

    if (t.kind === 'ident') {
      const idTok = this.consume();

      // Function call: ident(...)
      if (this.peek().kind === 'paren_open') {
        this.consume();
        const args: ExpressionAstNode[] = [];
        if (this.peek().kind !== 'paren_close') {
          args.push(this.parseConditional());
          while (this.peek().kind === 'comma') {
            this.consume();
            args.push(this.parseConditional());
          }
        }
        if (this.peek().kind !== 'paren_close') {
          throw new ExpressionParseError(
            'UNMATCHED_PAREN',
            this.peek().offset,
            `Expected ")" after arguments to ${idTok.value}().`
          );
        }
        this.consume();
        return { type: 'Call', callee: idTok.value, args, offset: idTok.offset };
      }

      // Row field lookup: row.columnName ONLY (block arbitrary property/prototype chains)
      if (this.peek().kind === 'dot') {
        const dotTok = this.consume();
        if (idTok.value !== 'row') {
          throw new ExpressionParseError(
            'FORBIDDEN_PROPERTY_ACCESS',
            dotTok.offset,
            `Property access "${idTok.value}." is disallowed; only "row.<column>" or allowed helper functions are permitted.`
          );
        }
        const fieldTok = this.peek();
        if (fieldTok.kind !== 'ident') {
          throw new ExpressionParseError(
            'INVALID_ROW_FIELD',
            dotTok.offset,
            'Expected column identifier after "row.".'
          );
        }
        this.consume();
        if (this.peek().kind === 'dot' || this.peek().kind === 'paren_open' || this.peek().kind === 'bracket_open') {
          throw new ExpressionParseError(
            'FORBIDDEN_CHAINING',
            this.peek().offset,
            'Chained property lookups, bracket indexing, or method calls on row fields are forbidden.'
          );
        }
        return { type: 'RowField', field: fieldTok.value, offset: idTok.offset };
      }

      // Bracket indexing on identifiers (e.g. row['__proto__'] or obj[0]) is disallowed
      if (this.peek().kind === 'bracket_open') {
        throw new ExpressionParseError(
          'FORBIDDEN_BRACKET_ACCESS',
          this.peek().offset,
          `Bracket property access on "${idTok.value}" is disallowed for sandbox safety.`
        );
      }

      return { type: 'Identifier', name: idTok.value, offset: idTok.offset };
    }

    throw new ExpressionParseError(
      'UNEXPECTED_TOKEN',
      t.offset,
      `Unexpected token "${t.value || 'EOF'}" at offset ${t.offset}.`
    );
  }
}

function measureAndAnalyzeAst(
  node: ExpressionAstNode,
  depth: number,
  violations: ExpressionSafetyViolation[],
  referencedFields: Set<string>,
  usedFunctions: Set<string>
): { maxDepth: number; count: number } {
  let maxDepth = depth;
  let count = 1;

  switch (node.type) {
    case 'Literal':
      break;
    case 'Identifier':
      if (node.name !== 'value' && node.name !== 'column') {
        referencedFields.add(node.name);
      }
      break;
    case 'RowField':
      referencedFields.add(node.field);
      break;
    case 'ArrayLiteral':
      for (const el of node.elements) {
        const sub = measureAndAnalyzeAst(el, depth + 1, violations, referencedFields, usedFunctions);
        maxDepth = Math.max(maxDepth, sub.maxDepth);
        count += sub.count;
      }
      break;
    case 'Unary': {
      const sub = measureAndAnalyzeAst(node.argument, depth + 1, violations, referencedFields, usedFunctions);
      maxDepth = Math.max(maxDepth, sub.maxDepth);
      count += sub.count;
      break;
    }
    case 'Binary': {
      const l = measureAndAnalyzeAst(node.left, depth + 1, violations, referencedFields, usedFunctions);
      const r = measureAndAnalyzeAst(node.right, depth + 1, violations, referencedFields, usedFunctions);
      maxDepth = Math.max(maxDepth, l.maxDepth, r.maxDepth);
      count += l.count + r.count;
      break;
    }
    case 'Conditional': {
      const t = measureAndAnalyzeAst(node.test, depth + 1, violations, referencedFields, usedFunctions);
      const c = measureAndAnalyzeAst(node.consequent, depth + 1, violations, referencedFields, usedFunctions);
      const a = measureAndAnalyzeAst(node.alternate, depth + 1, violations, referencedFields, usedFunctions);
      maxDepth = Math.max(maxDepth, t.maxDepth, c.maxDepth, a.maxDepth);
      count += t.count + c.count + a.count;
      break;
    }
    case 'Call': {
      if (!ALLOWED_FUNCTIONS.has(node.callee)) {
        violations.push({
          code: 'UNKNOWN_OR_UNSAFE_FUNCTION',
          offset: node.offset,
          message: `Function "${node.callee}()" is not in the sandboxed pure function allowlist.`,
        });
      } else {
        usedFunctions.add(node.callee);
      }

      if (node.callee === 'matchesSafeRegex' || node.callee === 'replaceSafeRegex') {
        const patternNode = node.args[1];
        if (!patternNode || patternNode.type !== 'Literal' || typeof patternNode.value !== 'string') {
          violations.push({
            code: 'NON_LITERAL_REGEX_PATTERN',
            offset: node.offset,
            message: `${node.callee}() requires a static string literal regex pattern as its second argument.`,
          });
        } else {
          const check = validateSafeRegexPattern(patternNode.value);
          if (!check.safe) {
            violations.push({
              code: 'UNSAFE_REGEX',
              offset: patternNode.offset,
              message: check.reason ?? 'Unsafe regular expression in rule expression.',
            });
          }
        }
      }

      for (const arg of node.args) {
        const sub = measureAndAnalyzeAst(arg, depth + 1, violations, referencedFields, usedFunctions);
        maxDepth = Math.max(maxDepth, sub.maxDepth);
        count += sub.count;
      }
      break;
    }
  }

  return { maxDepth, count };
}

function normalizeLimits(limits?: ExpressionSafetyLimits): Required<ExpressionSafetyLimits> {
  return {
    maxExpressionLength: Math.max(16, Math.floor(limits?.maxExpressionLength ?? DEFAULT_EXPRESSION_LIMITS.maxExpressionLength)),
    maxAstDepth: Math.max(2, Math.floor(limits?.maxAstDepth ?? DEFAULT_EXPRESSION_LIMITS.maxAstDepth)),
    maxAstNodes: Math.max(4, Math.floor(limits?.maxAstNodes ?? DEFAULT_EXPRESSION_LIMITS.maxAstNodes)),
    maxEvalSteps: Math.max(8, Math.floor(limits?.maxEvalSteps ?? DEFAULT_EXPRESSION_LIMITS.maxEvalSteps)),
  };
}

/**
 * Parses and statically validates a declarative custom rule expression without
 * executing any code or using `eval` / `new Function`.
 */
export function compileSafeExpression(
  source: string,
  limits?: ExpressionSafetyLimits
): { compiled?: CompiledSafeExpression; report: CustomRuleSafetyReport } {
  const effectiveLimits = normalizeLimits(limits);
  const violations: ExpressionSafetyViolation[] = [];

  if (typeof source !== 'string' || source.trim().length === 0) {
    violations.push({
      code: 'EMPTY_EXPRESSION',
      offset: 0,
      message: 'Custom rule expression must be a non-empty string.',
    });
    return {
      report: {
        safe: false,
        violations,
        astDepth: 0,
        astNodeCount: 0,
        referencedFields: [],
        usedFunctions: [],
      },
    };
  }

  if (source.length > effectiveLimits.maxExpressionLength) {
    violations.push({
      code: 'EXPRESSION_TOO_LONG',
      offset: effectiveLimits.maxExpressionLength,
      message: `Expression length (${source.length}) exceeds cap (${effectiveLimits.maxExpressionLength} chars).`,
    });
    return {
      report: {
        safe: false,
        violations,
        astDepth: 0,
        astNodeCount: 0,
        referencedFields: [],
        usedFunctions: [],
      },
    };
  }

  let ast: ExpressionAstNode;
  try {
    const tokens = tokenizeExpression(source);
    const parser = new RecursiveDescentParser(tokens);
    ast = parser.parse();
  } catch (err) {
    if (err instanceof ExpressionParseError) {
      violations.push({ code: err.code, offset: err.offset, message: err.message });
    } else {
      violations.push({
        code: 'PARSE_ERROR',
        offset: 0,
        message: err instanceof Error ? err.message : 'Failed to parse expression.',
      });
    }
    return {
      report: {
        safe: false,
        violations,
        astDepth: 0,
        astNodeCount: 0,
        referencedFields: [],
        usedFunctions: [],
      },
    };
  }

  const referencedFields = new Set<string>();
  const usedFunctions = new Set<string>();
  const stats = measureAndAnalyzeAst(ast, 1, violations, referencedFields, usedFunctions);

  if (stats.maxDepth > effectiveLimits.maxAstDepth) {
    violations.push({
      code: 'AST_DEPTH_EXCEEDED',
      offset: 0,
      message: `Expression AST depth (${stats.maxDepth}) exceeds maximum (${effectiveLimits.maxAstDepth}).`,
    });
  }
  if (stats.count > effectiveLimits.maxAstNodes) {
    violations.push({
      code: 'AST_NODES_EXCEEDED',
      offset: 0,
      message: `Expression AST node count (${stats.count}) exceeds maximum (${effectiveLimits.maxAstNodes}).`,
    });
  }

  const report: CustomRuleSafetyReport = {
    safe: violations.length === 0,
    violations,
    astDepth: stats.maxDepth,
    astNodeCount: stats.count,
    referencedFields: Array.from(referencedFields).sort(),
    usedFunctions: Array.from(usedFunctions).sort(),
  };

  if (!report.safe) {
    return { report };
  }

  return {
    report,
    compiled: {
      source,
      ast,
      safetyReport: report,
      limits: effectiveLimits,
    },
  };
}

export function analyzeExpressionSafety(
  source: string,
  limits?: ExpressionSafetyLimits
): CustomRuleSafetyReport {
  return compileSafeExpression(source, limits).report;
}

type RuntimeValue = ExpressionLiteralValue | ExpressionLiteralValue[];

function toFiniteNumber(val: RuntimeValue): number | null {
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  if (typeof val === 'boolean') return val ? 1 : 0;
  if (val === null || Array.isArray(val)) return null;
  const trimmed = String(val).trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

function toBoolean(val: RuntimeValue): boolean {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') return val !== 0 && !Number.isNaN(val);
  if (val === null) return false;
  if (Array.isArray(val)) return val.length > 0;
  return val !== '';
}

function toScalar(val: RuntimeValue): ExpressionLiteralValue {
  if (Array.isArray(val)) return val.length > 0 ? val[0] : null;
  return val;
}

function toStr(val: RuntimeValue): string {
  if (val === null || val === undefined || Array.isArray(val)) return '';
  return String(val);
}

/**
 * Deterministically evaluates a compiled or source declarative expression
 * against immutable row/cell values within strict evaluation step limits.
 */
export function evaluateSafeExpression(
  compiledOrSource: CompiledSafeExpression | string,
  context: {
    value: string;
    rowValues: Readonly<Record<string, string>>;
    column: string;
  },
  limits?: ExpressionSafetyLimits
): SafeExpressionEvalResult {
  let compiled: CompiledSafeExpression;
  if (typeof compiledOrSource === 'string') {
    const res = compileSafeExpression(compiledOrSource, limits);
    if (!res.compiled) {
      return {
        ok: false,
        value: null,
        stepsUsed: 0,
        error: res.report.violations[0]?.message ?? 'Unsafe or invalid rule expression.',
      };
    }
    compiled = res.compiled;
  } else {
    compiled = compiledOrSource;
  }

  let steps = 0;
  const maxSteps = compiled.limits.maxEvalSteps;

  function step(): void {
    steps += 1;
    if (steps > maxSteps) {
      throw new Error(`Evaluation step limit (${maxSteps}) exceeded.`);
    }
  }

  function evalNode(node: ExpressionAstNode): RuntimeValue {
    step();
    switch (node.type) {
      case 'Literal':
        return node.value;

      case 'Identifier': {
        if (node.name === 'value') return context.value;
        if (node.name === 'column') return context.column;
        return Object.prototype.hasOwnProperty.call(context.rowValues, node.name)
          ? context.rowValues[node.name]
          : null;
      }

      case 'RowField': {
        return Object.prototype.hasOwnProperty.call(context.rowValues, node.field)
          ? context.rowValues[node.field]
          : null;
      }

      case 'ArrayLiteral':
        return node.elements.map((el) => toScalar(evalNode(el)));

      case 'Unary': {
        const arg = evalNode(node.argument);
        if (node.operator === '!') return !toBoolean(arg);
        const n = toFiniteNumber(arg);
        if (n === null) return null;
        return node.operator === '-' ? -n : n;
      }

      case 'Conditional': {
        const test = evalNode(node.test);
        return toBoolean(test) ? evalNode(node.consequent) : evalNode(node.alternate);
      }

      case 'Binary': {
        if (node.operator === '&&') {
          const l = evalNode(node.left);
          if (!toBoolean(l)) return false;
          return toBoolean(evalNode(node.right));
        }
        if (node.operator === '||') {
          const l = evalNode(node.left);
          if (toBoolean(l)) return true;
          return toBoolean(evalNode(node.right));
        }

        const l = evalNode(node.left);
        const r = evalNode(node.right);

        if (node.operator === '==') return toScalar(l) === toScalar(r);
        if (node.operator === '!=') return toScalar(l) !== toScalar(r);

        if (node.operator === '+' && (typeof l === 'string' || typeof r === 'string')) {
          return `${toStr(l)}${toStr(r)}`;
        }

        const ln = toFiniteNumber(l);
        const rn = toFiniteNumber(r);

        if (node.operator === '<' || node.operator === '<=' || node.operator === '>' || node.operator === '>=') {
          if (ln !== null && rn !== null) {
            if (node.operator === '<') return ln < rn;
            if (node.operator === '<=') return ln <= rn;
            if (node.operator === '>') return ln > rn;
            return ln >= rn;
          }
          const ls = toStr(l);
          const rs = toStr(r);
          if (node.operator === '<') return ls < rs;
          if (node.operator === '<=') return ls <= rs;
          if (node.operator === '>') return ls > rs;
          return ls >= rs;
        }

        if (ln === null || rn === null) return null;
        if (node.operator === '+') return ln + rn;
        if (node.operator === '-') return ln - rn;
        if (node.operator === '*') return ln * rn;
        if (node.operator === '/') {
          if (rn === 0) throw new Error('Division by zero in expression.');
          return ln / rn;
        }
        if (node.operator === '%') {
          if (rn === 0) throw new Error('Modulo by zero in expression.');
          return ln % rn;
        }
        return null;
      }

      case 'Call': {
        const args = node.args.map((a) => evalNode(a));
        switch (node.callee) {
          case 'trim':
            return toStr(args[0] ?? '').trim();
          case 'lower':
            return toStr(args[0] ?? '').toLowerCase();
          case 'upper':
            return toStr(args[0] ?? '').toUpperCase();
          case 'len':
            return Array.isArray(args[0]) ? args[0].length : toStr(args[0] ?? '').length;
          case 'contains':
            return toStr(args[0] ?? '').includes(toStr(args[1] ?? ''));
          case 'startsWith':
            return toStr(args[0] ?? '').startsWith(toStr(args[1] ?? ''));
          case 'endsWith':
            return toStr(args[0] ?? '').endsWith(toStr(args[1] ?? ''));
          case 'isEmpty': {
            const s = toStr(args[0] ?? '').trim();
            return args[0] === null || args[0] === undefined || s === '';
          }
          case 'toNumber':
            return toFiniteNumber(args[0] ?? null);
          case 'coalesce': {
            for (const a of args) {
              if (a !== null && a !== undefined && String(a).trim() !== '') {
                return toScalar(a);
              }
            }
            return null;
          }
          case 'abs': {
            const n = toFiniteNumber(args[0] ?? null);
            return n === null ? null : Math.abs(n);
          }
          case 'round': {
            const n = toFiniteNumber(args[0] ?? null);
            if (n === null) return null;
            const digits = toFiniteNumber(args[1] ?? 0) ?? 0;
            const factor = Math.pow(10, Math.max(0, Math.min(8, Math.floor(digits))));
            return Math.round(n * factor) / factor;
          }
          case 'floor': {
            const n = toFiniteNumber(args[0] ?? null);
            return n === null ? null : Math.floor(n);
          }
          case 'ceil': {
            const n = toFiniteNumber(args[0] ?? null);
            return n === null ? null : Math.ceil(n);
          }
          case 'min': {
            const nums = args.map(toFiniteNumber).filter((x): x is number => x !== null);
            return nums.length > 0 ? Math.min(...nums) : null;
          }
          case 'max': {
            const nums = args.map(toFiniteNumber).filter((x): x is number => x !== null);
            return nums.length > 0 ? Math.max(...nums) : null;
          }
          case 'inSet': {
            const target = toScalar(args[0] ?? null);
            const setArg = args[1];
            if (!Array.isArray(setArg)) return false;
            return setArg.includes(target);
          }
          case 'matchesSafeRegex': {
            const str = toStr(args[0] ?? '');
            const pattern = toStr(args[1] ?? '');
            const check = validateSafeRegexPattern(pattern);
            if (!check.safe || !check.regex) {
              throw new Error(check.reason ?? 'Unsafe regex in matchesSafeRegex().');
            }
            const bounded = str.length > 4096 ? str.slice(0, 4096) : str;
            return check.regex.test(bounded);
          }
          case 'replaceSafeRegex': {
            const str = toStr(args[0] ?? '');
            const pattern = toStr(args[1] ?? '');
            const replacement = toStr(args[2] ?? '');
            const check = validateSafeRegexPattern(pattern);
            if (!check.safe) {
              throw new Error(check.reason ?? 'Unsafe regex in replaceSafeRegex().');
            }
            const re = new RegExp(pattern, 'g');
            const bounded = str.length > 4096 ? str.slice(0, 4096) : str;
            return bounded.replace(re, replacement);
          }
          default:
            throw new Error(`Disallowed function "${node.callee}".`);
        }
      }
    }
  }

  try {
    const out = evalNode(compiled.ast);
    return {
      ok: true,
      value: toScalar(out),
      stepsUsed: steps,
    };
  } catch (err) {
    return {
      ok: false,
      value: null,
      stepsUsed: steps,
      error: err instanceof Error ? err.message : 'Expression evaluation failed.',
    };
  }
}

/**
 * Pure static validator for custom rule definitions (`declarative_expression`,
 * `bounded_transform`, `lookup_mapping`). Used by both `ruleValidator` and
 * `ruleTemplateService` before saving or executing any custom rule.
 */
export function validateCustomRuleDefinitionPayload(
  definition: CustomRuleDefinition | undefined
): {
  valid: boolean;
  safetyReport?: CustomRuleSafetyReport;
  errors: Array<{ code: string; field: string; message: string }>;
} {
  const errors: Array<{ code: string; field: string; message: string }> = [];
  if (!definition || typeof definition !== 'object') {
    errors.push({
      code: 'INVALID_CUSTOM_RULE',
      field: 'params.customRule',
      message: 'Custom rule definition payload is missing or invalid.',
    });
    return { valid: false, errors };
  }

  if (definition.kind === 'declarative_expression') {
    const report = analyzeExpressionSafety(definition.expression, definition.limits);
    if (!report.safe) {
      for (const v of report.violations) {
        errors.push({
          code: v.code,
          field: 'params.customRule.expression',
          message: v.message,
        });
      }
    }
    if (definition.mode !== 'predicate_quarantine' && definition.mode !== 'transform_value') {
      errors.push({
        code: 'INVALID_CUSTOM_MODE',
        field: 'params.customRule.mode',
        message: 'Declarative expression mode must be "predicate_quarantine" or "transform_value".',
      });
    }
    return { valid: errors.length === 0, safetyReport: report, errors };
  }

  if (definition.kind === 'bounded_transform') {
    if (definition.regexFind !== undefined && definition.regexFind !== '') {
      const rx = validateSafeRegexPattern(definition.regexFind);
      if (!rx.safe) {
        errors.push({
          code: 'UNSAFE_REGEX',
          field: 'params.customRule.regexFind',
          message: rx.reason ?? 'Unsafe regex pattern in bounded_transform.',
        });
      }
    }
    if (
      definition.maxReplacements !== undefined &&
      (typeof definition.maxReplacements !== 'number' ||
        !Number.isFinite(definition.maxReplacements) ||
        definition.maxReplacements < 1 ||
        definition.maxReplacements > 100)
    ) {
      errors.push({
        code: 'INVALID_PARAM_TYPE',
        field: 'params.customRule.maxReplacements',
        message: 'maxReplacements must be a finite number between 1 and 100.',
      });
    }
    return { valid: errors.length === 0, errors };
  }

  if (definition.kind === 'lookup_mapping') {
    if (
      !definition.aliasMap ||
      typeof definition.aliasMap !== 'object' ||
      Array.isArray(definition.aliasMap)
    ) {
      errors.push({
        code: 'INVALID_LOOKUP_MAP',
        field: 'params.customRule.aliasMap',
        message: 'lookup_mapping requires a key-value aliasMap dictionary.',
      });
      return { valid: false, errors };
    }
    const entries = Object.entries(definition.aliasMap);
    if (entries.length === 0) {
      errors.push({
        code: 'EMPTY_LOOKUP_DICTIONARY',
        field: 'params.customRule.aliasMap',
        message: 'lookup_mapping aliasMap must contain at least one entry.',
      });
    }
    if (definition.caseInsensitive !== false && entries.length > 1) {
      const seen = new Map<string, string>();
      for (const [k, v] of entries) {
        const lower = k.trim().toLowerCase();
        const prev = seen.get(lower);
        if (prev !== undefined && prev !== String(v)) {
          errors.push({
            code: 'LOOKUP_KEY_COLLISION',
            field: 'params.customRule.aliasMap',
            message: `Case-insensitive lookup key collision for "${k}".`,
          });
          break;
        }
        seen.set(lower, String(v));
      }
    }
    return { valid: errors.length === 0, errors };
  }

  errors.push({
    code: 'UNKNOWN_CUSTOM_KIND',
    field: 'params.customRule.kind',
    message: 'Unsupported custom rule definition kind.',
  });
  return { valid: false, errors };
}
