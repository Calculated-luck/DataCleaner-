import { validateSafeRegexPattern } from '../rulesEngine/ruleEvaluators';
import { createRuleAuditLogger } from '../rulesEngine/ruleAuditLogger';
import { redactDiagnosticMessage } from '../rulesEngine/piiRedactor';
import type { RuleAuditLogger } from '../rulesEngine/phase2Types';
import type { RedactionPolicy } from '../rulesEngine/types';
import { computeSha256FromBuffer } from '../hash';
import type {
  AccessCheckResult,
  DataWorkspaceDatasetRef,
  FilterGuardLimits,
  FilterGroup,
  ParameterizedFilterClause,
  ReadAuthContext,
  TableFilterOperator,
} from './types';
import { DataWorkspaceError } from './types';

export const DEFAULT_MAX_PAGE_SIZE = 200;
export const DEFAULT_MAX_PROJECTED_COLUMNS = 100;
export const DEFAULT_MAX_SEARCH_LENGTH = 256;
export const DEFAULT_MAX_FILTER_DEPTH = 4;
export const DEFAULT_MAX_FILTER_CLAUSES = 32;
export const DEFAULT_MAX_IN_LIST_SIZE = 100;
export const DEFAULT_MAX_VALUE_LENGTH = 512;
export const DEFAULT_MAX_SLICE_ROWS = 5_000;
export const DEFAULT_MAX_SLICE_BYTES = 2 * 1024 * 1024;
export const DEFAULT_QUERY_TIMEOUT_MS = 3_000;

const VALID_FILTER_OPERATORS = new Set<TableFilterOperator>([
  'equals',
  'not_equals',
  'contains',
  'starts_with',
  'ends_with',
  'in',
  'not_in',
  'gt',
  'gte',
  'lt',
  'lte',
  'between',
  'is_null',
  'is_not_null',
]);

const FORBIDDEN_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'top',
  'globalThis',
  'window',
  'document',
  'process',
  'eval',
  'Function',
]);

