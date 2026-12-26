import type { ColumnDataType } from '../../types/pipeline';
import { computeSha256FromText } from '../hash';
import type {
  RuleCategoryDefinition,
  RuleCategoryId,
  RuleParameterSchema,
  RulesEnginePersistenceOptions,
  RulesEngineStorageEnvelope,
} from './types';

export const RULES_REGISTRY_SCHEMA_VERSION = 1;
export const RULES_ENGINE_DB_NAME = 'cleandata-rules-engine-db';
export const RULES_ENGINE_DB_VERSION = 1;
export const REGISTRY_STORE = 'rule_categories';
export const CONFIGS_STORE = 'rule_configs';
export const REVISIONS_STORE = 'rule_revisions';
const REGISTRY_RECORD_KEY = 'active_registry';

const DEFAULT_CATEGORIES: readonly RuleCategoryDefinition[] = [
  {
    id: 'formatting',
    name: 'Formatting & Text Cleanup',
    description:
      'Normalizes Unicode NFC, trims leading/trailing whitespace, collapses internal runs, strips control chars/affixes, and adjusts letter casing.',
    order: 1,
    executionPhase: 1,
    defaultSeverity: 'warning',
    conflictClass: 'transform',
    allowedColumnTypes: ['string', 'email', 'date', 'integer', 'number', 'boolean'],
    parameterSchemas: [
      {
        name: 'trimWhitespace',
        label: 'Trim whitespace',
        type: 'boolean',
        required: false,
        defaultValue: true,
        description: 'Strip leading and trailing whitespace characters.',
      },
      {
        name: 'collapseWhitespace',
        label: 'Collapse internal whitespace',
        type: 'boolean',
        required: false,
        defaultValue: true,
        description: 'Collapse repeated internal spaces/tabs into a single space.',
      },
      {
        name: 'unicodeNormalize',
        label: 'Unicode NFC cleanup',
        type: 'boolean',
        required: false,
        defaultValue: true,
        description: 'Strip BOM/control characters and normalize Unicode to NFC.',
      },
      {
        name: 'casingMode',
        label: 'Case normalization',
        type: 'enum',
        required: false,
        defaultValue: 'preserve',
        enumValues: ['preserve', 'lower_case', 'upper_case', 'title_case'],
        description: 'Target letter casing transformation.',
      },
      {
        name: 'stripPrefix',
        label: 'Strip prefix',
        type: 'string',
        required: false,
        defaultValue: '',
        maxLength: 64,
        description: 'Optional leading literal prefix to remove after trimming.',
      },
      {
        name: 'stripSuffix',
        label: 'Strip suffix',
        type: 'string',
        required: false,
        defaultValue: '',
        maxLength: 64,
        description: 'Optional trailing literal suffix to remove after trimming.',
      },
      {
        name: 'stripPunctuation',
        label: 'Strip outer punctuation',
        type: 'boolean',
        required: false,
        defaultValue: false,
        description: 'Remove leading and trailing punctuation symbols.',
      },
    ],
  },
  {
    id: 'missing_values',
    name: 'Missing Values & Null Policy',
    description:
      'Detects configurable null tokens, standardizes empty values, fills constants/defaults, flags/quarantines missing cells, or skips empty records.',
    order: 2,
    executionPhase: 2,
    defaultSeverity: 'invalid',
    conflictClass: 'null_handling',
    allowedColumnTypes: ['string', 'integer', 'number', 'date', 'email', 'boolean'],
    parameterSchemas: [
      {
        name: 'nullTokens',
        label: 'Custom null tokens',
        type: 'string_array',
        required: false,
        defaultValue: ['n/a', 'na', 'null', 'none', 'nil', 'nan', '-', '--', '?', 'tbd'],
        description: 'Case-insensitive tokens treated as missing values.',
      },
      {
        name: 'policy',
        label: 'Missing value policy',
        type: 'enum',
        required: false,
        defaultValue: 'standardize_empty',
        enumValues: ['standardize_empty', 'fill_default', 'flag_quarantine', 'preserve', 'drop_row'],
        description: 'Action to take when a null token or empty value is encountered.',
      },
      {
        name: 'fillValue',
        label: 'Default fill value',
        type: 'string',
        required: false,
        defaultValue: '',
        maxLength: 256,
        description: 'Constant value inserted when policy is fill_default.',
      },
      {
        name: 'standardizeEmpty',
        label: 'Standardize empty string',
        type: 'boolean',
        required: false,
        defaultValue: true,
        description: 'Convert recognized null tokens to canonical empty string.',
      },
    ],
  },
  {
    id: 'lookup_normalization',
    name: 'Lookup & Alias Normalization',
    description:
      'Maps messy synonyms/aliases using an explicit deterministic dictionary with configurable case sensitivity and fallback policy.',
    order: 3,
    executionPhase: 3,
    defaultSeverity: 'warning',
    conflictClass: 'canonicalization',
    allowedColumnTypes: ['string', 'email', 'boolean'],
    parameterSchemas: [
      {
        name: 'aliasMap',
        label: 'Alias lookup dictionary',
        type: 'dictionary',
        required: true,
        defaultValue: {},
        description: 'Dictionary mapping variant strings to canonical values.',
      },
      {
        name: 'caseInsensitive',
        label: 'Case-insensitive match',
        type: 'boolean',
        required: false,
        defaultValue: true,
        description: 'Match lookup keys ignoring letter case.',
      },
      {
        name: 'fallbackPolicy',
        label: 'Unmapped fallback policy',
        type: 'enum',
        required: false,
        defaultValue: 'keep',
        enumValues: ['keep', 'quarantine', 'default'],
        description: 'Behavior when a non-empty value is not found in aliasMap.',
      },
      {
        name: 'defaultValue',
        label: 'Fallback default value',
        type: 'string',
        required: false,
        defaultValue: '',
        maxLength: 256,
        description: 'Replacement value used when fallbackPolicy is default.',
      },
    ],
  },
  {
    id: 'type_coercion',
    name: 'Type Coercion & Parsing',
    description:
      'Safely coerces values to integers, floats/currency, booleans, ISO dates/datetimes, or normalized strings with strict ambiguity guards.',
    order: 4,
    executionPhase: 4,
    defaultSeverity: 'invalid',
    conflictClass: 'coercion',
    allowedColumnTypes: ['integer', 'number', 'boolean', 'date', 'string'],
    parameterSchemas: [
      {
        name: 'targetType',
        label: 'Target output type',
        type: 'enum',
        required: true,
        defaultValue: 'string',
        enumValues: ['integer', 'float', 'currency', 'boolean', 'date', 'datetime', 'string'],
        description: 'Canonical data type to coerce values into.',
      },
      {
        name: 'strictMode',
        label: 'Strict mode',
        type: 'boolean',
        required: false,
        defaultValue: true,
        description: 'Block unparseable or ambiguous values instead of passing them through.',
      },
      {
        name: 'locale',
        label: 'Locale date order',
        type: 'enum',
        required: false,
        defaultValue: 'strict_quarantine',
        enumValues: ['strict_quarantine', 'dmy', 'mdy', 'iso'],
        description: 'Disambiguation rule for numeric slash/dash dates.',
      },
      {
        name: 'allowThousandsSeparator',
        label: 'Strip thousands separators',
        type: 'boolean',
        required: false,
        defaultValue: true,
        description: 'Parse grouped thousands separators (e.g., 1,250.50) into canonical numbers.',
      },
    ],
  },
  {
    id: 'constraints',
    name: 'Constraints & Validation Checks',
    description:
      'Enforces numeric bounds, string length limits, enum allowlists, ReDoS-safe regex patterns, and cross-field comparisons.',
    order: 5,
    executionPhase: 5,
    defaultSeverity: 'invalid',
    conflictClass: 'validation',
    allowedColumnTypes: ['string', 'integer', 'number', 'date', 'email'],
    parameterSchemas: [
      {
        name: 'minValue',
        label: 'Minimum numeric value',
        type: 'number',
        required: false,
        defaultValue: undefined,
        nullable: true,
        description: 'Inclusive minimum bound for numeric fields.',
      },
      {
        name: 'maxValue',
        label: 'Maximum numeric value',
        type: 'number',
        required: false,
        defaultValue: undefined,
        nullable: true,
        description: 'Inclusive maximum bound for numeric fields.',
      },
      {
        name: 'minLength',
        label: 'Minimum string length',
        type: 'number',
        required: false,
        defaultValue: undefined,
        min: 0,
        max: 10000,
        nullable: true,
        description: 'Minimum character length required.',
      },
      {
        name: 'maxLength',
        label: 'Maximum string length',
        type: 'number',
        required: false,
        defaultValue: undefined,
        min: 1,
        max: 10000,
        nullable: true,
        description: 'Maximum character length allowed.',
      },
      {
        name: 'enumAllowlist',
        label: 'Allowed categorical values',
        type: 'string_array',
        required: false,
        defaultValue: [],
        description: 'Explicit list of accepted categorical values.',
      },
      {
        name: 'regexPattern',
        label: 'Safe regex pattern',
        type: 'string',
        required: false,
        defaultValue: '',
        maxLength: 256,
        description: 'Bounded, ReDoS-checked regular expression pattern.',
      },
      {
        name: 'crossFieldColumn',
        label: 'Comparison target column',
        type: 'string',
        required: false,
        defaultValue: '',
        maxLength: 128,
        description: 'Secondary column compared against the target column.',
      },
      {
        name: 'crossFieldOperator',
        label: 'Comparison operator',
        type: 'enum',
        required: false,
        defaultValue: 'lte',
        enumValues: ['lt', 'lte', 'gt', 'gte', 'eq', 'neq'],
        description: 'Relational operator evaluated between target field and comparison column.',
      },
    ],
  },
  {
    id: 'deduplication',
    name: 'Deduplication & Uniqueness',
    description:
      'Identifies duplicate rows across single or composite keys with exact or normalized comparison and deterministic retention strategies.',
    order: 6,
    executionPhase: 6,
    defaultSeverity: 'invalid',
    conflictClass: 'destructive',
    allowedColumnTypes: ['string', 'integer', 'number', 'date', 'email', 'boolean'],
    parameterSchemas: [
      {
        name: 'keyFields',
        label: 'Key columns',
        type: 'string_array',
        required: false,
        defaultValue: [],
        description: 'Single or composite key columns (defaults to rule targetFields).',
      },
      {
        name: 'matchMode',
        label: 'Match mode',
        type: 'enum',
        required: false,
        defaultValue: 'exact',
        enumValues: ['exact', 'normalized'],
        description: 'Compare exact cell strings or trimmed lowercase keys.',
      },
      {
        name: 'keepPolicy',
        label: 'Keep policy',
        type: 'enum',
        required: false,
        defaultValue: 'first',
        enumValues: ['first', 'last', 'most_complete', 'flag'],
        description: 'Which duplicate row to retain or whether to flag all colliding rows.',
      },
    ],
  },
];

