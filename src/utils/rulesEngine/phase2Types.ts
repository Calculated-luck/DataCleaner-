import type { ColumnDataType, RawRow } from '../../types/pipeline';
import type { EventLogger } from '../eventLog';
import type {
  AnomalyRecord,
  DroppedRowRecord,
  DuplicateGroupAudit,
  ImputationRecord,
} from './executors/types';
import type {
  ConflictReport,
  RedactionPolicy,
  RuleCategoryId,
  RuleConfig,
  RuleExecutionPlan,
  RuleScope,
  RulesEnginePersistenceOptions,
} from './types';

export interface SchemaColumnDescriptor {
  column: string;
  dataType: ColumnDataType;
  nullable?: boolean;
  renamedFrom?: string;
}

export interface SchemaDriftEntry {
  column: string;
  kind: 'missing' | 'removed' | 'renamed' | 'type_changed' | 'nullability_changed';
  previousColumn?: string;
  previousType?: ColumnDataType;
  currentType?: ColumnDataType;
}

/**
 * Snapshot of active dataset schema and schema-comparison drift state
 * used for pre-save, pre-enable, and pre-run rule validation.
 */
export interface SchemaValidationContext {
  schemaVersion: string;
  columns: readonly SchemaColumnDescriptor[];
  compareSchemasReportId?: string | null;
  compareSchemasStatus?: 'match' | 'changed' | 'single_run' | 'none';
  driftEntries?: readonly SchemaDriftEntry[];
}

export interface ValidationFinding {
  severity: 'error' | 'warning';
  code: string;
  fieldPath: string;
  ruleId: string;
  message: string;
  suggestedFix: string;
}

export interface RuleValidationResult {
  ruleId: string;
  isValid: boolean;
  canEnable: boolean;
  canExecute: boolean;
  errors: ValidationFinding[];
  warnings: ValidationFinding[];
  findings: ValidationFinding[];
}

export interface RuleSetValidationResult {
  isValid: boolean;
  canExecute: boolean;
  perRuleResults: RuleValidationResult[];
  crossRuleFindings: ValidationFinding[];
  errors: ValidationFinding[];
  warnings: ValidationFinding[];
  conflicts: ConflictReport;
}

export interface SchemaDriftState {
  drifted: boolean;
  schemaVersion: string;
  reason?: string;
  affectedColumns: string[];
  flaggedAt?: string;
}

export interface RuleToggleRequest {
  ruleId: string;
  enabled: boolean;
  scope?: RuleScope;
  expectedVersion?: number;
  updatedBy: string;
  reason: string;
  schemaContext?: SchemaValidationContext;
  /** Optional rule fallback when not yet fetched from configService */
  ruleConfig?: RuleConfig;
}

export interface RuleToggleAuditRecord {
  auditId: string;
  ruleId: string;
  scopeKey: string;
  enabled: boolean;
  updatedBy: string;
  updatedAt: string;
  reason: string;
  schemaVersionAtUpdate: string;
  previousVersion: number;
  newVersion: number;
  driftCleared: boolean;
}

export interface RuleToggleResult {
  applied: boolean;
  blockedByValidation: boolean;
  ruleId: string;
  scopeKey: string;
  enabled: boolean;
  previousVersion: number;
  newVersion: number;
  driftState: SchemaDriftState;
  validation?: RuleValidationResult;
  auditRecord?: RuleToggleAuditRecord;
}

export interface OptimisticConcurrencyErrorDetails {
  code: 'VERSION_CONFLICT';
  ruleId: string;
  scopeKey: string;
  expectedVersion: number;
  actualVersion: number;
}

export class OptimisticConcurrencyError extends Error {
  public readonly code = 'VERSION_CONFLICT' as const;
  public readonly ruleId: string;
  public readonly scopeKey: string;
  public readonly expectedVersion: number;
  public readonly actualVersion: number;

  constructor(details: Omit<OptimisticConcurrencyErrorDetails, 'code'>, message?: string) {
    super(
      message ??
        `Optimistic concurrency conflict for rule "${details.ruleId}": expected version ${details.expectedVersion}, actual version is ${details.actualVersion}.`
    );
    this.name = 'OptimisticConcurrencyError';
    this.ruleId = details.ruleId;
    this.scopeKey = details.scopeKey;
    this.expectedVersion = details.expectedVersion;
    this.actualVersion = details.actualVersion;
  }
}

