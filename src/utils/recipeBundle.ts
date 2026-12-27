import type {
  CleaningRuleConfig,
  ColumnDataType,
  ColumnSchemaRule,
  DateDisambiguation,
  RuleRecipePreset,
  TextCasingMode,
} from '../types/pipeline';
import { computeSha256FromText } from './hash';
import {
  type RuleConfig,
  type SchemaValidationContext,
  validateRuleConfig,
  validateSafeRegexPattern,
} from './rulesEngine';

export const RECIPE_BUNDLE_FORMAT = 'cleandata-recipe' as const;
export const RECIPE_BUNDLE_SCHEMA_VERSION = '1.0.0' as const;
export const MAX_RECIPE_IMPORT_BYTES = 2 * 1024 * 1024; // 2 MB safety cap

const VALID_DATE_POLICIES: readonly DateDisambiguation[] = [
  'strict_quarantine',
  'dmy',
  'mdy',
];

const VALID_COLUMN_TYPES: readonly ColumnDataType[] = [
  'string',
  'number',
  'integer',
  'date',
  'boolean',
  'email',
];

const VALID_CASING_MODES: readonly TextCasingMode[] = [
  'none',
  'title_case',
  'upper_case',
  'lower_case',
];

const FORBIDDEN_RAW_DATA_KEYS = new Set([
  'rows',
  'rawRows',
  'rawCsvText',
  'processedRows',
  'cleanedRows',
  'quarantinedRows',
  'workbookBuffer',
  'originalValues',
  'cleanedValues',
]);

const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export interface RecipeTemplateEntry {
  templateId: string;
  name: string;
  description?: string;
  ruleConfig: RuleConfig;
}

export interface RecipeBundleMetadata {
  name: string;
  description?: string;
  author?: string;
  tags?: string[];
  ruleConfigs?: readonly RuleConfig[];
  customTemplates?: readonly RecipeTemplateEntry[];
  exportedAt?: string;
}

export interface RecipeSchemaColumnSnapshot {
  column: string;
  expectedType: ColumnDataType;
  required: boolean;
  unique: boolean;
  min?: number;
  max?: number;
  allowNegative?: boolean;
  allowedValues?: string[];
  pattern?: string;
  casingMode: TextCasingMode;
  trimWhitespace: boolean;
}

export interface CleaningRecipeBundle {
  format: typeof RECIPE_BUNDLE_FORMAT;
  schemaVersion: typeof RECIPE_BUNDLE_SCHEMA_VERSION;
  exportedAt: string;
  metadata: {
    name: string;
    description?: string;
    author?: string;
    tags: string[];
    sourceRuleVersion: string;
  };
  rules: CleaningRuleConfig;
  ruleConfigs: RuleConfig[];
  customTemplates: RecipeTemplateEntry[];
  expectedColumns: RecipeSchemaColumnSnapshot[];
  recipeChecksumSha256: string;
}

export interface ColumnCompatibilityMatch {
  column: string;
  expectedType: ColumnDataType;
  activeType: ColumnDataType;
}

export interface ColumnCompatibilityMismatch {
  column: string;
  expectedType: ColumnDataType;
  activeType: ColumnDataType;
  reason: string;
}

export interface RecipeCompatibilityReport {
  matchedColumns: ColumnCompatibilityMatch[];
  missingColumns: Array<{ column: string; expectedType?: ColumnDataType; source: 'schema' | 'primaryKey' | 'ruleConfig' }>;
  typeMismatchedColumns: ColumnCompatibilityMismatch[];
  extraDatasetColumns: string[];
  isFullyCompatible: boolean;
}

export interface RejectedRecipeRule {
  ruleId: string;
  source: 'ruleConfigs' | 'customTemplates';
  reasons: string[];
}

export interface RecipeImportPlan {
  valid: boolean;
  canApply: boolean;
  errors: string[];
  warnings: string[];
  checksumStatus: 'verified' | 'mismatch' | 'missing';
  expectedChecksum?: string;
  computedChecksum?: string;
  isLegacyPreset: boolean;
  bundle: CleaningRecipeBundle | null;
  compatibility: RecipeCompatibilityReport;
  rejectedRules: RejectedRecipeRule[];
  validatedRuleConfigs: RuleConfig[];
  validatedTemplates: RecipeTemplateEntry[];
  suggestedPreset: RuleRecipePreset | null;
}

function stableSortValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stableSortValue);
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      if (FORBIDDEN_PROTO_KEYS.has(key)) continue;
      if (record[key] !== undefined) {
        sorted[key] = stableSortValue(record[key]);
      }
    }
    return sorted;
  }
  return value;
}

export function canonicalizeRecipePayload(
  payload: Omit<CleaningRecipeBundle, 'recipeChecksumSha256'>
): string {
  return JSON.stringify(stableSortValue(payload));
}

function hasForbiddenKeysDeep(value: unknown, depth = 0): string | null {
  if (depth > 12 || !value || typeof value !== 'object') return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = hasForbiddenKeysDeep(item, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  for (const key of Object.keys(value as Record<string, unknown>)) {
    if (FORBIDDEN_PROTO_KEYS.has(key)) {
      return `Forbidden prototype-pollution key "${key}" detected.`;
    }
    if (depth <= 2 && FORBIDDEN_RAW_DATA_KEYS.has(key)) {
      return `Recipe bundles must not contain raw dataset data ("${key}").`;
    }
    const nested = hasForbiddenKeysDeep((value as Record<string, unknown>)[key], depth + 1);
    if (nested) return nested;
  }
  return null;
}

function sanitizeCleaningRules(rules: CleaningRuleConfig): CleaningRuleConfig {
  return {
    version: String(rules.version ?? 'v1.0.0').trim() || 'v1.0.0',
    label: String(rules.label ?? 'Imported Recipe').trim() || 'Imported Recipe',
    trimWhitespace: Boolean(rules.trimWhitespace),
    normalizeNullTokens: Boolean(rules.normalizeNullTokens),
    normalizeTextCasing: Boolean(rules.normalizeTextCasing),
    parseUnambiguousDates: Boolean(rules.parseUnambiguousDates),
    dateDisambiguation: VALID_DATE_POLICIES.includes(rules.dateDisambiguation)
      ? rules.dateDisambiguation
      : 'strict_quarantine',
    deduplicateExactRows: Boolean(rules.deduplicateExactRows),
    quarantineDuplicateKeys: Boolean(rules.quarantineDuplicateKeys),
    primaryKeyColumn: String(rules.primaryKeyColumn ?? ''),
    autoFixOcrDigits: Boolean(rules.autoFixOcrDigits),
    quarantineOutOfRange: Boolean(rules.quarantineOutOfRange),
    quarantineMissingRequired: Boolean(rules.quarantineMissingRequired),
    quarantineMissingOptional: Boolean(rules.quarantineMissingOptional),
    detectOutliersIqr: Boolean(rules.detectOutliersIqr),
  };
}

function sanitizeSchemaSnapshot(
  schemaSnapshot: readonly ColumnSchemaRule[]
): RecipeSchemaColumnSnapshot[] {
  return [...schemaSnapshot]
    .filter((col) => col && typeof col.column === 'string' && col.column.trim().length > 0)
    .map((col) => {
      const entry: RecipeSchemaColumnSnapshot = {
        column: col.column.trim(),
        expectedType: VALID_COLUMN_TYPES.includes(col.expectedType) ? col.expectedType : 'string',
        required: Boolean(col.required),
        unique: Boolean(col.unique),
        casingMode: VALID_CASING_MODES.includes(col.casingMode) ? col.casingMode : 'none',
        trimWhitespace: Boolean(col.trimWhitespace),
      };
      if (typeof col.min === 'number' && Number.isFinite(col.min)) entry.min = col.min;
      if (typeof col.max === 'number' && Number.isFinite(col.max)) entry.max = col.max;
      if (typeof col.allowNegative === 'boolean') entry.allowNegative = col.allowNegative;
      if (Array.isArray(col.allowedValues)) {
        entry.allowedValues = col.allowedValues.map((v) => String(v));
      }
      if (typeof col.pattern === 'string' && col.pattern.length > 0) {
        entry.pattern = col.pattern;
      }
      return entry;
    })
    .sort((a, b) => a.column.localeCompare(b.column));
}

/**
 * Exports a deterministic, schema-versioned `.cleandata.json` cleaning recipe bundle
 * containing active rules, optional RuleConfig entries & custom templates, expected column
 * types, and a SHA-256 recipe checksum. Zero raw dataset rows or PII are included.
 */
export async function exportCleaningRecipe(
  rules: CleaningRuleConfig,
  schemaSnapshot: readonly ColumnSchemaRule[],
  metadata: Partial<RecipeBundleMetadata> = {}
): Promise<CleaningRecipeBundle> {
  const sanitizedRules = sanitizeCleaningRules(rules);
  const expectedColumns = sanitizeSchemaSnapshot(schemaSnapshot);

  const ruleConfigs: RuleConfig[] = Array.isArray(metadata.ruleConfigs)
    ? metadata.ruleConfigs.map((rc) => ({ ...rc }))
    : [];

  const customTemplates: RecipeTemplateEntry[] = Array.isArray(metadata.customTemplates)
    ? metadata.customTemplates.map((tpl) => ({
        templateId: String(tpl.templateId),
        name: String(tpl.name),
        description: tpl.description ? String(tpl.description) : undefined,
        ruleConfig: { ...tpl.ruleConfig },
      }))
    : [];

  const cleanTags = Array.isArray(metadata.tags)
    ? Array.from(new Set(metadata.tags.map((t) => String(t).trim()).filter(Boolean))).sort()
    : [];

  const payloadWithoutChecksum: Omit<CleaningRecipeBundle, 'recipeChecksumSha256'> = {
    format: RECIPE_BUNDLE_FORMAT,
    schemaVersion: RECIPE_BUNDLE_SCHEMA_VERSION,
    exportedAt: metadata.exportedAt ?? new Date().toISOString(),
    metadata: {
      name: (metadata.name ?? sanitizedRules.label) || sanitizedRules.version,
      ...(metadata.description ? { description: metadata.description.trim() } : {}),
      ...(metadata.author ? { author: metadata.author.trim() } : {}),
      tags: cleanTags,
      sourceRuleVersion: sanitizedRules.version,
    },
    rules: sanitizedRules,
    ruleConfigs,
    customTemplates,
    expectedColumns,
  };

  const canonical = canonicalizeRecipePayload(payloadWithoutChecksum);
  const recipeChecksumSha256 = await computeSha256FromText(canonical);

  return {
    ...payloadWithoutChecksum,
    recipeChecksumSha256,
  };
}

export function serializeCleaningRecipe(bundle: CleaningRecipeBundle): string {
  return JSON.stringify(stableSortValue(bundle), null, 2);
}

export function buildRecipeFileName(bundle: CleaningRecipeBundle): string {
  const safeBase = bundle.metadata.sourceRuleVersion
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '') || 'recipe';
  return `cleandata_${safeBase}.cleandata.json`;
}