const DANGEROUS_OPERATOR_OR_SQL_RE =
  /(?:\$\w+|;\s*(?:drop|delete|alter|insert|update|select|union)\b|\bunion\s+select\b|\beval\s*\(|\bnew\s+Function\b|--|\/\*|\*\/)/i;

const READ_ALLOWED_ROLES = new Set([
  'admin',
  'owner',
  'analyst',
  'reviewer',
  'viewer',
  'operator',
  'auditor',
]);

const READ_ALLOWED_PERMISSIONS = new Set([
  '*',
  'dataset:read',
  'dataset:read_any',
  'workspace:read',
  'read',
]);

const PRIVILEGED_ANY_OWNER_ROLES = new Set(['admin', 'auditor']);
const PRIVILEGED_ANY_OWNER_PERMS = new Set(['*', 'dataset:read_any']);

function resolveAuditLogger(
  auditLogger?: RuleAuditLogger,
  redactionPolicy?: RedactionPolicy
): RuleAuditLogger {
  if (auditLogger) return auditLogger;
  return createRuleAuditLogger({ indexedDB: null, redactionPolicy });
}

async function emitRedactedAccessDenied(
  auditLogger: RuleAuditLogger | undefined,
  redactionPolicy: RedactionPolicy | undefined,
  params: {
    tenantId: string;
    datasetId?: string;
    actorId: string;
    code: 'UNAUTHORIZED_ACCESS' | 'TENANT_MISMATCH';
    reason: string;
  }
): Promise<void> {
  const logger = resolveAuditLogger(auditLogger, redactionPolicy);
  const scrubbedReason = redactDiagnosticMessage(params.reason, redactionPolicy).message;
  const scrubbedActor = redactDiagnosticMessage(params.actorId || 'unknown', redactionPolicy).message;
  try {
    await logger.recordAuditEvent({
      eventType: 'workspace_access_denied',
      scope: {
        tenantId: params.tenantId || 'unknown',
        datasetId: params.datasetId || '*',
      },
      actor: scrubbedActor,
      severity: 'error',
      message: `${params.code}: ${scrubbedReason}`,
      metadata: {
        code: params.code,
        tenantId: params.tenantId || 'unknown',
        datasetId: params.datasetId || '*',
      },
    });
  } catch {
    // Audit logging failures must never mask fail-closed authorization denial.
  }
}

/**
 * Resolves the SHA-256 checksum associated with a dataset reference cleanly.
 */
export function resolveDatasetChecksum(datasetRef: DataWorkspaceDatasetRef): string {
  return (
    datasetRef.checksumSha256?.trim() ||
    datasetRef.executionResult?.checksumSha256?.trim() ||
    datasetRef.preservedMetadata?.checksumSha256?.trim() ||
    datasetRef.dataset?.sha256?.trim() ||
    'unknown-checksum'
  );
}

/**
 * Resolves dataset ID from a workspace dataset reference without exposing PII.
 */
export function resolveDatasetId(datasetRef: DataWorkspaceDatasetRef): string {
  return (
    datasetRef.datasetId?.trim() ||
    datasetRef.scope?.datasetId?.trim() ||
    datasetRef.dataset?.id?.trim() ||
    'default-dataset'
  );
}

/**
 * Fail-closed tenant, owner, role, and permission access guard enforced on
 * every Data Workspace read operation (dashboard, statistics, table queries, slices).
 * Logs redacted denial diagnostics via `ruleAuditLogger` with zero PII/row leaks.
 */
export async function assertDatasetReadAccess(
  datasetRef: DataWorkspaceDatasetRef,
  authContext: ReadAuthContext | null | undefined,
  options: {
    auditLogger?: RuleAuditLogger;
    redactionPolicy?: RedactionPolicy;
    nowIso?: () => string;
  } = {}
): Promise<AccessCheckResult> {
  const checkedAt = (options.nowIso ?? (() => new Date().toISOString()))();
  const datasetId = resolveDatasetId(datasetRef);

  if (
    !authContext ||
    typeof authContext !== 'object' ||
    typeof authContext.tenantId !== 'string' ||
    authContext.tenantId.trim().length === 0 ||
    typeof authContext.actorId !== 'string' ||
    authContext.actorId.trim().length === 0 ||
    !Array.isArray(authContext.roles) ||
    !Array.isArray(authContext.permissions)
  ) {
    const reason = 'Missing or malformed ReadAuthContext credentials.';
    await emitRedactedAccessDenied(options.auditLogger, options.redactionPolicy, {
      tenantId: String(authContext?.tenantId ?? 'unknown'),
      datasetId,
      actorId: String(authContext?.actorId ?? 'anonymous'),
      code: 'UNAUTHORIZED_ACCESS',
      reason,
    });
    throw new DataWorkspaceError('UNAUTHORIZED_ACCESS', reason, { checkedAt });
  }

  const callerTenant = authContext.tenantId.trim();
  const callerActor = authContext.actorId.trim();
  const datasetTenant =
    datasetRef.scope?.tenantId?.trim() || datasetRef.tenantId?.trim() || undefined;

  if (datasetTenant && datasetTenant !== '*' && datasetTenant !== callerTenant) {
    const reason = `Tenant "${callerTenant}" is not authorized to access dataset scoped to tenant "${datasetTenant}".`;
    await emitRedactedAccessDenied(options.auditLogger, options.redactionPolicy, {
      tenantId: callerTenant,
      datasetId,
      actorId: callerActor,
      code: 'TENANT_MISMATCH',
      reason,
    });
    throw new DataWorkspaceError('TENANT_MISMATCH', reason, {
      callerTenant,
      datasetTenant,
      checkedAt,
    });
  }

  const normalizedRoles = authContext.roles
    .filter((r): r is string => typeof r === 'string')
    .map((r) => r.trim().toLowerCase())
    .filter(Boolean);
  const normalizedPerms = authContext.permissions
    .filter((p): p is string => typeof p === 'string')
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);

  const hasReadRole = normalizedRoles.some((r) => READ_ALLOWED_ROLES.has(r));
  const hasReadPerm = normalizedPerms.some((p) => READ_ALLOWED_PERMISSIONS.has(p));

  if (!hasReadRole && !hasReadPerm) {
    const reason = `Actor lacks required read role or dataset:read permission.`;
    await emitRedactedAccessDenied(options.auditLogger, options.redactionPolicy, {
      tenantId: callerTenant,
      datasetId,
      actorId: callerActor,
      code: 'UNAUTHORIZED_ACCESS',
      reason,
    });
    throw new DataWorkspaceError('UNAUTHORIZED_ACCESS', reason, { checkedAt });
  }

  // Optional dataset allowedRoles allowlist
  if (Array.isArray(datasetRef.allowedRoles) && datasetRef.allowedRoles.length > 0) {
    const allowedSet = new Set(datasetRef.allowedRoles.map((r) => r.trim().toLowerCase()));
    const matchesAllowed = normalizedRoles.some((r) => allowedSet.has(r));
    if (!matchesAllowed && !normalizedRoles.includes('admin') && !normalizedPerms.includes('*')) {
      const reason = 'Actor role is not permitted for this restricted dataset.';
      await emitRedactedAccessDenied(options.auditLogger, options.redactionPolicy, {
        tenantId: callerTenant,
        datasetId,
        actorId: callerActor,
        code: 'UNAUTHORIZED_ACCESS',
        reason,
      });
      throw new DataWorkspaceError('UNAUTHORIZED_ACCESS', reason, { checkedAt });
    }
  }

  // Resource ownership check when dataset declares an ownerId
  const datasetOwner = datasetRef.ownerId?.trim();
  if (datasetOwner) {
    const effectiveCallerOwner = authContext.datasetOwnerId?.trim() || callerActor;
    const isPrivileged =
      normalizedRoles.some((r) => PRIVILEGED_ANY_OWNER_ROLES.has(r)) ||
      normalizedPerms.some((p) => PRIVILEGED_ANY_OWNER_PERMS.has(p));
    if (effectiveCallerOwner !== datasetOwner && !isPrivileged) {
      const reason = 'Actor does not own this dataset and lacks cross-owner read privileges.';
      await emitRedactedAccessDenied(options.auditLogger, options.redactionPolicy, {
        tenantId: callerTenant,
        datasetId,
        actorId: callerActor,
        code: 'UNAUTHORIZED_ACCESS',
        reason,
      });
      throw new DataWorkspaceError('UNAUTHORIZED_ACCESS', reason, { checkedAt });
    }
  }

  return {
    allowed: true,
    tenantId: callerTenant,
    actorId: callerActor,
    checkedAt,
  };
}

