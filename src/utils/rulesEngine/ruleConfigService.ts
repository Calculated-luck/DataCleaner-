import { type EventLogger, eventLog as defaultEventLog } from '../eventLog';
import { computeSha256FromText } from '../hash';
import {
  CONFIGS_STORE,
  getCategory,
  REGISTRY_STORE,
  REVISIONS_STORE,
  RULES_ENGINE_DB_NAME,
  RULES_ENGINE_DB_VERSION,
} from './ruleCategoriesRegistry';
import { validateSafeRegexPattern } from './ruleEvaluators';
import type {
  ConflictItem,
  ConflictReport,
  RuleConfig,
  RuleConfigInput,
  RuleConfigPatch,
  RuleConfigRevision,
  RuleDependency,
  RuleExecutionPlan,
  RuleParameterSchema,
  RuleRevisionAction,
  RuleScope,
  RulesEnginePersistenceOptions,
  RulesEngineStorageEnvelope,
  ValidationIssue,
  ValidationOutcome,
} from './types';

export const RULES_CONFIG_SCHEMA_VERSION = 1;

export function buildScopeKey(scope: RuleScope = {}): string {
  const tenant = scope.tenantId?.trim() || 'default';
  const dataset = scope.datasetId?.trim() || '*';
  const schemaVer = scope.schemaVersion?.trim() || '*';
  return `${tenant}::${dataset}::${schemaVer}`;
}

function normalizeScope(scope?: RuleScope): RuleScope {
  return {
    tenantId: scope?.tenantId?.trim() || 'default',
    datasetId: scope?.datasetId?.trim() || '*',
    schemaVersion: scope?.schemaVersion?.trim() || '*',
  };
}

function extractDependencyIds(dependsOn?: Array<string | RuleDependency>): string[] {
  if (!Array.isArray(dependsOn)) return [];
  const ids: string[] = [];
  for (const dep of dependsOn) {
    if (typeof dep === 'string' && dep.trim()) ids.push(dep.trim());
    else if (dep && typeof dep === 'object' && typeof dep.ruleId === 'string' && dep.ruleId.trim()) {
      ids.push(dep.ruleId.trim());
    }
  }
  return Array.from(new Set(ids));
}

function cloneRule(rule: RuleConfig): RuleConfig {
  return JSON.parse(JSON.stringify(rule)) as RuleConfig;
}

function cloneRevision(rev: RuleConfigRevision): RuleConfigRevision {
  return JSON.parse(JSON.stringify(rev)) as RuleConfigRevision;
}

function validateParamAgainstSchema(
  val: unknown,
  spec: RuleParameterSchema,
  ruleId?: string
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const field = `params.${spec.name}`;

  if (val === undefined || val === null) {
    if (spec.required) {
      issues.push({
        code: 'MISSING_REQUIRED_PARAM',
        field,
        message: `Parameter "${spec.name}" is required for this rule category.`,
        severity: 'error',
        ruleId,
      });
    }
    return issues;
  }

  switch (spec.type) {
    case 'boolean':
      if (typeof val !== 'boolean') {
        issues.push({
          code: 'INVALID_PARAM_TYPE',
          field,
          message: `Parameter "${spec.name}" must be a boolean.`,
          severity: 'error',
          ruleId,
        });
      }
      break;

    case 'string':
      if (typeof val !== 'string') {
        issues.push({
          code: 'INVALID_PARAM_TYPE',
          field,
          message: `Parameter "${spec.name}" must be a string.`,
          severity: 'error',
          ruleId,
        });
      } else if (spec.maxLength !== undefined && val.length > spec.maxLength) {
        issues.push({
          code: 'PARAM_OUT_OF_RANGE',
          field,
          message: `Parameter "${spec.name}" exceeds maxLength ${spec.maxLength}.`,
          severity: 'error',
          ruleId,
        });
      }
      break;

    case 'number':
      if (typeof val !== 'number' || !Number.isFinite(val)) {
        issues.push({
          code: 'INVALID_PARAM_TYPE',
          field,
          message: `Parameter "${spec.name}" must be a finite number.`,
          severity: 'error',
          ruleId,
        });
      } else {
        if (spec.min !== undefined && val < spec.min) {
          issues.push({
            code: 'PARAM_OUT_OF_RANGE',
            field,
            message: `Parameter "${spec.name}" (${val}) is below minimum ${spec.min}.`,
            severity: 'error',
            ruleId,
          });
        }
        if (spec.max !== undefined && val > spec.max) {
          issues.push({
            code: 'PARAM_OUT_OF_RANGE',
            field,
            message: `Parameter "${spec.name}" (${val}) exceeds maximum ${spec.max}.`,
            severity: 'error',
            ruleId,
          });
        }
      }
      break;

    case 'enum':
      if (typeof val !== 'string' || (spec.enumValues && !spec.enumValues.includes(val))) {
        issues.push({
          code: 'INVALID_ENUM_PARAM',
          field,
          message: `Parameter "${spec.name}" must be one of: ${spec.enumValues?.join(', ') ?? ''}.`,
          severity: 'error',
          ruleId,
        });
      }
      break;

    case 'string_array':
      if (!Array.isArray(val) || !val.every((item) => typeof item === 'string')) {
        issues.push({
          code: 'INVALID_PARAM_TYPE',
          field,
          message: `Parameter "${spec.name}" must be an array of strings.`,
          severity: 'error',
          ruleId,
        });
      }
      break;

    case 'dictionary':
      if (!val || typeof val !== 'object' || Array.isArray(val)) {
        issues.push({
          code: 'INVALID_PARAM_TYPE',
          field,
          message: `Parameter "${spec.name}" must be a key-value dictionary object.`,
          severity: 'error',
          ruleId,
        });
      }
      break;
  }

  return issues;
}

