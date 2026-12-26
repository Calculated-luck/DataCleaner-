import type { RawRow } from '../../types/pipeline';
import type {
  RuleAuditLogger,
  SchemaValidationContext,
} from './phase2Types';
import type {
  CompiledSafeExpression,
  CreateCustomRuleRequest,
  CreateTemplateInput,
  CustomRuleDefinition,
  CustomRuleValidationOutcome,
  Phase4ServiceOptions,
  RuleTemplate,
  RuleTemplateParameter,
  RuleTemplateScope,
  TemplateInstantiationRequest,
  TemplateInstantiationResult,
} from './phase4Types';
import { createRuleAuditLogger } from './ruleAuditLogger';
import { getCategory, isCategoryCompatibleWithType } from './ruleCategoriesRegistry';
import type { RuleConfigService } from './ruleConfigService';
import { evaluateRuleOnRows, validateSafeRegexPattern } from './ruleEvaluators';
import { validateRuleConfig } from './ruleValidator';
import {
  compileSafeExpression,
  evaluateSafeExpression,
  validateCustomRuleDefinitionPayload,
} from './safeExpressionEngine';
import type { CellDiffRecord, RuleCategoryId, RuleConfig, RuleRowError } from './types';
import {
  createEmptyMetricsBucket,
  type ExecutorContext,
  type ExecutorResult,
  type RuleExecutor,
} from './executors/types';

export const TEMPLATE_DB_NAME = 'cleandata-rules-templates-db';
export const TEMPLATE_DB_VERSION = 1;
export const TEMPLATES_STORE = 'rule_templates';
export const CUSTOM_RULES_STORE = 'custom_rules';

const BUILTIN_CREATED_AT = '2026-01-01T00:00:00.000Z';

function buildBuiltInTemplates(): RuleTemplate[] {
  return [
    {
      templateId: 'tpl-email-normalize',
      version: '1.0.0',
      name: 'Email Normalization & Hygiene',
      description:
        'Strips control characters, trims spaces, normalizes Unicode NFC, and lowercases email addresses.',
      category: 'formatting',
      templateScope: 'global',
      builtIn: true,
      deprecated: false,
      allowedColumnTypes: ['email', 'string'],
      defaultParams: {
        trimWhitespace: true,
        collapseWhitespace: true,
        unicodeNormalize: true,
        casingMode: 'lower_case',
      },
      defaultSeverity: 'warning',
      defaultPriority: 10,
      parameterSchemas: getCategory('formatting')?.parameterSchemas ?? [],
      tags: ['formatting', 'email', 'hygiene'],
      createdAt: BUILTIN_CREATED_AT,
      updatedAt: BUILTIN_CREATED_AT,
    },
    {
      templateId: 'tpl-whitespace-case-hygiene',
      version: '1.0.0',
      name: 'Whitespace & Casing Hygiene',
      description:
        'Trims leading/trailing whitespace, collapses internal runs, normalizes Unicode, and standardizes casing.',
      category: 'formatting',
      templateScope: 'global',
      builtIn: true,
      deprecated: false,
      allowedColumnTypes: ['string', 'email'],
      defaultParams: {
        trimWhitespace: true,
        collapseWhitespace: true,
        unicodeNormalize: true,
        casingMode: 'title_case',
      },
      defaultSeverity: 'warning',
      defaultPriority: 12,
      parameterSchemas: getCategory('formatting')?.parameterSchemas ?? [],
      tags: ['formatting', 'whitespace', 'casing'],
      createdAt: BUILTIN_CREATED_AT,
      updatedAt: BUILTIN_CREATED_AT,
    },
    {
      templateId: 'tpl-missing-quarantine',
      version: '1.0.0',
      name: 'Required Column Missing-Value Quarantine',
      description:
        'Flags and quarantines rows containing empty values or common null tokens (N/A, NULL, TBD, etc.).',
      category: 'missing_values',
      templateScope: 'global',
      builtIn: true,
      deprecated: false,
      allowedColumnTypes: ['string', 'integer', 'number', 'date', 'email', 'boolean'],
      defaultParams: {
        policy: 'flag_quarantine',
        nullTokens: ['n/a', 'na', 'null', 'none', 'nil', 'nan', '-', '--', '?', 'tbd'],
      },
      defaultSeverity: 'invalid',
      defaultPriority: 20,
      parameterSchemas: getCategory('missing_values')?.parameterSchemas ?? [],
      tags: ['missing_values', 'quarantine'],
      createdAt: BUILTIN_CREATED_AT,
      updatedAt: BUILTIN_CREATED_AT,
    },
    {
      templateId: 'tpl-currency-coercion',
      version: '1.0.0',
      name: 'Currency Coercion & Parsing',
      description:
        'Parses currency symbols and thousands separators into normalized decimal numbers safely.',
      category: 'type_coercion',
      templateScope: 'global',
      builtIn: true,
      deprecated: false,
      allowedColumnTypes: ['number', 'string', 'integer'],
      defaultParams: {
        targetType: 'currency',
        strictMode: true,
        allowThousandsSeparator: true,
        decimalPrecision: 2,
      },
      defaultSeverity: 'invalid',
      defaultPriority: 30,
      parameterSchemas: getCategory('type_coercion')?.parameterSchemas ?? [],
      tags: ['type_coercion', 'currency'],
      createdAt: BUILTIN_CREATED_AT,
      updatedAt: BUILTIN_CREATED_AT,
    },
    {
      templateId: 'tpl-phone-cleanup',
      version: '1.0.0',
      name: 'Phone Number Formatting Cleanup',
      description:
        'Removes extraneous whitespace and non-dialing separator punctuation from phone strings.',
      category: 'formatting',
      templateScope: 'global',
      builtIn: true,
      deprecated: false,
      allowedColumnTypes: ['string'],
      defaultParams: {
        trimWhitespace: true,
        collapseWhitespace: true,
        regexFind: '[().\\s-]+',
        regexReplace: '-',
      },
      defaultSeverity: 'warning',
      defaultPriority: 15,
      parameterSchemas: getCategory('formatting')?.parameterSchemas ?? [],
      tags: ['formatting', 'phone'],
      createdAt: BUILTIN_CREATED_AT,
      updatedAt: BUILTIN_CREATED_AT,
    },
    {
      templateId: 'tpl-duplicate-key-survivor',
      version: '1.0.0',
      name: 'Duplicate Key Survivor Selection',
      description:
        'Deduplicates normalized key groups while retaining the most complete survivor record.',
      category: 'deduplication',
      templateScope: 'global',
      builtIn: true,
      deprecated: false,
      allowedColumnTypes: ['string', 'integer', 'number', 'email', 'date', 'boolean'],
      defaultParams: {
        matchMode: 'normalized',
        keepPolicy: 'most_complete',
        duplicateAction: 'drop_duplicate',
      },
      defaultSeverity: 'invalid',
      defaultPriority: 50,
      parameterSchemas: getCategory('deduplication')?.parameterSchemas ?? [],
      tags: ['deduplication', 'survivor'],
      createdAt: BUILTIN_CREATED_AT,
      updatedAt: BUILTIN_CREATED_AT,
    },
    {
      templateId: 'tpl-numeric-range-guard',
      version: '1.0.0',
      name: 'Numeric Domain Range Guard',
      description: 'Validates numeric columns against safe inclusive lower and upper domain bounds.',
      category: 'constraints',
      templateScope: 'global',
      builtIn: true,
      deprecated: false,
      allowedColumnTypes: ['integer', 'number'],
      defaultParams: {
        minValue: 0,
        maxValue: 1_000_000_000,
        action: 'quarantine',
      },
      defaultSeverity: 'invalid',
      defaultPriority: 40,
      parameterSchemas: getCategory('constraints')?.parameterSchemas ?? [],
      tags: ['constraints', 'bounds'],
      createdAt: BUILTIN_CREATED_AT,
      updatedAt: BUILTIN_CREATED_AT,
    },
    {
      templateId: 'tpl-lookup-alias-normalization',
      version: '1.0.0',
      name: 'Lookup Alias Canonicalization',
      description: 'Maps inconsistent category/region/status aliases to canonical values cleanly.',
      category: 'lookup_normalization',
      templateScope: 'global',
      builtIn: true,
      deprecated: false,
      allowedColumnTypes: ['string'],
      defaultParams: {
        aliasMap: {},
        caseInsensitive: true,
        fallbackPolicy: 'keep',
      },
      defaultSeverity: 'warning',
      defaultPriority: 25,
      parameterSchemas: getCategory('lookup_normalization')?.parameterSchemas ?? [],
      tags: ['lookup_normalization', 'canonicalization'],
      createdAt: BUILTIN_CREATED_AT,
      updatedAt: BUILTIN_CREATED_AT,
    },
  ];
}