/**
 * Recursively scans arbitrary user-supplied filter objects for prototype pollution
 * keys (`__proto__`, `constructor`, `prototype`) or NoSQL/operator injection keys (`$...`).
 */
function assertNoPrototypeOrOperatorInjection(node: unknown, depth = 0): void {
  if (node === null || node === undefined) return;
  if (depth > 12) {
    throw new DataWorkspaceError(
      'INJECTION_REJECTED',
      'Filter payload exceeds structural safety inspection depth.'
    );
  }
  if (typeof node === 'string') {
    return;
  }
  if (typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) {
      assertNoPrototypeOrOperatorInjection(item, depth + 1);
    }
    return;
  }

  // Check own property names including non-enumerable `__proto__` if manually defined
  for (const key of Object.getOwnPropertyNames(node)) {
    if (FORBIDDEN_KEYS.has(key) || key.startsWith('$')) {
      throw new DataWorkspaceError(
        'INJECTION_REJECTED',
        `Rejected forbidden filter key "${key}".`
      );
    }
    const val = (node as Record<string, unknown>)[key];
    assertNoPrototypeOrOperatorInjection(val, depth + 1);
  }
}

function isFilterGroup(node: FilterGroup | ParameterizedFilterClause): node is FilterGroup {
  return (
    typeof node === 'object' &&
    node !== null &&
    'logic' in node &&
    'clauses' in node
  );
}

function parseComparableNumber(raw: string | number | boolean | null | undefined): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw === 'boolean' || raw === null || raw === undefined) return null;
  const cleaned = String(raw).trim().replace(/[$,\s]/g, '');
  if (!cleaned || !/^-?\d+(?:\.\d+)?$/.test(cleaned)) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function compareTypedScalar(cellRaw: string, targetRaw: string | number | boolean): number {
  const nCell = parseComparableNumber(cellRaw);
  const nTarget = parseComparableNumber(targetRaw);
  if (nCell !== null && nTarget !== null) {
    return nCell === nTarget ? 0 : nCell < nTarget ? -1 : 1;
  }
  const sCell = cellRaw.trim();
  const sTarget = String(targetRaw).trim();
  return sCell === sTarget ? 0 : sCell < sTarget ? -1 : 1;
}

function isEmptyCell(raw: string | undefined): boolean {
  return raw === undefined || raw === null || String(raw).trim() === '';
}

export interface CompiledFilterResult {
  predicate: (rowValues: Readonly<Record<string, string>>) => boolean;
  normalizedSignature: string;
  clauseCount: number;
  maxDepthReached: number;
}

/**
 * Validates strictly typed, parameterized filter groups/clauses against allowed
 * columns and structural caps, rejecting SQL/NoSQL/JS/prototype-pollution inputs.
 * All text searches are treated strictly as literal substrings (never raw regex).
 */
