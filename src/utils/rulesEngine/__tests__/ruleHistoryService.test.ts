import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { computeSha256FromBuffer } from '../../hash';
import {
  createIdempotencyLedger,
  createRuleAuditLogger,
  createRuleConfigService,
  createRuleHistoryService,
  executeRulesSafely,
  HISTORY_DB_NAME,
  HISTORY_ENTRIES_STORE,
  HISTORY_GENESIS_HASH,
  type RuleConfig,
  type SchemaValidationContext,
} from '../index';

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
    scope: partial.scope ?? { tenantId: 'default', datasetId: 'ds-hist', schemaVersion: 'v1' },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

describe('ruleHistoryService (Append-Only Hash-Chained Ledger & Compensating Undo)', () => {
  const scope = { tenantId: 'default', datasetId: 'ds-hist', schemaVersion: 'v1' };
  const schemaContext: SchemaValidationContext = {
    schemaVersion: 'v1',
    columns: [
      { column: 'name', dataType: 'string', nullable: false },
      { column: 'amount', dataType: 'integer', nullable: false },
    ],
  };

  it('enforces append-only frozen entries, PII redaction, and SHA-256 hash chain tamper detection', async () => {
    const idb = new IDBFactory();
    const dbName = `${HISTORY_DB_NAME}-${Date.now()}`;
    const svc = createRuleHistoryService({ indexedDB: idb, dbName });

    // Service interface exposes zero update or delete methods
    expect((svc as unknown as Record<string, unknown>).deleteEntry).toBeUndefined();
    expect((svc as unknown as Record<string, unknown>).updateEntry).toBeUndefined();

    const first = await svc.appendHistoryEntry({
      scope,
      entityType: 'rule_config',
      entityId: 'rule-1',
      version: 1,
      actor: 'admin@corp.io',
      changeType: 'config_created',
      diffSummary: 'Updated rule for alice.secret@corp.io token=ghp_1234567890abcdef1234567890abcdef1234',
      checksumSha256: 'abc123',
      ruleSetVersion: 'v1.0.0',
      status: 'applied',
      metadata: { email: 'leak@test.com', rawRows: 'should-be-stripped', ruleCount: 1 },
    });

    expect(Object.isFrozen(first)).toBe(true);
    expect(first.sequence).toBe(1);
    expect(first.previousEntryHash).toBe(HISTORY_GENESIS_HASH);
    expect(first.redacted).toBe(true);
    expect(first.diffRedacted).not.toContain('alice.secret@corp.io');
    expect(first.diffRedacted).not.toContain('ghp_1234567890');
    expect(first.metadata).not.toHaveProperty('email');
    expect(first.metadata).not.toHaveProperty('rawRows');
    expect(first.metadata.ruleCount).toBe(1);

    const second = await svc.appendHistoryEntry({
      scope,
      entityType: 'rule_config',
      entityId: 'rule-2',
      version: 2,
      actor: 'system',
      changeType: 'config_updated',
      diffSummary: 'Adjusted threshold safely',
      checksumSha256: 'abc123',
      ruleSetVersion: 'v1.1.0',
      status: 'applied',
    });

    expect(second.sequence).toBe(2);
    expect(second.previousEntryHash).toBe(first.entryHash);

    const cleanIntegrity = await svc.verifyHistoryIntegrity(scope);
    expect(cleanIntegrity.valid).toBe(true);
    expect(cleanIntegrity.totalEntries).toBe(2);
    expect(cleanIntegrity.headHash).toBe(second.entryHash);

    // Tamper directly with IndexedDB entry #1 to verify hash-chain tamper detection
    await new Promise<void>((resolve, reject) => {
      const openReq = idb.open(dbName, 1);
      openReq.onsuccess = () => {
        const db = openReq.result;
        const tx = db.transaction([HISTORY_ENTRIES_STORE], 'readwrite');
        const store = tx.objectStore(HISTORY_ENTRIES_STORE);
        const key = 'default::ds-hist::v1::000000001';
        const getReq = store.get(key);
        getReq.onsuccess = () => {
          const rec = getReq.result;
          rec.diffRedacted = 'TAMPERED DIFF';
          store.put(rec);
        };
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
      openReq.onerror = () => reject(openReq.error);
    });

    const tamperedIntegrity = await svc.verifyHistoryIntegrity(scope);
    expect(tamperedIntegrity.valid).toBe(false);
    expect(tamperedIntegrity.issues.some((i) => i.code === 'HASH_MISMATCH')).toBe(true);
  });

  it('performs compensating undoRun without altering history, verifies preserved file SHA-256, and restores configs/counts atomically', async () => {
    const idb = new IDBFactory();
    const configService = createRuleConfigService({ indexedDB: idb, dbName: `cfg-undo-${Date.now()}` });
    const auditLogger = createRuleAuditLogger({ indexedDB: idb, dbName: `aud-undo-${Date.now()}` });
    const ledger = createIdempotencyLedger({ indexedDB: idb, dbName: `led-undo-${Date.now()}` });
    const historyService = createRuleHistoryService({
      indexedDB: idb,
      dbName: `hist-undo-${Date.now()}`,
      auditLogger,
    });

    const fileBytes = new TextEncoder().encode('name,amount\n  alice ,100\nbob,9999').buffer;
    const fileSha = await computeSha256FromBuffer(fileBytes);
    const rows = [
      { sourceRow: 1, values: { name: '  alice ', amount: '100' } },
      { sourceRow: 2, values: { name: 'bob', amount: '9999' } },
    ];

    // Save baseline rule v1 -> execute Run 1
    await configService.createRule(
      {
        ruleId: 'r-trim',
        category: 'formatting',
        name: 'Trim name',
        targetFields: ['name'],
        params: { trimWhitespace: true },
        enabled: true,
        priority: 10,
        severity: 'warning',
        scope,
      },
      { actor: 'operator', reason: 'Initial rule' }
    );
    const rulesV1 = await configService.listRules(scope);

    const run1 = await executeRulesSafely(
      { rows, checksumSha256: fileSha },
      {
        rules: rulesV1,
        scope,
        schemaContext,
        ruleSetVersion: 'v1.0.0',
        preservedFileBytes: fileBytes,
        ledger,
        auditLogger,
      }
    );
    await historyService.recordSafeExecutionRun({
      executionResult: run1,
      rulesBeforeRun: rulesV1,
      rulesAfterRun: rulesV1,
      scope,
      actor: 'operator',
    });

    // Update rules to v2 (adds strict amount constraint) -> execute Run 2
    await configService.createRule(
      {
        ruleId: 'r-cap',
        category: 'constraints',
        name: 'Cap amount',
        targetFields: ['amount'],
        params: { minValue: 0, maxValue: 500, action: 'quarantine' },
        enabled: true,
        priority: 20,
        severity: 'invalid',
        scope,
      },
      { actor: 'operator', reason: 'Added cap' }
    );
    const rulesV2 = await configService.listRules(scope);

    const run2 = await executeRulesSafely(
      { rows, checksumSha256: fileSha },
      {
        rules: rulesV2,
        scope,
        schemaContext,
        ruleSetVersion: 'v2.0.0',
        preservedFileBytes: fileBytes,
        ledger,
        auditLogger,
      }
    );
    const run2Entry = await historyService.recordSafeExecutionRun({
      executionResult: run2,
      rulesBeforeRun: rulesV1,
      rulesAfterRun: rulesV2,
      scope,
      actor: 'operator',
    });

    expect((await historyService.getReconciledState(scope))?.cleanedCount).toBe(1);
    expect((await historyService.getReconciledState(scope))?.quarantinedCount).toBe(1);

    // 1. Fail-closed on tampered preserved file bytes
    const tamperedBytes = new TextEncoder().encode('TAMPERED').buffer;
    const badChecksumUndo = await historyService.undoRuleRun({
      runId: run2.runId,
      scope,
      actor: 'operator',
      reason: 'Undo Run 2',
      preservedFileBytes: tamperedBytes,
      configService,
      auditLogger,
    });
    expect(badChecksumUndo.success).toBe(false);
    expect(badChecksumUndo.errorCode).toBe('CHECKSUM_MISMATCH');

    // 2. Optimistic concurrency conflict rejected cleanly
    const versionConflict = await historyService.undoRuleRun({
      runId: run2.runId,
      scope,
      actor: 'operator',
      reason: 'Stale undo',
      expectedHistorySequence: 999,
    });
    expect(versionConflict.success).toBe(false);
    expect(versionConflict.errorCode).toBe('VERSION_CONFLICT');

    // 3. Valid compensating undo succeeds with intact preservedFileBytes
    const undoOut = await historyService.undoRuleRun({
      runId: run2.runId,
      scope,
      actor: 'operator',
      reason: 'Revert overly strict amount cap',
      preservedFileBytes: fileBytes,
      expectedHistorySequence: run2Entry.sequence,
      configService,
      auditLogger,
    });

    expect(undoOut.success).toBe(true);
    expect(undoOut.checksumVerified).toBe(true);
    expect(undoOut.compensatingEntry?.status).toBe('compensated');
    expect(undoOut.compensatingEntry?.compensatesRunId).toBe(run2.runId);
    expect(undoOut.reconciledState.cleanedCount).toBe(2);
    expect(undoOut.reconciledState.quarantinedCount).toBe(0);
    expect(undoOut.reconciledState.activeRuleCount).toBe(1);

    // ConfigService was restored to rulesV1 (r-cap removed, r-trim preserved)
    const restoredConfigs = await configService.listRules(scope);
    expect(restoredConfigs.map((r) => r.ruleId)).toEqual(['r-trim']);

    // Prior entries remain untouched (3 total entries), and hash chain stays 100% valid
    const historyList = await historyService.listHistory({ scope });
    expect(historyList).toHaveLength(3);
    expect(historyList[1].entryId).toBe(run2Entry.entryId);
    expect(historyList[1].status).toBe('applied');
    expect((await historyService.verifyHistoryIntegrity(scope)).valid).toBe(true);

    // 4. Re-undoing same run fails cleanly with ALREADY_UNDONE
    const doubleUndo = await historyService.undoRuleRun({
      runId: run2.runId,
      scope,
      actor: 'operator',
      reason: 'Duplicate undo attempt',
    });
    expect(doubleUndo.success).toBe(false);
    expect(doubleUndo.errorCode).toBe('ALREADY_UNDONE');

    // 5. Missing run fails cleanly with RUN_NOT_FOUND
    const missingUndo = await historyService.undoRuleRun({
      runId: 'run-does-not-exist',
      scope,
      actor: 'operator',
      reason: 'Unknown run',
    });
    expect(missingUndo.success).toBe(false);
    expect(missingUndo.errorCode).toBe('RUN_NOT_FOUND');
  });

  it('supports in-memory fallback cleanly when indexedDB is null', async () => {
    const svc = createRuleHistoryService({ indexedDB: null });
    await svc.appendHistoryEntry({
      scope,
      entityType: 'rule_config',
      entityId: makeRule({ ruleId: 'r-mem', category: 'formatting', targetFields: ['name'] }).ruleId,
      version: 1,
      actor: 'tester',
      changeType: 'config_created',
      diffSummary: 'Memory fallback test',
      checksumSha256: 'mem-sha',
      ruleSetVersion: 'v1.0.0',
      status: 'applied',
    });
    expect(await svc.listHistory({ scope })).toHaveLength(1);
    expect((await svc.verifyHistoryIntegrity(scope)).valid).toBe(true);
  });
});