function templateCompositeKey(templateId: string, version: string): string {
  return `${templateId.trim()}@@${version.trim()}`;
}

function cloneTemplate(t: RuleTemplate): RuleTemplate {
  return JSON.parse(JSON.stringify(t)) as RuleTemplate;
}

function compareSemver(a: string, b: string): number {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const da = pa[i] ?? 0;
    const db = pb[i] ?? 0;
    if (da !== db) return da - db;
  }
  return a.localeCompare(b);
}

function resolveIdb(override?: IDBFactory | null): IDBFactory | null {
  if (override === null) return null;
  return override ?? (typeof globalThis !== 'undefined' ? globalThis.indexedDB ?? null : null);
}

function openTemplateDb(idb: IDBFactory, dbName = TEMPLATE_DB_NAME): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let req: IDBOpenDBRequest;
    try {
      req = idb.open(dbName, TEMPLATE_DB_VERSION);
    } catch (err) {
      reject(err instanceof Error ? err : new Error('Failed to open template DB.'));
      return;
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(TEMPLATES_STORE)) {
        db.createObjectStore(TEMPLATES_STORE, { keyPath: 'storageKey' });
      }
      if (!db.objectStoreNames.contains(CUSTOM_RULES_STORE)) {
        db.createObjectStore(CUSTOM_RULES_STORE, { keyPath: 'ruleKey' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open template DB.'));
    req.onblocked = () => reject(new Error('Template DB is blocked.'));
  });
}

function idbReq<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Template IDB request failed.'));
  });
}

function idbTx(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Template IDB transaction failed.'));
    tx.onabort = () => reject(tx.error ?? new Error('Template IDB transaction aborted.'));
  });
}