function validateCleaningRuleShape(raw: unknown, errors: string[]): CleaningRuleConfig | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    errors.push('Missing or invalid "rules" configuration object.');
    return null;
  }
  const r = raw as Record<string, unknown>;
  if (typeof r.version !== 'string' || r.version.trim().length === 0) {
    errors.push('Rule config must include a non-empty string "version".');
  }
  if (
    r.dateDisambiguation !== undefined &&
    !VALID_DATE_POLICIES.includes(r.dateDisambiguation as DateDisambiguation)
  ) {
    errors.push(`Unsupported dateDisambiguation policy "${String(r.dateDisambiguation)}".`);
  }

  const boolKeys: Array<keyof CleaningRuleConfig> = [
    'trimWhitespace',
    'normalizeNullTokens',
    'normalizeTextCasing',
    'parseUnambiguousDates',
    'deduplicateExactRows',
    'quarantineDuplicateKeys',
    'autoFixOcrDigits',
    'quarantineOutOfRange',
    'quarantineMissingRequired',
    'quarantineMissingOptional',
    'detectOutliersIqr',
  ];

  for (const key of boolKeys) {
    if (r[key] !== undefined && typeof r[key] !== 'boolean') {
      errors.push(`Rule field "${key}" must be a boolean.`);
    }
  }

  if (r.primaryKeyColumn !== undefined && typeof r.primaryKeyColumn !== 'string') {
    errors.push('Rule field "primaryKeyColumn" must be a string.');
  }

  if (errors.length > 0) return null;
  return sanitizeCleaningRules(raw as CleaningRuleConfig);
}

