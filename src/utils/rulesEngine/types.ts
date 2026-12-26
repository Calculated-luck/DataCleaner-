import type { ColumnDataType } from '../../types/pipeline';
import type { EventLogger } from '../eventLog';

export type RuleCategoryId =
  | 'formatting'
  | 'missing_values'
  | 'type_coercion'
  | 'deduplication'
  | 'constraints'
  | 'lookup_normalization';

export type RuleSeverity = 'invalid' | 'warning' | 'info';

export type ConflictClass =
  | 'transform'
  | 'null_handling'
  | 'coercion'
  | 'destructive'
  | 'validation'
  | 'canonicalization';

export type ExecutionPhase = 1 | 2 | 3 | 4 | 5 | 6;

export type RuleParameterType =
  | 'boolean'
  | 'string'
  | 'number'
  | 'enum'
  | 'string_array'
  | 'dictionary';

export interface RuleParameterSchema {
  name: string;
  label: string;
  type: RuleParameterType;
  required: boolean;
  defaultValue: unknown;
  description: string;
  min?: number;
  max?: number;
  maxLength?: number;
  enumValues?: readonly string[];
  nullable?: boolean;
}

export interface RuleCategoryDefinition {
  id: RuleCategoryId;
  name: string;
  description: string;
  order: number;
  executionPhase: ExecutionPhase;
  defaultSeverity: RuleSeverity;
  conflictClass: ConflictClass;
  allowedColumnTypes: readonly ColumnDataType[];
  parameterSchemas: readonly RuleParameterSchema[];
}

export interface RuleScope {
  tenantId?: string;
  datasetId?: string;
  schemaVersion?: string;
}

export interface RuleDependency {
  ruleId: string;
  kind?: 'requires' | 'after';
}

export interface RuleConfig {
  ruleId: string;
  category: RuleCategoryId;
  name?: string;
  description?: string;
  targetFields: string[];
  params: Record<string, unknown>;
  enabled: boolean;
  priority: number;
  severity: RuleSeverity;
  scope: RuleScope;
  dependsOn?: Array<string | RuleDependency>;
  tags?: string[];
  createdAt: string;
  updatedAt: string;
}

export interface RuleConfigInput {
  ruleId: string;
  category: RuleCategoryId;
  name?: string;
  description?: string;
  targetFields: string[];
  params?: Record<string, unknown>;
  enabled?: boolean;
  priority?: number;
  severity?: RuleSeverity;
  scope?: RuleScope;
  dependsOn?: Array<string | RuleDependency>;
  tags?: string[];
}

export type RuleConfigPatch = Partial<Omit<RuleConfigInput, 'ruleId'>>;

export type RuleRevisionAction =
  | 'create'
  | 'update'
  | 'toggle'
  | 'delete'
  | 'reorder'
  | 'bulk_upsert'
  | 'restore'
  | 'import';

export interface RuleConfigRevision {
  revisionId: string;
  version: number;
  timestamp: string;
  action: RuleRevisionAction;
  actor: string;
  reason: string;
  ruleId?: string;
  scopeKey: string;
  rulesSnapshot: RuleConfig[];
}

export interface ValidationIssue {
  code: string;
  field: string;
  message: string;
  severity: 'error' | 'warning';
  ruleId?: string;
}

export interface ValidationOutcome {
  valid: boolean;
  issues: ValidationIssue[];
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
}

export type RuleConflictType =
  | 'DUPLICATE_RULE_ID'
  | 'DUPLICATE_PRIORITY'
  | 'OVERLAPPING_DESTRUCTIVE'
  | 'CONTRADICTORY_COERCION'
  | 'CROSS_SCOPE_DEPENDENCY'
  | 'DEPENDENCY_CYCLE'
  | 'MISSING_DEPENDENCY';

export interface ConflictItem {
  type: RuleConflictType;
  severity: 'error' | 'warning';
  ruleIds: string[];
  columns: string[];
  message: string;
}

export interface ConflictReport {
  hasErrors: boolean;
  hasWarnings: boolean;
  items: ConflictItem[];
  duplicateRuleIds: string[];
  duplicatePriorities: Array<{ priority: number; ruleIds: string[] }>;
  overlappingDestructive: ConflictItem[];
  contradictoryCoercions: ConflictItem[];
  dependencyCycles: string[][];
}