function validateParamOverrideValue(
  key: string,
  val: unknown,
  spec: RuleTemplateParameter
): { code: string; field: string; message: string } | null {
  if (val === undefined || val === null) {
    if (spec.required) {
      return {
        code: 'MISSING_REQUIRED_PARAM',
        field: `params.${key}`,
        message: `Template parameter "${key}" is required.`,
      };
    }
    return null;
  }
  if (spec.type === 'boolean' && typeof val !== 'boolean') {
    return {
      code: 'INVALID_PARAM_TYPE',
      field: `params.${key}`,
      message: `Template parameter "${key}" must be a boolean.`,
    };
  }
  if (spec.type === 'string') {
    if (typeof val !== 'string') {
      return {
        code: 'INVALID_PARAM_TYPE',
        field: `params.${key}`,
        message: `Template parameter "${key}" must be a string.`,
      };
    }
    if (spec.maxLength !== undefined && val.length > spec.maxLength) {
      return {
        code: 'PARAM_OUT_OF_RANGE',
        field: `params.${key}`,
        message: `Template parameter "${key}" exceeds maxLength ${spec.maxLength}.`,
      };
    }
  }
  if (spec.type === 'number') {
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      return {
        code: 'INVALID_PARAM_TYPE',
        field: `params.${key}`,
        message: `Template parameter "${key}" must be a finite number.`,
      };
    }
    if (spec.min !== undefined && val < spec.min) {
      return {
        code: 'PARAM_OUT_OF_RANGE',
        field: `params.${key}`,
        message: `Template parameter "${key}" (${val}) is below minimum ${spec.min}.`,
      };
    }
    if (spec.max !== undefined && val > spec.max) {
      return {
        code: 'PARAM_OUT_OF_RANGE',
        field: `params.${key}`,
        message: `Template parameter "${key}" (${val}) exceeds maximum ${spec.max}.`,
      };
    }
  }
  if (spec.type === 'enum') {
    if (typeof val !== 'string' || (spec.enumValues && !spec.enumValues.includes(val))) {
      return {
        code: 'INVALID_ENUM_PARAM',
        field: `params.${key}`,
        message: `Template parameter "${key}" must be one of [${spec.enumValues?.join(', ') ?? ''}].`,
      };
    }
  }
  if (spec.type === 'string_array') {
    if (!Array.isArray(val) || !val.every((x) => typeof x === 'string')) {
      return {
        code: 'INVALID_PARAM_TYPE',
        field: `params.${key}`,
        message: `Template parameter "${key}" must be a string array.`,
      };
    }
  }
  if (spec.type === 'dictionary') {
    if (!val || typeof val !== 'object' || Array.isArray(val)) {
      return {
        code: 'INVALID_PARAM_TYPE',
        field: `params.${key}`,
        message: `Template parameter "${key}" must be a key-value dictionary.`,
      };
    }
  }
  return null;
}

function mapCustomKindToCategory(kind: CustomRuleDefinition['kind']): RuleCategoryId {
  switch (kind) {
    case 'declarative_expression':
      return 'constraints';
    case 'bounded_transform':
      return 'formatting';
    case 'lookup_mapping':
      return 'lookup_normalization';
  }
}

function resolveTargetColumnsForCustom(rows: readonly RawRow[], rule: RuleConfig): string[] {
  const headerSet = new Set<string>();
  for (const r of rows) {
    if (r?.values && typeof r.values === 'object') {
      for (const k of Object.keys(r.values)) {
        headerSet.add(k);
      }
    }
  }
  if (rule.targetFields.includes('*')) return Array.from(headerSet);
  return rule.targetFields.filter((f) => typeof f === 'string' && f.trim().length > 0);
}

/**
 * Sandboxed executor adapter handling validated custom rules (`declarative_expression`,
 * `bounded_transform`, `lookup_mapping`) cleanly across `previewRules` and `executeRulesSafely`.
 * Never mutates input rows; isolates per-row runtime errors cleanly.
 */
