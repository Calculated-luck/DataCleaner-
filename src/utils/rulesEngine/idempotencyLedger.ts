import { computeSha256FromText } from '../hash';
import type {
  ExecutionErrorPolicy,
  IdempotencyKeyInput,
  IdempotencyLedgerEntry,
  IdempotencyLedgerService,
  SafeExecutionResult,
  StagedRunBundle,
} from './phase2Types';
import { buildScopeKey } from './ruleConfigService';
import type { RuleConfig, RulesEnginePersistenceOptions } from './types';

export const LEDGER_DB_NAME = 'cleandata-rules-ledger-db';
export const LEDGER_DB_VERSION = 1;
export const LEDGER_STORE = 'idempotency_ledger';
export const STAGED_RUNS_STORE = 'staged_runs';
export const COMMITTED_RUNS_STORE = 'committed_runs';
export const DEFAULT_LOCK_TTL_MS = 60_000;

function resolveIdb(override?: IDBFactory | null): IDBFactory | null {
  if (override === null) return null;
  return override ?? (typeof globalThis !== 'undefined' ? globalThis.indexedDB ?? null : null);
}

function openLedgerDb(idb: IDBFactory, dbName = LEDGER_DB_NAME): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let req: IDBOpenDBRequest;
    try {
      req = idb.open(dbName, LEDGER_DB_VERSION);
    } catch (err) {
      reject(err instanceof Error ? err : new Error('Failed to open idempotency ledger DB.'));
      return;
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(LEDGER_STORE)) {
        db.createObjectStore(LEDGER_STORE, { keyPath: 'idempotencyKey' });
      }
      if (!db.objectStoreNames.contains(STAGED_RUNS_STORE)) {
        db.createObjectStore(STAGED_RUNS_STORE, { keyPath: 'idempotencyKey' });
      }
      if (!db.objectStoreNames.contains(COMMITTED_RUNS_STORE)) {
        db.createObjectStore(COMMITTED_RUNS_STORE, { keyPath: 'idempotencyKey' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open idempotency ledger DB.'));
    req.onblocked = () => reject(new Error('Idempotency ledger DB is blocked.'));
  });
}

function idbReq<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Ledger IDB request failed.'));
  });
}

function idbTx(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Ledger IDB transaction failed.'));
    tx.onabort = () => reject(tx.error ?? new Error('Ledger IDB transaction aborted.'));
  });
}

function cloneJson<T>(val: T): T {
  return JSON.parse(JSON.stringify(val)) as T;
}

function canonicalRuleSignature(rules: readonly RuleConfig[]): string {
  return rules
    .slice()
    .sort((a, b) => a.ruleId.localeCompare(b.ruleId))
    .map((r) =>
      JSON.stringify({
        ruleId: r.ruleId,
        category: r.category,
        enabled: r.enabled,
        priority: r.priority,
        severity: r.severity,
        targetFields: r.targetFields,
        params: r.params,
        dependsOn: r.dependsOn ?? [],
      })
    )
    .join('|');
}

/**
 * Derives a deterministic SHA-256 idempotency key from dataset checksum,
 * canonical ruleset digest, ruleSetVersion, scope, and execution errorPolicy.
 */
export async function deriveRulesExecutionIdempotencyKey(
  input: IdempotencyKeyInput
): Promise<string> {
  const checksum = String(input.checksumSha256 ?? '').trim().toLowerCase();
  const scopeKey = buildScopeKey(input.scope);
  const rulesDigest = await computeSha256FromText(canonicalRuleSignature(input.ruleConfigs));
  const composite = [
    checksum,
    scopeKey,
    String(input.ruleSetVersion ?? 'v1').trim(),
    rulesDigest,
    input.errorPolicy,
    input.skipScope ?? 'row',
  ].join('::');
  const finalHash = await computeSha256FromText(composite);
  return `idem-${finalHash}`;
}

/**
 * Manages run idempotency slots (`in_progress`, `completed`, `failed`, `rolled_back`),
 * stale-lock TTL recovery, and atomic stage -> commit -> rollback semantics backed
 * by IndexedDB with automatic in-memory fallback.
 */