export interface RuleExecutionPlan {
  scopeKey: string;
  orderedRules: RuleConfig[];
  skippedDisabledIds: string[];
  conflicts: ConflictReport;
  valid: boolean;
  planHash: string;
  generatedAt: string;
}

export type CellDiffStatus = 'unchanged' | 'modified' | 'skipped' | 'blocked' | 'errored';

export interface CellDiffRecord {
  sourceRow: number;
  column: string;
  ruleId: string;
  category: RuleCategoryId;
  status: CellDiffStatus;
  beforeValue: string;
  afterValue: string;
  reasonCode?: string;
  reason?: string;
}

export interface RuleRowError {
  sourceRow: number;
  message: string;
}

export interface RuleEvaluationResult {
  ruleId: string;
  category: RuleCategoryId;
  evaluatedRows: number;
  matchedRows: number;
  modifiedCells: number;
  skippedRows: number;
  unchangedCells: number;
  blockedRows: number;
  erroredRows: number;
  cellDiffs: CellDiffRecord[];
  rowErrors: RuleRowError[];
  blockedSourceRows: number[];
  skippedSourceRows: number[];
}

export type PreviewStrategy = 'head' | 'even_stride' | 'targeted_nulls_or_mismatches';

export interface RedactionPolicy {
  enabled?: boolean;
  preserveDomainOnEmail?: boolean;
  maskCharacter?: string;
  extraSensitiveColumns?: string[];
}

export interface RedactionReport {
  enabled: boolean;
  redactedFieldCount: number;
  redactedPatternCount: number;
  redactedColumns: string[];
  matchedPatterns: string[];
}

export interface PreviewExecutionGuard {
  readOnlyPreview: true;
  canCommitDirectly: false;
  originalMutated: false;
}

export interface PreviewSampleEntry {
  sourceRow: number;
  column: string;
  ruleId: string;
  category: RuleCategoryId;
  status: CellDiffStatus;
  beforeValue: string;
  afterValue: string;
  reasonCode?: string;
  reason?: string;
  redacted: boolean;
}

export interface RulePreviewCounts {
  matchedCount: number;
  modifiedCount: number;
  unchangedCount: number;
  skippedCount: number;
  blockedCount: number;
  erroredCount: number;
}

export interface RulePreviewSummary {
  ruleId: string;
  category: RuleCategoryId;
  isolated: RulePreviewCounts;
  cumulative: RulePreviewCounts;
  samples: PreviewSampleEntry[];
}

export interface PreviewCompareSchemasContext {
  reportId?: string | null;
  status?: 'match' | 'changed' | 'single_run' | 'none';
  summary?: string;
}

export interface PreviewOptions {
  maxRows?: number;
  maxDurationMs?: number;
  maxSamplesPerRule?: number;
  maxTotalSamples?: number;
  strategy?: PreviewStrategy;
  scope?: RuleScope;
  compareSchemasReport?: PreviewCompareSchemasContext;
  redactionPolicy?: RedactionPolicy;
  logger?: EventLogger;
  nowIso?: () => string;
}

export interface PreviewResult {
  previewId: string;
  guard: PreviewExecutionGuard;
  strategy: PreviewStrategy;
  truncated: boolean;
  truncationReasons: string[];
  durationMs: number;
  sampledRowCount: number;
  totalDatasetRows: number;
  sampleHash: string;
  checksumSha256: string;
  checksumValidated: boolean;
  compareSchemasContext: {
    reportId: string | null;
    status: string;
    summary: string;
  };
  executionPlanSummary: {
    orderedRuleIds: string[];
    conflictCount: number;
    hasBlockingConflicts: boolean;
  };
  counts: {
    rows: {
      evaluated: number;
      matched: number;
      modified: number;
      unchanged: number;
      skipped: number;
      blocked: number;
      errored: number;
    };
    cells: {
      evaluated: number;
      modified: number;
      unchanged: number;
      skipped: number;
      blocked: number;
      errored: number;
    };
  };
  perRuleSummaries: RulePreviewSummary[];
  aggregateSamples: PreviewSampleEntry[];
  redactionReport: RedactionReport;
  diagnostics: string[];
}

export interface RulesEngineStorageEnvelope<T> {
  schemaVersion: number;
  checksumSha256: string;
  updatedAt: string;
  payload: T;
}

export interface RulesEnginePersistenceOptions {
  dbName?: string;
  indexedDB?: IDBFactory | null;
  logger?: EventLogger;
  nowIso?: () => string;
}