export const customRuleExecutor: RuleExecutor<Record<string, unknown>> = {
  id: 'custom-rule-executor',
  category: 'constraints',
  description: 'Executes sandboxed declarative expressions, bounded transforms, and lookup mappings.',
  execute(rule: RuleConfig, rows: readonly RawRow[], _context: ExecutorContext): ExecutorResult {
    const def = rule.params?.customRule as CustomRuleDefinition | undefined;
    const safety = validateCustomRuleDefinitionPayload(def);
    if (!safety.valid || !def) {
      const msg = safety.errors[0]?.message ?? 'Invalid custom rule payload.';
      const untouched = rows.map((r) => ({ sourceRow: r.sourceRow, values: { ...r.values } }));
      const errs: RuleRowError[] = untouched.map((r) => ({ sourceRow: r.sourceRow, message: msg }));
      return {
        evaluation: {
          ruleId: rule.ruleId,
          category: rule.category,
          evaluatedRows: untouched.length,
          matchedRows: untouched.length,
          modifiedCells: 0,
          skippedRows: 0,
          unchangedCells: 0,
          blockedRows: 0,
          erroredRows: untouched.length,
          cellDiffs: [],
          rowErrors: errs,
          blockedSourceRows: [],
          skippedSourceRows: [],
        },
        nextRows: untouched,
        imputations: [],
        droppedRows: [],
        duplicateGroups: [],
        anomalies: [],
        metrics: createEmptyMetricsBucket(0),
      };
    }

    if (def.kind === 'lookup_mapping') {
      const delegatedRule: RuleConfig = {
        ...rule,
        category: 'lookup_normalization',
        params: {
          aliasMap: def.aliasMap,
          caseInsensitive: def.caseInsensitive ?? true,
          fallbackPolicy: def.fallbackPolicy ?? 'keep',
          defaultValue: def.defaultValue ?? '',
        },
      };
      const { result, nextRows } = evaluateRuleOnRows(rows, delegatedRule);
      const metrics = createEmptyMetricsBucket(
        Math.max(0, rows.length - result.blockedRows - result.skippedRows - result.erroredRows)
      );
      metrics.quarantinedRows = result.blockedRows;
      return {
        evaluation: { ...result, category: rule.category },
        nextRows,
        imputations: [],
        droppedRows: [],
        duplicateGroups: [],
        anomalies: [],
        metrics,
      };
    }

    if (def.kind === 'bounded_transform') {
      const delegatedRule: RuleConfig = {
        ...rule,
        category: 'formatting',
        params: {
          trimWhitespace: def.trimWhitespace ?? true,
          collapseWhitespace: def.collapseWhitespace ?? true,
          unicodeNormalize: true,
          casingMode:
            def.caseMode === 'lower'
              ? 'lower_case'
              : def.caseMode === 'upper'
              ? 'upper_case'
              : def.caseMode === 'title'
              ? 'title_case'
              : 'preserve',
          stripPrefix: def.stripPrefix,
          stripSuffix: def.stripSuffix,
        },
      };
      const { result, nextRows } = evaluateRuleOnRows(rows, delegatedRule);

      // Apply bounded safe regex find/replace if requested
      if (def.regexFind) {
        const rxCheck = validateSafeRegexPattern(def.regexFind);
        if (rxCheck.safe) {
          const targetCols = resolveTargetColumnsForCustom(nextRows, rule);
          const maxReps = Math.max(1, Math.min(100, def.maxReplacements ?? 20));
          const replacement = def.regexReplace ?? '';
          const globalRe = new RegExp(def.regexFind, 'g');
          const cellDiffs: CellDiffRecord[] = [...result.cellDiffs];
          let extraModified = 0;

          for (const row of nextRows) {
            for (const col of targetCols) {
              const before = String(row.values[col] ?? '');
              let count = 0;
              const after = before.replace(globalRe, (match) => {
                if (count >= maxReps) return match;
                count += 1;
                return replacement;
              });
              if (after !== before) {
                row.values[col] = after;
                extraModified += 1;
                cellDiffs.push({
                  sourceRow: row.sourceRow,
                  column: col,
                  ruleId: rule.ruleId,
                  category: rule.category,
                  status: 'modified',
                  beforeValue: before,
                  afterValue: after,
                  reasonCode: 'BOUNDED_REGEX_TRANSFORM',
                  reason: `Applied bounded regex replacement on "${col}".`,
                });
              }
            }
          }

          return {
            evaluation: {
              ...result,
              category: rule.category,
              modifiedCells: result.modifiedCells + extraModified,
              cellDiffs,
            },
            nextRows,
            imputations: [],
            droppedRows: [],
            duplicateGroups: [],
            anomalies: [],
            metrics: createEmptyMetricsBucket(nextRows.length),
          };
        }
      }

      return {
        evaluation: { ...result, category: rule.category },
        nextRows,
        imputations: [],
        droppedRows: [],
        duplicateGroups: [],
        anomalies: [],
        metrics: createEmptyMetricsBucket(nextRows.length),
      };
    }

    // declarative_expression
    const compiledRes = compileSafeExpression(def.expression, def.limits);
    if (!compiledRes.compiled) {
      const msg = compiledRes.report.violations[0]?.message ?? 'Unsafe expression.';
      const untouched = rows.map((r) => ({ sourceRow: r.sourceRow, values: { ...r.values } }));
      return {
        evaluation: {
          ruleId: rule.ruleId,
          category: rule.category,
          evaluatedRows: untouched.length,
          matchedRows: untouched.length,
          modifiedCells: 0,
          skippedRows: 0,
          unchangedCells: 0,
          blockedRows: 0,
          erroredRows: untouched.length,
          cellDiffs: [],
          rowErrors: untouched.map((r) => ({ sourceRow: r.sourceRow, message: msg })),
          blockedSourceRows: [],
          skippedSourceRows: [],
        },
        nextRows: untouched,
        imputations: [],
        droppedRows: [],
        duplicateGroups: [],
        anomalies: [],
        metrics: createEmptyMetricsBucket(0),
      };
    }

    const compiled: CompiledSafeExpression = compiledRes.compiled;
    const workingRows: RawRow[] = rows.map((r) => ({
      sourceRow: r.sourceRow,
      values: { ...(r.values ?? {}) },
    }));
    const targetCols = resolveTargetColumnsForCustom(workingRows, rule);
    const cellDiffs: CellDiffRecord[] = [];
    const rowErrors: RuleRowError[] = [];
    const matchedRows = new Set<number>();
    const blockedRows = new Set<number>();
    const erroredRows = new Set<number>();
    let modifiedCells = 0;
    let unchangedCells = 0;

    for (const row of workingRows) {
      const snapshotRow = { ...row.values };
      for (const col of targetCols) {
        const before = String(row.values[col] ?? '');
        const evalOut = evaluateSafeExpression(compiled, {
          value: before,
          rowValues: snapshotRow,
          column: col,
        });

        if (!evalOut.ok) {
          erroredRows.add(row.sourceRow);
          matchedRows.add(row.sourceRow);
          rowErrors.push({
            sourceRow: row.sourceRow,
            message: evalOut.error ?? 'Expression evaluation error.',
          });
          cellDiffs.push({
            sourceRow: row.sourceRow,
            column: col,
            ruleId: rule.ruleId,
            category: rule.category,
            status: 'errored',
            beforeValue: before,
            afterValue: before,
            reasonCode: 'EXPRESSION_ERROR',
            reason: evalOut.error,
          });
          continue;
        }

        if (def.mode === 'predicate_quarantine') {
          const passed = Boolean(evalOut.value);
          if (!passed) {
            blockedRows.add(row.sourceRow);
            matchedRows.add(row.sourceRow);
            cellDiffs.push({
              sourceRow: row.sourceRow,
              column: col,
              ruleId: rule.ruleId,
              category: rule.category,
              status: 'blocked',
              beforeValue: before,
              afterValue: before,
              reasonCode: def.reasonCode ?? 'CUSTOM_PREDICATE_FAILED',
              reason:
                def.reasonMessage ?? `Row #${row.sourceRow} failed custom predicate on "${col}".`,
            });
          } else {
            unchangedCells += 1;
            cellDiffs.push({
              sourceRow: row.sourceRow,
              column: col,
              ruleId: rule.ruleId,
              category: rule.category,
              status: 'unchanged',
              beforeValue: before,
              afterValue: before,
            });
          }
        } else {
          // transform_value
          const nextStr =
            evalOut.value === null || evalOut.value === undefined ? '' : String(evalOut.value);
          if (nextStr !== before) {
            row.values[col] = nextStr;
            modifiedCells += 1;
            matchedRows.add(row.sourceRow);
            cellDiffs.push({
              sourceRow: row.sourceRow,
              column: col,
              ruleId: rule.ruleId,
              category: rule.category,
              status: 'modified',
              beforeValue: before,
              afterValue: nextStr,
              reasonCode: def.reasonCode ?? 'CUSTOM_TRANSFORM_APPLIED',
              reason:
                def.reasonMessage ?? `Custom expression transformed column "${col}".`,
            });
          } else {
            unchangedCells += 1;
            cellDiffs.push({
              sourceRow: row.sourceRow,
              column: col,
              ruleId: rule.ruleId,
              category: rule.category,
              status: 'unchanged',
              beforeValue: before,
              afterValue: before,
            });
          }
        }
      }
    }

    const metrics = createEmptyMetricsBucket(
      Math.max(0, workingRows.length - blockedRows.size - erroredRows.size)
    );
    metrics.quarantinedRows = blockedRows.size + erroredRows.size;

    return {
      evaluation: {
        ruleId: rule.ruleId,
        category: rule.category,
        evaluatedRows: workingRows.length,
        matchedRows: matchedRows.size,
        modifiedCells,
        skippedRows: 0,
        unchangedCells,
        blockedRows: blockedRows.size,
        erroredRows: erroredRows.size,
        cellDiffs,
        rowErrors,
        blockedSourceRows: Array.from(blockedRows),
        skippedSourceRows: [],
      },
      nextRows: workingRows,
      imputations: [],
      droppedRows: [],
      duplicateGroups: [],
      anomalies: [],
      metrics,
    };
  },
};

