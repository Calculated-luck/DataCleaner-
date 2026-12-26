import {
  OptimisticConcurrencyError,
  type RuleAuditLogger,
  type RuleToggleAuditRecord,
  type RuleToggleRequest,
  type RuleToggleResult,
  type SchemaDriftState,
  type SchemaValidationContext,
} from './phase2Types';
import { createRuleAuditLogger } from './ruleAuditLogger';
import { buildScopeKey, type RuleConfigService } from './ruleConfigService';
import { validateRuleConfig } from './ruleValidator';
import type { RuleConfig, RuleScope, RulesEnginePersistenceOptions } from './types';

export const TOGGLE_DB_NAME = 'cleandata-rules-toggle-db';
export const TOGGLE_DB_VERSION = 1;
export const TOGGLE_STATE_STORE = 'rule_toggle_states';
export const TOGGLE_HISTORY_STORE = 'rule_toggle_history';

interface StoredRuleToggleRecord {
  compositeKey: string; // `${scopeKey}::${ruleId}`
  scopeKey: string;
  ruleId: string;
  enabled: boolean;
  version: number;
  updatedBy: string;
  updatedAt: string;
  reason: string;
  schemaVersionAtUpdate: string;
  driftState: SchemaDriftState;
}

export interface RuleToggleServiceOptions extends RulesEnginePersistenceOptions {
  configService?: RuleConfigService;
  auditLogger?: RuleAuditLogger;
  defaultSchemaContext?: SchemaValidationContext;
}

export interface RuleToggleService {
  setRuleEnabled: (request: RuleToggleRequest) => Promise<RuleToggleResult>;
  bulkToggleRules: (requests: readonly RuleToggleRequest[]) => Promise<RuleToggleResult[]>;
  getRuleToggleState: (
    ruleId: string,
    scope?: RuleScope
  ) => Promise<{
    enabled: boolean;
    version: number;
    driftState: SchemaDriftState;
    updatedAt: string;
    updatedBy: string;
  } | null>;
  getRuleToggleHistory: (scope?: RuleScope, ruleId?: string) => Promise<RuleToggleAuditRecord[]>;
  markRulesForSchemaDrift: (
    scope: RuleScope | undefined,
    schemaContext: SchemaValidationContext,
    rulesOverride?: readonly RuleConfig[]
  ) => Promise<Array<{ ruleId: string; driftState: SchemaDriftState; version: number }>>;
}

function resolveIdb(override?: IDBFactory | null): IDBFactory | null {
  if (override === null) return null;
  return override ?? (typeof globalThis !== 'undefined' ? globalThis.indexedDB ?? null : null);
}

function openToggleDb(idb: IDBFactory, dbName = TOGGLE_DB_NAME): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let req: IDBOpenDBRequest;
    try {
      req = idb.open(dbName, TOGGLE_DB_VERSION);
    } catch (err) {
      reject(err instanceof Error ? err : new Error('Failed to open toggle DB.'));
      return;
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(TOGGLE_STATE_STORE)) {
        db.createObjectStore(TOGGLE_STATE_STORE, { keyPath: 'compositeKey' });
      }
      if (!db.objectStoreNames.contains(TOGGLE_HISTORY_STORE)) {
        db.createObjectStore(TOGGLE_HISTORY_STORE, { keyPath: 'scopeKey' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open toggle DB.'));
    req.onblocked = () => reject(new Error('Toggle DB is blocked.'));
  });
}

function idbReq<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Toggle IDB request failed.'));
  });
}

function idbTx(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Toggle IDB transaction failed.'));
    tx.onabort = () => reject(tx.error ?? new Error('Toggle IDB transaction aborted.'));
  });
}

/**
 * Rule Enable/Disable state manager enforcing optimistic concurrency (expectedVersion),
 * automatic pre-enable re-validation, schema-drift flagging, and immutable audit history.
 */