/**
 * Validates a RuleConfig against its registered category parameter schema,
 * numeric bounds, regex ReDoS safety, and scope isolation.
 */
export function validateRuleConfiguration(
  input: RuleConfigInput | RuleConfig,
  expectedScope?: RuleScope
): ValidationOutcome {
  const issues: ValidationIssue[] = [];

  if (!input.ruleId || typeof input.ruleId !== 'string' || !input.ruleId.trim()) {
    issues.push({
      code: 'INVALID_RULE_ID',
      field: 'ruleId',
      message: 'ruleId must be a non-empty string.',
      severity: 'error',
    });
  }

  const ruleId = typeof input.ruleId === 'string' ? input.ruleId.trim() : '';
  const categoryDef = getCategory(input.category);

  if (!categoryDef) {
    issues.push({
      code: 'UNKNOWN_CATEGORY',
      field: 'category',
      message: `Unknown rule category "${String(input.category)}".`,
      severity: 'error',
      ruleId,
    });
  }

  if (
    !Array.isArray(input.targetFields) ||
    input.targetFields.length === 0 ||
    input.targetFields.some((f) => typeof f !== 'string' || !f.trim())
  ) {
    issues.push({
      code: 'EMPTY_TARGET_FIELDS',
      field: 'targetFields',
      message: 'targetFields must contain at least one non-empty column name or "*".',
      severity: 'error',
      ruleId,
    });
  }

  if (input.priority !== undefined && (typeof input.priority !== 'number' || !Number.isFinite(input.priority))) {
    issues.push({
      code: 'INVALID_PRIORITY',
      field: 'priority',
      message: 'priority must be a finite number.',
      severity: 'error',
      ruleId,
    });
  }

  if (input.severity !== undefined && !['invalid', 'warning', 'info'].includes(input.severity)) {
    issues.push({
      code: 'INVALID_SEVERITY',
      field: 'severity',
      message: 'severity must be "invalid", "warning", or "info".',
      severity: 'error',
      ruleId,
    });
  }

  if (expectedScope && input.scope) {
    const incomingKey = buildScopeKey(normalizeScope(input.scope));
    const expectedKey = buildScopeKey(normalizeScope(expectedScope));
    if (incomingKey !== expectedKey) {
      issues.push({
        code: 'SCOPE_MISMATCH',
        field: 'scope',
        message: `Cross-tenant/dataset scope mismatch ("${incomingKey}" vs "${expectedKey}").`,
        severity: 'error',
        ruleId,
      });
    }
  }

  const params = input.params && typeof input.params === 'object' ? input.params : {};
  if (categoryDef) {
    const knownParamMap = new Map(categoryDef.parameterSchemas.map((p) => [p.name, p]));
    for (const spec of categoryDef.parameterSchemas) {
      issues.push(...validateParamAgainstSchema(params[spec.name], spec, ruleId));
    }

    for (const key of Object.keys(params)) {
      if (!knownParamMap.has(key)) {
        issues.push({
          code: 'UNKNOWN_PARAMETER',
          field: `params.${key}`,
          message: `Unknown parameter "${key}" for category "${categoryDef.id}".`,
          severity: 'warning',
          ruleId,
        });
      }
    }

    if (categoryDef.id === 'constraints') {
      const minV = params.minValue as number | undefined;
      const maxV = params.maxValue as number | undefined;
      if (typeof minV === 'number' && typeof maxV === 'number' && minV > maxV) {
        issues.push({
          code: 'CONTRADICTORY_BOUNDS',
          field: 'params.minValue',
          message: `minValue (${minV}) cannot exceed maxValue (${maxV}).`,
          severity: 'error',
          ruleId,
        });
      }
      const minL = params.minLength as number | undefined;
      const maxL = params.maxLength as number | undefined;
      if (typeof minL === 'number' && typeof maxL === 'number' && minL > maxL) {
        issues.push({
          code: 'CONTRADICTORY_BOUNDS',
          field: 'params.minLength',
          message: `minLength (${minL}) cannot exceed maxLength (${maxL}).`,
          severity: 'error',
          ruleId,
        });
      }
      if (typeof params.regexPattern === 'string' && params.regexPattern.length > 0) {
        const regexCheck = validateSafeRegexPattern(params.regexPattern);
        if (!regexCheck.safe) {
          issues.push({
            code: 'UNSAFE_REGEX',
            field: 'params.regexPattern',
            message: regexCheck.reason ?? 'Unsafe regular expression.',
            severity: 'error',
            ruleId,
          });
        }
      }
    }
  }

  const errors = issues.filter((i) => i.severity === 'error');
  const warnings = issues.filter((i) => i.severity === 'warning');

  return {
    valid: errors.length === 0,
    issues,
    errors,
    warnings,
  };
}

