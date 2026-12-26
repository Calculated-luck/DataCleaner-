import type { RawRow } from '../../../types/pipeline';
import type { ExecutionErrorPolicy, SchemaValidationContext } from '../phase2Types';
import type {
  RedactionPolicy,
  RuleCategoryId,
  RuleConfig,
  RuleEvaluationResult,
} from '../types';

export interface ImputationRecord {
  rowIndex: number;
  rowId: string;
  column: string;
  strategy: string;
  reason: string;
  imputedValue: string;
  sourceRowIndex?: number;
}

export interface DroppedRowRecord {
  rowIndex: number;
  rowId: string;
  reason: string;
  triggeringColumns: string[];
}

export interface DuplicateGroupAudit {
  duplicateGroupId: string;
  keyDigestRedacted: string;
  matchColumns: string[];
  survivorRowId: string;
  survivorRowIndex: number;
  strategy: 'first' | 'last' | 'most_complete' | 'latest_timestamp';
  duplicateRowIds: string[];
  duplicateCount: number;
  normalizationApplied: string[];
}

export type AnomalyDetectorKind =
  | 'domain_bounds'
  | 'length'
  | 'regex'
  | 'allowed_set'
  | 'cross_field'
  | 'referential'
  | 'iqr'
  | 'z_score'
  | 'modified_z_score'
  | 'percentile';

export type AnomalyAction =
  | 'flag_only'
  | 'clamp_or_winsorize'
  | 'nullify'
  | 'quarantine'
  | 'reject';

export interface AnomalyRecord {
  anomalyId: string;
  ruleId: string;
  column: string;
  rowIndex: number;
  rowId: string;
  detector: AnomalyDetectorKind;
  actionTaken: AnomalyAction;
  reasonCode: string;
  message: string;
  observedValue: string;
  lowerBound?: number;
  upperBound?: number;
  threshold?: number;
  score?: number;
  beforeValue: string;
  afterValue: string;
}

export interface ExecutorMetricsBucket {
  validRows: number;
  missingOrNull: number;
  typeMismatches: number;
  duplicates: number;
  outlierOrConstraintViolations: number;
  imputedCells: number;
  droppedRows: number;
  quarantinedRows: number;
  flaggedCells: number;
}

export interface ExecutorContext {
  nowIso?: () => string;
  seed?: string;
  schemaContext?: SchemaValidationContext;
  runId?: string;
  errorPolicy?: ExecutionErrorPolicy;
  readOnlyPreview?: boolean;
  redactionPolicy?: RedactionPolicy;
  redactValue?: (value: string, columnName?: string) => string;
  abortSignal?: AbortSignal;
  deadlineMs?: number;
}

export interface ExecutorResult {
  evaluation: RuleEvaluationResult;
  nextRows: RawRow[];
  imputations: ImputationRecord[];
  droppedRows: DroppedRowRecord[];
  duplicateGroups: DuplicateGroupAudit[];
  anomalies: AnomalyRecord[];
  metrics: ExecutorMetricsBucket;
}

export interface RuleExecutor<TParams = Record<string, unknown>> {
  readonly id: string;
  readonly category: RuleCategoryId;
  readonly description: string;
  execute: (
    rule: RuleConfig & { params: TParams },
    rows: readonly RawRow[],
    context: ExecutorContext
  ) => Promise<ExecutorResult> | ExecutorResult;
}

export function createEmptyMetricsBucket(validRows = 0): ExecutorMetricsBucket {
  return {
    validRows,
    missingOrNull: 0,
    typeMismatches: 0,
    duplicates: 0,
    outlierOrConstraintViolations: 0,
    imputedCells: 0,
    droppedRows: 0,
    quarantinedRows: 0,
    flaggedCells: 0,
  };
}

export function resolveRuleTargetColumns(rows: readonly RawRow[], rule: RuleConfig): string[] {
  const headerSet = new Set<string>();
  for (const r of rows) {
    if (r?.values && typeof r.values === 'object') {
      for (const k of Object.keys(r.values)) {
        headerSet.add(k);
      }
    }
  }
  if (rule.targetFields.includes('*')) {
    return Array.from(headerSet);
  }
  return rule.targetFields.filter((f) => typeof f === 'string' && f.trim().length > 0);
}

export function extractRowId(row: RawRow, idx: number): string {
  const vals = row?.values ?? {};
  const idCandidate = vals.id ?? vals.record_id ?? vals.row_id ?? vals.ID;
  if (idCandidate !== undefined && String(idCandidate).trim() !== '') {
    return String(idCandidate).trim();
  }
  return `row-${row.sourceRow ?? idx + 1}`;
}
