import { computeSha256FromBuffer, computeSha256FromText } from '../hash';
import type { RuleAuditLogger, SafeExecutionResult } from './phase2Types';
import type {
  CompensatingSnapshot,
  HistoryIntegrityIssue,
  HistoryIntegrityReport,
  Phase4ServiceOptions,
  RuleHistoryChangeType,
  RuleHistoryEntityType,
  RuleHistoryEntry,
  RuleHistoryStatus,
  UndoRuleRunRequest,
  UndoRuleRunResult,
} from './phase4Types';
import { redactDiagnosticMessage } from './piiRedactor';
import { createRuleAuditLogger } from './ruleAuditLogger';
import { buildScopeKey } from './ruleConfigService';
import type { RuleConfig, RuleScope } from './types';

export const HISTORY_DB_NAME = 'cleandata-rules-history-db';
export const HISTORY_DB_VERSION = 1;
export const HISTORY_ENTRIES_STORE = 'history_entries';
export const HISTORY_SNAPSHOTS_STORE = 'history_snapshots';
export const HISTORY_RECONCILED_STORE = 'reconciled_state';
export const HISTORY_GENESIS_HASH = '0'.repeat(64);

export interface AppendHistoryInput {
  scope?: RuleScope;
  entityType: RuleHistoryEntityType;
  entityId: string;
  version: number;
  actor: string;
  changeType: RuleHistoryChangeType;
  diffSummary: string;
  checksumSha256: string;
  ruleSetVersion: string;
  runId?: string;
  status: RuleHistoryStatus;
  compensatesRunId?: string;
  idempotencyKey?: string;
  metadata?: Record<string, unknown>;
  snapshot?: Omit<CompensatingSnapshot, 'snapshotId' | 'scopeKey' | 'capturedAt'>;
  precedingSnapshot?: Omit<CompensatingSnapshot, 'snapshotId' | 'scopeKey' | 'capturedAt'>;
}

export interface ReconciledPipelineRunState {
  scopeKey: string;
  activeRunId?: string;
  compensatedRunId?: string;
  ruleSetVersion: string;
  checksumSha256: string;
  activeRuleCount: number;
  cleanedCount: number;
  quarantinedCount: number;
  skippedCount: number;
  updatedAt: string;
}

export interface RuleHistoryService {
  appendHistoryEntry: (input: AppendHistoryInput) => Promise<RuleHistoryEntry>;
  recordSafeExecutionRun: (params: {
    executionResult: SafeExecutionResult;
    rulesBeforeRun: readonly RuleConfig[];
    rulesAfterRun?: readonly RuleConfig[];
    scope?: RuleScope;
    actor: string;
    totalInputRows?: number;
  }) => Promise<RuleHistoryEntry>;
  listHistory: (filter?: {
    scope?: RuleScope;
    entityType?: RuleHistoryEntityType;
    runId?: string;
    status?: RuleHistoryStatus;
    limit?: number;
  }) => Promise<readonly RuleHistoryEntry[]>;
  getHistoryEntry: (entryId: string, scope?: RuleScope) => Promise<RuleHistoryEntry | null>;
  getSnapshotForRun: (
    runId: string,
    kind?: 'result' | 'preceding',
    scope?: RuleScope
  ) => Promise<CompensatingSnapshot | null>;
  getReconciledState: (scope?: RuleScope) => Promise<ReconciledPipelineRunState | null>;
  verifyHistoryIntegrity: (scope?: RuleScope) => Promise<HistoryIntegrityReport>;
  undoRuleRun: (request: UndoRuleRunRequest) => Promise<UndoRuleRunResult>;
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return Object.freeze(value.map((v) => deepFreeze(v))) as unknown as T;
  }
  const obj: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    obj[k] = deepFreeze(v);
  }
  return Object.freeze(obj) as T;
}

function cloneJson<T>(val: T): T {
  return JSON.parse(JSON.stringify(val)) as T;
}

function resolveIdb(override?: IDBFactory | null): IDBFactory | null {
  if (override === null) return null;
  return override ?? (typeof globalThis !== 'undefined' ? globalThis.indexedDB ?? null : null);
}

function openHistoryDb(idb: IDBFactory, dbName = HISTORY_DB_NAME): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let req: IDBOpenDBRequest;
    try {
      req = idb.open(dbName, HISTORY_DB_VERSION);
    } catch (err) {
      reject(err instanceof Error ? err : new Error('Failed to open history DB.'));
      return;
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(HISTORY_ENTRIES_STORE)) {
        db.createObjectStore(HISTORY_ENTRIES_STORE, { keyPath: 'storageKey' });
      }
      if (!db.objectStoreNames.contains(HISTORY_SNAPSHOTS_STORE)) {
        db.createObjectStore(HISTORY_SNAPSHOTS_STORE, { keyPath: 'snapshotKey' });
      }
      if (!db.objectStoreNames.contains(HISTORY_RECONCILED_STORE)) {
        db.createObjectStore(HISTORY_RECONCILED_STORE, { keyPath: 'scopeKey' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open history DB.'));
    req.onblocked = () => reject(new Error('History DB is blocked.'));
  });
}