export interface RuleTemplateService {
  listTemplates: (filter?: {
    scope?: RuleTemplateScope;
    tenantId?: string;
    category?: RuleCategoryId;
    columnType?: string;
    includeDeprecated?: boolean;
    includeAllVersions?: boolean;
  }) => Promise<RuleTemplate[]>;
  getTemplate: (templateId: string, version?: string) => Promise<RuleTemplate | null>;
  createTemplateVersion: (input: CreateTemplateInput) => Promise<RuleTemplate>;
  deprecateTemplateVersion: (
    templateId: string,
    version: string,
    reason?: string
  ) => Promise<RuleTemplate>;
  instantiateTemplate: (request: TemplateInstantiationRequest) => Promise<TemplateInstantiationResult>;
  validateCustomRule: (request: CreateCustomRuleRequest) => CustomRuleValidationOutcome;
  createCustomRule: (request: CreateCustomRuleRequest) => Promise<CustomRuleValidationOutcome>;
  listCustomRules: (scope?: { tenantId?: string; datasetId?: string }) => Promise<RuleConfig[]>;
  getCustomRule: (ruleId: string, scope?: { tenantId?: string; datasetId?: string }) => Promise<RuleConfig | null>;
}

export interface RuleTemplateServiceOptions extends Phase4ServiceOptions {
  configService?: RuleConfigService;
  auditLogger?: RuleAuditLogger;
}

/**
 * Versioned Rule Templates & Safe Custom Rule Service.
 * Persists custom templates & validated custom rules in IndexedDB with automatic
 * in-memory fallback, keeps prior template versions immutable, enforces tenant
 * isolation, and gates all instantiations and custom rules through `validateRuleConfig`.
 */
