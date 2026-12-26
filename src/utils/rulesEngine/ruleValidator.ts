import {
  getCategory,
  isCategoryCompatibleWithType,
} from './ruleCategoriesRegistry';
import {
  analyzeConflicts,
  validateRuleConfiguration,
} from './ruleConfigService';
import type {
  RuleValidationResult,
  RuleSetValidationResult,
  SchemaColumnDescriptor,
  SchemaDriftEntry,
  SchemaValidationContext,
  ValidationFinding,
} from './phase2Types';
import type { ConflictItem, RuleConfig, RuleDependency } from './types';
import type { CustomRuleDefinition } from './phase4Types';
import { validateCustomRuleDefinitionPayload } from './safeExpressionEngine';

function extractDepIds(dependsOn?: Array<string | RuleDependency>): string[] {
  if (!Array.isArray(dependsOn)) return [];
  const out: string[] = [];
  for (const dep of dependsOn) {
    if (typeof dep === 'string' && dep.trim()) out.push(dep.trim());
    else if (dep && typeof dep === 'object' && typeof dep.ruleId === 'string' && dep.ruleId.trim()) {
      out.push(dep.ruleId.trim());
    }
  }
  return Array.from(new Set(out));
}

function fieldsOverlap(a: readonly string[], b: readonly string[]): string[] {
  if (a.includes('*') || b.includes('*')) return ['*'];
  return a.filter((col) => b.includes(col));
}

function suggestFixForBaseCode(code: string, fieldPath: string): string {
  switch (code) {
    case 'INVALID_RULE_ID':
      return 'Provide a unique, non-empty ruleId string.';
    case 'UNKNOWN_CATEGORY':
      return 'Use one of the registered categories: formatting, missing_values, lookup_normalization, type_coercion, constraints, or deduplication.';
    case 'EMPTY_TARGET_FIELDS':
      return 'Specify at least one target column name or ["*"] in targetFields.';
    case 'UNSAFE_REGEX':
      return 'Simplify the regular expression to avoid nested quantifiers, repeated alternations, or exceeding 256 characters.';
    case 'CONTRADICTORY_BOUNDS':
      return 'Ensure minValue <= maxValue and minLength <= maxLength.';
    case 'MISSING_REQUIRED_PARAM':
      return `Provide a valid value for ${fieldPath}.`;
    default:
      return `Review and correct ${fieldPath}.`;
  }
}

function findColumnRenameTarget(
  column: string,
  schemaContext: SchemaValidationContext
): string | undefined {
  const byProp = schemaContext.columns.find((c) => c.renamedFrom === column);
  if (byProp) return byProp.column;
  const byDrift = schemaContext.driftEntries?.find(
    (d) => d.kind === 'renamed' && (d.previousColumn === column || d.column === column)
  );
  if (byDrift && byDrift.previousColumn === column) return byDrift.column;
  return undefined;
}

function findDriftEntry(
  column: string,
  schemaContext: SchemaValidationContext
): SchemaDriftEntry | undefined {
  return schemaContext.driftEntries?.find(
    (d) => d.column === column || d.previousColumn === column
  );
}

/**
 * Pure, deterministic pre-save / pre-enable / pre-run validator for a single RuleConfig.
 * Performs parameter/operator/regex safety checks, lookup/cross-field integrity checks,
 * and schema-column/type/drift validation against an optional SchemaValidationContext.
 */