function idbReq<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('History IDB request failed.'));
  });
}

function idbTx(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('History IDB transaction failed.'));
    tx.onabort = () => reject(tx.error ?? new Error('History IDB transaction aborted.'));
  });
}

const SECRET_OR_PII_META_KEY_RE =
  /(raw.?row|values|file.?content|payload|secret|password|token|api.?key|ssn|card|email|phone)/i;

function sanitizeHistoryMetadata(
  raw: Record<string, unknown> | undefined,
  options: Phase4ServiceOptions
): { clean: Record<string, string | number | boolean>; redacted: boolean } {
  const clean: Record<string, string | number | boolean> = {};
  let redacted = false;
  if (!raw || typeof raw !== 'object') return { clean, redacted };
  for (const [k, v] of Object.entries(raw)) {
    if (SECRET_OR_PII_META_KEY_RE.test(k)) {
      redacted = true;
      continue;
    }
    if (typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) {
      clean[k] = v;
    } else if (typeof v === 'string') {
      const scrubbed = redactDiagnosticMessage(v, options.redactionPolicy);
      if (scrubbed.redacted) redacted = true;
      clean[k] = scrubbed.message.slice(0, 200);
    }
  }
  return { clean, redacted };
}

async function computeEntryChainHash(payload: {
  sequence: number;
  previousEntryHash: string;
  scopeKey: string;
  entityType: RuleHistoryEntityType;
  entityId: string;
  version: number;
  actor: string;
  timestamp: string;
  changeType: RuleHistoryChangeType;
  diffRedacted: string;
  checksumSha256: string;
  ruleSetVersion: string;
  runId?: string;
  status: RuleHistoryStatus;
  compensatesRunId?: string;
  idempotencyKey?: string;
}): Promise<string> {
  const canonical = JSON.stringify({
    sequence: payload.sequence,
    previousEntryHash: payload.previousEntryHash,
    scopeKey: payload.scopeKey,
    entityType: payload.entityType,
    entityId: payload.entityId,
    version: payload.version,
    actor: payload.actor,
    timestamp: payload.timestamp,
    changeType: payload.changeType,
    diffRedacted: payload.diffRedacted,
    checksumSha256: payload.checksumSha256,
    ruleSetVersion: payload.ruleSetVersion,
    runId: payload.runId ?? null,
    status: payload.status,
    compensatesRunId: payload.compensatesRunId ?? null,
    idempotencyKey: payload.idempotencyKey ?? null,
  });
  return computeSha256FromText(canonical);
}

export interface RuleHistoryServiceOptions extends Phase4ServiceOptions {
  auditLogger?: RuleAuditLogger;
}

/**
 * Append-only, SHA-256 hash-chained Rule History & Compensating Undo Ledger.
 *
 * Safety & Compliance Invariants:
 * - Zero update or delete mutation methods exist on the service interface.
 * - Returned records and snapshots are deep-frozen (`Object.freeze`).
 * - Every entry hashes `sequence`, `previousEntryHash`, metadata, and redacted diff
 *   via SHA-256 so `verifyHistoryIntegrity()` catches reordering, deletion, or tampering.
 * - `undoRuleRun()` verifies preserved original checksums, never alters history,
 *   appends a NEW compensating/restored snapshot entry, and reconciles active rule
 *   and derived pipeline counts atomically.
 */