function columnsOverlap(a: readonly string[], b: readonly string[]): string[] {
  if (a.includes('*') || b.includes('*')) return ['*'];
  return a.filter((col) => b.includes(col));
}

/**
 * Analyzes a set of rules for duplicate IDs, duplicate priorities,
 * overlapping destructive rules, contradictory type coercions, missing dependencies,
 * cross-scope references, and circular dependency graphs.
 */
export function analyzeConflicts(rules: readonly RuleConfig[]): ConflictReport {
  const items: ConflictItem[] = [];
  const idCount = new Map<string, number>();
  const priorityMap = new Map<number, string[]>();
  const byId = new Map<string, RuleConfig>();

  for (const r of rules) {
    idCount.set(r.ruleId, (idCount.get(r.ruleId) ?? 0) + 1);
    if (!byId.has(r.ruleId)) byId.set(r.ruleId, r);
    if (r.enabled) {
      const list = priorityMap.get(r.priority) ?? [];
      list.push(r.ruleId);
      priorityMap.set(r.priority, list);
    }
  }

  const duplicateRuleIds = Array.from(idCount.entries())
    .filter(([, count]) => count > 1)
    .map(([id]) => id);

  for (const dupId of duplicateRuleIds) {
    items.push({
      type: 'DUPLICATE_RULE_ID',
      severity: 'error',
      ruleIds: [dupId],
      columns: [],
      message: `Duplicate ruleId "${dupId}" detected.`,
    });
  }

  const duplicatePriorities: Array<{ priority: number; ruleIds: string[] }> = [];
  for (const [priority, ruleIds] of priorityMap.entries()) {
    if (ruleIds.length > 1) {
      duplicatePriorities.push({ priority, ruleIds });
      items.push({
        type: 'DUPLICATE_PRIORITY',
        severity: 'warning',
        ruleIds,
        columns: [],
        message: `Rules [${ruleIds.join(', ')}] share priority ${priority}.`,
      });
    }
  }

  const enabledRules = rules.filter((r) => r.enabled);
  const overlappingDestructive: ConflictItem[] = [];
  const contradictoryCoercions: ConflictItem[] = [];

  for (let i = 0; i < enabledRules.length; i++) {
    for (let j = i + 1; j < enabledRules.length; j++) {
      const a = enabledRules[i];
      const b = enabledRules[j];
      const sharedCols = columnsOverlap(a.targetFields, b.targetFields);
      if (sharedCols.length === 0) continue;

      if (a.category === 'deduplication' && b.category === 'deduplication') {
        const conflict: ConflictItem = {
          type: 'OVERLAPPING_DESTRUCTIVE',
          severity: 'warning',
          ruleIds: [a.ruleId, b.ruleId],
          columns: sharedCols,
          message: `Overlapping deduplication rules "${a.ruleId}" and "${b.ruleId}" on [${sharedCols.join(', ')}].`,
        };
        overlappingDestructive.push(conflict);
        items.push(conflict);
      }

      if (a.category === 'missing_values' && b.category === 'missing_values') {
        const pA = String(a.params.policy ?? 'standardize_empty');
        const pB = String(b.params.policy ?? 'standardize_empty');
        if (pA !== pB && (pA === 'drop_row' || pB === 'drop_row' || pA === 'fill_default' || pB === 'fill_default')) {
          const conflict: ConflictItem = {
            type: 'OVERLAPPING_DESTRUCTIVE',
            severity: 'warning',
            ruleIds: [a.ruleId, b.ruleId],
            columns: sharedCols,
            message: `Conflicting missing_values policies ("${pA}" vs "${pB}") between "${a.ruleId}" and "${b.ruleId}".`,
          };
          overlappingDestructive.push(conflict);
          items.push(conflict);
        }
      }

      if (a.category === 'type_coercion' && b.category === 'type_coercion') {
        const tA = String(a.params.targetType ?? 'string');
        const tB = String(b.params.targetType ?? 'string');
        if (tA !== tB) {
          const conflict: ConflictItem = {
            type: 'CONTRADICTORY_COERCION',
            severity: 'error',
            ruleIds: [a.ruleId, b.ruleId],
            columns: sharedCols,
            message: `Contradictory type coercions ("${tA}" vs "${tB}") between "${a.ruleId}" and "${b.ruleId}" on [${sharedCols.join(', ')}].`,
          };
          contradictoryCoercions.push(conflict);
          items.push(conflict);
        }
      }
    }
  }

  // Dependency validation & cycle detection
  const dependencyCycles: string[][] = [];
  const adj = new Map<string, string[]>();
  const activeScopeKeys = new Map<string, string>();
  for (const r of enabledRules) {
    adj.set(r.ruleId, []);
    activeScopeKeys.set(r.ruleId, buildScopeKey(r.scope));
  }

  for (const r of enabledRules) {
    const deps = extractDependencyIds(r.dependsOn);
    for (const depId of deps) {
      if (depId === r.ruleId) {
        dependencyCycles.push([r.ruleId, r.ruleId]);
        items.push({
          type: 'DEPENDENCY_CYCLE',
          severity: 'error',
          ruleIds: [r.ruleId],
          columns: [],
          message: `Rule "${r.ruleId}" cannot depend on itself.`,
        });
        continue;
      }
      const target = byId.get(depId);
      if (!target) {
        items.push({
          type: 'MISSING_DEPENDENCY',
          severity: 'error',
          ruleIds: [r.ruleId, depId],
          columns: [],
          message: `Rule "${r.ruleId}" depends on missing rule "${depId}".`,
        });
        continue;
      }
      if (buildScopeKey(target.scope) !== activeScopeKeys.get(r.ruleId)) {
        items.push({
          type: 'CROSS_SCOPE_DEPENDENCY',
          severity: 'error',
          ruleIds: [r.ruleId, depId],
          columns: [],
          message: `Rule "${r.ruleId}" references cross-scope dependency "${depId}".`,
        });
        continue;
      }
      if (target.enabled) {
        adj.get(depId)!.push(r.ruleId);
      }
    }
  }

  // DFS cycle detection across enabled rules
  const visitState = new Map<string, 0 | 1 | 2>(); // 0=unvisited, 1=visiting, 2=done
  const stack: string[] = [];
  const recordedCycleSignatures = new Set<string>();

  const dfs = (node: string) => {
    visitState.set(node, 1);
    stack.push(node);
    for (const next of adj.get(node) ?? []) {
      const state = visitState.get(next) ?? 0;
      if (state === 1) {
        const startIdx = stack.indexOf(next);
        const cycle = [...stack.slice(startIdx), next];
        const sig = cycle.join('->');
        if (!recordedCycleSignatures.has(sig)) {
          recordedCycleSignatures.add(sig);
          dependencyCycles.push(cycle);
          items.push({
            type: 'DEPENDENCY_CYCLE',
            severity: 'error',
            ruleIds: cycle,
            columns: [],
            message: `Circular rule dependency detected: ${cycle.join(' -> ')}.`,
          });
        }
      } else if (state === 0) {
        dfs(next);
      }
    }
    stack.pop();
    visitState.set(node, 2);
  };

  for (const r of enabledRules) {
    if ((visitState.get(r.ruleId) ?? 0) === 0) {
      dfs(r.ruleId);
    }
  }

  return {
    hasErrors: items.some((i) => i.severity === 'error'),
    hasWarnings: items.some((i) => i.severity === 'warning'),
    items,
    duplicateRuleIds,
    duplicatePriorities,
    overlappingDestructive,
    contradictoryCoercions,
    dependencyCycles,
  };
}