function cloneCategory(cat: RuleCategoryDefinition): RuleCategoryDefinition {
  return {
    ...cat,
    allowedColumnTypes: [...cat.allowedColumnTypes],
    parameterSchemas: cat.parameterSchemas.map((p) => ({
      ...p,
      defaultValue: Array.isArray(p.defaultValue)
        ? [...p.defaultValue]
        : typeof p.defaultValue === 'object' && p.defaultValue !== null
        ? { ...(p.defaultValue as Record<string, unknown>) }
        : p.defaultValue,
      enumValues: p.enumValues ? [...p.enumValues] : undefined,
    })),
  };
}

function defaultRegistryList(): RuleCategoryDefinition[] {
  return DEFAULT_CATEGORIES.map(cloneCategory).sort((a, b) => a.order - b.order);
}

// In-memory registry state (isolated fallback when IndexedDB is unavailable)
let inMemoryRegistry: RuleCategoryDefinition[] = defaultRegistryList();

function openRulesEngineDb(
  idb: IDBFactory,
  dbName = RULES_ENGINE_DB_NAME
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      request = idb.open(dbName, RULES_ENGINE_DB_VERSION);
    } catch (err) {
      reject(err instanceof Error ? err : new Error('Failed to open rules engine DB.'));
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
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
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Failed to open rules engine DB.'));
    request.onblocked = () => reject(new Error('Rules engine DB is blocked.'));
  });
}

function requestToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed.'));
  });
}

function waitForTx(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed.'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted.'));
  });
}

function resolveIdb(override?: IDBFactory | null): IDBFactory | null {
  if (override === null) return null;
  return override ?? (typeof globalThis !== 'undefined' ? globalThis.indexedDB ?? null : null);
}

/**
 * Pure deterministic lookup helper returning a cloned category definition or null.
 */
export function getCategory(
  id: string,
  categories: readonly RuleCategoryDefinition[] = inMemoryRegistry
): RuleCategoryDefinition | null {
  const found = categories.find((c) => c.id === id);
  return found ? cloneCategory(found) : null;
}

/**
 * Lists all rule categories sorted deterministically by canonical order.
 */
export function listCategories(
  categories: readonly RuleCategoryDefinition[] = inMemoryRegistry
): RuleCategoryDefinition[] {
  return categories.map(cloneCategory).sort((a, b) => a.order - b.order);
}

export function getCategoryParamSchema(
  id: RuleCategoryId | string,
  categories: readonly RuleCategoryDefinition[] = inMemoryRegistry
): RuleParameterSchema[] {
  const cat = getCategory(id, categories);
  return cat ? [...cat.parameterSchemas] : [];
}

export function isCategoryCompatibleWithType(
  id: RuleCategoryId | string,
  columnType: ColumnDataType,
  categories: readonly RuleCategoryDefinition[] = inMemoryRegistry
): boolean {
  const cat = getCategory(id, categories);
  if (!cat) return false;
  return cat.allowedColumnTypes.includes(columnType);
}

