import { eventLog as defaultEventLog } from '../eventLog';
import type {
  RuleAuditLogger,
  RuleAuditLoggerOptions,
  RuleEngineAuditEvent,
  RuleEngineAuditFilter,
} from './phase2Types';
import { createRedactionTracker, redactDiagnosticMessage } from './piiRedactor';
import { buildScopeKey } from './ruleConfigService';

export const AUDIT_DB_NAME = 'cleandata-rules-audit-db';
export const AUDIT_DB_VERSION = 1;
export const AUDIT_EVENTS_STORE = 'rule_audit_events';
export const DEFAULT_AUDIT_MAX_EVENTS = 250;

const FORBIDDEN_METADATA_KEY_RE =
  /(raw.?row|values|file.?content|raw.?csv|payload|body|blob|secret|password|passwd|pwd|token|api.?key|private.?key|ssn|pan|aadhaar|card|cvv|email|phone|mobile|address|note)/i;

const EXTRA_PII_RE: Array<{ name: string; re: RegExp; replacement: string }> = [
  { name: 'pan', re: /\b[A-Z]{5}\d{4}[A-Z]\b/g, replacement: '[REDACTED_PAN]' },
  { name: 'aadhaar', re: /\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/g, replacement: '[REDACTED_AADHAAR]' },
  {
    name: 'password_kv',
    re: /(?:password|passwd|pwd|secret|token|api[_-]?key)\s*[:=]\s*[^\s,;]+/gi,
    replacement: '[REDACTED_SECRET]',
  },
];

function scrubTextStrictly(
  raw: string,
  options: RuleAuditLoggerOptions
): { message: string; redacted: boolean } {
  const tracker = createRedactionTracker();
  const base = redactDiagnosticMessage(String(raw ?? ''), options.redactionPolicy, tracker);
  let text = base.message;
  let redacted = base.redacted;

  for (const rule of EXTRA_PII_RE) {
    text = text.replace(rule.re, () => {
      redacted = true;
      return rule.replacement;
    });
  }

  return { message: text.slice(0, 500), redacted };
}

function sanitizeMetadata(
  rawMeta: Record<string, unknown> | undefined,
  options: RuleAuditLoggerOptions
): { clean: Record<string, string | number | boolean>; redacted: boolean } {
  const clean: Record<string, string | number | boolean> = {};
  let redacted = false;
  if (!rawMeta || typeof rawMeta !== 'object') {
    return { clean, redacted };
  }

  for (const [key, val] of Object.entries(rawMeta)) {
    if (FORBIDDEN_METADATA_KEY_RE.test(key)) {
      redacted = true;
      continue;
    }
    if (typeof val === 'boolean') {
      clean[key] = val;
    } else if (typeof val === 'number' && Number.isFinite(val)) {
      clean[key] = val;
    } else if (typeof val === 'string') {
      const scrubbed = scrubTextStrictly(val, options);
      if (scrubbed.redacted) redacted = true;
      clean[key] = scrubbed.message.slice(0, 160);
    }
  }

  return { clean, redacted };
}

function resolveIdb(override?: IDBFactory | null): IDBFactory | null {
  if (override === null) return null;
  return override ?? (typeof globalThis !== 'undefined' ? globalThis.indexedDB ?? null : null);
}

function openAuditDb(idb: IDBFactory, dbName = AUDIT_DB_NAME): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let req: IDBOpenDBRequest;
    try {
      req = idb.open(dbName, AUDIT_DB_VERSION);
    } catch (err) {
      reject(err instanceof Error ? err : new Error('Failed to open audit DB.'));
      return;
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(AUDIT_EVENTS_STORE)) {
        db.createObjectStore(AUDIT_EVENTS_STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open audit DB.'));
    req.onblocked = () => reject(new Error('Audit DB blocked.'));
  });
}

function idbReq<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Audit IDB request failed.'));
  });
}

function idbTx(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Audit IDB transaction failed.'));
    tx.onabort = () => reject(tx.error ?? new Error('Audit IDB transaction aborted.'));
  });
}

const AUDIT_BUFFER_KEY = 'audit_ring_buffer';

/**
 * Privacy-safe, bounded audit logger for Phase 2 Rules Engine operations.
 * Strips PII/secrets, forbids raw row values or file payloads, persists to
 * IndexedDB with safe in-memory fallback, and mirrors safe telemetry to eventLog.
 */
