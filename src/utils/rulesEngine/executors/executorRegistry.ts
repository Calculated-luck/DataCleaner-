import type { RawRow } from '../../../types/pipeline';
import { redactValue as defaultRedactValue } from '../piiRedactor';
import { evaluateRuleOnRows } from '../ruleEvaluators';
import type { RuleCategoryId, RuleConfig } from '../types';
import { dateAndTypeExecutor, type DateAndTypeExecutorParams } from './dateAndTypeExecutor';
import { deduplicationExecutor, type DeduplicationExecutorParams } from './deduplicationExecutor';
import { missingValueExecutor, type MissingValueExecutorParams } from './missingValueExecutor';
import {
  outlierAndConstraintExecutor,
  type OutlierAndConstraintParams,
} from './outlierAndConstraintExecutor';
import { textCleaningExecutor, type TextCleaningParams } from './textCleaningExecutor';
import { customRuleExecutor } from '../ruleTemplateService';
import {
  createEmptyMetricsBucket,
  type ExecutorContext,
  type ExecutorMetricsBucket,
  type ExecutorResult,
  type RuleExecutor,
} from './types';

export interface ExecutorRegistrationMetadata {
  executorId: string;
  category: RuleCategoryId;
  ruleTypes: readonly string[];
  phase: 'phase1' | 'phase3';
  supportsPreview: boolean;
  supportsSafeExecute: boolean;
}

const lookupNormalizationExecutor: RuleExecutor<Record<string, unknown>> = {
  id: 'lookup-normalization-executor',
  category: 'lookup_normalization',
  description: 'Executes alias/lookup normalization rules with fallback policies.',
  execute(rule, rows): ExecutorResult {
    const { result, nextRows } = evaluateRuleOnRows(rows, rule);
    const metrics = createEmptyMetricsBucket(
      Math.max(0, rows.length - result.blockedRows - result.skippedRows - result.erroredRows)
    );
    metrics.quarantinedRows = result.blockedRows + result.erroredRows;
    metrics.droppedRows = result.skippedRows;
    return {
      evaluation: result,
      nextRows,
      imputations: [],
      droppedRows: [],
      duplicateGroups: [],
      anomalies: [],
      metrics,
    };
  },
};

const EXECUTOR_BY_CATEGORY: Readonly<Record<RuleCategoryId, RuleExecutor<never>>> = {
  missing_values: missingValueExecutor as RuleExecutor<never>,
  deduplication: deduplicationExecutor as RuleExecutor<never>,
  formatting: textCleaningExecutor as RuleExecutor<never>,
  type_coercion: dateAndTypeExecutor as RuleExecutor<never>,
  constraints: outlierAndConstraintExecutor as RuleExecutor<never>,
  lookup_normalization: lookupNormalizationExecutor as RuleExecutor<never>,
};

const EXECUTOR_REGISTRY_METADATA: readonly ExecutorRegistrationMetadata[] = [
  {
    executorId: missingValueExecutor.id,
    category: 'missing_values',
    ruleTypes: [
      'drop_row',
      'fill_constant',
      'fill_default',
      'impute_mean',
      'impute_median',
      'impute_mode',
      'carry_forward',
      'quarantine',
      'standardize_empty',
    ],
    phase: 'phase3',
    supportsPreview: true,
    supportsSafeExecute: true,
  },
  {
    executorId: deduplicationExecutor.id,
    category: 'deduplication',
    ruleTypes: ['exact_dedup', 'normalized_composite_dedup', 'survivor_selection'],
    phase: 'phase3',
    supportsPreview: true,
    supportsSafeExecute: true,
  },
  {
    executorId: textCleaningExecutor.id,
    category: 'formatting',
    ruleTypes: [
      'whitespace_control_strip',
      'unicode_normalize',
      'case_transform',
      'regex_replace',
      'delimiter_cleanup',
    ],
    phase: 'phase3',
    supportsPreview: true,
    supportsSafeExecute: true,
  },
  {
    executorId: dateAndTypeExecutor.id,
    category: 'type_coercion',
    ruleTypes: ['date_parse', 'timestamp_utc', 'integer', 'float', 'boolean', 'currency', 'enum'],
    phase: 'phase3',
    supportsPreview: true,
    supportsSafeExecute: true,
  },
  {
    executorId: outlierAndConstraintExecutor.id,
    category: 'constraints',
    ruleTypes: [
      'domain_bounds',
      'length',
      'regex',
      'allowed_set',
      'cross_field',
      'referential',
      'iqr',
      'z_score',
      'modified_z_score',
      'percentile',
    ],
    phase: 'phase3',
    supportsPreview: true,
    supportsSafeExecute: true,
  },
  {
    executorId: lookupNormalizationExecutor.id,
    category: 'lookup_normalization',
    ruleTypes: ['alias_map'],
    phase: 'phase1',
    supportsPreview: true,
    supportsSafeExecute: true,
  },
];

function deepCloneAndFreezeRows(rows: readonly RawRow[]): readonly RawRow[] {
  const cloned = rows.map((row) =>
    Object.freeze({
      sourceRow: row.sourceRow,
      values: Object.freeze(
        row?.values && typeof row.values === 'object' ? { ...row.values } : {}
      ),
    })
  );
  return Object.freeze(cloned);
}

function clampNonNegativeInt(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.floor(value);
}