export type ExecutionErrorPolicy = 'abort' | 'quarantine' | 'skip';
export type SkipScope = 'row' | 'rule';

export type RuleExecutionStatus =
  | 'succeeded'
  | 'succeeded_with_quarantines'
  | 'skipped'
  | 'failed'
  | 'aborted'
  | 'timed_out';

export interface RuleExecutionTelemetry {
  ruleId: string;
  category: RuleCategoryId;
  status: RuleExecutionStatus;
  matchedRows: number;
  matchedCells: number;
  modifiedCells: number;
  quarantinedRows: number;
  skippedRows: number;
  erroredRows: number;
  durationMs: number;
  batchesProcessed: number;
  peakEstimatedBytes: number;
  errorSummaryRedacted?: string;
}

export interface QuarantinedExecutionRecord {
  sourceRow: number;
  ruleId: string;
  category: RuleCategoryId;
  reasonCode: string;
  diagnosticRedacted: string;
}

export interface SkippedExecutionRecord {
  sourceRow?: number;
  ruleId: string;
  scope: SkipScope;
  reasonRedacted: string;
}

export type IdempotencyStatus = 'in_progress' | 'completed' | 'failed' | 'rolled_back';

export interface IdempotencyKeyInput {
  checksumSha256: string;
  ruleSetVersion: string;
  ruleConfigs: readonly RuleConfig[];
  scope?: RuleScope;
  errorPolicy: ExecutionErrorPolicy;
  skipScope?: SkipScope;
}

export interface IdempotencyLedgerEntry {
  idempotencyKey: string;
  runId: string;
  checksumSha256: string;
  ruleSetVersion: string;
  scopeKey: string;
  errorPolicy: ExecutionErrorPolicy;
  status: IdempotencyStatus;
  attemptCount: number;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
  errorRedacted?: string;
  summary?: SafeExecutionResult;
}

export interface StagedRunBundle {
  idempotencyKey: string;
  runId: string;
  scopeKey: string;
  stagedAt: string;
  cleanedRows: RawRow[];
  quarantinedRecords: QuarantinedExecutionRecord[];
  skippedRecords: SkippedExecutionRecord[];
  telemetry: RuleExecutionTelemetry[];
}

export interface SafeExecutionContext {
  rules: readonly RuleConfig[];
  scope?: RuleScope;
  schemaContext?: SchemaValidationContext;
  ruleSetVersion?: string;
  errorPolicy?: ExecutionErrorPolicy;
  skipScope?: SkipScope;
  timeoutMs?: number;
  perRuleTimeoutMs?: number;
  maxRows?: number;
  batchSize?: number;
  maxQuarantineRows?: number;
  maxEstimatedBytes?: number;
  abortSignal?: AbortSignal;
  redactionPolicy?: RedactionPolicy;
  /** Optional preserved original payload/file verifier */
  preservedFileBytes?: ArrayBuffer;
  /** Optional lock TTL in ms for idempotency ledger recovery */
  lockTtlMs?: number;
  /** Test/fault-injection hook to simulate atomic commit failures */
  injectCommitFailure?: () => Promise<void> | void;
  /** Optional pre-configured dependencies */
  auditLogger?: RuleAuditLogger;
  ledger?: IdempotencyLedgerService;
  persistence?: RulesEnginePersistenceOptions;
  nowIso?: () => string;
}