export function createRuleAuditLogger(options: RuleAuditLoggerOptions = {}): RuleAuditLogger {
  const maxEvents = Math.max(1, Math.floor(options.maxEvents ?? DEFAULT_AUDIT_MAX_EVENTS));
  const nowFn = options.nowIso ?? (() => new Date().toISOString());
  const hostEventLog = options.eventLog ?? defaultEventLog;
  let seq = 0;
  let memoryEvents: RuleEngineAuditEvent[] = [];

  async function readStored(): Promise<RuleEngineAuditEvent[]> {
    const idb = resolveIdb(options.indexedDB);
    if (!idb) return memoryEvents.map((e) => ({ ...e, metadata: { ...e.metadata } }));
    try {
      const db = await openAuditDb(idb, options.dbName);
      try {
        const tx = db.transaction([AUDIT_EVENTS_STORE], 'readonly');
        const row = await idbReq(
          tx.objectStore(AUDIT_EVENTS_STORE).get(AUDIT_BUFFER_KEY) as IDBRequest<
            { id: string; events: RuleEngineAuditEvent[] } | undefined
          >
        );
        await idbTx(tx);
        const list = Array.isArray(row?.events) ? row.events : memoryEvents;
        memoryEvents = list.map((e) => ({ ...e, metadata: { ...e.metadata } }));
        return list.map((e) => ({ ...e, metadata: { ...e.metadata } }));
      } finally {
        db.close();
      }
    } catch {
      return memoryEvents.map((e) => ({ ...e, metadata: { ...e.metadata } }));
    }
  }

  async function writeStored(events: RuleEngineAuditEvent[]): Promise<void> {
    const bounded = events.slice(-maxEvents);
    memoryEvents = bounded.map((e) => ({ ...e, metadata: { ...e.metadata } }));
    const idb = resolveIdb(options.indexedDB);
    if (!idb) return;
    try {
      const db = await openAuditDb(idb, options.dbName);
      try {
        const tx = db.transaction([AUDIT_EVENTS_STORE], 'readwrite');
        tx.objectStore(AUDIT_EVENTS_STORE).put({
          id: AUDIT_BUFFER_KEY,
          events: bounded,
        });
        await idbTx(tx);
      } finally {
        db.close();
      }
    } catch {
      // Safe memory fallback already updated
    }
  }

  return {
    async recordAuditEvent(input) {
      seq += 1;
      const timestamp = nowFn();
      const scopeKey = buildScopeKey(input.scope);
      const actorScrub = scrubTextStrictly(input.actor ?? 'system', options);
      const msgScrub = scrubTextStrictly(input.message, options);
      const metaScrub = sanitizeMetadata(input.metadata, options);

      const entry: RuleEngineAuditEvent = {
        auditId: `audit-${Date.now().toString(36)}-${seq.toString(36)}`,
        timestamp,
        eventType: input.eventType,
        scopeKey,
        ruleId: input.ruleId,
        runId: input.runId,
        idempotencyKey: input.idempotencyKey,
        actor: actorScrub.message || 'system',
        severity: input.severity ?? 'info',
        messageRedacted: msgScrub.message,
        redacted: actorScrub.redacted || msgScrub.redacted || metaScrub.redacted,
        metadata: metaScrub.clean,
      };

      const existing = await readStored();
      existing.push(entry);
      await writeStored(existing);

      // Mirror non-PII operational summary into global bounded eventLog
      hostEventLog.record('rules_config_change', {
        action: input.eventType,
        category: String(metaScrub.clean.category ?? 'rules_engine'),
        ruleCount: typeof metaScrub.clean.ruleCount === 'number' ? metaScrub.clean.ruleCount : 1,
        outcome: entry.severity === 'error' ? 'rejected' : 'recorded',
      });

      return { ...entry, metadata: { ...entry.metadata } };
    },

    async listAuditEvents(filter: RuleEngineAuditFilter = {}) {
      const all = await readStored();
      const scopeKey = filter.scope ? buildScopeKey(filter.scope) : undefined;
      const filtered = all.filter((ev) => {
        if (scopeKey && ev.scopeKey !== scopeKey) return false;
        if (filter.eventType && ev.eventType !== filter.eventType) return false;
        if (filter.ruleId && ev.ruleId !== filter.ruleId) return false;
        if (filter.runId && ev.runId !== filter.runId) return false;
        return true;
      });
      const limit = filter.limit !== undefined ? Math.max(1, Math.floor(filter.limit)) : filtered.length;
      return filtered.slice(-limit).map((e) => ({ ...e, metadata: { ...e.metadata } }));
    },

    async clear() {
      memoryEvents = [];
      const idb = resolveIdb(options.indexedDB);
      if (!idb) return;
      try {
        const db = await openAuditDb(idb, options.dbName);
        try {
          const tx = db.transaction([AUDIT_EVENTS_STORE], 'readwrite');
          tx.objectStore(AUDIT_EVENTS_STORE).delete(AUDIT_BUFFER_KEY);
          await idbTx(tx);
        } finally {
          db.close();
        }
      } catch {
        // Ignore cleanup errors
      }
    },
  };
}