export function createRuleTemplateService(
  options: RuleTemplateServiceOptions = {}
): RuleTemplateService {
  const nowFn = options.nowIso ?? (() => new Date().toISOString());
  const auditLogger =
    options.auditLogger ??
    createRuleAuditLogger({
      indexedDB: options.indexedDB,
      eventLog: options.logger,
      redactionPolicy: options.redactionPolicy,
      nowIso: nowFn,
    });

  const memoryTemplates = new Map<string, RuleTemplate>();
  const memoryCustomRules = new Map<string, RuleConfig>();

  for (const tpl of buildBuiltInTemplates()) {
    memoryTemplates.set(templateCompositeKey(tpl.templateId, tpl.version), cloneTemplate(tpl));
  }

  async function readAllTemplatesFromStore(): Promise<RuleTemplate[]> {
    const idb = resolveIdb(options.indexedDB);
    const merged = new Map<string, RuleTemplate>();
    for (const [k, v] of memoryTemplates.entries()) {
      merged.set(k, cloneTemplate(v));
    }
    if (!idb) return Array.from(merged.values());

    try {
      const db = await openTemplateDb(idb, options.dbName);
      try {
        const tx = db.transaction([TEMPLATES_STORE], 'readonly');
        const rows = (await idbReq(
          tx.objectStore(TEMPLATES_STORE).getAll() as IDBRequest<
            Array<RuleTemplate & { storageKey: string }>
          >
        )) ?? [];
        await idbTx(tx);
        for (const row of rows) {
          const { storageKey: _sk, ...tpl } = row;
          const key = templateCompositeKey(tpl.templateId, tpl.version);
          if (!merged.has(key) || !tpl.builtIn) {
            merged.set(key, cloneTemplate(tpl));
            memoryTemplates.set(key, cloneTemplate(tpl));
          }
        }
      } finally {
        db.close();
      }
    } catch {
      // Safe memory fallback
    }
    return Array.from(merged.values());
  }

  async function persistTemplateRecord(tpl: RuleTemplate): Promise<void> {
    const key = templateCompositeKey(tpl.templateId, tpl.version);
    memoryTemplates.set(key, cloneTemplate(tpl));
    const idb = resolveIdb(options.indexedDB);
    if (!idb) return;
    try {
      const db = await openTemplateDb(idb, options.dbName);
      try {
        const tx = db.transaction([TEMPLATES_STORE], 'readwrite');
        tx.objectStore(TEMPLATES_STORE).put({ storageKey: key, ...cloneTemplate(tpl) });
        await idbTx(tx);
      } finally {
        db.close();
      }
    } catch {
      // Safe memory fallback
    }
  }

  function customRuleKey(ruleId: string, scope?: { tenantId?: string; datasetId?: string }): string {
    const tenant = scope?.tenantId?.trim() || 'default';
    const dataset = scope?.datasetId?.trim() || '*';
    return `${tenant}::${dataset}::${ruleId.trim()}`;
  }

  async function readAllCustomRulesFromStore(): Promise<RuleConfig[]> {
    const idb = resolveIdb(options.indexedDB);
    const merged = new Map<string, RuleConfig>();
    for (const [k, v] of memoryCustomRules.entries()) {
      merged.set(k, JSON.parse(JSON.stringify(v)) as RuleConfig);
    }
    if (!idb) return Array.from(merged.values());

    try {
      const db = await openTemplateDb(idb, options.dbName);
      try {
        const tx = db.transaction([CUSTOM_RULES_STORE], 'readonly');
        const rows = (await idbReq(
          tx.objectStore(CUSTOM_RULES_STORE).getAll() as IDBRequest<
            Array<{ ruleKey: string; rule: RuleConfig }>
          >
        )) ?? [];
        await idbTx(tx);
        for (const r of rows) {
          merged.set(r.ruleKey, JSON.parse(JSON.stringify(r.rule)) as RuleConfig);
          memoryCustomRules.set(r.ruleKey, JSON.parse(JSON.stringify(r.rule)) as RuleConfig);
        }
      } finally {
        db.close();
      }
    } catch {
      // Safe memory fallback
    }
    return Array.from(merged.values());
  }

  async function persistCustomRule(rule: RuleConfig): Promise<void> {
    const key = customRuleKey(rule.ruleId, rule.scope);
    const copy = JSON.parse(JSON.stringify(rule)) as RuleConfig;
    memoryCustomRules.set(key, copy);
    const idb = resolveIdb(options.indexedDB);
    if (!idb) return;
    try {
      const db = await openTemplateDb(idb, options.dbName);
      try {
        const tx = db.transaction([CUSTOM_RULES_STORE], 'readwrite');
        tx.objectStore(CUSTOM_RULES_STORE).put({ ruleKey: key, rule: copy });
        await idbTx(tx);
      } finally {
        db.close();
      }
    } catch {
      // Safe memory fallback
    }
  }

  return {
    async listTemplates(filter = {}) {
      const all = await readAllTemplatesFromStore();
      const filtered = all.filter((t) => {
        if (!filter.includeDeprecated && t.deprecated) return false;
        if (filter.scope && t.templateScope !== filter.scope) return false;
        if (
          filter.tenantId &&
          t.templateScope === 'tenant' &&
          t.tenantId !== filter.tenantId
        ) {
          return false;
        }
        if (filter.category && t.category !== filter.category) return false;
        if (
          filter.columnType &&
          !t.allowedColumnTypes.includes(filter.columnType as RuleTemplate['allowedColumnTypes'][number])
        ) {
          return false;
        }
        return true;
      });

      if (filter.includeAllVersions) {
        return filtered
          .map(cloneTemplate)
          .sort((a, b) =>
            a.templateId === b.templateId
              ? compareSemver(b.version, a.version)
              : a.templateId.localeCompare(b.templateId)
          );
      }

      const latestById = new Map<string, RuleTemplate>();
      for (const tpl of filtered) {
        const current = latestById.get(tpl.templateId);
        if (!current || compareSemver(tpl.version, current.version) > 0) {
          latestById.set(tpl.templateId, tpl);
        }
      }
      return Array.from(latestById.values())
        .map(cloneTemplate)
        .sort((a, b) => a.templateId.localeCompare(b.templateId));
    },

    async getTemplate(templateId, version) {
      const all = await readAllTemplatesFromStore();
      const matches = all.filter((t) => t.templateId === templateId.trim());
      if (matches.length === 0) return null;
      if (version) {
        const exact = matches.find((t) => t.version === version.trim());
        return exact ? cloneTemplate(exact) : null;
      }
      const nonDeprecated = matches.filter((t) => !t.deprecated);
      const pool = nonDeprecated.length > 0 ? nonDeprecated : matches;
      pool.sort((a, b) => compareSemver(b.version, a.version));
      return cloneTemplate(pool[0]);
    },

    async createTemplateVersion(input) {
      const tid = input.templateId.trim();
      if (!tid) throw new Error('templateId must be a non-empty string.');
      const cat = getCategory(input.category);
      if (!cat) throw new Error(`Unknown rule category "${input.category}".`);

      const scope: RuleTemplateScope = input.templateScope ?? (input.tenantId ? 'tenant' : 'global');
      if (scope === 'tenant' && !input.tenantId?.trim()) {
        throw new Error('tenantId is required for tenant-scoped templates.');
      }

      const all = await readAllTemplatesFromStore();
      const existingVersions = all.filter((t) => t.templateId === tid);
      if (existingVersions.some((t) => t.builtIn)) {
        throw new Error(`Cannot overwrite built-in global template "${tid}".`);
      }

      let version = input.version?.trim();
      if (!version) {
        if (existingVersions.length === 0) {
          version = '1.0.0';
        } else {
          existingVersions.sort((a, b) => compareSemver(b.version, a.version));
          const latestParts = existingVersions[0].version.split('.').map((n) => parseInt(n, 10) || 0);
          version = `${latestParts[0] ?? 1}.${(latestParts[1] ?? 0) + 1}.0`;
        }
      }

      if (existingVersions.some((t) => t.version === version)) {
        throw new Error(
          `Template "${tid}" version "${version}" already exists and versions are immutable.`
        );
      }

      const now = nowFn();
      const template: RuleTemplate = {
        templateId: tid,
        version,
        name: input.name.trim(),
        description: input.description.trim(),
        category: input.category,
        templateScope: scope,
        tenantId: scope === 'tenant' ? input.tenantId?.trim() : undefined,
        builtIn: false,
        deprecated: false,
        allowedColumnTypes: [...input.allowedColumnTypes],
        defaultParams: JSON.parse(JSON.stringify(input.defaultParams ?? {})) as Record<string, unknown>,
        defaultSeverity: input.defaultSeverity ?? cat.defaultSeverity,
        defaultPriority: input.defaultPriority ?? cat.order * 10,
        parameterSchemas: input.parameterSchemas
          ? [...input.parameterSchemas]
          : [...cat.parameterSchemas],
        tags: input.tags ? [...input.tags] : [input.category],
        createdAt: now,
        updatedAt: now,
      };

      await persistTemplateRecord(template);
      return cloneTemplate(template);
    },

    async deprecateTemplateVersion(templateId, version, reason = 'Superseded by newer version') {
      const all = await readAllTemplatesFromStore();
      const target = all.find(
        (t) => t.templateId === templateId.trim() && t.version === version.trim()
      );
      if (!target) {
        throw new Error(`Template "${templateId}@${version}" not found.`);
      }
      if (target.builtIn) {
        throw new Error(`Built-in global template "${templateId}" cannot be deprecated.`);
      }
      const updated: RuleTemplate = {
        ...cloneTemplate(target),
        deprecated: true,
        deprecationReason: reason,
        updatedAt: nowFn(),
      };
      await persistTemplateRecord(updated);
      return cloneTemplate(updated);
    },

    async instantiateTemplate(request) {
      const tpl = await this.getTemplate(request.templateId, request.version);
      if (!tpl) {
        const dummy: RuleTemplate = {
          templateId: request.templateId,
          version: request.version ?? '0.0.0',
          name: 'Missing Template',
          description: '',
          category: 'formatting',
          templateScope: 'global',
          builtIn: false,
          deprecated: false,
          allowedColumnTypes: [],
          defaultParams: {},
          defaultSeverity: 'invalid',
          defaultPriority: 100,
          parameterSchemas: [],
          tags: [],
          createdAt: nowFn(),
          updatedAt: nowFn(),
        };
        const err = {
          code: 'TEMPLATE_NOT_FOUND',
          field: 'templateId',
          message: `Template "${request.templateId}"${request.version ? `@${request.version}` : ''} was not found.`,
        };
        return {
          success: false,
          template: dummy,
          validation: {
            ruleId: request.ruleId,
            isValid: false,
            canEnable: false,
            canExecute: false,
            errors: [
              {
                severity: 'error',
                code: err.code,
                fieldPath: err.field,
                ruleId: request.ruleId,
                message: err.message,
                suggestedFix: 'Select an active registered rule template.',
              },
            ],
            warnings: [],
            findings: [],
          },
          errors: [err],
        };
      }

      const errors: Array<{ code: string; field: string; message: string }> = [];

      // Tenant isolation check
      const targetTenant = request.scope.tenantId?.trim() || 'default';
      if (tpl.templateScope === 'tenant' && tpl.tenantId !== targetTenant) {
        errors.push({
          code: 'TENANT_SCOPE_VIOLATION',
          field: 'scope.tenantId',
          message: `Tenant template "${tpl.templateId}" belongs to tenant "${tpl.tenantId}" and cannot be instantiated in tenant "${targetTenant}".`,
        });
      }

      const mergedParams: Record<string, unknown> = {
        ...JSON.parse(JSON.stringify(tpl.defaultParams)),
        ...JSON.parse(JSON.stringify(request.paramOverrides ?? {})),
      };

      // Validate overrides against template parameterSchemas
      for (const spec of tpl.parameterSchemas) {
        const paramErr = validateParamOverrideValue(spec.name, mergedParams[spec.name], spec);
        if (paramErr) errors.push(paramErr);
      }

      // Verify target column types against template's stricter allowedColumnTypes
      if (request.schemaContext) {
        for (const col of request.targetFields) {
          if (col === '*') continue;
          const colDesc = request.schemaContext.columns.find((c) => c.column === col);
          if (
            colDesc &&
            tpl.allowedColumnTypes.length > 0 &&
            (!tpl.allowedColumnTypes.includes(colDesc.dataType) ||
              !isCategoryCompatibleWithType(tpl.category, colDesc.dataType))
          ) {
            errors.push({
              code: 'TEMPLATE_COLUMN_TYPE_INCOMPATIBLE',
              field: 'targetFields',
              message: `Template "${tpl.templateId}" does not support column "${col}" of type "${colDesc.dataType}". Allowed: [${tpl.allowedColumnTypes.join(', ')}].`,
            });
          }
        }
      }

      const now = nowFn();
      const candidateRule: RuleConfig = {
        ruleId: request.ruleId.trim(),
        category: tpl.category,
        name: request.name?.trim() || tpl.name,
        description: tpl.description,
        targetFields: [...request.targetFields],
        params: mergedParams,
        enabled: request.enabled ?? true,
        priority: request.priority ?? tpl.defaultPriority,
        severity: request.severity ?? tpl.defaultSeverity,
        scope: {
          tenantId: targetTenant,
          datasetId: request.scope.datasetId?.trim() || '*',
          schemaVersion: request.scope.schemaVersion?.trim() || '*',
        },
        dependsOn: request.dependsOn,
        tags: [...tpl.tags, `template:${tpl.templateId}@${tpl.version}`],
        createdAt: now,
        updatedAt: now,
      };

      const validation = validateRuleConfig(candidateRule, request.schemaContext);
      for (const e of validation.errors) {
        errors.push({ code: e.code, field: e.fieldPath, message: e.message });
      }

      if (errors.length > 0) {
        return {
          success: false,
          template: tpl,
          validation,
          errors,
        };
      }

      if (request.persist && options.configService) {
        await options.configService.createRule(
          {
            ruleId: candidateRule.ruleId,
            category: candidateRule.category,
            name: candidateRule.name,
            description: candidateRule.description,
            targetFields: candidateRule.targetFields,
            params: candidateRule.params,
            enabled: candidateRule.enabled,
            priority: candidateRule.priority,
            severity: candidateRule.severity,
            scope: candidateRule.scope,
            dependsOn: candidateRule.dependsOn,
            tags: candidateRule.tags,
          },
          {
            actor: request.actor ?? 'system',
            reason: request.reason ?? `Instantiated template ${tpl.templateId}@${tpl.version}`,
          }
        );
      }

      await auditLogger.recordAuditEvent({
        eventType: 'template_instantiated',
        scope: candidateRule.scope,
        ruleId: candidateRule.ruleId,
        actor: request.actor ?? 'system',
        severity: 'info',
        message: `Instantiated template "${tpl.templateId}@${tpl.version}" as rule "${candidateRule.ruleId}".`,
        metadata: {
          templateId: tpl.templateId,
          templateVersion: tpl.version,
          category: candidateRule.category,
        },
      });

      return {
        success: true,
        template: tpl,
        rule: candidateRule,
        validation,
        errors: [],
      };
    },

    validateCustomRule(request) {
      const payloadCheck = validateCustomRuleDefinitionPayload(request.definition);
      const errors = [...payloadCheck.errors];
      const category = mapCustomKindToCategory(request.definition.kind);
      const now = nowFn();

      const candidateParams: Record<string, unknown> = {
        customRule: JSON.parse(JSON.stringify(request.definition)),
      };
      if (request.definition.kind === 'lookup_mapping') {
        candidateParams.aliasMap = JSON.parse(JSON.stringify(request.definition.aliasMap ?? {}));
        candidateParams.caseInsensitive = request.definition.caseInsensitive ?? true;
        candidateParams.fallbackPolicy = request.definition.fallbackPolicy ?? 'keep';
        if (request.definition.defaultValue !== undefined) {
          candidateParams.defaultValue = request.definition.defaultValue;
        }
      }

      const candidateRule: RuleConfig = {
        ruleId: request.ruleId.trim(),
        category,
        name: request.name.trim(),
        description: request.description?.trim(),
        targetFields: [...request.targetFields],
        params: candidateParams,
        enabled: request.enabled ?? true,
        priority: request.priority ?? 45,
        severity: request.severity ?? 'invalid',
        scope: {
          tenantId: request.scope.tenantId?.trim() || 'default',
          datasetId: request.scope.datasetId?.trim() || '*',
          schemaVersion: request.scope.schemaVersion?.trim() || '*',
        },
        tags: ['custom_rule', request.definition.kind],
        createdAt: now,
        updatedAt: now,
      };

      const validation = validateRuleConfig(candidateRule, request.schemaContext);
      for (const e of validation.errors) {
        if (!errors.some((x) => x.code === e.code && x.field === e.fieldPath)) {
          errors.push({ code: e.code, field: e.fieldPath, message: e.message });
        }
      }

      if (errors.length > 0) {
        return {
          valid: false,
          safetyReport: payloadCheck.safetyReport,
          validation,
          errors,
        };
      }

      return {
        valid: true,
        rule: candidateRule,
        safetyReport: payloadCheck.safetyReport,
        validation,
        errors: [],
      };
    },

    async createCustomRule(request) {
      const outcome = this.validateCustomRule(request);
      if (!outcome.valid || !outcome.rule) {
        await auditLogger.recordAuditEvent({
          eventType: 'validation_rejection',
          scope: request.scope,
          ruleId: request.ruleId,
          actor: request.actor ?? 'system',
          severity: 'error',
          message: `Rejected unsafe or invalid custom rule "${request.ruleId}": ${outcome.errors[0]?.message ?? 'validation failed'}.`,
          metadata: { errorCount: outcome.errors.length },
        });
        return outcome;
      }

      await persistCustomRule(outcome.rule);

      if (request.persist && options.configService) {
        await options.configService.createRule(
          {
            ruleId: outcome.rule.ruleId,
            category: outcome.rule.category,
            name: outcome.rule.name,
            description: outcome.rule.description,
            targetFields: outcome.rule.targetFields,
            params: outcome.rule.params,
            enabled: outcome.rule.enabled,
            priority: outcome.rule.priority,
            severity: outcome.rule.severity,
            scope: outcome.rule.scope,
            tags: outcome.rule.tags,
          },
          {
            actor: request.actor ?? 'system',
            reason: request.reason ?? `Created custom rule (${request.definition.kind})`,
          }
        );
      }

      await auditLogger.recordAuditEvent({
        eventType: 'custom_rule_created',
        scope: outcome.rule.scope,
        ruleId: outcome.rule.ruleId,
        actor: request.actor ?? 'system',
        severity: 'info',
        message: `Created custom rule "${outcome.rule.ruleId}" (${request.definition.kind}).`,
        metadata: { kind: request.definition.kind, category: outcome.rule.category },
      });

      return outcome;
    },

    async listCustomRules(scope) {
      const all = await readAllCustomRulesFromStore();
      if (!scope) return all;
      const t = scope.tenantId?.trim() || 'default';
      const d = scope.datasetId?.trim() || '*';
      return all.filter(
        (r) =>
          (r.scope.tenantId ?? 'default') === t &&
          (d === '*' || (r.scope.datasetId ?? '*') === d)
      );
    },

    async getCustomRule(ruleId, scope) {
      const key = customRuleKey(ruleId, scope);
      const mem = memoryCustomRules.get(key);
      if (mem) return JSON.parse(JSON.stringify(mem)) as RuleConfig;
      const all = await readAllCustomRulesFromStore();
      const found = all.find(
        (r) =>
          r.ruleId === ruleId.trim() &&
          (!scope?.tenantId || (r.scope.tenantId ?? 'default') === scope.tenantId)
      );
      return found ?? null;
    },
  };
}