export interface SafeExecutionResult {
  runId: string;
  idempotencyKey: string;
  replayed: boolean;
  ruleSetVersion: string;
  checksumSha256: string;
  preservedFileVerified: boolean;
  errorPolicy: ExecutionErrorPolicy;
  status: 'completed' | 'aborted' | 'failed' | 'timed_out' | 'validation_rejected';
  rolledBack: boolean;
  totalInputRows: number;
  evaluatedRows: number;
  cleanedRowsCount: number;
  quarantinedCount: number;
  skippedCount: number;
  totalModifiedCells: number;
  totalDurationMs: number;
  executionPlan?: RuleExecutionPlan;
  cleanedRows: RawRow[];
  quarantinedRecords: QuarantinedExecutionRecord[];
  skippedRecords: SkippedExecutionRecord[];
  telemetry: RuleExecutionTelemetry[];
  validationSummary: RuleSetValidationResult;
  auditEventIds: string[];
  errorMessageRedacted?: string;
  imputations?: ImputationRecord[];
  droppedRows?: DroppedRowRecord[];
  duplicateGroups?: DuplicateGroupAudit[];
  anomalies?: AnomalyRecord[];
}

export type RuleEngineAuditEventType =
  | 'rule_toggle'
  | 'optimistic_lock_conflict'
  | 'validation_rejection'
  | 'validation_warning'
  | 'schema_drift_flagged'
  | 'idempotent_replay'
  | 'rule_quarantine'
  | 'rule_skip'
  | 'run_rollback'
  | 'rule_execution_summary'
  | 'template_instantiated'
  | 'custom_rule_created'
  | 'history_undo_compensated'
  | 'recommendations_generated'
  | 'recommendations_applied'
  | 'workspace_access_denied';

export interface RuleEngineAuditEvent {
  auditId: string;
  timestamp: string;
  eventType: RuleEngineAuditEventType;
  scopeKey: string;
  ruleId?: string;
  runId?: string;
  idempotencyKey?: string;
  actor: string;
  severity: 'info' | 'warning' | 'error';
  messageRedacted: string;
  redacted: boolean;
  metadata: Record<string, string | number | boolean>;
}

export interface RuleEngineAuditFilter {
  scope?: RuleScope;
  eventType?: RuleEngineAuditEventType;
  ruleId?: string;
  runId?: string;
  limit?: number;
}

export interface RuleAuditLoggerOptions extends RulesEnginePersistenceOptions {
  maxEvents?: number;
  eventLog?: EventLogger;
  redactionPolicy?: RedactionPolicy;
}

export interface RuleAuditLogger {
  recordAuditEvent: (input: {
    eventType: RuleEngineAuditEventType;
    scope?: RuleScope;
    ruleId?: string;
    runId?: string;
    idempotencyKey?: string;
    actor?: string;
    severity?: 'info' | 'warning' | 'error';
    message: string;
    metadata?: Record<string, unknown>;
  }) => Promise<RuleEngineAuditEvent>;
  listAuditEvents: (filter?: RuleEngineAuditFilter) => Promise<RuleEngineAuditEvent[]>;
  clear: () => Promise<void>;
}

export interface IdempotencyLedgerService {
  deriveIdempotencyKey: (input: IdempotencyKeyInput) => Promise<string>;
  getEntry: (idempotencyKey: string) => Promise<IdempotencyLedgerEntry | null>;
  acquireRunSlot: (params: {
    idempotencyKey: string;
    runId: string;
    checksumSha256: string;
    ruleSetVersion: string;
    scopeKey: string;
    errorPolicy: ExecutionErrorPolicy;
    lockTtlMs?: number;
  }) => Promise<
    | { action: 'execute'; entry: IdempotencyLedgerEntry }
    | { action: 'replay'; entry: IdempotencyLedgerEntry }
    | { action: 'conflict_in_progress'; entry: IdempotencyLedgerEntry }
  >;
  stageRunOutputs: (bundle: StagedRunBundle) => Promise<void>;
  commitStagedRun: (params: {
    idempotencyKey: string;
    summary: SafeExecutionResult;
    injectFailure?: () => Promise<void> | void;
  }) => Promise<IdempotencyLedgerEntry>;
  rollbackStagedRun: (params: {
    idempotencyKey: string;
    reasonRedacted: string;
    terminalStatus?: 'rolled_back' | 'failed';
  }) => Promise<IdempotencyLedgerEntry | null>;
  getCommittedRun: (idempotencyKey: string) => Promise<StagedRunBundle | null>;
  listStagedRunKeys: () => Promise<string[]>;
  cleanupOrphanedStages: (maxAgeMs?: number) => Promise<number>;
}