function compareRuleOrder(a: RuleConfig, b: RuleConfig): number {
  const phaseA = getCategory(a.category)?.executionPhase ?? 99;
  const phaseB = getCategory(b.category)?.executionPhase ?? 99;
  if (phaseA !== phaseB) return phaseA - phaseB;
  if (a.priority !== b.priority) return a.priority - b.priority;
  return a.ruleId.localeCompare(b.ruleId);
}

/**
 * Computes a deterministic execution plan combining topological dependency ordering
 * with category executionPhase, rule priority, and canonical ruleId tie-breaking.
 */
export function buildExecutionPlan(
  rules: readonly RuleConfig[],
  scope: RuleScope = {}
): RuleExecutionPlan {
  const scopeKey = buildScopeKey(normalizeScope(scope));
  const conflicts = analyzeConflicts(rules);
  const enabledRules = rules.filter((r) => r.enabled).map(cloneRule);
  const skippedDisabledIds = rules.filter((r) => !r.enabled).map((r) => r.ruleId);

  // Kahn's topological sort using priority queue comparison
  const byId = new Map(enabledRules.map((r) => [r.ruleId, r]));
  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const r of enabledRules) {
    inDegree.set(r.ruleId, 0);
    dependents.set(r.ruleId, []);
  }

  for (const r of enabledRules) {
    for (const depId of extractDependencyIds(r.dependsOn)) {
      if (byId.has(depId) && depId !== r.ruleId) {
        inDegree.set(r.ruleId, (inDegree.get(r.ruleId) ?? 0) + 1);
        dependents.get(depId)!.push(r.ruleId);
      }
    }
  }

  const ready = enabledRules.filter((r) => (inDegree.get(r.ruleId) ?? 0) === 0).sort(compareRuleOrder);
  const orderedRules: RuleConfig[] = [];

  while (ready.length > 0) {
    const next = ready.shift()!;
    orderedRules.push(next);
    for (const childId of dependents.get(next.ruleId) ?? []) {
      const nextDeg = (inDegree.get(childId) ?? 1) - 1;
      inDegree.set(childId, nextDeg);
      if (nextDeg === 0) {
        ready.push(byId.get(childId)!);
        ready.sort(compareRuleOrder);
      }
    }
  }

  // Deterministic lightweight fingerprint
  const planFingerprintBase = orderedRules
    .map((r) => `${r.ruleId}:${r.priority}:${r.category}:${JSON.stringify(r.params)}`)
    .join('|');
  let hash = 2166136261;
  for (let i = 0; i < planFingerprintBase.length; i++) {
    hash ^= planFingerprintBase.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const planHash = `plan-${(hash >>> 0).toString(16).padStart(8, '0')}`;

  return {
    scopeKey,
    orderedRules,
    skippedDisabledIds,
    conflicts,
    valid: !conflicts.hasErrors && orderedRules.length === enabledRules.length,
    planHash,
    generatedAt: new Date().toISOString(),
  };
}