export function validateRuleConfig(
  ruleConfig: RuleConfig,
  schemaContext?: SchemaValidationContext
): RuleValidationResult {
  const ruleId = typeof ruleConfig?.ruleId === 'string' ? ruleConfig.ruleId.trim() : '';
  const findings: ValidationFinding[] = [];

  // 1. Base category, targetFields, bounds, regex ReDoS, and schema param validation
  const base = validateRuleConfiguration(ruleConfig);
  for (const issue of base.issues) {
    findings.push({
      severity: issue.severity,
      code: issue.code,
      fieldPath: issue.field,
      ruleId: issue.ruleId ?? ruleId,
      message: issue.message,
      suggestedFix: suggestFixForBaseCode(issue.code, issue.field),
    });
  }

  // 2. Duplicate targetFields check
  if (Array.isArray(ruleConfig.targetFields)) {
    const trimmed = ruleConfig.targetFields.map((f) => String(f ?? '').trim()).filter(Boolean);
    if (new Set(trimmed).size !== trimmed.length) {
      findings.push({
        severity: 'warning',
        code: 'DUPLICATE_TARGET_FIELD',
        fieldPath: 'targetFields',
        ruleId,
        message: 'targetFields contains duplicate column entries.',
        suggestedFix: 'Deduplicate entries in targetFields.',
      });
    }
  }

  // 3. Category-specific integrity checks
  const params = ruleConfig.params && typeof ruleConfig.params === 'object' ? ruleConfig.params : {};
  const catDef = getCategory(ruleConfig.category);

  if (catDef?.id === 'lookup_normalization') {
    const aliasMap =
      params.aliasMap && typeof params.aliasMap === 'object' && !Array.isArray(params.aliasMap)
        ? (params.aliasMap as Record<string, unknown>)
        : {};
    const keys = Object.keys(aliasMap);
    if (keys.length === 0) {
      findings.push({
        severity: 'warning',
        code: 'EMPTY_LOOKUP_DICTIONARY',
        fieldPath: 'params.aliasMap',
        ruleId,
        message: 'Lookup aliasMap dictionary is empty.',
        suggestedFix: 'Add alias-to-canonical mappings in params.aliasMap.',
      });
    }

    const caseInsensitive = params.caseInsensitive !== false;
    if (caseInsensitive && keys.length > 1) {
      const seenLower = new Map<string, string>();
      for (const k of keys) {
        const lower = k.trim().toLowerCase();
        const mapped = String(aliasMap[k] ?? '');
        const existing = seenLower.get(lower);
        if (existing !== undefined && existing !== mapped) {
          findings.push({
            severity: 'error',
            code: 'LOOKUP_KEY_COLLISION',
            fieldPath: 'params.aliasMap',
            ruleId,
            message: `Case-insensitive lookup collision for key "${k}" mapping to conflicting values ("${existing}" vs "${mapped}").`,
            suggestedFix: 'Resolve conflicting aliasMap keys or set params.caseInsensitive = false.',
          });
          break;
        }
        seenLower.set(lower, mapped);
      }
    }

    if (params.fallbackPolicy === 'default' && String(params.defaultValue ?? '').trim() === '') {
      findings.push({
        severity: 'warning',
        code: 'EMPTY_FALLBACK_DEFAULT',
        fieldPath: 'params.defaultValue',
        ruleId,
        message: 'fallbackPolicy is "default" but defaultValue is blank.',
        suggestedFix: 'Set a non-empty params.defaultValue or change fallbackPolicy to "keep".',
      });
    }
  }

  if (catDef?.id === 'missing_values') {
    if (params.policy === 'fill_default' && String(params.fillValue ?? '') === '') {
      findings.push({
        severity: 'warning',
        code: 'EMPTY_FILL_VALUE',
        fieldPath: 'params.fillValue',
        ruleId,
        message: 'missing_values policy is "fill_default" with an empty fillValue.',
        suggestedFix: 'Provide a non-empty fillValue or use policy "standardize_empty".',
      });
    }
  }

  if (catDef?.id === 'constraints') {
    const compareCol = typeof params.crossFieldColumn === 'string' ? params.crossFieldColumn.trim() : '';
    if (compareCol) {
      if (
        Array.isArray(ruleConfig.targetFields) &&
        ruleConfig.targetFields.length === 1 &&
        ruleConfig.targetFields[0].trim() === compareCol
      ) {
        findings.push({
          severity: 'warning',
          code: 'SELF_CROSS_FIELD_COMPARE',
          fieldPath: 'params.crossFieldColumn',
          ruleId,
          message: `Cross-field comparison targets the same column "${compareCol}".`,
          suggestedFix: 'Reference a distinct comparison column in params.crossFieldColumn.',
        });
      }
    }
  }

  if (catDef?.id === 'deduplication') {
    if (Array.isArray(params.keyFields)) {
      const cleaned = params.keyFields.map((k) => String(k ?? '').trim());
      if (cleaned.some((k) => k.length === 0)) {
        findings.push({
          severity: 'error',
          code: 'INVALID_KEY_FIELDS',
          fieldPath: 'params.keyFields',
          ruleId,
          message: 'deduplication keyFields cannot contain empty column names.',
          suggestedFix: 'Remove blank strings from params.keyFields.',
        });
      }
    }
  }

  if (params.customRule !== undefined) {
    const customCheck = validateCustomRuleDefinitionPayload(
      params.customRule as CustomRuleDefinition
    );
    for (const err of customCheck.errors) {
      findings.push({
        severity: 'error',
        code: err.code,
        fieldPath: err.field,
        ruleId,
        message: err.message,
        suggestedFix: 'Fix the custom rule expression or transform to satisfy sandbox safety rules.',
      });
    }
  }

  // 4. Schema-snapshot & schema-comparison drift validation
  if (schemaContext) {
    const colMap = new Map<string, SchemaColumnDescriptor>(
      schemaContext.columns.map((c) => [c.column, c])
    );

    // Schema version drift check
    const ruleSchemaVer = ruleConfig.scope?.schemaVersion?.trim();
    if (
      ruleSchemaVer &&
      ruleSchemaVer !== '*' &&
      schemaContext.schemaVersion &&
      ruleSchemaVer !== schemaContext.schemaVersion
    ) {
      findings.push({
        severity: 'warning',
        code: 'SCHEMA_VERSION_DRIFT',
        fieldPath: 'scope.schemaVersion',
        ruleId,
        message: `Rule was authored for schema version "${ruleSchemaVer}", but active schema is "${schemaContext.schemaVersion}".`,
        suggestedFix: `Re-validate and update scope.schemaVersion to "${schemaContext.schemaVersion}".`,
      });
    }

    const columnsToVerify = new Set<string>();
    if (Array.isArray(ruleConfig.targetFields)) {
      for (const f of ruleConfig.targetFields) {
        const trimmed = String(f ?? '').trim();
        if (trimmed && trimmed !== '*') columnsToVerify.add(trimmed);
      }
    }
    if (catDef?.id === 'constraints' && typeof params.crossFieldColumn === 'string' && params.crossFieldColumn.trim()) {
      columnsToVerify.add(params.crossFieldColumn.trim());
    }
    if (catDef?.id === 'deduplication' && Array.isArray(params.keyFields)) {
      for (const kf of params.keyFields) {
        const trimmed = String(kf ?? '').trim();
        if (trimmed && trimmed !== '*') columnsToVerify.add(trimmed);
      }
    }

    for (const col of columnsToVerify) {
      const colDesc = colMap.get(col);
      if (!colDesc) {
        const renamedTo = findColumnRenameTarget(col, schemaContext);
        const drift = findDriftEntry(col, schemaContext);
        if (renamedTo) {
          findings.push({
            severity: 'error',
            code: 'RENAMED_TARGET_COLUMN',
            fieldPath: 'targetFields',
            ruleId,
            message: `Target column "${col}" was renamed to "${renamedTo}" in schema "${schemaContext.schemaVersion}".`,
            suggestedFix: `Update targetFields from "${col}" to "${renamedTo}".`,
          });
        } else {
          findings.push({
            severity: 'error',
            code: drift?.kind === 'removed' ? 'REMOVED_TARGET_COLUMN' : 'MISSING_TARGET_COLUMN',
            fieldPath: 'targetFields',
            ruleId,
            message: `Target column "${col}" does not exist in active schema "${schemaContext.schemaVersion}".`,
            suggestedFix: `Remove "${col}" or map targetFields to a column present in the active schema.`,
          });
        }
        continue;
      }

      // Check column type compatibility with rule category
      if (!isCategoryCompatibleWithType(ruleConfig.category, colDesc.dataType)) {
        findings.push({
          severity: 'error',
          code: 'INCOMPATIBLE_COLUMN_TYPE',
          fieldPath: 'targetFields',
          ruleId,
          message: `Category "${ruleConfig.category}" is incompatible with column "${col}" of type "${colDesc.dataType}".`,
          suggestedFix: `Change the rule category or retarget a compatible column.`,
        });
      }

      // Semantic type_coercion check against active column type
      if (catDef?.id === 'type_coercion') {
        const targetType = String(params.targetType ?? 'string');
        if (
          (colDesc.dataType === 'boolean' && (targetType === 'date' || targetType === 'datetime')) ||
          (colDesc.dataType === 'date' &&
            (targetType === 'integer' || targetType === 'float' || targetType === 'currency' || targetType === 'boolean'))
        ) {
          findings.push({
            severity: 'error',
            code: 'INCOMPATIBLE_COERCION_TARGET',
            fieldPath: 'params.targetType',
            ruleId,
            message: `Cannot coerce schema "${colDesc.dataType}" column "${col}" to "${targetType}".`,
            suggestedFix: `Align params.targetType with schema type "${colDesc.dataType}".`,
          });
        }
      }

      // Numeric bounds on non-numeric schema columns
      if (catDef?.id === 'constraints') {
        const hasNumBounds =
          (typeof params.minValue === 'number' && Number.isFinite(params.minValue)) ||
          (typeof params.maxValue === 'number' && Number.isFinite(params.maxValue));
        if (hasNumBounds && (colDesc.dataType === 'boolean' || colDesc.dataType === 'date')) {
          findings.push({
            severity: 'error',
            code: 'INCOMPATIBLE_CONSTRAINT_TYPE',
            fieldPath: 'params.minValue',
            ruleId,
            message: `Numeric bounds (minValue/maxValue) cannot validate "${colDesc.dataType}" column "${col}".`,
            suggestedFix: 'Remove minValue/maxValue or target a numeric column.',
          });
        }
      }

      // Nullability mismatch check for missing_values policies
      if (catDef?.id === 'missing_values' && colDesc.nullable === false) {
        const policy = String(params.policy ?? 'standardize_empty');
        if (policy === 'standardize_empty' || policy === 'preserve') {
          findings.push({
            severity: 'warning',
            code: 'NULLABILITY_MISMATCH',
            fieldPath: 'params.policy',
            ruleId,
            message: `Column "${col}" is non-nullable, but missing_values policy "${policy}" leaves missing values blank.`,
            suggestedFix: `Use policy "flag_quarantine" or "fill_default" for non-nullable column "${col}".`,
          });
        }
      }
    }
  }

  const errors = findings.filter((f) => f.severity === 'error');
  const warnings = findings.filter((f) => f.severity === 'warning');
  const isValid = errors.length === 0;

  return {
    ruleId,
    isValid,
    canEnable: isValid,
    canExecute: isValid,
    errors,
    warnings,
    findings,
  };
}