export function validateAndCompileFilter(
  filterInput: FilterGroup | ParameterizedFilterClause | undefined | null,
  allowedColumns: readonly string[],
  limits: FilterGuardLimits = {}
): CompiledFilterResult {
  if (!filterInput) {
    return {
      predicate: () => true,
      normalizedSignature: 'NONE',
      clauseCount: 0,
      maxDepthReached: 0,
    };
  }

  if (typeof filterInput === 'string') {
    throw new DataWorkspaceError(
      'INJECTION_REJECTED',
      'Raw string filter expressions are disallowed; pass a typed FilterGroup or ParameterizedFilterClause.'
    );
  }

  if (typeof filterInput !== 'object' || Array.isArray(filterInput)) {
    throw new DataWorkspaceError('INVALID_QUERY', 'Filter must be an object.');
  }

  assertNoPrototypeOrOperatorInjection(filterInput);

  const maxDepth = Math.max(1, Math.floor(limits.maxDepth ?? DEFAULT_MAX_FILTER_DEPTH));
  const maxClauses = Math.max(1, Math.floor(limits.maxClauses ?? DEFAULT_MAX_FILTER_CLAUSES));
  const maxInListSize = Math.max(1, Math.floor(limits.maxInListSize ?? DEFAULT_MAX_IN_LIST_SIZE));
  const maxValueLength = Math.max(16, Math.floor(limits.maxValueLength ?? DEFAULT_MAX_VALUE_LENGTH));
  const allowedSet = new Set(allowedColumns);

  let clauseCount = 0;
  let maxDepthReached = 0;

  function assertSafeScalarValue(val: unknown, label: string): void {
    if (val === null || val === undefined) return;
    if (typeof val === 'object') {
      throw new DataWorkspaceError(
        'INJECTION_REJECTED',
        `Nested operator object is forbidden inside "${label}".`
      );
    }
    if (typeof val === 'number' && !Number.isFinite(val)) {
      throw new DataWorkspaceError('INVALID_QUERY', `Numeric filter value in "${label}" must be finite.`);
    }
    if (typeof val === 'string' && val.length > maxValueLength) {
      throw new DataWorkspaceError(
        'LIMIT_EXCEEDED',
        `Filter string value in "${label}" exceeds ${maxValueLength} characters.`
      );
    }
  }

  function compileNode(
    node: FilterGroup | ParameterizedFilterClause,
    depth: number
  ): {
    fn: (rowValues: Readonly<Record<string, string>>) => boolean;
    sig: string;
  } {
    maxDepthReached = Math.max(maxDepthReached, depth);
    if (depth > maxDepth) {
      throw new DataWorkspaceError(
        'LIMIT_EXCEEDED',
        `Filter nesting depth (${depth}) exceeds limit (${maxDepth}).`
      );
    }

    if (isFilterGroup(node)) {
      if (node.logic !== 'AND' && node.logic !== 'OR') {
        throw new DataWorkspaceError(
          'INJECTION_REJECTED',
          `Invalid filter group logic "${String((node as { logic: unknown }).logic)}".`
        );
      }
      if (!Array.isArray(node.clauses)) {
        throw new DataWorkspaceError('INVALID_QUERY', 'FilterGroup.clauses must be an array.');
      }
      if (node.clauses.length === 0) {
        return { fn: () => true, sig: `${node.logic}()` };
      }
      const compiledChildren = node.clauses.map((child) => {
        if (!child || typeof child !== 'object') {
          throw new DataWorkspaceError('INJECTION_REJECTED', 'Filter clause must be a typed object.');
        }
        return compileNode(child, depth + 1);
      });
      return {
        fn:
          node.logic === 'AND'
            ? (rv) => compiledChildren.every((c) => c.fn(rv))
            : (rv) => compiledChildren.some((c) => c.fn(rv)),
        sig: `${node.logic}(${compiledChildren.map((c) => c.sig).join(',')})`,
      };
    }

    // ParameterizedFilterClause
    clauseCount += 1;
    if (clauseCount > maxClauses) {
      throw new DataWorkspaceError(
        'LIMIT_EXCEEDED',
        `Filter clause count (${clauseCount}) exceeds limit (${maxClauses}).`
      );
    }

    const col = typeof node.column === 'string' ? node.column.trim() : '';
    if (!col || DANGEROUS_OPERATOR_OR_SQL_RE.test(col) || !allowedSet.has(col)) {
      throw new DataWorkspaceError(
        'INVALID_QUERY',
        `Disallowed or unknown filter column "${col}".`
      );
    }

    if (!VALID_FILTER_OPERATORS.has(node.operator)) {
      throw new DataWorkspaceError(
        'INJECTION_REJECTED',
        `Unsupported or potentially unsafe filter operator "${String(node.operator)}".`
      );
    }

    const caseSensitive = node.caseSensitive === true;

    if (node.operator === 'is_null') {
      return {
        fn: (rv) => isEmptyCell(rv[col]),
        sig: `${col}:is_null`,
      };
    }
    if (node.operator === 'is_not_null') {
      return {
        fn: (rv) => !isEmptyCell(rv[col]),
        sig: `${col}:is_not_null`,
      };
    }

    if (node.operator === 'in' || node.operator === 'not_in') {
      if (!Array.isArray(node.values)) {
        throw new DataWorkspaceError(
          'INVALID_QUERY',
          `Operator "${node.operator}" requires an array "values" list.`
        );
      }
      if (node.values.length > maxInListSize) {
        throw new DataWorkspaceError(
          'LIMIT_EXCEEDED',
          `Filter "in" list size (${node.values.length}) exceeds limit (${maxInListSize}).`
        );
      }
      for (const item of node.values) {
        assertSafeScalarValue(item, `${col}.${node.operator}`);
      }
      const normSet = new Set(
        node.values.map((v) => (caseSensitive ? String(v).trim() : String(v).trim().toLowerCase()))
      );
      const wantIn = node.operator === 'in';
      return {
        fn: (rv) => {
          const raw = String(rv[col] ?? '').trim();
          const key = caseSensitive ? raw : raw.toLowerCase();
          const has = normSet.has(key);
          return wantIn ? has : !has;
        },
        sig: `${col}:${node.operator}:${caseSensitive ? 1 : 0}:[${Array.from(normSet).sort().join('|')}]`,
      };
    }

    if (node.operator === 'between') {
      assertSafeScalarValue(node.min, `${col}.min`);
      assertSafeScalarValue(node.max, `${col}.max`);
      if (node.min === undefined || node.max === undefined || node.min === null || node.max === null) {
        throw new DataWorkspaceError('INVALID_QUERY', `Operator "between" requires both min and max bounds.`);
      }
      const lo = node.min;
      const hi = node.max;
      return {
        fn: (rv) => {
          const cell = rv[col];
          if (isEmptyCell(cell)) return false;
          return compareTypedScalar(cell, lo) >= 0 && compareTypedScalar(cell, hi) <= 0;
        },
        sig: `${col}:between:[${String(lo)}..${String(hi)}]`,
      };
    }

    assertSafeScalarValue(node.value, `${col}.${node.operator}`);
    if (node.value === undefined || node.value === null) {
      throw new DataWorkspaceError(
        'INVALID_QUERY',
        `Filter operator "${node.operator}" on "${col}" requires a non-null scalar value.`
      );
    }

    const val = node.value;
    const targetStr = caseSensitive ? String(val).trim() : String(val).trim().toLowerCase();

    switch (node.operator) {
      case 'equals':
        return {
          fn: (rv) => {
            const c = String(rv[col] ?? '').trim();
            return (caseSensitive ? c : c.toLowerCase()) === targetStr;
          },
          sig: `${col}:eq:${caseSensitive ? 1 : 0}:${targetStr}`,
        };
      case 'not_equals':
        return {
          fn: (rv) => {
            const c = String(rv[col] ?? '').trim();
            return (caseSensitive ? c : c.toLowerCase()) !== targetStr;
          },
          sig: `${col}:neq:${caseSensitive ? 1 : 0}:${targetStr}`,
        };
      case 'contains':
        return {
          fn: (rv) => {
            const c = String(rv[col] ?? '');
            return (caseSensitive ? c : c.toLowerCase()).includes(targetStr);
          },
          sig: `${col}:contains:${caseSensitive ? 1 : 0}:${targetStr}`,
        };
      case 'starts_with':
        return {
          fn: (rv) => {
            const c = String(rv[col] ?? '').trim();
            return (caseSensitive ? c : c.toLowerCase()).startsWith(targetStr);
          },
          sig: `${col}:starts:${caseSensitive ? 1 : 0}:${targetStr}`,
        };
      case 'ends_with':
        return {
          fn: (rv) => {
            const c = String(rv[col] ?? '').trim();
            return (caseSensitive ? c : c.toLowerCase()).endsWith(targetStr);
          },
          sig: `${col}:ends:${caseSensitive ? 1 : 0}:${targetStr}`,
        };
      case 'gt':
        return {
          fn: (rv) => !isEmptyCell(rv[col]) && compareTypedScalar(rv[col], val) > 0,
          sig: `${col}:gt:${String(val)}`,
        };
      case 'gte':
        return {
          fn: (rv) => !isEmptyCell(rv[col]) && compareTypedScalar(rv[col], val) >= 0,
          sig: `${col}:gte:${String(val)}`,
        };
      case 'lt':
        return {
          fn: (rv) => !isEmptyCell(rv[col]) && compareTypedScalar(rv[col], val) < 0,
          sig: `${col}:lt:${String(val)}`,
        };
      case 'lte':
        return {
          fn: (rv) => !isEmptyCell(rv[col]) && compareTypedScalar(rv[col], val) <= 0,
          sig: `${col}:lte:${String(val)}`,
        };
    }
  }

  const compiled = compileNode(filterInput, 1);
  return {
    predicate: compiled.fn,
    normalizedSignature: compiled.sig,
    clauseCount,
    maxDepthReached,
  };
}