function reconcileMetrics(metrics: ExecutorMetricsBucket): ExecutorMetricsBucket {
  return {
    validRows: clampNonNegativeInt(metrics.validRows),
    missingOrNull: clampNonNegativeInt(metrics.missingOrNull),
    typeMismatches: clampNonNegativeInt(metrics.typeMismatches),
    duplicates: clampNonNegativeInt(metrics.duplicates),
    outlierOrConstraintViolations: clampNonNegativeInt(metrics.outlierOrConstraintViolations),
    imputedCells: clampNonNegativeInt(metrics.imputedCells),
    droppedRows: clampNonNegativeInt(metrics.droppedRows),
    quarantinedRows: clampNonNegativeInt(metrics.quarantinedRows),
    flaggedCells: clampNonNegativeInt(metrics.flaggedCells),
  };
}

export function listRegisteredExecutors(): readonly ExecutorRegistrationMetadata[] {
  return EXECUTOR_REGISTRY_METADATA;
}

export function getExecutorForRule(rule: RuleConfig): RuleExecutor<Record<string, unknown>> {
  if (rule.params && rule.params.customRule !== undefined) {
    return customRuleExecutor;
  }
  const executor = EXECUTOR_BY_CATEGORY[rule.category];
  if (!executor) {
    throw new Error(`No executor registered for rule category "${String(rule.category)}".`);
  }
  return executor as RuleExecutor<Record<string, unknown>>;
}

/**
 * Identifies rules whose math depends on seeing the entire active dataset slice
 * simultaneously (deduplication, column-wide statistical imputation, carry-forward,
 * and statistical outlier detectors) rather than arbitrary batch chunks.
 */
export function requiresFullSliceExecution(rule: RuleConfig): boolean {
  if (rule.category === 'deduplication') {
    return true;
  }
  if (rule.category === 'missing_values') {
    const p = rule.params as MissingValueExecutorParams;
    const strategy = p.strategy ?? p.policy;
    return (
      strategy === 'impute_mean' ||
      strategy === 'impute_median' ||
      strategy === 'impute_mode' ||
      strategy === 'carry_forward'
    );
  }
  if (rule.category === 'constraints') {
    const p = rule.params as OutlierAndConstraintParams;
    return Boolean(
      p.detector === 'iqr' ||
        p.detector === 'z_score' ||
        p.detector === 'modified_z_score' ||
        p.detector === 'percentile'
    );
  }
  return false;
}

/**
 * Dispatches a single RuleConfig through the registered category executor with
 * immutable frozen input guarantees, AbortSignal checking, PII redaction helper
 * injection, and safe error isolation.
 */
export async function dispatchRuleExecutor(
  rule: RuleConfig,
  rows: readonly RawRow[],
  context: ExecutorContext = {}
): Promise<ExecutorResult> {
  if (context.abortSignal?.aborted) {
    throw new Error(`Execution aborted before dispatching rule "${rule.ruleId}".`);
  }

  const frozenRows = deepCloneAndFreezeRows(rows);
  const redactedContext: ExecutorContext = {
    ...context,
    redactValue:
      context.redactValue ??
      ((value: string, columnName?: string) =>
        defaultRedactValue(value, columnName, context.redactionPolicy).value),
  };

  if (!rule.enabled) {
    const untouched = frozenRows.map((r) => ({
      sourceRow: r.sourceRow,
      values: { ...r.values },
    }));
    return {
      evaluation: {
        ruleId: rule.ruleId,
        category: rule.category,
        evaluatedRows: untouched.length,
        matchedRows: 0,
        modifiedCells: 0,
        skippedRows: 0,
        unchangedCells: 0,
        blockedRows: 0,
        erroredRows: 0,
        cellDiffs: [],
        rowErrors: [],
        blockedSourceRows: [],
        skippedSourceRows: [],
      },
      nextRows: untouched,
      imputations: [],
      droppedRows: [],
      duplicateGroups: [],
      anomalies: [],
      metrics: createEmptyMetricsBucket(untouched.length),
    };
  }

  const executor = getExecutorForRule(rule);

  try {
    const rawResult = await executor.execute(
      rule as RuleConfig & {
        params:
          | MissingValueExecutorParams
          | DeduplicationExecutorParams
          | TextCleaningParams
          | DateAndTypeExecutorParams
          | OutlierAndConstraintParams
          | Record<string, unknown>;
      },
      frozenRows,
      redactedContext
    );

    return {
      ...rawResult,
      metrics: reconcileMetrics(rawResult.metrics),
    };
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : `Unexpected failure in executor "${executor.id}".`;
    const erroredRows = frozenRows.map((r) => ({
      sourceRow: r.sourceRow,
      message: msg,
    }));
    const fallbackRows = frozenRows.map((r) => ({
      sourceRow: r.sourceRow,
      values: { ...r.values },
    }));
    return {
      evaluation: {
        ruleId: rule.ruleId,
        category: rule.category,
        evaluatedRows: fallbackRows.length,
        matchedRows: fallbackRows.length,
        modifiedCells: 0,
        skippedRows: 0,
        unchangedCells: 0,
        blockedRows: 0,
        erroredRows: fallbackRows.length,
        cellDiffs: [],
        rowErrors: erroredRows,
        blockedSourceRows: [],
        skippedSourceRows: [],
      },
      nextRows: fallbackRows,
      imputations: [],
      droppedRows: [],
      duplicateGroups: [],
      anomalies: [],
      metrics: createEmptyMetricsBucket(0),
    };
  }
}