function openConfigDb(idb: IDBFactory, dbName = RULES_ENGINE_DB_NAME): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let req: IDBOpenDBRequest;
    try {
      req = idb.open(dbName, RULES_ENGINE_DB_VERSION);
    } catch (err) {
      reject(err instanceof Error ? err : new Error('Failed to open rules config DB.'));
      return;
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(REGISTRY_STORE)) {
        db.createObjectStore(REGISTRY_STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(CONFIGS_STORE)) {
        db.createObjectStore(CONFIGS_STORE, { keyPath: 'scopeKey' });
      }
      if (!db.objectStoreNames.contains(REVISIONS_STORE)) {
        db.createObjectStore(REVISIONS_STORE, { keyPath: 'scopeKey' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open rules config DB.'));
    req.onblocked = () => reject(new Error('Rules config DB blocked.'));
  });
}

function idbReq<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IDB request failed.'));
  });
}

function idbTx(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IDB transaction failed.'));
    tx.onabort = () => reject(tx.error ?? new Error('IDB transaction aborted.'));
  });
}

function resolveIdb(override?: IDBFactory | null): IDBFactory | null {
  if (override === null) return null;
  return override ?? (typeof globalThis !== 'undefined' ? globalThis.indexedDB ?? null : null);
}

export interface RuleConfigService {
  createRule: (input: RuleConfigInput, meta?: { actor?: string; reason?: string }) => Promise<RuleConfig>;
  updateRule: (
    ruleId: string,
    patch: RuleConfigPatch,
    scope?: RuleScope,
    meta?: { actor?: string; reason?: string }
  ) => Promise<RuleConfig>;
  toggleRule: (
    ruleId: string,
    enabled: boolean,
    scope?: RuleScope,
    meta?: { actor?: string; reason?: string }
  ) => Promise<RuleConfig>;
  deleteRule: (
    ruleId: string,
    scope?: RuleScope,
    meta?: { actor?: string; reason?: string }
  ) => Promise<boolean>;
  getRule: (ruleId: string, scope?: RuleScope) => Promise<RuleConfig | null>;
  listRules: (scope?: RuleScope) => Promise<RuleConfig[]>;
  reorderRules: (
    orderedRuleIds: string[],
    scope?: RuleScope,
    meta?: { actor?: string; reason?: string }
  ) => Promise<RuleConfig[]>;
  bulkUpsertRules: (
    inputs: RuleConfigInput[],
    scope?: RuleScope,
    meta?: { actor?: string; reason?: string }
  ) => Promise<RuleConfig[]>;
  buildExecutionPlan: (scope?: RuleScope) => Promise<RuleExecutionPlan>;
  listRevisions: (scope?: RuleScope) => Promise<RuleConfigRevision[]>;
  restoreConfigRevision: (
    revisionId: string,
    scope?: RuleScope,
    meta?: { actor?: string; reason?: string }
  ) => Promise<RuleConfig[]>;
  exportConfigBundle: (scope?: RuleScope) => Promise<RulesEngineStorageEnvelope<RuleConfig[]>>;
  importConfigBundle: (
    bundle: string | RulesEngineStorageEnvelope<RuleConfig[]>,
    scope?: RuleScope,
    meta?: { actor?: string; reason?: string }
  ) => Promise<RuleConfig[]>;
}

/**
 * Creates a scoped, revisioned RuleConfigurationService backed by IndexedDB
 * with automatic in-memory fallback and structured event logging.
 */