/**
 * Validates optional search text: enforces length bounds and confirms literal-only
 * substring semantics without compiling untrusted user strings into RegExp.
 */
export function normalizeSafeSearchQuery(
  search: string | undefined,
  maxLength = DEFAULT_MAX_SEARCH_LENGTH
): string {
  if (search === undefined || search === null) return '';
  if (typeof search !== 'string') {
    throw new DataWorkspaceError('INVALID_QUERY', 'Search query must be a string.');
  }
  if (search.length > maxLength) {
    throw new DataWorkspaceError(
      'LIMIT_EXCEEDED',
      `Search query length (${search.length}) exceeds maximum (${maxLength} chars).`
    );
  }
  return search.trim();
}

/**
 * Validates an optional regex pattern strictly through CleanData's existing
 * ReDoS safety guard before permitting pattern evaluation.
 */
export function assertSafeOptionalRegex(pattern: string): RegExp {
  const check = validateSafeRegexPattern(pattern);
  if (!check.safe || !check.regex) {
    throw new DataWorkspaceError(
      'INJECTION_REJECTED',
      check.reason ?? 'Unsafe regular expression pattern rejected.'
    );
  }
  return check.regex;
}

/**
 * Enforces execution deadline and AbortSignal cancellation deterministically.
 */
export function enforceTimeout(
  deadlineMs: number,
  signal?: AbortSignal,
  label = 'data workspace query'
): void {
  if (signal?.aborted) {
    throw new DataWorkspaceError('QUERY_ABORTED', `Operation aborted via AbortSignal (${label}).`);
  }
  if (Date.now() > deadlineMs) {
    throw new DataWorkspaceError(
      'QUERY_TIMEOUT',
      `Operation exceeded configured timeout budget (${label}).`
    );
  }
}