function computeCompatibility(
  expectedColumns: readonly RecipeSchemaColumnSnapshot[],
  rules: CleaningRuleConfig,
  ruleConfigs: readonly RuleConfig[],
  activeSchemaContext?: SchemaValidationContext
): RecipeCompatibilityReport {
  const matchedColumns: ColumnCompatibilityMatch[] = [];
  const missingColumns: RecipeCompatibilityReport['missingColumns'] = [];
  const typeMismatchedColumns: ColumnCompatibilityMismatch[] = [];
  const extraDatasetColumns: string[] = [];

  if (!activeSchemaContext) {
    return {
      matchedColumns,
      missingColumns,
      typeMismatchedColumns,
      extraDatasetColumns,
      isFullyCompatible: true,
    };
  }

  const activeMap = new Map(activeSchemaContext.columns.map((c) => [c.column, c.dataType]));
  const expectedSet = new Set(expectedColumns.map((c) => c.column));
  const missingSet = new Set<string>();

  for (const expected of expectedColumns) {
    const activeType = activeMap.get(expected.column);
    if (!activeType) {
      missingColumns.push({
        column: expected.column,
        expectedType: expected.expectedType,
        source: 'schema',
      });
      missingSet.add(expected.column);
    } else if (activeType !== expected.expectedType) {
      // Allow integer <-> number note as mismatch so user explicitly reviews it
      typeMismatchedColumns.push({
        column: expected.column,
        expectedType: expected.expectedType,
        activeType,
        reason: `Recipe expects "${expected.expectedType}", active dataset column is "${activeType}".`,
      });
    } else {
      matchedColumns.push({
        column: expected.column,
        expectedType: expected.expectedType,
        activeType,
      });
    }
  }

  if (rules.primaryKeyColumn && !activeMap.has(rules.primaryKeyColumn) && !missingSet.has(rules.primaryKeyColumn)) {
    missingColumns.push({
      column: rules.primaryKeyColumn,
      source: 'primaryKey',
    });
    missingSet.add(rules.primaryKeyColumn);
  }

  for (const rc of ruleConfigs) {
    for (const field of rc.targetFields ?? []) {
      if (field === '*' || activeMap.has(field) || missingSet.has(field)) continue;
      missingColumns.push({
        column: field,
        source: 'ruleConfig',
      });
      missingSet.add(field);
    }
  }

  for (const col of activeSchemaContext.columns) {
    if (!expectedSet.has(col.column)) {
      extraDatasetColumns.push(col.column);
    }
  }

  return {
    matchedColumns,
    missingColumns,
    typeMismatchedColumns,
    extraDatasetColumns,
    isFullyCompatible: missingColumns.length === 0 && typeMismatchedColumns.length === 0,
  };
}

/**
 * Validates and builds a previewable import plan for a `.cleandata.json` recipe bundle
 * (or legacy RuleRecipePreset JSON) against the currently active dataset schema context.
 * Rejects malformed payloads, raw dataset embeds, checksum tampering, and unsafe rule configs.
 */
