import { describe, expect, it } from 'vitest';
import { computeSha256FromBuffer } from '../../hash';
import { createRuleAuditLogger } from '../../rulesEngine/ruleAuditLogger';
import {
  assertDatasetReadAccess,
  assertLimit,
  assertSafeOptionalRegex,
  DataWorkspaceError,
  enforceTimeout,
  normalizeSafeSearchQuery,
  validateAndCompileFilter,
  verifyPreservedReadOnly,
  type DataWorkspaceDatasetRef,
  type FilterGroup,
  type ReadAuthContext,
} from '../index';

function buildAuth(overrides: Partial<ReadAuthContext> = {}): ReadAuthContext {
  return {
    tenantId: 'tenant-alpha',
    actorId: 'analyst-1',
    roles: ['analyst'],
    permissions: ['dataset:read'],
    ...overrides,
  };
}

function buildDatasetRef(overrides: Partial<DataWorkspaceDatasetRef> = {}): DataWorkspaceDatasetRef {
  return {
    tenantId: 'tenant-alpha',
    datasetId: 'ds-001',
    ownerId: 'analyst-1',
    checksumSha256: 'abc123def456',
    rawRows: [{ sourceRow: 1, values: { id: '1', name: 'Alice', amount: '120.50' } }],
    headers: ['id', 'name', 'amount'],
    ...overrides,
  };
}