export function createRuleConfigService(
  options: RulesEnginePersistenceOptions = {}
): RuleConfigService {
  const logger: EventLogger = options.logger ?? defaultEventLog;
  const nowFn = options.nowIso ?? (() => new Date().toISOString());

  const memoryRulesByScope = new Map<string, RuleConfig[]>();
  const memoryRevisionsByScope = new Map<string, RuleConfigRevision[]>();

  async function readScopeRules(scope: RuleScope = {}): Promise<RuleConfig[]> {
    const scopeKey = buildScopeKey(normalizeScope(scope));
    const idb = resolveIdb(options.indexedDB);
    if (!idb) {
      return (memoryRulesByScope.get(scopeKey) ?? []).map(cloneRule);
    }
    try {
      const db = await openConfigDb(idb, options.dbName);
      try {
        const tx = db.transaction([CONFIGS_STORE], 'readonly');
        const row = await idbReq(
          tx.objectStore(CONFIGS_STORE).get(scopeKey) as IDBRequest<
            (RulesEngineStorageEnvelope<RuleConfig[]> & { scopeKey: string }) | undefined
          >
        );
        await idbTx(tx);
        const list = row && Array.isArray(row.payload) ? row.payload : memoryRulesByScope.get(scopeKey) ?? [];
        memoryRulesByScope.set(scopeKey, list.map(cloneRule));
        return list.map(cloneRule);
      } finally {
        db.close();
      }
    } catch {
      return (memoryRulesByScope.get(scopeKey) ?? []).map(cloneRule);
    }
  }

  async function readScopeRevisions(scope: RuleScope = {}): Promise<RuleConfigRevision[]> {
    const scopeKey = buildScopeKey(normalizeScope(scope));
    const idb = resolveIdb(options.indexedDB);
    if (!idb) {
      return (memoryRevisionsByScope.get(scopeKey) ?? []).map(cloneRevision);
    }
    try {
      const db = await openConfigDb(idb, options.dbName);
      try {
        const tx = db.transaction([REVISIONS_STORE], 'readonly');
        const row = await idbReq(
          tx.objectStore(REVISIONS_STORE).get(scopeKey) as IDBRequest<
            { scopeKey: string; revisions: RuleConfigRevision[] } | undefined
          >
        );
        await idbTx(tx);
        const list = row && Array.isArray(row.revisions) ? row.revisions : memoryRevisionsByScope.get(scopeKey) ?? [];
        memoryRevisionsByScope.set(scopeKey, list.map(cloneRevision));
        return list.map(cloneRevision);
      } finally {
        db.close();
      }
    } catch {
      return (memoryRevisionsByScope.get(scopeKey) ?? []).map(cloneRevision);
    }
  }

  async function commitScopeState(
    scope: RuleScope,
    nextRules: RuleConfig[],
    action: RuleRevisionAction,
    meta?: { actor?: string; reason?: string; ruleId?: string; category?: string }
  ): Promise<RuleConfig[]> {
    const normalizedScope = normalizeScope(scope);
    const scopeKey = buildScopeKey(normalizedScope);
    const sorted = nextRules.map(cloneRule).sort(compareRuleOrder);
    const existingRevs = await readScopeRevisions(normalizedScope);
    const nextVersion = existingRevs.length + 1;
    const timestamp = nowFn();

    const revision: RuleConfigRevision = {
      revisionId: `rev-${nextVersion}-${Date.now().toString(36)}`,
      version: nextVersion,
      timestamp,
      action,
      actor: meta?.actor?.trim() || 'system',
      reason: meta?.reason?.trim() || `Rule config ${action}`,
      ruleId: meta?.ruleId,
      scopeKey,
      rulesSnapshot: sorted.map(cloneRule),
    };

    const nextRevisions = [...existingRevs, revision].slice(-50);
    memoryRulesByScope.set(scopeKey, sorted.map(cloneRule));
    memoryRevisionsByScope.set(scopeKey, nextRevisions.map(cloneRevision));

    const checksumSha256 = await computeSha256FromText(JSON.stringify(sorted));
    const envelope: RulesEngineStorageEnvelope<RuleConfig[]> = {
      schemaVersion: RULES_CONFIG_SCHEMA_VERSION,
      checksumSha256,
      updatedAt: timestamp,
      payload: sorted,
    };

    const idb = resolveIdb(options.indexedDB);
    if (idb) {
      try {
        const db = await openConfigDb(idb, options.dbName);
        try {
          const tx = db.transaction([CONFIGS_STORE, REVISIONS_STORE], 'readwrite');
          tx.objectStore(CONFIGS_STORE).put({ scopeKey, ...envelope });
          tx.objectStore(REVISIONS_STORE).put({ scopeKey, revisions: nextRevisions });
          await idbTx(tx);
        } finally {
          db.close();
        }
      } catch {
        // Memory fallback already updated safely
      }
    }

    logger.record('rules_config_change', {
      action,
      category: meta?.category ?? 'mixed',
      ruleCount: sorted.length,
      revision: nextVersion,
      outcome: 'saved',
    });

    return sorted.map(cloneRule);
  }

  return {
    async createRule(input, meta) {
      const scope = normalizeScope(input.scope);
      const val = validateRuleConfiguration(input, scope);
      if (!val.valid) {
        throw new Error(`Invalid rule configuration: ${val.errors.map((e) => e.message).join(' | ')}`);
      }

      const existing = await readScopeRules(scope);
      if (existing.some((r) => r.ruleId === input.ruleId.trim())) {
        throw new Error(`Rule with ruleId "${input.ruleId}" already exists in this scope.`);
      }

      const catDef = getCategory(input.category)!;
      const now = nowFn();
      const created: RuleConfig = {
        ruleId: input.ruleId.trim(),
        category: input.category,
        name: input.name?.trim() || catDef.name,
        description: input.description?.trim(),
        targetFields: input.targetFields.map((f) => f.trim()),
        params: { ...(input.params ?? {}) },
        enabled: input.enabled ?? true,
        priority: input.priority ?? (existing.length + 1) * 10,
        severity: input.severity ?? catDef.defaultSeverity,
        scope,
        dependsOn: input.dependsOn ? [...input.dependsOn] : undefined,
        tags: input.tags ? [...input.tags] : undefined,
        createdAt: now,
        updatedAt: now,
      };

      const planCheck = buildExecutionPlan([...existing, created], scope);
      const depErrors = planCheck.conflicts.items.filter(
        (c) =>
          c.severity === 'error' &&
          (c.type === 'DEPENDENCY_CYCLE' ||
            c.type === 'MISSING_DEPENDENCY' ||
            c.type === 'CROSS_SCOPE_DEPENDENCY' ||
            c.type === 'CONTRADICTORY_COERCION')
      );
      if (depErrors.length > 0) {
        throw new Error(depErrors.map((d) => d.message).join(' | '));
      }

      await commitScopeState(scope, [...existing, created], 'create', {
        actor: meta?.actor,
        reason: meta?.reason ?? `Created rule ${created.ruleId}`,
        ruleId: created.ruleId,
        category: created.category,
      });

      return cloneRule(created);
    },

    async updateRule(ruleId, patch, scope = {}, meta) {
      const normalizedScope = normalizeScope(scope);
      const existing = await readScopeRules(normalizedScope);
      const idx = existing.findIndex((r) => r.ruleId === ruleId);
      if (idx < 0) {
        throw new Error(`Rule "${ruleId}" not found in scope "${buildScopeKey(normalizedScope)}".`);
      }

      const prev = existing[idx];
      const merged: RuleConfig = {
        ...prev,
        ...patch,
        ruleId: prev.ruleId,
        scope: patch.scope ? normalizeScope(patch.scope) : prev.scope,
        params: patch.params ? { ...prev.params, ...patch.params } : { ...prev.params },
        targetFields: patch.targetFields ? patch.targetFields.map((f) => f.trim()) : [...prev.targetFields],
        updatedAt: nowFn(),
      };

      const val = validateRuleConfiguration(merged, normalizedScope);
      if (!val.valid) {
        throw new Error(`Invalid rule update: ${val.errors.map((e) => e.message).join(' | ')}`);
      }

      const nextList = [...existing];
      nextList[idx] = merged;

      const planCheck = buildExecutionPlan(nextList, normalizedScope);
      const blocking = planCheck.conflicts.items.filter(
        (c) =>
          c.severity === 'error' &&
          (c.type === 'DEPENDENCY_CYCLE' ||
            c.type === 'CROSS_SCOPE_DEPENDENCY' ||
            c.type === 'CONTRADICTORY_COERCION')
      );
      if (blocking.length > 0) {
        throw new Error(blocking.map((b) => b.message).join(' | '));
      }

      await commitScopeState(normalizedScope, nextList, 'update', {
        actor: meta?.actor,
        reason: meta?.reason ?? `Updated rule ${ruleId}`,
        ruleId,
        category: merged.category,
      });

      return cloneRule(merged);
    },

    async toggleRule(ruleId, enabled, scope = {}, meta) {
      const normalizedScope = normalizeScope(scope);
      const existing = await readScopeRules(normalizedScope);
      const idx = existing.findIndex((r) => r.ruleId === ruleId);
      if (idx < 0) {
        throw new Error(`Rule "${ruleId}" not found.`);
      }
      const nextRule: RuleConfig = {
        ...existing[idx],
        enabled,
        updatedAt: nowFn(),
      };
      const nextList = [...existing];
      nextList[idx] = nextRule;

      await commitScopeState(normalizedScope, nextList, 'toggle', {
        actor: meta?.actor,
        reason: meta?.reason ?? `${enabled ? 'Enabled' : 'Disabled'} rule ${ruleId}`,
        ruleId,
        category: nextRule.category,
      });

      return cloneRule(nextRule);
    },

    async deleteRule(ruleId, scope = {}, meta) {
      const normalizedScope = normalizeScope(scope);
      const existing = await readScopeRules(normalizedScope);
      const target = existing.find((r) => r.ruleId === ruleId);
      if (!target) return false;
      const filtered = existing.filter((r) => r.ruleId !== ruleId);
      await commitScopeState(normalizedScope, filtered, 'delete', {
        actor: meta?.actor,
        reason: meta?.reason ?? `Deleted rule ${ruleId}`,
        ruleId,
        category: target.category,
      });
      return true;
    },

    async getRule(ruleId, scope = {}) {
      const list = await readScopeRules(normalizeScope(scope));
      const found = list.find((r) => r.ruleId === ruleId);
      return found ? cloneRule(found) : null;
    },

    async listRules(scope = {}) {
      const list = await readScopeRules(normalizeScope(scope));
      return list.sort(compareRuleOrder);
    },

    async reorderRules(orderedRuleIds, scope = {}, meta) {
      const normalizedScope = normalizeScope(scope);
      const existing = await readScopeRules(normalizedScope);
      const byId = new Map(existing.map((r) => [r.ruleId, r]));
      const now = nowFn();
      const reordered: RuleConfig[] = [];
      let priorityCursor = 10;

      for (const id of orderedRuleIds) {
        const rule = byId.get(id);
        if (rule) {
          reordered.push({ ...rule, priority: priorityCursor, updatedAt: now });
          byId.delete(id);
          priorityCursor += 10;
        }
      }
      for (const remaining of byId.values()) {
        reordered.push({ ...remaining, priority: priorityCursor, updatedAt: now });
        priorityCursor += 10;
      }

      return commitScopeState(normalizedScope, reordered, 'reorder', {
        actor: meta?.actor,
        reason: meta?.reason ?? 'Reordered rule priorities',
      });
    },

    async bulkUpsertRules(inputs, scope = {}, meta) {
      const normalizedScope = normalizeScope(scope);
      const existing = await readScopeRules(normalizedScope);
      const map = new Map(existing.map((r) => [r.ruleId, r]));
      const now = nowFn();

      for (const input of inputs) {
        const effectiveScope = input.scope ? normalizeScope(input.scope) : normalizedScope;
        const val = validateRuleConfiguration({ ...input, scope: effectiveScope }, normalizedScope);
        if (!val.valid) {
          throw new Error(
            `Bulk upsert validation failed for "${input.ruleId}": ${val.errors.map((e) => e.message).join(' | ')}`
          );
        }
        const prev = map.get(input.ruleId.trim());
        const catDef = getCategory(input.category)!;
        map.set(input.ruleId.trim(), {
          ruleId: input.ruleId.trim(),
          category: input.category,
          name: input.name?.trim() || prev?.name || catDef.name,
          description: input.description?.trim() ?? prev?.description,
          targetFields: input.targetFields.map((f) => f.trim()),
          params: { ...(input.params ?? {}) },
          enabled: input.enabled ?? prev?.enabled ?? true,
          priority: input.priority ?? prev?.priority ?? (map.size + 1) * 10,
          severity: input.severity ?? prev?.severity ?? catDef.defaultSeverity,
          scope: normalizedScope,
          dependsOn: input.dependsOn ? [...input.dependsOn] : prev?.dependsOn,
          tags: input.tags ? [...input.tags] : prev?.tags,
          createdAt: prev?.createdAt ?? now,
          updatedAt: now,
        });
      }

      const nextList = Array.from(map.values());
      const planCheck = buildExecutionPlan(nextList, normalizedScope);
      if (!planCheck.valid) {
        const errs = planCheck.conflicts.items.filter((i) => i.severity === 'error');
        throw new Error(errs.map((e) => e.message).join(' | ') || 'Invalid execution plan after bulk upsert.');
      }

      return commitScopeState(normalizedScope, nextList, 'bulk_upsert', {
        actor: meta?.actor,
        reason: meta?.reason ?? `Bulk upserted ${inputs.length} rule(s)`,
      });
    },

    async buildExecutionPlan(scope = {}) {
      const list = await readScopeRules(normalizeScope(scope));
      return buildExecutionPlan(list, scope);
    },

    async listRevisions(scope = {}) {
      return readScopeRevisions(normalizeScope(scope));
    },

    async restoreConfigRevision(revisionId, scope = {}, meta) {
      const normalizedScope = normalizeScope(scope);
      const revisions = await readScopeRevisions(normalizedScope);
      const target = revisions.find((r) => r.revisionId === revisionId);
      if (!target) {
        throw new Error(`Revision "${revisionId}" not found.`);
      }
      return commitScopeState(
        normalizedScope,
        target.rulesSnapshot.map(cloneRule),
        'restore',
        {
          actor: meta?.actor,
          reason: meta?.reason ?? `Restored revision ${revisionId} (v${target.version})`,
        }
      );
    },

    async exportConfigBundle(scope = {}) {
      const rules = await readScopeRules(normalizeScope(scope));
      const sorted = rules.sort(compareRuleOrder);
      const checksumSha256 = await computeSha256FromText(JSON.stringify(sorted));
      return {
        schemaVersion: RULES_CONFIG_SCHEMA_VERSION,
        checksumSha256,
        updatedAt: nowFn(),
        payload: sorted,
      };
    },

    async importConfigBundle(bundle, scope = {}, meta) {
      const parsed =
        typeof bundle === 'string'
          ? (JSON.parse(bundle) as RulesEngineStorageEnvelope<RuleConfig[]>)
          : bundle;

      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.payload)) {
        throw new Error('Corrupt rule bundle: missing payload array.');
      }
      if (parsed.schemaVersion !== RULES_CONFIG_SCHEMA_VERSION) {
        throw new Error(`Unsupported rule bundle schemaVersion "${String(parsed.schemaVersion)}".`);
      }

      if (parsed.checksumSha256) {
        const expectedChecksum = await computeSha256FromText(JSON.stringify(parsed.payload));
        if (expectedChecksum !== parsed.checksumSha256) {
          throw new Error('Corrupt rule bundle: checksum mismatch.');
        }
      }

      const normalizedScope = normalizeScope(scope);
      const existing = await readScopeRules(normalizedScope);
      const map = new Map(existing.map((r) => [r.ruleId, r]));
      const now = nowFn();

      for (const item of parsed.payload) {
        const scopedItem: RuleConfigInput = {
          ruleId: item.ruleId,
          category: item.category,
          name: item.name,
          description: item.description,
          targetFields: item.targetFields,
          params: item.params,
          enabled: item.enabled,
          priority: item.priority,
          severity: item.severity,
          scope: normalizedScope,
          dependsOn: item.dependsOn,
          tags: item.tags,
        };
        const val = validateRuleConfiguration(scopedItem, normalizedScope);
        if (!val.valid) {
          throw new Error(
            `Bundle validation failed for "${item.ruleId}": ${val.errors.map((e) => e.message).join(' | ')}`
          );
        }
        const prev = map.get(item.ruleId);
        const catDef = getCategory(item.category)!;
        map.set(item.ruleId, {
          ...scopedItem,
          params: { ...(item.params ?? {}) },
          enabled: item.enabled ?? true,
          priority: item.priority ?? 10,
          severity: item.severity ?? catDef.defaultSeverity,
          scope: normalizedScope,
          createdAt: prev?.createdAt ?? item.createdAt ?? now,
          updatedAt: now,
        });
      }

      const mergedList = Array.from(map.values());
      const planCheck = buildExecutionPlan(mergedList, normalizedScope);
      if (!planCheck.valid) {
        const errs = planCheck.conflicts.items.filter((c) => c.severity === 'error');
        throw new Error(errs.map((e) => e.message).join(' | ') || 'Bundle introduces blocking rule conflicts.');
      }

      return commitScopeState(normalizedScope, mergedList, 'import', {
        actor: meta?.actor,
        reason: meta?.reason ?? `Imported ${parsed.payload.length} rule(s) from bundle`,
      });
    },
  };
}
