import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { createEventLog } from '../../eventLog';
import { createRuleAuditLogger } from '../index';

describe('ruleAuditLogger (Phase 2)', () => {
  it('strictly scrubs PII/secrets from messages and forbids sensitive metadata keys', async () => {
    const hostEventLog = createEventLog(25);
    const idb = new IDBFactory();
    const auditLogger = createRuleAuditLogger({
      indexedDB: idb,
      dbName: `audit-redaction-${Date.now()}`,
      eventLog: hostEventLog,
      maxEvents: 50,
    });

    const recorded = await auditLogger.recordAuditEvent({
      eventType: 'rule_quarantine',
      scope: { tenantId: 'acme', datasetId: 'payroll', schemaVersion: 'v1' },
      ruleId: 'c-email',
      runId: 'run-99',
      actor: 'alice.admin@acme.com',
      severity: 'warning',
      message:
        'Rejected row for bob@secretcorp.org with phone +1-555-867-5309, SSN 123-45-6789, PAN ABCDE1234F, password=mySecret99!, and key sk-abcdef1234567890abcd',
      metadata: {
        rawRow: { email: 'bob@secretcorp.org', salary: '100000' },
        secretToken: 'ghp_1234567890123456789012345',
        fileContent: 'id,name\n1,Bob',
        quarantinedRows: 3,
        category: 'constraints',
      },
    });

    expect(recorded.redacted).toBe(true);
    expect(recorded.actor).not.toContain('alice.admin@');
    expect(recorded.messageRedacted).not.toContain('bob@');
    expect(recorded.messageRedacted).not.toContain('867-5309');
    expect(recorded.messageRedacted).not.toContain('123-45-6789');
    expect(recorded.messageRedacted).not.toContain('ABCDE1234F');
    expect(recorded.messageRedacted).not.toContain('mySecret99!');
    expect(recorded.messageRedacted).not.toContain('sk-abcdef1234567890abcd');

    expect(recorded.metadata).not.toHaveProperty('rawRow');
    expect(recorded.metadata).not.toHaveProperty('secretToken');
    expect(recorded.metadata).not.toHaveProperty('fileContent');
    expect(recorded.metadata.quarantinedRows).toBe(3);

    // Host eventLog also received sanitized summary without leaking PII
    const hostSerialized = JSON.stringify(hostEventLog.getEvents());
    expect(hostSerialized).not.toContain('secretcorp.org');
    expect(hostSerialized).not.toContain('mySecret99!');
  });

  it('filters by scope, eventType, ruleId, runId and enforces ring-buffer retention cap', async () => {
    const auditLogger = createRuleAuditLogger({ indexedDB: null, maxEvents: 4 });
    const scopeA = { tenantId: 'tA', datasetId: 'd1' };
    const scopeB = { tenantId: 'tB', datasetId: 'd2' };

    await auditLogger.recordAuditEvent({
      eventType: 'rule_toggle',
      scope: scopeA,
      ruleId: 'r1',
      runId: 'run-1',
      message: 'event 1',
    });
    await auditLogger.recordAuditEvent({
      eventType: 'rule_quarantine',
      scope: scopeA,
      ruleId: 'r2',
      runId: 'run-2',
      message: 'event 2',
    });
    await auditLogger.recordAuditEvent({
      eventType: 'run_rollback',
      scope: scopeB,
      ruleId: 'r1',
      runId: 'run-3',
      message: 'event 3',
    });
    await auditLogger.recordAuditEvent({
      eventType: 'rule_execution_summary',
      scope: scopeA,
      ruleId: 'r1',
      runId: 'run-4',
      message: 'event 4',
    });
    await auditLogger.recordAuditEvent({
      eventType: 'idempotent_replay',
      scope: scopeA,
      ruleId: 'r1',
      runId: 'run-4',
      message: 'event 5',
    });

    const all = await auditLogger.listAuditEvents();
    expect(all).toHaveLength(4);
    expect(all[0].messageRedacted).toBe('event 2'); // event 1 evicted by cap=4

    const scopeAR1 = await auditLogger.listAuditEvents({ scope: scopeA, ruleId: 'r1' });
    expect(scopeAR1).toHaveLength(2);

    const limited = await auditLogger.listAuditEvents({ limit: 1 });
    expect(limited).toHaveLength(1);
    expect(limited[0].messageRedacted).toBe('event 5');
  });
});