function conflictToFinding(conflict: ConflictItem): ValidationFinding {
  let suggestedFix = 'Adjust conflicting rule configurations or priorities.';
  if (conflict.type === 'DUPLICATE_RULE_ID') {
    suggestedFix = 'Assign a distinct ruleId to each rule in this scope.';
  } else if (conflict.type === 'DUPLICATE_PRIORITY') {
    suggestedFix = 'Assign distinct numeric priorities so ordering is explicit.';
  } else if (conflict.type === 'CONTRADICTORY_COERCION') {
    suggestedFix = 'Align targetType or disable one of the competing coercion rules.';
  } else if (conflict.type === 'DEPENDENCY_CYCLE') {
    suggestedFix = 'Remove one edge in dependsOn to break the circular dependency.';
  } else if (conflict.type === 'MISSING_DEPENDENCY') {
    suggestedFix = 'Ensure every referenced dependsOn ruleId exists in the same scope.';
  } else if (conflict.type === 'CROSS_SCOPE_DEPENDENCY') {
    suggestedFix = 'Keep rule dependencies strictly within the same tenant/dataset/schema scope.';
  } else if (conflict.type === 'OVERLAPPING_DESTRUCTIVE') {
    suggestedFix = 'Narrow targetFields or unify the destructive policy on overlapping columns.';
  }

  return {
    severity: conflict.severity,
    code: conflict.type,
    fieldPath: conflict.columns.length > 0 ? 'targetFields' : 'dependsOn',
    ruleId: conflict.ruleIds[0] ?? '*',
    message: conflict.message,
    suggestedFix,
  };
}