export async function importCleaningRecipe(
  jsonText: string,
  activeSchemaContext?: SchemaValidationContext
): Promise<RecipeImportPlan> {
  const emptyCompat: RecipeCompatibilityReport = {
    matchedColumns: [],
    missingColumns: [],
    typeMismatchedColumns: [],
    extraDatasetColumns: [],
    isFullyCompatible: false,
  };

  const fail = (
    errors: string[],
    partial: Partial<RecipeImportPlan> = {}
  ): RecipeImportPlan => ({
    valid: false,
    canApply: false,
    errors,
    warnings: partial.warnings ?? [],
    checksumStatus: partial.checksumStatus ?? 'missing',
    expectedChecksum: partial.expectedChecksum,
    computedChecksum: partial.computedChecksum,
    isLegacyPreset: partial.isLegacyPreset ?? false,
    bundle: partial.bundle ?? null,
    compatibility: partial.compatibility ?? emptyCompat,
    rejectedRules: partial.rejectedRules ?? [],
    validatedRuleConfigs: partial.validatedRuleConfigs ?? [],
    validatedTemplates: partial.validatedTemplates ?? [],
    suggestedPreset: null,
  });

  if (typeof jsonText !== 'string' || jsonText.trim().length === 0) {
    return fail(['Recipe file is empty.']);
  }
  const byteLength = new TextEncoder().encode(jsonText).byteLength;
  if (byteLength > MAX_RECIPE_IMPORT_BYTES) {
    return fail([`Recipe file exceeds the maximum allowed size of ${MAX_RECIPE_IMPORT_BYTES / (1024 * 1024)} MB.`]);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    return fail([`Invalid JSON syntax: ${err instanceof Error ? err.message : 'parse error'}`]);
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return fail(['Recipe payload must be a JSON object.']);
  }

  const forbiddenHit = hasForbiddenKeysDeep(parsed);
  if (forbiddenHit) {
    return fail([forbiddenHit]);
  }

  const obj = parsed as Record<string, unknown>;
  const isLegacyPreset = obj.format !== RECIPE_BUNDLE_FORMAT;
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!isLegacyPreset && obj.schemaVersion !== RECIPE_BUNDLE_SCHEMA_VERSION) {
    errors.push(
      `Unsupported recipe schemaVersion "${String(obj.schemaVersion ?? 'unknown')}". Expected "${RECIPE_BUNDLE_SCHEMA_VERSION}".`
    );
  }

  const ruleErrors: string[] = [];
  const sanitizedRules = validateCleaningRuleShape(obj.rules, ruleErrors);
  errors.push(...ruleErrors);
  if (!sanitizedRules || errors.length > 0) {
    return fail(errors, { isLegacyPreset, warnings });
  }

  const rawSchema = Array.isArray(obj.expectedColumns)
    ? obj.expectedColumns
    : Array.isArray(obj.schema)
    ? obj.schema
    : [];

  const expectedColumns = sanitizeSchemaSnapshot(rawSchema as ColumnSchemaRule[]);

  // Validate regex patterns inside expectedColumns for ReDoS safety
  for (const col of expectedColumns) {
    if (col.pattern) {
      const regexCheck = validateSafeRegexPattern(col.pattern);
      if (!regexCheck.safe) {
        errors.push(`Unsafe regex pattern on column "${col.column}": ${regexCheck.reason}`);
      }
    }
  }

  // Validate ruleConfigs via existing rulesEngine.validateRuleConfig
  const rawRuleConfigs = Array.isArray(obj.ruleConfigs) ? (obj.ruleConfigs as RuleConfig[]) : [];
  const validatedRuleConfigs: RuleConfig[] = [];
  const rejectedRules: RejectedRecipeRule[] = [];

  for (const rc of rawRuleConfigs) {
    if (!rc || typeof rc !== 'object') {
      rejectedRules.push({
        ruleId: 'unknown',
        source: 'ruleConfigs',
        reasons: ['Malformed rule configuration entry.'],
      });
      continue;
    }
    // Validate rule structure & safety independent of missing columns first
    const baseValidation = validateRuleConfig(rc);
    if (!baseValidation.isValid) {
      rejectedRules.push({
        ruleId: rc.ruleId || 'unknown',
        source: 'ruleConfigs',
        reasons: baseValidation.errors.map((e) => e.message),
      });
      continue;
    }
    if (activeSchemaContext) {
      const ctxValidation = validateRuleConfig(rc, activeSchemaContext);
      if (!ctxValidation.isValid) {
        const schemaOnlyWarnings = ctxValidation.errors.every(
          (e) => e.code === 'UNKNOWN_COLUMN' || e.code === 'MISSING_COLUMN' || e.code === 'TYPE_INCOMPATIBLE'
        );
        if (!schemaOnlyWarnings) {
          rejectedRules.push({
            ruleId: rc.ruleId || 'unknown',
            source: 'ruleConfigs',
            reasons: ctxValidation.errors.map((e) => e.message),
          });
          continue;
        }
        warnings.push(
          `Rule "${rc.ruleId}" has schema compatibility notices: ${ctxValidation.errors.map((e) => e.message).join('; ')}`
        );
      }
    }
    validatedRuleConfigs.push(rc);
  }

  // Validate customTemplates via existing rulesEngine.validateRuleConfig
  const rawTemplates = Array.isArray(obj.customTemplates)
    ? (obj.customTemplates as RecipeTemplateEntry[])
    : [];
  const validatedTemplates: RecipeTemplateEntry[] = [];

  for (const tpl of rawTemplates) {
    if (!tpl || typeof tpl !== 'object' || !tpl.ruleConfig) {
      rejectedRules.push({
        ruleId: tpl?.templateId || 'unknown-template',
        source: 'customTemplates',
        reasons: ['Malformed custom template entry.'],
      });
      continue;
    }
    const baseValidation = validateRuleConfig(tpl.ruleConfig);
    if (!baseValidation.isValid) {
      rejectedRules.push({
        ruleId: tpl.ruleConfig.ruleId || tpl.templateId || 'unknown-template',
        source: 'customTemplates',
        reasons: baseValidation.errors.map((e) => e.message),
      });
      continue;
    }
    validatedTemplates.push(tpl);
  }

  if (rejectedRules.length > 0) {
    errors.push(
      `Rejected ${rejectedRules.length} unsafe or invalid rule${rejectedRules.length === 1 ? '' : 's'} during validation.`
    );
  }

  // Verify checksum on v1.0.0 bundles
  let checksumStatus: RecipeImportPlan['checksumStatus'] = 'missing';
  let expectedChecksum: string | undefined;
  let computedChecksum: string | undefined;

  if (!isLegacyPreset && typeof obj.recipeChecksumSha256 === 'string' && obj.recipeChecksumSha256.trim()) {
    expectedChecksum = obj.recipeChecksumSha256.trim().toLowerCase();
    const { recipeChecksumSha256: _ignored, ...rest } = obj;
    const canonical = canonicalizeRecipePayload(
      rest as Omit<CleaningRecipeBundle, 'recipeChecksumSha256'>
    );
    computedChecksum = await computeSha256FromText(canonical);
    if (computedChecksum === expectedChecksum) {
      checksumStatus = 'verified';
    } else {
      checksumStatus = 'mismatch';
      errors.push('Recipe checksum mismatch — file may have been modified or corrupted.');
    }
  } else if (isLegacyPreset) {
    warnings.push('Legacy preset JSON detected (no bundle checksum or version header).');
  } else {
    warnings.push('Recipe bundle does not include a recipeChecksumSha256 signature.');
  }

  const compatibility = computeCompatibility(
    expectedColumns,
    sanitizedRules,
    validatedRuleConfigs,
    activeSchemaContext
  );

  if (compatibility.missingColumns.length > 0) {
    warnings.push(
      `${compatibility.missingColumns.length} column${compatibility.missingColumns.length === 1 ? '' : 's'} referenced in the recipe are missing from the loaded dataset.`
    );
  }
  if (compatibility.typeMismatchedColumns.length > 0) {
    warnings.push(
      `${compatibility.typeMismatchedColumns.length} column${compatibility.typeMismatchedColumns.length === 1 ? '' : 's'} have a different data type than expected by the recipe.`
    );
  }

  const rawMeta = obj.metadata && typeof obj.metadata === 'object'
    ? (obj.metadata as Record<string, unknown>)
    : {};

  const recipeName =
    (typeof rawMeta.name === 'string' && rawMeta.name.trim()) ||
    (typeof obj.name === 'string' && obj.name.trim()) ||
    sanitizedRules.label ||
    sanitizedRules.version;

  const bundle: CleaningRecipeBundle = {
    format: RECIPE_BUNDLE_FORMAT,
    schemaVersion: RECIPE_BUNDLE_SCHEMA_VERSION,
    exportedAt:
      typeof obj.exportedAt === 'string'
        ? obj.exportedAt
        : typeof obj.savedAt === 'string'
        ? obj.savedAt
        : new Date().toISOString(),
    metadata: {
      name: recipeName,
      ...(typeof rawMeta.description === 'string' && rawMeta.description.trim()
        ? { description: rawMeta.description.trim() }
        : {}),
      ...(typeof rawMeta.author === 'string' && rawMeta.author.trim()
        ? { author: rawMeta.author.trim() }
        : {}),
      tags: Array.isArray(rawMeta.tags) ? rawMeta.tags.map(String) : [],
      sourceRuleVersion: sanitizedRules.version,
    },
    rules: sanitizedRules,
    ruleConfigs: validatedRuleConfigs,
    customTemplates: validatedTemplates,
    expectedColumns,
    recipeChecksumSha256: computedChecksum ?? '',
  };

  const valid = errors.length === 0;
  const suggestedPreset: RuleRecipePreset | null = valid
    ? {
        id: `recipe-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: recipeName,
        savedAt: new Date().toISOString(),
        rules: sanitizedRules,
        schema: expectedColumns.map((col) => ({ ...col })),
      }
    : null;

  return {
    valid,
    canApply: valid,
    errors,
    warnings,
    checksumStatus,
    expectedChecksum,
    computedChecksum,
    isLegacyPreset,
    bundle,
    compatibility,
    rejectedRules,
    validatedRuleConfigs,
    validatedTemplates,
    suggestedPreset,
  };
}