/**
 * Migrates older or partial registry storage envelopes deterministically to the
 * current schema version, merging any missing canonical categories.
 */
export function migrateRegistryEnvelope(
  raw: unknown
): { categories: RuleCategoryDefinition[]; migrated: boolean; schemaVersion: number } {
  const defaults = defaultRegistryList();
  if (!raw || typeof raw !== 'object') {
    return { categories: defaults, migrated: true, schemaVersion: RULES_REGISTRY_SCHEMA_VERSION };
  }

  const envelope = raw as Partial<RulesEngineStorageEnvelope<RuleCategoryDefinition[]>>;
  const payload = Array.isArray(envelope.payload) ? envelope.payload : [];
  const byId = new Map<string, RuleCategoryDefinition>();

  for (const def of defaults) {
    byId.set(def.id, cloneCategory(def));
  }
  for (const item of payload) {
    if (item && typeof item.id === 'string' && byId.has(item.id)) {
      const base = byId.get(item.id)!;
      // Preserve valid severity overrides while ensuring parameter schemas stay complete
      byId.set(item.id, {
        ...base,
        defaultSeverity: item.defaultSeverity ?? base.defaultSeverity,
        order: typeof item.order === 'number' ? item.order : base.order,
      });
    }
  }

  const versionMismatch = envelope.schemaVersion !== RULES_REGISTRY_SCHEMA_VERSION;
  return {
    categories: Array.from(byId.values()).sort((a, b) => a.order - b.order),
    migrated: versionMismatch || payload.length !== defaults.length,
    schemaVersion: RULES_REGISTRY_SCHEMA_VERSION,
  };
}

export async function persistCategoriesRegistry(
  categories: readonly RuleCategoryDefinition[] = inMemoryRegistry,
  options: RulesEnginePersistenceOptions = {}
): Promise<RulesEngineStorageEnvelope<RuleCategoryDefinition[]>> {
  const normalized = listCategories(categories);
  inMemoryRegistry = normalized;
  const serialized = JSON.stringify(normalized);
  const checksumSha256 = await computeSha256FromText(serialized);
  const envelope: RulesEngineStorageEnvelope<RuleCategoryDefinition[]> = {
    schemaVersion: RULES_REGISTRY_SCHEMA_VERSION,
    checksumSha256,
    updatedAt: (options.nowIso ?? (() => new Date().toISOString()))(),
    payload: normalized,
  };

  const idb = resolveIdb(options.indexedDB);
  if (!idb) return envelope;

  const db = await openRulesEngineDb(idb, options.dbName);
  try {
    const tx = db.transaction([REGISTRY_STORE], 'readwrite');
    tx.objectStore(REGISTRY_STORE).put({ id: REGISTRY_RECORD_KEY, ...envelope });
    await waitForTx(tx);
    return envelope;
  } finally {
    db.close();
  }
}

export async function loadCategoriesRegistry(
  options: RulesEnginePersistenceOptions = {}
): Promise<RuleCategoryDefinition[]> {
  const idb = resolveIdb(options.indexedDB);
  if (!idb) {
    return listCategories(inMemoryRegistry);
  }

  try {
    const db = await openRulesEngineDb(idb, options.dbName);
    try {
      const tx = db.transaction([REGISTRY_STORE], 'readonly');
      const raw = await requestToPromise(
        tx.objectStore(REGISTRY_STORE).get(REGISTRY_RECORD_KEY) as IDBRequest<
          (RulesEngineStorageEnvelope<RuleCategoryDefinition[]> & { id: string }) | undefined
        >
      );
      await waitForTx(tx);
      if (!raw) {
        const defaults = defaultRegistryList();
        inMemoryRegistry = defaults;
        return defaults;
      }
      const { categories } = migrateRegistryEnvelope(raw);
      inMemoryRegistry = categories;
      return listCategories(categories);
    } finally {
      db.close();
    }
  } catch {
    return listCategories(inMemoryRegistry);
  }
}

export async function resetRegistryToDefaults(
  options: RulesEnginePersistenceOptions = {}
): Promise<RuleCategoryDefinition[]> {
  const defaults = defaultRegistryList();
  inMemoryRegistry = defaults;
  await persistCategoriesRegistry(defaults, options);
  return listCategories(defaults);
}