/**
 * Validates an entire RuleConfig set, checking individual rule validity,
 * schema alignment, dependency cycles, duplicate priorities/targets,
 * conflicting semantics, and unsafe cascading overwrites.
 */
export function validateRuleSet(
  ruleConfigs: readonly RuleConfig[],
  schemaContext?: SchemaValidationContext
): RuleSetValidationResult {
  const perRuleResults = ruleConfigs.map((rule) => validateRuleConfig(rule, schemaContext));
  const conflicts = analyzeConflicts(ruleConfigs);
  const crossRuleFindings: ValidationFinding[] = conflicts.items.map(conflictToFinding);

  const enabledRules = ruleConfigs.filter((r) => r.enabled);

  // Additional pairwise semantic conflicts & unsafe cascading overwrites

  for (let i = 0; i < enabledRules.length; i++) {
    for (let j = i + 1; j < enabledRules.length; j++) {
      const a = enabledRules[i];
      const b = enabledRules[j];
      const overlap = fieldsOverlap(a.targetFields, b.targetFields);
      if (overlap.length === 0) continue;

      // Conflicting formatting casing modes
      if (a.category === 'formatting' && b.category === 'formatting') {
        const cA = String(a.params.casingMode ?? 'preserve');
        const cB = String(b.params.casingMode ?? 'preserve');
        if (cA !== 'preserve' && cB !== 'preserve' && cA !== cB) {
          crossRuleFindings.push({
            severity: 'warning',
            code: 'CONFLICTING_FORMATTING_CASING',
            fieldPath: 'params.casingMode',
            ruleId: b.ruleId,
            message: `Formatting rules "${a.ruleId}" ("${cA}") and "${b.ruleId}" ("${cB}") apply conflicting casing on [${overlap.join(', ')}].`,
            suggestedFix: 'Keep a single canonical casingMode per target column.',
          });
        }
      }

      // Conflicting lookup mappings on same keys
      if (a.category === 'lookup_normalization' && b.category === 'lookup_normalization') {
        const mapA = (a.params.aliasMap as Record<string, unknown>) ?? {};
        const mapB = (b.params.aliasMap as Record<string, unknown>) ?? {};
        const conflictingKey = Object.keys(mapA).find(
          (k) => k in mapB && String(mapA[k] ?? '') !== String(mapB[k] ?? '')
        );
        if (conflictingKey) {
          crossRuleFindings.push({
            severity: 'error',
            code: 'CONFLICTING_LOOKUP_MAPPINGS',
            fieldPath: 'params.aliasMap',
            ruleId: b.ruleId,
            message: `Lookup rules "${a.ruleId}" and "${b.ruleId}" map "${conflictingKey}" to different values on [${overlap.join(', ')}].`,
            suggestedFix: 'Consolidate alias definitions into a single lookup_normalization rule.',
          });
        }
      }
    }
  }

  // Unsafe cascading overwrites caused by dependency overrides or priority inversion:
  // formatting/type_coercion running AFTER constraints or destructive missing_values
  for (const r of enabledRules) {
    const rDeps = extractDepIds(r.dependsOn);

    for (const depId of rDeps) {
      const depRule = enabledRules.find((c) => c.ruleId === depId);
      if (!depRule) continue;
      const overlap = fieldsOverlap(r.targetFields, depRule.targetFields);
      if (overlap.length === 0) continue;

      const depCat = getCategory(depRule.category);
      const rCat = getCategory(r.category);
      if (depCat && rCat && depCat.executionPhase > rCat.executionPhase) {
        crossRuleFindings.push({
          severity: 'warning',
          code: 'UNSAFE_CASCADING_OVERWRITE',
          fieldPath: 'dependsOn',
          ruleId: r.ruleId,
          message: `Rule "${r.ruleId}" (${r.category}) depends on later-phase "${depRule.ruleId}" (${depRule.category}) on [${overlap.join(', ')}], risking unsafe cascading overwrite or unnormalized validation.`,
          suggestedFix: `Ensure formatting and type coercion precede validation/deduplication rules.`,
        });
      }
    }
  }

  const allErrors = [
    ...perRuleResults.flatMap((r) => r.errors),
    ...crossRuleFindings.filter((f) => f.severity === 'error'),
  ];
  const allWarnings = [
    ...perRuleResults.flatMap((r) => r.warnings),
    ...crossRuleFindings.filter((f) => f.severity === 'warning'),
  ];

  return {
    isValid: allErrors.length === 0,
    canExecute: allErrors.length === 0,
    perRuleResults,
    crossRuleFindings,
    errors: allErrors,
    warnings: allWarnings,
    conflicts,
  };
}