/**
 * Validates positive bounded integer/byte limits cleanly.
 */
export function assertLimit(value: number, max: number, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new DataWorkspaceError('INVALID_QUERY', `${label} must be a non-negative finite number.`);
  }
  if (value > max) {
    throw new DataWorkspaceError(
      'LIMIT_EXCEEDED',
      `${label} (${value}) exceeds configured maximum (${max}).`
    );
  }
  return Math.floor(value);
}

/**
 * Verifies read-only integrity of preserved uploaded originals without mutating
 * frozen records. If `preservedFileBytes` is provided, re-computes SHA-256 and
 * fails closed with `PRESERVED_CHECKSUM_MISMATCH` if modified.
 */
export async function verifyPreservedReadOnly(
  datasetRef: DataWorkspaceDatasetRef
): Promise<{ verified: boolean; checksumSha256: string }> {
  const expectedChecksum = resolveDatasetChecksum(datasetRef);

  if (datasetRef.preservedFileBytes) {
    const computed = await computeSha256FromBuffer(datasetRef.preservedFileBytes);
    if (
      expectedChecksum !== 'unknown-checksum' &&
      computed.toLowerCase() !== expectedChecksum.toLowerCase()
    ) {
      throw new DataWorkspaceError(
        'PRESERVED_CHECKSUM_MISMATCH',
        'Preserved original file SHA-256 verification failed.'
      );
    }
    return { verified: true, checksumSha256: computed };
  }

  return {
    verified: expectedChecksum !== 'unknown-checksum',
    checksumSha256: expectedChecksum,
  };
}