export function createRuleToggleService(
  options: RuleToggleServiceOptions = {}
): RuleToggleService {
  const nowFn = options.nowIso ?? (() => new Date().toISOString());
  const auditLogger =
    options.auditLogger ??
    createRuleAuditLogger({
      indexedDB: options.indexedDB,
      logger: options.logger,
      nowIso: nowFn,
    });
  let activeSchemaContext = options.defaultSchemaContext;
  let auditSeq = 0;

  const memoryStates = new Map<string, StoredRuleToggleRecord>();
  const memoryHistory = new Map<string, RuleToggleAuditRecord[]>();

  async function readState(compositeKey: string): Promise<StoredRuleToggleRecord | null> {
    const idb = resolveIdb(options.indexedDB);
    if (!idb) {
      const mem = memoryStates.get(compositeKey);
      return mem ? { ...mem, driftState: { ...mem.driftState, affectedColumns: [...mem.driftState.affectedColumns] } } : null;
    }
    try {
      const db = await openToggleDb(idb, options.dbName);
      try {
        const tx = db.transaction([TOGGLE_STATE_STORE], 'readonly');
        const row = await idbReq(
          tx.objectStore(TOGGLE_STATE_STORE).get(compositeKey) as IDBRequest<
            StoredRuleToggleRecord | undefined
          >
        );
        await idbTx(tx);
        if (row) {
          memoryStates.set(compositeKey, row);
          return {
            ...row,
            driftState: { ...row.driftState, affectedColumns: [...row.driftState.affectedColumns] },
          };
        }
        return memoryStates.get(compositeKey) ?? null;
      } finally {
        db.close();
      }
    } catch {
      return memoryStates.get(compositeKey) ?? null;
    }
  }

  async function readHistory(scopeKey: string): Promise<RuleToggleAuditRecord[]> {
    const idb = resolveIdb(options.indexedDB);
    if (!idb) {
      return (memoryHistory.get(scopeKey) ?? []).map((r) => ({ ...r }));
    }
    try {
      const db = await openToggleDb(idb, options.dbName);
      try {
        const tx = db.transaction([TOGGLE_HISTORY_STORE], 'readonly');
        const row = await idbReq(
          tx.objectStore(TOGGLE_HISTORY_STORE).get(scopeKey) as IDBRequest<
            { scopeKey: string; records: RuleToggleAuditRecord[] } | undefined
          >
        );
        await idbTx(tx);
        const list = Array.isArray(row?.records) ? row.records : memoryHistory.get(scopeKey) ?? [];
        memoryHistory.set(scopeKey, list);
        return list.map((r) => ({ ...r }));
      } finally {
        db.close();
      }
    } catch {
      return (memoryHistory.get(scopeKey) ?? []).map((r) => ({ ...r }));
    }
  }

  async function commitStateAndHistory(
    state: StoredRuleToggleRecord,
    auditRecord?: RuleToggleAuditRecord
  ): Promise<void> {
    memoryStates.set(state.compositeKey, {
      ...state,
      driftState: { ...state.driftState, affectedColumns: [...state.driftState.affectedColumns] },
    });

    let nextHistory: RuleToggleAuditRecord[] | undefined;
    if (auditRecord) {
      const existing = await readHistory(state.scopeKey);
      nextHistory = [...existing, auditRecord].slice(-200);
      memoryHistory.set(state.scopeKey, nextHistory);
    }

    const idb = resolveIdb(options.indexedDB);
    if (!idb) return;
    try {
      const db = await openToggleDb(idb, options.dbName);
      try {
        const stores = auditRecord
          ? [TOGGLE_STATE_STORE, TOGGLE_HISTORY_STORE]
          : [TOGGLE_STATE_STORE];
        const tx = db.transaction(stores, 'readwrite');
        tx.objectStore(TOGGLE_STATE_STORE).put(state);
        if (auditRecord && nextHistory) {
          tx.objectStore(TOGGLE_HISTORY_STORE).put({
            scopeKey: state.scopeKey,
            records: nextHistory,
          });
        }
        await idbTx(tx);
      } finally {
        db.close();
      }
    } catch {
      // In-memory state preserved safely
    }
  }

  const service: RuleToggleService = {
    async setRuleEnabled(request) {
      const scope = request.scope ?? request.ruleConfig?.scope ?? {};
      const scopeKey = buildScopeKey(scope);
      const compositeKey = `${scopeKey}::${request.ruleId}`;

      const storedRule = options.configService
        ? await options.configService.getRule(request.ruleId, scope)
        : null;
      const rule = storedRule ?? request.ruleConfig ?? null;

      let existingState = await readState(compositeKey);
      if (!existingState) {
        if (!rule) {
          throw new Error(`Rule "${request.ruleId}" not found in scope "${scopeKey}".`);
        }
        existingState = {
          compositeKey,
          scopeKey,
          ruleId: rule.ruleId,
          enabled: rule.enabled,
          version: 1,
          updatedBy: 'system',
          updatedAt: rule.updatedAt || nowFn(),
          reason: 'Initial rule state',
          schemaVersionAtUpdate:
            request.schemaContext?.schemaVersion ??
            activeSchemaContext?.schemaVersion ??
            rule.scope?.schemaVersion ??
            '*',
          driftState: {
            drifted: false,
            schemaVersion: rule.scope?.schemaVersion ?? '*',
            affectedColumns: [],
          },
        };
      }

      if (
        request.expectedVersion !== undefined &&
        request.expectedVersion !== existingState.version
      ) {
        await auditLogger.recordAuditEvent({
          eventType: 'optimistic_lock_conflict',
          scope,
          ruleId: request.ruleId,
          actor: request.updatedBy,
          severity: 'error',
          message: `Version conflict toggling "${request.ruleId}": expected v${request.expectedVersion}, actual v${existingState.version}.`,
          metadata: {
            expectedVersion: request.expectedVersion,
            actualVersion: existingState.version,
          },
        });
        throw new OptimisticConcurrencyError({
          ruleId: request.ruleId,
          scopeKey,
          expectedVersion: request.expectedVersion,
          actualVersion: existingState.version,
        });
      }

      const schemaCtx = request.schemaContext ?? activeSchemaContext;
      if (request.schemaContext) {
        activeSchemaContext = request.schemaContext;
      }

      // Automatic re-validation gate when enabling a disabled rule or after schema drift
      const needsValidationGate =
        request.enabled &&
        (!existingState.enabled || existingState.driftState.drifted || Boolean(schemaCtx));

      let validationResult;
      if (needsValidationGate && rule) {
        const candidateRule: RuleConfig = { ...rule, enabled: true };
        validationResult = validateRuleConfig(candidateRule, schemaCtx);
        if (!validationResult.canEnable) {
          await auditLogger.recordAuditEvent({
            eventType: 'validation_rejection',
            scope,
            ruleId: request.ruleId,
            actor: request.updatedBy,
            severity: 'error',
            message: `Blocked re-enable for rule "${request.ruleId}" due to ${validationResult.errors.length} validation error(s).`,
            metadata: {
              errorCount: validationResult.errors.length,
              warningCount: validationResult.warnings.length,
              drifted: existingState.driftState.drifted,
            },
          });

          return {
            applied: false,
            blockedByValidation: true,
            ruleId: request.ruleId,
            scopeKey,
            enabled: existingState.enabled,
            previousVersion: existingState.version,
            newVersion: existingState.version,
            driftState: {
              ...existingState.driftState,
              affectedColumns: [...existingState.driftState.affectedColumns],
            },
            validation: validationResult,
          };
        }
      }

      // Apply state transition cleanly
      if (options.configService && storedRule) {
        await options.configService.toggleRule(request.ruleId, request.enabled, scope, {
          actor: request.updatedBy,
          reason: request.reason,
        });
      }

      const previousVersion = existingState.version;
      const newVersion = previousVersion + 1;
      const updatedAt = nowFn();
      const schemaVersionAtUpdate =
        schemaCtx?.schemaVersion ?? existingState.schemaVersionAtUpdate ?? '*';
      const driftCleared = Boolean(
        request.enabled && existingState.driftState.drifted && (!validationResult || validationResult.canEnable)
      );

      const nextDriftState: SchemaDriftState = driftCleared
        ? {
            drifted: false,
            schemaVersion: schemaVersionAtUpdate,
            affectedColumns: [],
          }
        : existingState.driftState;

      const nextState: StoredRuleToggleRecord = {
        compositeKey,
        scopeKey,
        ruleId: request.ruleId,
        enabled: request.enabled,
        version: newVersion,
        updatedBy: request.updatedBy,
        updatedAt,
        reason: request.reason,
        schemaVersionAtUpdate,
        driftState: nextDriftState,
      };

      auditSeq += 1;
      const auditRecord: RuleToggleAuditRecord = {
        auditId: `tog-${Date.now().toString(36)}-${auditSeq.toString(36)}`,
        ruleId: request.ruleId,
        scopeKey,
        enabled: request.enabled,
        updatedBy: request.updatedBy,
        updatedAt,
        reason: request.reason,
        schemaVersionAtUpdate,
        previousVersion,
        newVersion,
        driftCleared,
      };

      await commitStateAndHistory(nextState, auditRecord);

      await auditLogger.recordAuditEvent({
        eventType: 'rule_toggle',
        scope,
        ruleId: request.ruleId,
        actor: request.updatedBy,
        severity: 'info',
        message: `${request.enabled ? 'Enabled' : 'Disabled'} rule "${request.ruleId}" (v${previousVersion} -> v${newVersion}): ${request.reason}`,
        metadata: {
          enabled: request.enabled,
          previousVersion,
          newVersion,
          driftCleared,
          schemaVersion: schemaVersionAtUpdate,
        },
      });

      return {
        applied: true,
        blockedByValidation: false,
        ruleId: request.ruleId,
        scopeKey,
        enabled: request.enabled,
        previousVersion,
        newVersion,
        driftState: {
          ...nextDriftState,
          affectedColumns: [...nextDriftState.affectedColumns],
        },
        validation: validationResult,
        auditRecord,
      };
    },

    async bulkToggleRules(requests) {
      const results: RuleToggleResult[] = [];
      for (const req of requests) {
        results.push(await service.setRuleEnabled(req));
      }
      return results;
    },

    async getRuleToggleState(ruleId, scope = {}) {
      const scopeKey = buildScopeKey(scope);
      const state = await readState(`${scopeKey}::${ruleId}`);
      if (!state) return null;
      return {
        enabled: state.enabled,
        version: state.version,
        driftState: {
          ...state.driftState,
          affectedColumns: [...state.driftState.affectedColumns],
        },
        updatedAt: state.updatedAt,
        updatedBy: state.updatedBy,
      };
    },

    async getRuleToggleHistory(scope = {}, ruleId) {
      const scopeKey = buildScopeKey(scope);
      const records = await readHistory(scopeKey);
      return ruleId ? records.filter((r) => r.ruleId === ruleId) : records;
    },

    async markRulesForSchemaDrift(scope = {}, schemaContext, rulesOverride) {
      activeSchemaContext = schemaContext;
      const scopeKey = buildScopeKey(scope);
      const rules =
        rulesOverride ??
        (options.configService ? await options.configService.listRules(scope) : []);
      const flagged: Array<{ ruleId: string; driftState: SchemaDriftState; version: number }> = [];
      const now = nowFn();

      for (const rule of rules) {
        const val = validateRuleConfig(rule, schemaContext);
        const hasDriftError = val.errors.some((e) =>
          [
            'MISSING_TARGET_COLUMN',
            'REMOVED_TARGET_COLUMN',
            'RENAMED_TARGET_COLUMN',
            'INCOMPATIBLE_COLUMN_TYPE',
            'INCOMPATIBLE_COERCION_TARGET',
            'INCOMPATIBLE_CONSTRAINT_TYPE',
          ].includes(e.code)
        );
        const hasDriftWarning = val.warnings.some((w) =>
          ['SCHEMA_VERSION_DRIFT', 'NULLABILITY_MISMATCH'].includes(w.code)
        );

        if (!hasDriftError && !hasDriftWarning) continue;

        const compositeKey = `${scopeKey}::${rule.ruleId}`;
        const existing = await readState(compositeKey);
        const prevVersion = existing?.version ?? 1;
        const nextVersion = prevVersion + 1;
        const nextEnabled = hasDriftError ? false : existing?.enabled ?? rule.enabled;

        if (hasDriftError && options.configService && nextEnabled !== rule.enabled) {
          await options.configService.toggleRule(rule.ruleId, false, scope, {
            actor: 'schema-drift-monitor',
            reason: `Disabled due to schema drift (${schemaContext.schemaVersion})`,
          });
        }

        const driftState: SchemaDriftState = {
          drifted: true,
          schemaVersion: schemaContext.schemaVersion,
          reason: val.findings[0]?.message ?? 'Schema drift detected',
          affectedColumns: [...rule.targetFields],
          flaggedAt: now,
        };

        const nextState: StoredRuleToggleRecord = {
          compositeKey,
          scopeKey,
          ruleId: rule.ruleId,
          enabled: nextEnabled,
          version: nextVersion,
          updatedBy: 'schema-drift-monitor',
          updatedAt: now,
          reason: `Schema drift detected at ${schemaContext.schemaVersion}`,
          schemaVersionAtUpdate: schemaContext.schemaVersion,
          driftState,
        };

        await commitStateAndHistory(nextState);
        await auditLogger.recordAuditEvent({
          eventType: 'schema_drift_flagged',
          scope,
          ruleId: rule.ruleId,
          actor: 'schema-drift-monitor',
          severity: hasDriftError ? 'error' : 'warning',
          message: `Flagged rule "${rule.ruleId}" for schema drift (${schemaContext.schemaVersion}).`,
          metadata: {
            drifted: true,
            autoDisabled: hasDriftError,
            schemaVersion: schemaContext.schemaVersion,
          },
        });

        flagged.push({ ruleId: rule.ruleId, driftState, version: nextVersion });
      }

      return flagged;
    },
  };

  return service;
}