export function createIdempotencyLedger(
  options: RulesEnginePersistenceOptions = {}
): IdempotencyLedgerService {
  const nowFn = options.nowIso ?? (() => new Date().toISOString());
  const memoryLedger = new Map<string, IdempotencyLedgerEntry>();
  const memoryStaged = new Map<string, StagedRunBundle>();
  const memoryCommitted = new Map<string, StagedRunBundle>();

  async function readEntry(idempotencyKey: string): Promise<IdempotencyLedgerEntry | null> {
    const idb = resolveIdb(options.indexedDB);
    if (!idb) {
      const mem = memoryLedger.get(idempotencyKey);
      return mem ? cloneJson(mem) : null;
    }
    try {
      const db = await openLedgerDb(idb, options.dbName);
      try {
        const tx = db.transaction([LEDGER_STORE], 'readonly');
        const row = await idbReq(
          tx.objectStore(LEDGER_STORE).get(idempotencyKey) as IDBRequest<
            IdempotencyLedgerEntry | undefined
          >
        );
        await idbTx(tx);
        if (row) {
          memoryLedger.set(idempotencyKey, cloneJson(row));
          return cloneJson(row);
        }
        return memoryLedger.has(idempotencyKey) ? cloneJson(memoryLedger.get(idempotencyKey)!) : null;
      } finally {
        db.close();
      }
    } catch {
      const mem = memoryLedger.get(idempotencyKey);
      return mem ? cloneJson(mem) : null;
    }
  }

  async function writeEntry(entry: IdempotencyLedgerEntry): Promise<void> {
    memoryLedger.set(entry.idempotencyKey, cloneJson(entry));
    const idb = resolveIdb(options.indexedDB);
    if (!idb) return;
    try {
      const db = await openLedgerDb(idb, options.dbName);
      try {
        const tx = db.transaction([LEDGER_STORE], 'readwrite');
        tx.objectStore(LEDGER_STORE).put(cloneJson(entry));
        await idbTx(tx);
      } finally {
        db.close();
      }
    } catch {
      // Safe memory fallback preserved
    }
  }

  return {
    deriveIdempotencyKey: deriveRulesExecutionIdempotencyKey,

    getEntry: readEntry,

    async acquireRunSlot(params) {
      const nowIso = nowFn();
      const nowMs = Date.parse(nowIso) || Date.now();
      const ttl = Math.max(100, params.lockTtlMs ?? DEFAULT_LOCK_TTL_MS);
      const existing = await readEntry(params.idempotencyKey);

      if (existing) {
        if (existing.status === 'completed') {
          return { action: 'replay', entry: existing };
        }
        if (existing.status === 'in_progress') {
          const updatedMs = Date.parse(existing.updatedAt) || 0;
          if (nowMs - updatedMs < ttl) {
            return { action: 'conflict_in_progress', entry: existing };
          }
          // Recover expired stale lock cleanly
        }
        const retried: IdempotencyLedgerEntry = {
          ...existing,
          runId: params.runId,
          status: 'in_progress',
          attemptCount: existing.attemptCount + 1,
          updatedAt: nowIso,
          errorRedacted: undefined,
        };
        await writeEntry(retried);
        return { action: 'execute', entry: cloneJson(retried) };
      }

      const fresh: IdempotencyLedgerEntry = {
        idempotencyKey: params.idempotencyKey,
        runId: params.runId,
        checksumSha256: params.checksumSha256,
        ruleSetVersion: params.ruleSetVersion,
        scopeKey: params.scopeKey,
        errorPolicy: params.errorPolicy,
        status: 'in_progress',
        attemptCount: 1,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      await writeEntry(fresh);
      return { action: 'execute', entry: cloneJson(fresh) };
    },

    async stageRunOutputs(bundle: StagedRunBundle) {
      const copy = cloneJson(bundle);
      memoryStaged.set(copy.idempotencyKey, copy);
      const idb = resolveIdb(options.indexedDB);
      if (!idb) return;
      const db = await openLedgerDb(idb, options.dbName);
      try {
        const tx = db.transaction([STAGED_RUNS_STORE], 'readwrite');
        tx.objectStore(STAGED_RUNS_STORE).put(copy);
        await idbTx(tx);
      } finally {
        db.close();
      }
    },

    async commitStagedRun(params: {
      idempotencyKey: string;
      summary: SafeExecutionResult;
      injectFailure?: () => Promise<void> | void;
    }) {
      const ledger = await readEntry(params.idempotencyKey);
      if (!ledger) {
        throw new Error(`Cannot commit unknown idempotencyKey "${params.idempotencyKey}".`);
      }

      const staged = memoryStaged.get(params.idempotencyKey) ?? null;
      const nowIso = nowFn();
      const completedEntry: IdempotencyLedgerEntry = {
        ...ledger,
        status: 'completed',
        updatedAt: nowIso,
        completedAt: nowIso,
        errorRedacted: undefined,
        summary: cloneJson(params.summary),
      };

      if (params.injectFailure) {
        await params.injectFailure();
      }

      const idb = resolveIdb(options.indexedDB);
      if (idb) {
        const db = await openLedgerDb(idb, options.dbName);
        try {
          const tx = db.transaction(
            [LEDGER_STORE, STAGED_RUNS_STORE, COMMITTED_RUNS_STORE],
            'readwrite'
          );
          const stagedFromDb =
            staged ??
            (await idbReq(
              tx.objectStore(STAGED_RUNS_STORE).get(params.idempotencyKey) as IDBRequest<
                StagedRunBundle | undefined
              >
            )) ??
            null;
          if (stagedFromDb) {
            tx.objectStore(COMMITTED_RUNS_STORE).put(cloneJson(stagedFromDb));
          }
          tx.objectStore(STAGED_RUNS_STORE).delete(params.idempotencyKey);
          tx.objectStore(LEDGER_STORE).put(completedEntry);
          await idbTx(tx);
        } finally {
          db.close();
        }
      }

      if (staged) {
        memoryCommitted.set(params.idempotencyKey, cloneJson(staged));
      }
      memoryStaged.delete(params.idempotencyKey);
      memoryLedger.set(params.idempotencyKey, cloneJson(completedEntry));
      return cloneJson(completedEntry);
    },

    async rollbackStagedRun(params) {
      memoryStaged.delete(params.idempotencyKey);
      const existing = await readEntry(params.idempotencyKey);
      const nowIso = nowFn();
      const updated: IdempotencyLedgerEntry | null = existing
        ? {
            ...existing,
            status: params.terminalStatus ?? 'rolled_back',
            updatedAt: nowIso,
            errorRedacted: params.reasonRedacted,
          }
        : null;

      if (updated) {
        memoryLedger.set(params.idempotencyKey, cloneJson(updated));
      }

      const idb = resolveIdb(options.indexedDB);
      if (idb) {
        try {
          const db = await openLedgerDb(idb, options.dbName);
          try {
            const tx = db.transaction([LEDGER_STORE, STAGED_RUNS_STORE], 'readwrite');
            tx.objectStore(STAGED_RUNS_STORE).delete(params.idempotencyKey);
            if (updated) {
              tx.objectStore(LEDGER_STORE).put(cloneJson(updated));
            }
            await idbTx(tx);
          } finally {
            db.close();
          }
        } catch {
          // Safe memory state already rolled back
        }
      }

      return updated ? cloneJson(updated) : null;
    },

    async getCommittedRun(idempotencyKey: string) {
      const idb = resolveIdb(options.indexedDB);
      if (!idb) {
        const mem = memoryCommitted.get(idempotencyKey);
        return mem ? cloneJson(mem) : null;
      }
      try {
        const db = await openLedgerDb(idb, options.dbName);
        try {
          const tx = db.transaction([COMMITTED_RUNS_STORE], 'readonly');
          const row = await idbReq(
            tx.objectStore(COMMITTED_RUNS_STORE).get(idempotencyKey) as IDBRequest<
              StagedRunBundle | undefined
            >
          );
          await idbTx(tx);
          if (row) return cloneJson(row);
          const mem = memoryCommitted.get(idempotencyKey);
          return mem ? cloneJson(mem) : null;
        } finally {
          db.close();
        }
      } catch {
        const mem = memoryCommitted.get(idempotencyKey);
        return mem ? cloneJson(mem) : null;
      }
    },

    async listStagedRunKeys() {
      const idb = resolveIdb(options.indexedDB);
      if (!idb) {
        return Array.from(memoryStaged.keys());
      }
      try {
        const db = await openLedgerDb(idb, options.dbName);
        try {
          const tx = db.transaction([STAGED_RUNS_STORE], 'readonly');
          const keys = (await idbReq(
            tx.objectStore(STAGED_RUNS_STORE).getAllKeys() as IDBRequest<string[]>
          )) ?? [];
          await idbTx(tx);
          return keys.map(String);
        } finally {
          db.close();
        }
      } catch {
        return Array.from(memoryStaged.keys());
      }
    },

    async cleanupOrphanedStages(maxAgeMs = 300_000) {
      const nowMs = Date.parse(nowFn()) || Date.now();
      let removed = 0;

      for (const [key, staged] of memoryStaged.entries()) {
        const age = nowMs - (Date.parse(staged.stagedAt) || 0);
        const ledger = memoryLedger.get(key);
        if (age >= maxAgeMs && ledger?.status !== 'in_progress') {
          memoryStaged.delete(key);
          removed += 1;
        }
      }

      const idb = resolveIdb(options.indexedDB);
      if (!idb) return removed;

      try {
        const db = await openLedgerDb(idb, options.dbName);
        try {
          const tx = db.transaction([STAGED_RUNS_STORE, LEDGER_STORE], 'readwrite');
          const stagedStore = tx.objectStore(STAGED_RUNS_STORE);
          const ledgerStore = tx.objectStore(LEDGER_STORE);
          const allStaged = (await idbReq(
            stagedStore.getAll() as IDBRequest<StagedRunBundle[]>
          )) ?? [];
          for (const bundle of allStaged) {
            const age = nowMs - (Date.parse(bundle.stagedAt) || 0);
            const ledger = await idbReq(
              ledgerStore.get(bundle.idempotencyKey) as IDBRequest<
                IdempotencyLedgerEntry | undefined
              >
            );
            if (age >= maxAgeMs && ledger?.status !== 'in_progress') {
              stagedStore.delete(bundle.idempotencyKey);
              removed += 1;
            }
          }
          await idbTx(tx);
        } finally {
          db.close();
        }
      } catch {
        // Ignore cleanup failures
      }
      return removed;
    },
  };
}