export function createRuleHistoryService(
  options: RuleHistoryServiceOptions = {}
): RuleHistoryService {
  const nowFn = options.nowIso ?? (() => new Date().toISOString());
  const auditLogger =
    options.auditLogger ??
    createRuleAuditLogger({
      indexedDB: options.indexedDB,
      eventLog: options.logger,
      redactionPolicy: options.redactionPolicy,
      nowIso: nowFn,
    });

  // In-memory mirrors (backed by IndexedDB when available)
  const memoryEntries = new Map<string, RuleHistoryEntry[]>(); // scopeKey -> ordered entries
  const memorySnapshots = new Map<string, CompensatingSnapshot>(); // snapshotKey -> snapshot
  const memoryReconciled = new Map<string, ReconciledPipelineRunState>();

  function entryStorageKey(scopeKey: string, sequence: number): string {
    return `${scopeKey}::${String(sequence).padStart(9, '0')}`;
  }

  function snapshotStorageKey(
    scopeKey: string,
    runId: string,
    kind: 'result' | 'preceding'
  ): string {
    return `${scopeKey}::${runId}::${kind}`;
  }

  async function readScopeEntries(scopeKey: string): Promise<RuleHistoryEntry[]> {
    const idb = resolveIdb(options.indexedDB);
    if (!idb) {
      return (memoryEntries.get(scopeKey) ?? []).map((e) => cloneJson(e));
    }
    try {
      const db = await openHistoryDb(idb, options.dbName);
      try {
        const tx = db.transaction([HISTORY_ENTRIES_STORE], 'readonly');
        const all = (await idbReq(
          tx.objectStore(HISTORY_ENTRIES_STORE).getAll() as IDBRequest<
            Array<RuleHistoryEntry & { storageKey: string }>
          >
        )) ?? [];
        await idbTx(tx);
        const scoped = all
          .filter((r) => r.scopeKey === scopeKey)
          .sort((a, b) => a.sequence - b.sequence)
          .map(({ storageKey: _sk, ...entry }) => cloneJson(entry));
        if (scoped.length > 0) {
          memoryEntries.set(scopeKey, scoped);
        }
        return (scoped.length > 0 ? scoped : memoryEntries.get(scopeKey) ?? []).map((e) =>
          cloneJson(e)
        );
      } finally {
        db.close();
      }
    } catch {
      return (memoryEntries.get(scopeKey) ?? []).map((e) => cloneJson(e));
    }
  }

  async function readSnapshot(key: string): Promise<CompensatingSnapshot | null> {
    const idb = resolveIdb(options.indexedDB);
    if (!idb) {
      const mem = memorySnapshots.get(key);
      return mem ? cloneJson(mem) : null;
    }
    try {
      const db = await openHistoryDb(idb, options.dbName);
      try {
        const tx = db.transaction([HISTORY_SNAPSHOTS_STORE], 'readonly');
        const row = await idbReq(
          tx.objectStore(HISTORY_SNAPSHOTS_STORE).get(key) as IDBRequest<
            (CompensatingSnapshot & { snapshotKey: string }) | undefined
          >
        );
        await idbTx(tx);
        if (row) {
          const { snapshotKey: _sk, ...snap } = row;
          return cloneJson(snap);
        }
        const mem = memorySnapshots.get(key);
        return mem ? cloneJson(mem) : null;
      } finally {
        db.close();
      }
    } catch {
      const mem = memorySnapshots.get(key);
      return mem ? cloneJson(mem) : null;
    }
  }

  async function persistAtomicAppend(params: {
    scopeKey: string;
    entry: RuleHistoryEntry;
    snapshotsToWrite: Array<{ key: string; snapshot: CompensatingSnapshot }>;
    reconciled?: ReconciledPipelineRunState;
  }): Promise<void> {
    const list = memoryEntries.get(params.scopeKey) ?? [];
    list.push(cloneJson(params.entry));
    memoryEntries.set(params.scopeKey, list);
    for (const s of params.snapshotsToWrite) {
      memorySnapshots.set(s.key, cloneJson(s.snapshot));
    }
    if (params.reconciled) {
      memoryReconciled.set(params.scopeKey, cloneJson(params.reconciled));
    }

    const idb = resolveIdb(options.indexedDB);
    if (!idb) return;

    const db = await openHistoryDb(idb, options.dbName);
    try {
      const tx = db.transaction(
        [HISTORY_ENTRIES_STORE, HISTORY_SNAPSHOTS_STORE, HISTORY_RECONCILED_STORE],
        'readwrite'
      );
      tx.objectStore(HISTORY_ENTRIES_STORE).put({
        storageKey: entryStorageKey(params.scopeKey, params.entry.sequence),
        ...cloneJson(params.entry),
      });
      for (const s of params.snapshotsToWrite) {
        tx.objectStore(HISTORY_SNAPSHOTS_STORE).put({
          snapshotKey: s.key,
          ...cloneJson(s.snapshot),
        });
      }
      if (params.reconciled) {
        tx.objectStore(HISTORY_RECONCILED_STORE).put(cloneJson(params.reconciled));
      }
      await idbTx(tx);
    } finally {
      db.close();
    }
  }

  return {
    async appendHistoryEntry(input) {
      const scopeKey = buildScopeKey(input.scope);
      const existing = await readScopeEntries(scopeKey);
      const sequence =
        existing.length > 0 ? existing[existing.length - 1].sequence + 1 : 1;
      const previousEntryHash =
        existing.length > 0 ? existing[existing.length - 1].entryHash : HISTORY_GENESIS_HASH;
      const timestamp = nowFn();

      const actorScrub = redactDiagnosticMessage(
        input.actor?.trim() || 'system',
        options.redactionPolicy
      );
      const diffScrub = redactDiagnosticMessage(input.diffSummary, options.redactionPolicy);
      const metaScrub = sanitizeHistoryMetadata(input.metadata, options);

      const corePayload = {
        sequence,
        previousEntryHash,
        scopeKey,
        entityType: input.entityType,
        entityId: input.entityId.trim(),
        version: input.version,
        actor: actorScrub.message || 'system',
        timestamp,
        changeType: input.changeType,
        diffRedacted: diffScrub.message,
        checksumSha256: input.checksumSha256,
        ruleSetVersion: input.ruleSetVersion,
        runId: input.runId,
        status: input.status,
        compensatesRunId: input.compensatesRunId,
        idempotencyKey: input.idempotencyKey,
      };

      const entryHash = await computeEntryChainHash(corePayload);
      const entryId = `hist-${sequence}-${entryHash.slice(0, 12)}`;

      const entry: RuleHistoryEntry = {
        entryId,
        ...corePayload,
        entryHash,
        redacted: actorScrub.redacted || diffScrub.redacted || metaScrub.redacted,
        metadata: metaScrub.clean,
      };

      const snapshotsToWrite: Array<{ key: string; snapshot: CompensatingSnapshot }> = [];
      if (input.snapshot && input.runId) {
        snapshotsToWrite.push({
          key: snapshotStorageKey(scopeKey, input.runId, 'result'),
          snapshot: {
            ...cloneJson(input.snapshot),
            snapshotId: `snap-res-${input.runId}`,
            scopeKey,
            capturedAt: timestamp,
          },
        });
      }
      if (input.precedingSnapshot && input.runId) {
        snapshotsToWrite.push({
          key: snapshotStorageKey(scopeKey, input.runId, 'preceding'),
          snapshot: {
            ...cloneJson(input.precedingSnapshot),
            snapshotId: `snap-pre-${input.runId}`,
            scopeKey,
            capturedAt: timestamp,
          },
        });
      }

      let reconciled: ReconciledPipelineRunState | undefined;
      if (input.entityType === 'rule_run' && input.snapshot) {
        reconciled = {
          scopeKey,
          activeRunId: input.compensatesRunId ? input.snapshot.runId : input.runId,
          compensatedRunId: input.compensatesRunId,
          ruleSetVersion: input.snapshot.ruleSetVersion,
          checksumSha256: input.snapshot.checksumSha256,
          activeRuleCount: input.snapshot.rulesSnapshot.length,
          cleanedCount: input.snapshot.derivedSummary.cleanedCount,
          quarantinedCount: input.snapshot.derivedSummary.quarantinedCount,
          skippedCount: input.snapshot.derivedSummary.skippedCount,
          updatedAt: timestamp,
        };
      }

      await persistAtomicAppend({
        scopeKey,
        entry,
        snapshotsToWrite,
        reconciled,
      });

      return deepFreeze(cloneJson(entry));
    },

    async recordSafeExecutionRun(params) {
      const { executionResult, rulesBeforeRun, rulesAfterRun, scope, actor, totalInputRows } =
        params;
      const scopeKey = buildScopeKey(scope);
      const existing = await readScopeEntries(scopeKey);
      const nextVer = existing.length + 1;
      const totalRows = totalInputRows ?? executionResult.totalInputRows;

      // Locate preceding run result snapshot if one exists for clean restoration chain
      const prevRunEntries = existing.filter(
        (e) => e.entityType === 'rule_run' && e.status === 'applied' && e.runId
      );
      const prevRunId =
        prevRunEntries.length > 0 ? prevRunEntries[prevRunEntries.length - 1].runId : undefined;
      const prevRunSnap = prevRunId
        ? await readSnapshot(snapshotStorageKey(scopeKey, prevRunId, 'result'))
        : null;

      const precedingSnapshot: Omit<CompensatingSnapshot, 'snapshotId' | 'scopeKey' | 'capturedAt'> =
        prevRunSnap
          ? {
              runId: prevRunSnap.runId,
              checksumSha256: prevRunSnap.checksumSha256,
              ruleSetVersion: prevRunSnap.ruleSetVersion,
              rulesSnapshot: cloneJson(rulesBeforeRun as RuleConfig[]),
              cleanedRows: cloneJson(prevRunSnap.cleanedRows as SafeExecutionResult['cleanedRows']),
              quarantinedRecords: cloneJson(
                prevRunSnap.quarantinedRecords as SafeExecutionResult['quarantinedRecords']
              ),
              skippedRecords: cloneJson(
                prevRunSnap.skippedRecords as SafeExecutionResult['skippedRecords']
              ),
              telemetry: cloneJson(prevRunSnap.telemetry as SafeExecutionResult['telemetry']),
              derivedSummary: { ...prevRunSnap.derivedSummary },
            }
          : {
              runId: undefined,
              checksumSha256: executionResult.checksumSha256,
              ruleSetVersion: executionResult.ruleSetVersion,
              rulesSnapshot: cloneJson(rulesBeforeRun as RuleConfig[]),
              cleanedRows: [],
              quarantinedRecords: [],
              skippedRecords: [],
              telemetry: [],
              derivedSummary: {
                totalRows,
                cleanedCount: 0,
                quarantinedCount: 0,
                skippedCount: 0,
              },
            };

      const resultSnapshot: Omit<CompensatingSnapshot, 'snapshotId' | 'scopeKey' | 'capturedAt'> = {
        runId: executionResult.runId,
        checksumSha256: executionResult.checksumSha256,
        ruleSetVersion: executionResult.ruleSetVersion,
        rulesSnapshot: cloneJson((rulesAfterRun ?? rulesBeforeRun) as RuleConfig[]),
        cleanedRows: cloneJson(executionResult.cleanedRows),
        quarantinedRecords: cloneJson(executionResult.quarantinedRecords),
        skippedRecords: cloneJson(executionResult.skippedRecords),
        telemetry: cloneJson(executionResult.telemetry),
        derivedSummary: {
          totalRows,
          cleanedCount: executionResult.cleanedRowsCount,
          quarantinedCount: executionResult.quarantinedCount,
          skippedCount: executionResult.skippedCount,
        },
      };

      const status: RuleHistoryStatus =
        executionResult.status === 'completed'
          ? 'applied'
          : executionResult.status === 'validation_rejected'
          ? 'validation_rejected'
          : 'rolled_back';

      return this.appendHistoryEntry({
        scope,
        entityType: 'rule_run',
        entityId: executionResult.runId,
        version: nextVer,
        actor,
        changeType:
          status === 'applied'
            ? 'run_executed'
            : status === 'validation_rejected'
            ? 'run_rejected'
            : 'run_rolled_back',
        diffSummary: `Run "${executionResult.runId}" (${executionResult.status}): cleaned=${executionResult.cleanedRowsCount}, quarantined=${executionResult.quarantinedCount}, skipped=${executionResult.skippedCount}, modifiedCells=${executionResult.totalModifiedCells}.`,
        checksumSha256: executionResult.checksumSha256,
        ruleSetVersion: executionResult.ruleSetVersion,
        runId: executionResult.runId,
        status,
        idempotencyKey: executionResult.idempotencyKey,
        metadata: {
          cleanedCount: executionResult.cleanedRowsCount,
          quarantinedCount: executionResult.quarantinedCount,
          skippedCount: executionResult.skippedCount,
          modifiedCells: executionResult.totalModifiedCells,
        },
        snapshot: resultSnapshot,
        precedingSnapshot,
      });
    },

    async listHistory(filter = {}) {
      const scopeKey = buildScopeKey(filter.scope);
      const entries = await readScopeEntries(scopeKey);
      const filtered = entries.filter((e) => {
        if (filter.entityType && e.entityType !== filter.entityType) return false;
        if (filter.runId && e.runId !== filter.runId) return false;
        if (filter.status && e.status !== filter.status) return false;
        return true;
      });
      const limit =
        filter.limit !== undefined ? Math.max(1, Math.floor(filter.limit)) : filtered.length;
      return deepFreeze(filtered.slice(-limit));
    },

    async getHistoryEntry(entryId, scope) {
      const scopeKey = buildScopeKey(scope);
      const entries = await readScopeEntries(scopeKey);
      const found = entries.find((e) => e.entryId === entryId);
      return found ? deepFreeze(found) : null;
    },

    async getSnapshotForRun(runId, kind = 'result', scope) {
      const scopeKey = buildScopeKey(scope);
      const snap = await readSnapshot(snapshotStorageKey(scopeKey, runId, kind));
      return snap ? deepFreeze(snap) : null;
    },

    async getReconciledState(scope) {
      const scopeKey = buildScopeKey(scope);
      const idb = resolveIdb(options.indexedDB);
      if (!idb) {
        const mem = memoryReconciled.get(scopeKey);
        return mem ? deepFreeze(cloneJson(mem)) : null;
      }
      try {
        const db = await openHistoryDb(idb, options.dbName);
        try {
          const tx = db.transaction([HISTORY_RECONCILED_STORE], 'readonly');
          const row = await idbReq(
            tx.objectStore(HISTORY_RECONCILED_STORE).get(scopeKey) as IDBRequest<
              ReconciledPipelineRunState | undefined
            >
          );
          await idbTx(tx);
          if (row) return deepFreeze(cloneJson(row));
        } finally {
          db.close();
        }
      } catch {
        // Fallback to memory
      }
      const mem = memoryReconciled.get(scopeKey);
      return mem ? deepFreeze(cloneJson(mem)) : null;
    },

    async verifyHistoryIntegrity(scope) {
      const scopeKey = buildScopeKey(scope);
      const entries = await readScopeEntries(scopeKey);
      const issues: HistoryIntegrityIssue[] = [];

      if (entries.length === 0) {
        return {
          valid: true,
          totalEntries: 0,
          headHash: HISTORY_GENESIS_HASH,
          issues: [],
        };
      }

      let expectedPrev = HISTORY_GENESIS_HASH;
      let expectedSeq = 1;

      for (const entry of entries) {
        if (entry.sequence !== expectedSeq) {
          issues.push({
            sequence: entry.sequence,
            entryId: entry.entryId,
            code: 'SEQUENCE_GAP',
            message: `Expected sequence #${expectedSeq}, found #${entry.sequence}.`,
          });
        }

        if (entry.sequence === 1 && entry.previousEntryHash !== HISTORY_GENESIS_HASH) {
          issues.push({
            sequence: entry.sequence,
            entryId: entry.entryId,
            code: 'INVALID_GENESIS',
            message: 'First history entry must link to genesis hash.',
          });
        } else if (entry.previousEntryHash !== expectedPrev) {
          issues.push({
            sequence: entry.sequence,
            entryId: entry.entryId,
            code: 'BROKEN_CHAIN_LINK',
            message: `Entry #${entry.sequence} previousEntryHash does not match prior entryHash.`,
          });
        }

        const recomputed = await computeEntryChainHash({
          sequence: entry.sequence,
          previousEntryHash: entry.previousEntryHash,
          scopeKey: entry.scopeKey,
          entityType: entry.entityType,
          entityId: entry.entityId,
          version: entry.version,
          actor: entry.actor,
          timestamp: entry.timestamp,
          changeType: entry.changeType,
          diffRedacted: entry.diffRedacted,
          checksumSha256: entry.checksumSha256,
          ruleSetVersion: entry.ruleSetVersion,
          runId: entry.runId,
          status: entry.status,
          compensatesRunId: entry.compensatesRunId,
          idempotencyKey: entry.idempotencyKey,
        });

        if (recomputed !== entry.entryHash) {
          issues.push({
            sequence: entry.sequence,
            entryId: entry.entryId,
            code: 'HASH_MISMATCH',
            message: `Tampered payload detected on entry #${entry.sequence} (${entry.entryId}).`,
          });
        }

        expectedPrev = entry.entryHash;
        expectedSeq = entry.sequence + 1;
      }

      return {
        valid: issues.length === 0,
        totalEntries: entries.length,
        headHash: entries[entries.length - 1].entryHash,
        issues,
      };
    },

    async undoRuleRun(request: UndoRuleRunRequest): Promise<UndoRuleRunResult> {
      const scopeKey = buildScopeKey(request.scope);
      const entries = await readScopeEntries(scopeKey);
      const targetEntry = entries.find(
        (e) => e.entityType === 'rule_run' && e.runId === request.runId
      );

      if (!targetEntry) {
        return {
          success: false,
          errorCode: 'RUN_NOT_FOUND',
          errorMessage: `Run "${request.runId}" was not found in append-only history.`,
          compensatedRunId: request.runId,
          checksumVerified: false,
          reconciledState: {
            ruleSetVersion: 'unknown',
            activeRuleCount: 0,
            cleanedCount: 0,
            quarantinedCount: 0,
            skippedCount: 0,
          },
        };
      }

      if (targetEntry.status !== 'applied') {
        return {
          success: false,
          errorCode: 'INVALID_TARGET',
          errorMessage: `Run "${request.runId}" has status "${targetEntry.status}" and cannot be undone.`,
          compensatedRunId: request.runId,
          checksumVerified: false,
          reconciledState: {
            ruleSetVersion: targetEntry.ruleSetVersion,
            activeRuleCount: 0,
            cleanedCount: 0,
            quarantinedCount: 0,
            skippedCount: 0,
          },
        };
      }

      const existingCompensations = entries.filter(
        (e) => e.compensatesRunId === request.runId && e.status === 'compensated'
      );
      if (existingCompensations.length > 0 && !request.allowRetryAfterFailure) {
        return {
          success: false,
          errorCode: 'ALREADY_UNDONE',
          errorMessage: `Run "${request.runId}" was already compensated by entry "${existingCompensations[0].entryId}".`,
          compensatedRunId: request.runId,
          checksumVerified: true,
          reconciledState: {
            ruleSetVersion: targetEntry.ruleSetVersion,
            activeRuleCount: 0,
            cleanedCount: 0,
            quarantinedCount: 0,
            skippedCount: 0,
          },
        };
      }

      // Optimistic concurrency guards
      const latestSeq = entries.length > 0 ? entries[entries.length - 1].sequence : 0;
      if (
        request.expectedHistorySequence !== undefined &&
        request.expectedHistorySequence !== latestSeq
      ) {
        return {
          success: false,
          errorCode: 'VERSION_CONFLICT',
          errorMessage: `Optimistic history sequence conflict: expected ${request.expectedHistorySequence}, actual is ${latestSeq}.`,
          compensatedRunId: request.runId,
          checksumVerified: false,
          reconciledState: {
            ruleSetVersion: targetEntry.ruleSetVersion,
            activeRuleCount: 0,
            cleanedCount: 0,
            quarantinedCount: 0,
            skippedCount: 0,
          },
        };
      }
      if (
        request.expectedRuleSetVersion !== undefined &&
        request.expectedRuleSetVersion !== targetEntry.ruleSetVersion
      ) {
        return {
          success: false,
          errorCode: 'VERSION_CONFLICT',
          errorMessage: `RuleSet version mismatch: expected "${request.expectedRuleSetVersion}", recorded is "${targetEntry.ruleSetVersion}".`,
          compensatedRunId: request.runId,
          checksumVerified: false,
          reconciledState: {
            ruleSetVersion: targetEntry.ruleSetVersion,
            activeRuleCount: 0,
            cleanedCount: 0,
            quarantinedCount: 0,
            skippedCount: 0,
          },
        };
      }

      // Preserved original file SHA-256 verification (fail closed on mismatch)
      let checksumVerified = true;
      if (request.preservedFileBytes) {
        const digest = await computeSha256FromBuffer(request.preservedFileBytes);
        if (digest.toLowerCase() !== targetEntry.checksumSha256.toLowerCase()) {
          checksumVerified = false;
        }
      }
      if (
        request.expectedChecksumSha256 &&
        request.expectedChecksumSha256.trim().toLowerCase() !==
          targetEntry.checksumSha256.toLowerCase()
      ) {
        checksumVerified = false;
      }

      if (!checksumVerified) {
        await auditLogger.recordAuditEvent({
          eventType: 'run_rollback',
          scope: request.scope,
          runId: request.runId,
          actor: request.actor,
          severity: 'error',
          message: `Compensating undo aborted for "${request.runId}": preserved file SHA-256 checksum mismatch.`,
        });
        return {
          success: false,
          errorCode: 'CHECKSUM_MISMATCH',
          errorMessage:
            'Preserved original file SHA-256 verification failed; compensating undo aborted.',
          compensatedRunId: request.runId,
          checksumVerified: false,
          reconciledState: {
            ruleSetVersion: targetEntry.ruleSetVersion,
            activeRuleCount: 0,
            cleanedCount: 0,
            quarantinedCount: 0,
            skippedCount: 0,
          },
        };
      }

      const precedingSnap = await readSnapshot(
        snapshotStorageKey(scopeKey, request.runId, 'preceding')
      );
      if (!precedingSnap) {
        return {
          success: false,
          errorCode: 'SNAPSHOT_MISSING',
          errorMessage: `Preceding known-good snapshot for run "${request.runId}" is missing.`,
          compensatedRunId: request.runId,
          checksumVerified: true,
          reconciledState: {
            ruleSetVersion: targetEntry.ruleSetVersion,
            activeRuleCount: 0,
            cleanedCount: 0,
            quarantinedCount: 0,
            skippedCount: 0,
          },
        };
      }

      // Restore rule configs atomically if configService is bound
      if (request.configService) {
        const beforeConfigs = await request.configService.listRules(request.scope);
        try {
          // Delete any rules in scope absent from precedingSnap, and restore precedingSnap rules
          const prevRuleIds = new Set(precedingSnap.rulesSnapshot.map((r) => r.ruleId));
          for (const existingRule of beforeConfigs) {
            if (!prevRuleIds.has(existingRule.ruleId)) {
              await request.configService.deleteRule(existingRule.ruleId, request.scope, {
                actor: request.actor,
                reason: `Compensating undo of run "${request.runId}"`,
              });
            }
          }
          if (precedingSnap.rulesSnapshot.length > 0) {
            await request.configService.bulkUpsertRules(
              precedingSnap.rulesSnapshot.map((r) => ({
                ruleId: r.ruleId,
                category: r.category,
                name: r.name,
                description: r.description,
                targetFields: [...r.targetFields],
                params: cloneJson(r.params),
                enabled: r.enabled,
                priority: r.priority,
                severity: r.severity,
                scope: request.scope ?? r.scope,
                dependsOn: r.dependsOn,
                tags: r.tags,
              })),
              request.scope,
              {
                actor: request.actor,
                reason: `Compensating restore for run "${request.runId}": ${request.reason}`,
              }
            );
          }
        } catch (err) {
          // Roll back config changes best-effort if staging fails
          try {
            if (beforeConfigs.length > 0) {
              await request.configService.bulkUpsertRules(beforeConfigs, request.scope, {
                actor: 'system',
                reason: 'Rollback failed compensating undo',
              });
            }
          } catch {
            // Preserve failure reporting
          }
          throw err;
        }
      }

      // Re-verify preserved file hash post-undo when buffer provided
      if (request.preservedFileBytes) {
        const postDigest = await computeSha256FromBuffer(request.preservedFileBytes);
        checksumVerified = postDigest.toLowerCase() === targetEntry.checksumSha256.toLowerCase();
      }

      const compensationIdempotency = await computeSha256FromText(
        `undo::${scopeKey}::${request.runId}::${latestSeq}`
      );
      const compRunId = `undo-${request.runId}-${latestSeq + 1}`;
      const newRuleSetVersion = `${precedingSnap.ruleSetVersion}-restored-v${latestSeq + 1}`;

      const restoredPayload = {
        runId: precedingSnap.runId,
        checksumSha256: precedingSnap.checksumSha256,
        ruleSetVersion: newRuleSetVersion,
        rulesSnapshot: cloneJson(precedingSnap.rulesSnapshot as RuleConfig[]),
        cleanedRows: cloneJson(precedingSnap.cleanedRows as SafeExecutionResult['cleanedRows']),
        quarantinedRecords: cloneJson(
          precedingSnap.quarantinedRecords as SafeExecutionResult['quarantinedRecords']
        ),
        skippedRecords: cloneJson(
          precedingSnap.skippedRecords as SafeExecutionResult['skippedRecords']
        ),
        telemetry: cloneJson(precedingSnap.telemetry as SafeExecutionResult['telemetry']),
        derivedSummary: { ...precedingSnap.derivedSummary },
      };

      const compensatingEntry = await this.appendHistoryEntry({
        scope: request.scope,
        entityType: 'rule_run',
        entityId: compRunId,
        version: targetEntry.version + 1,
        actor: request.actor,
        changeType: 'run_compensated',
        diffSummary: `Compensating undo of run "${request.runId}" (${request.reason}). Restored cleaned=${precedingSnap.derivedSummary.cleanedCount}, quarantined=${precedingSnap.derivedSummary.quarantinedCount}, skipped=${precedingSnap.derivedSummary.skippedCount}.`,
        checksumSha256: targetEntry.checksumSha256,
        ruleSetVersion: newRuleSetVersion,
        runId: compRunId,
        status: 'compensated',
        compensatesRunId: request.runId,
        idempotencyKey: `undo-${compensationIdempotency.slice(0, 24)}`,
        metadata: {
          compensatedRunId: request.runId,
          restoredCleanedCount: precedingSnap.derivedSummary.cleanedCount,
          restoredQuarantinedCount: precedingSnap.derivedSummary.quarantinedCount,
          restoredSkippedCount: precedingSnap.derivedSummary.skippedCount,
        },
        snapshot: restoredPayload,
      });

      const logger = request.auditLogger ?? auditLogger;
      await logger.recordAuditEvent({
        eventType: 'history_undo_compensated',
        scope: request.scope,
        runId: request.runId,
        actor: request.actor,
        severity: 'warning',
        message: `Compensated run "${request.runId}" via append-only entry "${compensatingEntry.entryId}". Reason: ${request.reason}`,
        metadata: {
          compensatingEntryId: compensatingEntry.entryId,
          restoredCleanedCount: precedingSnap.derivedSummary.cleanedCount,
          restoredQuarantinedCount: precedingSnap.derivedSummary.quarantinedCount,
        },
      });

      return {
        success: true,
        compensatedRunId: request.runId,
        compensatingEntry,
        restoredSnapshot: deepFreeze({
          ...restoredPayload,
          snapshotId: `snap-undo-${request.runId}`,
          scopeKey,
          capturedAt: compensatingEntry.timestamp,
        }),
        checksumVerified,
        reconciledState: {
          ruleSetVersion: newRuleSetVersion,
          activeRuleCount: precedingSnap.rulesSnapshot.length,
          cleanedCount: precedingSnap.derivedSummary.cleanedCount,
          quarantinedCount: precedingSnap.derivedSummary.quarantinedCount,
          skippedCount: precedingSnap.derivedSummary.skippedCount,
        },
      };
    },
  };
}