describe('Data Workspace Access & Safety Guards', () => {
  it('permits matching tenant, owner, and read role/permission cleanly', async () => {
    const res = await assertDatasetReadAccess(buildDatasetRef(), buildAuth());
    expect(res.allowed).toBe(true);
    expect(res.tenantId).toBe('tenant-alpha');
    expect(res.actorId).toBe('analyst-1');
  });

  it('fails closed on missing/malformed ReadAuthContext and emits redacted audit event', async () => {
    const auditLogger = createRuleAuditLogger({ indexedDB: null });
    await expect(
      assertDatasetReadAccess(buildDatasetRef(), null, { auditLogger })
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED_ACCESS' });

    const events = await auditLogger.listAuditEvents({ eventType: 'workspace_access_denied' });
    expect(events.length).toBe(1);
    expect(events[0].severity).toBe('error');
    expect(events[0].messageRedacted).toContain('UNAUTHORIZED_ACCESS');
  });

  it('denies cross-tenant reads with TENANT_MISMATCH and redacts PII in actor/diagnostics', async () => {
    const auditLogger = createRuleAuditLogger({ indexedDB: null });
    const otherTenantAuth = buildAuth({
      tenantId: 'tenant-bravo',
      actorId: 'user-bob@secret-domain.com',
      roles: ['admin'],
      permissions: ['*'],
    });

    await expect(
      assertDatasetReadAccess(buildDatasetRef(), otherTenantAuth, { auditLogger })
    ).rejects.toMatchObject({ code: 'TENANT_MISMATCH' });

    const events = await auditLogger.listAuditEvents({ eventType: 'workspace_access_denied' });
    expect(events.length).toBe(1);
    expect(events[0].actor).not.toContain('user-bob@secret-domain.com');
  });

  it('enforces owner isolation for non-admin users while allowing dataset:read_any or admin', async () => {
    const ref = buildDatasetRef({ ownerId: 'owner-primary' });
    await expect(
      assertDatasetReadAccess(ref, buildAuth({ actorId: 'other-analyst' }))
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED_ACCESS' });

    const adminRes = await assertDatasetReadAccess(
      ref,
      buildAuth({ actorId: 'admin-1', roles: ['admin'], permissions: ['dataset:read_any'] })
    );
    expect(adminRes.allowed).toBe(true);
  });

  it('enforces restricted allowedRoles dataset policy', async () => {
    const ref = buildDatasetRef({ allowedRoles: ['auditor'] });
    await expect(
      assertDatasetReadAccess(ref, buildAuth({ roles: ['viewer'] }))
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED_ACCESS' });

    const auditorRes = await assertDatasetReadAccess(
      ref,
      buildAuth({ actorId: 'aud-1', roles: ['auditor'] })
    );
    expect(auditorRes.allowed).toBe(true);
  });

  it('blocks raw SQL/string filters, $where/$ne/$regex, and prototype-pollution keys', () => {
    const cols = ['id', 'name', 'amount'];

    expect(() =>
      validateAndCompileFilter("name = 'Alice'; DROP TABLE users" as unknown as FilterGroup, cols)
    ).toThrowError(DataWorkspaceError);

    expect(() =>
      validateAndCompileFilter({
        logic: 'AND',
        clauses: [{ column: 'name', operator: '$regex' as never, value: '.*' }],
      }, cols)
    ).toThrowError(/INJECTION_REJECTED|Unsupported/);

    const protoObj = Object.create(null);
    Object.defineProperty(protoObj, '__proto__', {
      value: { polluted: true },
      enumerable: true,
    });
    Object.assign(protoObj, { column: 'name', operator: 'equals', value: 'Alice' });
    expect(() => validateAndCompileFilter(protoObj, cols)).toThrowError(DataWorkspaceError);

    const dollarNested = {
      column: 'name',
      operator: 'equals',
      value: { $ne: 'admin' },
    } as unknown as FilterGroup;
    expect(() => validateAndCompileFilter(dollarNested, cols)).toThrowError(DataWorkspaceError);
  });

  it('rejects unknown filter columns, overly deep trees, and oversized IN lists', () => {
    const cols = ['id', 'name'];
    expect(() =>
      validateAndCompileFilter({ column: 'secret_col', operator: 'equals', value: 'x' }, cols)
    ).toThrowError(DataWorkspaceError);

    expect(() =>
      validateAndCompileFilter(
        {
          logic: 'AND',
          clauses: [
            {
              logic: 'OR',
              clauses: [
                {
                  logic: 'AND',
                  clauses: [{ column: 'id', operator: 'equals', value: '1' }],
                },
              ],
            },
          ],
        },
        cols,
        { maxDepth: 2 }
      )
    ).toThrowError(/LIMIT_EXCEEDED|exceeds limit/);

    expect(() =>
      validateAndCompileFilter(
        { column: 'id', operator: 'in', values: ['1', '2', '3', '4'] },
        cols,
        { maxInListSize: 3 }
      )
    ).toThrowError(/exceeds limit/);
  });

  it('treats search queries strictly as literal strings and guards optional regex against ReDoS', () => {
    expect(normalizeSafeSearchQuery('  (foo|bar)+$  ')).toBe('(foo|bar)+$');
    expect(() => normalizeSafeSearchQuery('x'.repeat(300), 256)).toThrowError(/exceeds maximum/);

    expect(() => assertSafeOptionalRegex('(a+)+$')).toThrowError(DataWorkspaceError);
    const safeRe = assertSafeOptionalRegex('^[A-Z]{2}-\\d{4}$');
    expect(safeRe.test('US-1042')).toBe(true);
  });

  it('enforces timeout budgets, AbortSignal cancellation, and integer limits', () => {
    const ac = new AbortController();
    ac.abort();
    expect(() => enforceTimeout(Date.now() + 5000, ac.signal, 'test')).toThrowError(
      /QUERY_ABORTED|aborted/
    );
    expect(() => enforceTimeout(Date.now() - 10, undefined, 'test')).toThrowError(
      /QUERY_TIMEOUT|timeout/
    );

    expect(assertLimit(25, 100, 'pageSize')).toBe(25);
    expect(() => assertLimit(101, 100, 'pageSize')).toThrowError(/exceeds configured maximum/);
    expect(() => assertLimit(-1, 100, 'pageSize')).toThrowError(/non-negative/);
  });

  it('verifies preserved raw file SHA-256 read-only and rejects tampered byte buffers', async () => {
    const originalBytes = new TextEncoder().encode('id,name\n1,Alice\n').buffer;
    const validSha = await computeSha256FromBuffer(originalBytes);

    const ok = await verifyPreservedReadOnly(
      buildDatasetRef({ checksumSha256: validSha, preservedFileBytes: originalBytes })
    );
    expect(ok.verified).toBe(true);
    expect(ok.checksumSha256).toBe(validSha);

    const tamperedBytes = new TextEncoder().encode('id,name\n1,Eve\n').buffer;
    await expect(
      verifyPreservedReadOnly(
        buildDatasetRef({ checksumSha256: validSha, preservedFileBytes: tamperedBytes })
      )
    ).rejects.toMatchObject({ code: 'PRESERVED_CHECKSUM_MISMATCH' });
  });
});
