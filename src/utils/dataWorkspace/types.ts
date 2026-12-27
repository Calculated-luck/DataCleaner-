import type {
  CleaningRuleConfig,
  ColumnSchemaRule,
  DatasetProfile,
  PipelineRunSummary,
  PreservedDataset,
  ProcessedRow,
  RawRow,
} from '../../types/pipeline';
import type { EventLogger } from '../eventLog';
import type { PreservedFileRecord } from '../fileRepository';
import type { SchemaDriftEntry, SchemaValidationContext, RuleAuditLogger, SafeExecutionResult } from '../rulesEngine/phase2Types';
import type { HistoryIntegrityReport, RuleHistoryService } from '../rulesEngine';
import type { RuleConfigService } from '../rulesEngine/ruleConfigService';
import type { RedactionPolicy, RuleConfig, RuleScope } from '../rulesEngine/types';
import type { PipelineVisualizationPayload, SchemaComparisonStatus } from '../visualizationSelector';
import type {
  CellIssueAnnotation,
  IssueHighlightingOptions,
  IssueSeverityRollup,
} from './profilingTypes';

// ---------------------------------------------------------------------------
// 1. Access, Auth & Typed Error Contracts
// ---------------------------------------------------------------------------

export type DataScopeView = 'original_preserved' | 'current_cleaned' | 'quarantined';

export type DataWorkspaceErrorCode =
  | 'UNAUTHORIZED_ACCESS'
  | 'TENANT_MISMATCH'
  | 'INVALID_QUERY'
  | 'INJECTION_REJECTED'
  | 'INVALID_CURSOR'
  | 'STALE_CURSOR'
  | 'QUERY_TIMEOUT'
  | 'QUERY_ABORTED'
  | 'LIMIT_EXCEEDED'
  | 'PRESERVED_CHECKSUM_MISMATCH'
  | 'INVALID_WEIGHTS';

export class DataWorkspaceError extends Error {
  public readonly code: DataWorkspaceErrorCode;
  public readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    code: DataWorkspaceErrorCode,
    message: string,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'DataWorkspaceError';
    this.code = code;
    if (details) {
      this.details = Object.freeze({ ...details });
    }
  }
}

export interface ReadAuthContext {
  tenantId: string;
  actorId: string;
  roles: readonly string[];
  permissions: readonly string[];
  datasetOwnerId?: string;
}

export interface AccessCheckResult {
  allowed: boolean;
  code?: DataWorkspaceErrorCode;
  reasonRedacted?: string;
  tenantId: string;
  actorId: string;
  checkedAt: string;
}

export interface FilterGuardLimits {
  maxDepth?: number;
  maxClauses?: number;
  maxInListSize?: number;
  maxSearchLength?: number;
  maxValueLength?: number;
}

// ---------------------------------------------------------------------------
// 2. Unified Read-Only Dataset Input Reference
// ---------------------------------------------------------------------------

export interface DataWorkspaceDatasetRef {
  /** Primary preserved dataset (or raw rows + metadata wrapper) */
  dataset?: PreservedDataset;
  /** Direct raw rows fallback when dataset is not provided */
  rawRows?: readonly RawRow[];
  /** Explicit headers fallback */
  headers?: readonly string[];
  /** Explicit dataset/file SHA-256 checksum */
  checksumSha256?: string;
  /** Optional legacy pipeline processed rows */
  processedRows?: readonly ProcessedRow[];
  /** Optional Phase 2/3/4 safe execution result */
  executionResult?: SafeExecutionResult;
  /** Optional cleaning rules config (for dashboard & visualization reconciliation) */
  cleaningRules?: CleaningRuleConfig | null;
  /** Optional active Rules Engine rule configs */
  ruleConfigs?: readonly RuleConfig[];
  /** Optional schema rules */
  schemaRules?: readonly ColumnSchemaRule[];
  /** Optional Phase 2 schema context & drift metadata */
  schemaContext?: SchemaValidationContext;
  /** Optional before/after profiles */
  beforeProfile?: DatasetProfile | null;
  afterProfile?: DatasetProfile | null;
  /** Optional preserved repository record */
  preservedMetadata?: Partial<PreservedFileRecord> | null;
  /** Optional original raw file buffer for cryptographic immutability verification */
  preservedFileBytes?: ArrayBuffer;
  /** Optional latest/previous pipeline runs for compareSchemas status */
  latestRun?: PipelineRunSummary | null;
  previousRun?: PipelineRunSummary | null;
  /** Optional tenant/dataset scope & ownership attributes */
  scope?: RuleScope;
  tenantId?: string;
  datasetId?: string;
  ownerId?: string;
  allowedRoles?: readonly string[];
  /** Optional active ruleSetVersion override */
  ruleSetVersion?: string;
  /** Optional row notes map keyed by sourceRow */
  rowNotes?: Readonly<Record<number, string>>;
}

// ---------------------------------------------------------------------------
// 3. Data Dashboard Aggregation & ETag Cache Contracts
// ---------------------------------------------------------------------------

export interface DashboardCacheKey {
  tenantId: string;
  datasetId: string;
  checksumSha256: string;
  ruleSetVersion: string;
  runId: string;
  historyHeadHash: string;
  schemaVersion: string;
}

export interface SchemaDriftSummary {
  status: SchemaComparisonStatus['status'];
  schemaVersion: string;
  label: string;
  detail: string;
  totalDriftCount: number;
  addedCount: number;
  removedCount: number;
  typeChangedCount: number;
  renamedCount: number;
  nullabilityChangedCount: number;
  entries: readonly SchemaDriftEntry[];
}

export interface HistoryPointerSummary {
  totalEntries: number;
  headEntryId: string | null;
  headSequence: number;
  headHash: string;
  integrityValid: boolean;
  latestRunId: string | null;
  lastExecutionStatus: string | null;
  lastExecutionTimestamp: string | null;
  lastUndoableRunId: string | null;
  isRestoredOrCompensated: boolean;
  compensatedRunId: string | null;
}

export interface DashboardRulesSummary {
  ruleSetVersion: string;
  totalRules: number;
  enabledRules: number;
  disabledRules: number;
  customRules: number;
  templateRules: number;
  validationStatus: 'valid' | 'warnings' | 'invalid' | 'unchecked';
  validationErrorCount: number;
  validationWarningCount: number;
}

export interface DataDashboardSummary {
  notModified: false;
  etag: string;
  snapshotVersion: string;
  cacheHit: boolean;
  cacheKey: DashboardCacheKey;
  tenantId: string;
  datasetId: string;
  generatedAt: string;
  preservedFile: {
    checksumSha256: string;
    storageKey: string | null;
    sanitizedName: string | null;
    sizeBytes: number;
    preservedAt: string | null;
    status: PreservedFileRecord['status'] | 'in_memory';
    checksumVerified: boolean;
  };
  schemaDrift: SchemaDriftSummary;
  rules: DashboardRulesSummary;
  history: HistoryPointerSummary;
  cleaningProgress: PipelineVisualizationPayload;
}

export interface DataDashboardNotModified {
  notModified: true;
  etag: string;
  snapshotVersion: string;
  cacheKey: DashboardCacheKey;
  tenantId: string;
  datasetId: string;
  checkedAt: string;
}

export type DataDashboardResponse = DataDashboardSummary | DataDashboardNotModified;

export interface DashboardReadOptions {
  authContext: ReadAuthContext;
  ifNoneMatch?: string;
  forceRefresh?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
  historyService?: RuleHistoryService;
  configService?: RuleConfigService;
  auditLogger?: RuleAuditLogger;
  logger?: EventLogger;
  redactionPolicy?: RedactionPolicy;
  verifyPreservedBytes?: boolean;
  nowIso?: () => string;
}

export interface DashboardCacheOptions {
  maxEntries?: number;
}

// ---------------------------------------------------------------------------
// 4. Dataset Statistics Contracts
// ---------------------------------------------------------------------------

export interface SamplingMetadata {
  sampled: boolean;
  sampleSize: number;
  totalRows: number;
  maxSampleRows: number;
  totalColumns: number;
  profiledColumns: number;
  skippedColumns: readonly string[];
}

export interface NumericColumnStats {
  finiteCount: number;
  zeroCount: number;
  negativeCount: number;
  positiveCount: number;
  min: number | null;
  max: number | null;
  mean: number | null;
  median: number | null;
  stdDevPopulation: number | null;
  stdDevSample: number | null;
  q1: number | null;
  q2: number | null;
  q3: number | null;
  iqr: number | null;
  iqrOutlierCount: number;
  zScoreOutlierCount: number;
}

export interface TextColumnStats {
  minLength: number;
  maxLength: number;
  avgLength: number;
  nullLikeTokenCount: number;
  leadingTrailingWhitespaceCount: number;
  internalWhitespaceNoiseCount: number;
  casingDistribution: {
    lowercase: number;
    uppercase: number;
    titlecase: number;
    mixed: number;
    other: number;
  };
  encodingIssues: {
    controlCharCount: number;
    replacementCharCount: number;
    zeroWidthCharCount: number;
  };
  structuralPatternCounts: {
    emailLike: number;
    phoneLike: number;
    urlLike: number;
    numericLike: number;
    uuidLike: number;
  };
}

export interface DateTimeColumnStats {
  validCount: number;
  invalidCount: number;
  minIso: string | null;
  maxIso: string | null;
  timezoneAnomalies: {
    missingOffsetCount: number;
    utcOrZCount: number;
    explicitOffsetCount: number;
    mixedOffsets: boolean;
    distinctOffsets: readonly string[];
  };
  formatAnomalies: {
    isoCount: number;
    dmyOnlyCount: number;
    mdyOnlyCount: number;
    ambiguousSlashCount: number;
    excelSerialCount: number;
    mixedFormatCount: number;
  };
}

export interface CategoricalBooleanColumnStats {
  topValues: readonly {
    value: string;
    count: number;
    pct: number;
    redacted: boolean;
  }[];
  singletonCount: number;
  rareCount: number;
  truthyCount: number;
  falsyCount: number;
  otherCount: number;
  dominanceRatio: number;
  shannonEntropy: number;
}

export interface ColumnStatsSummary {
  column: string;
  inferredType: 'string' | 'number' | 'integer' | 'date' | 'boolean' | 'email';
  rowCount: number;
  nonNullCount: number;
  nullCount: number;
  nullLikeTokenCount: number;
  nullRate: number;
  mixedTypeRate: number;
  distinctCount: number;
  cardinalityIsEstimate: boolean;
  isSensitiveColumn: boolean;
  numeric?: NumericColumnStats;
  text?: TextColumnStats;
  dateTime?: DateTimeColumnStats;
  categoricalBoolean?: CategoricalBooleanColumnStats;
}

export interface DatasetStatisticsReport {
  reportId: string;
  scopeView: DataScopeView;
  tenantId: string;
  datasetId: string;
  checksumSha256: string;
  generatedAt: string;
  totalRows: number;
  columnCount: number;
  estimatedMemoryBytes: number;
  totalCells: number;
  nonNullCells: number;
  nullCells: number;
  nonNullRate: number;
  nullRate: number;
  exactDuplicateGroupCount: number;
  exactDuplicateRowCount: number;
  anomalyCount: number;
  quarantineCount: number;
  sampling: SamplingMetadata;
  columns: readonly ColumnStatsSummary[];
}

export interface DatasetStatisticsOptions {
  authContext: ReadAuthContext;
  scopeView?: DataScopeView;
  maxSampleRows?: number;
  maxColumns?: number;
  cardinalityThreshold?: number;
  topK?: number;
  includeOutliers?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
  auditLogger?: RuleAuditLogger;
  logger?: EventLogger;
  redactionPolicy?: RedactionPolicy;
  nowIso?: () => string;
}

// ---------------------------------------------------------------------------
// 5. Interactive Table Query & Bounded Slice Contracts
// ---------------------------------------------------------------------------

export type TableFilterOperator =
  | 'equals'
  | 'not_equals'
  | 'contains'
  | 'starts_with'
  | 'ends_with'
  | 'in'
  | 'not_in'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'between'
  | 'is_null'
  | 'is_not_null';

export interface ParameterizedFilterClause {
  column: string;
  operator: TableFilterOperator;
  value?: string | number | boolean | null;
  values?: readonly (string | number | boolean)[];
  min?: string | number;
  max?: string | number;
  caseSensitive?: boolean;
}

export interface FilterGroup {
  logic: 'AND' | 'OR';
  clauses: readonly (ParameterizedFilterClause | FilterGroup)[];
}

export interface SortSpec {
  column: string;
  direction: 'asc' | 'desc';
  nulls?: 'first' | 'last';
}

export interface TableFacetFilters {
  isModified?: boolean;
  modifiedByRuleId?: string;
  quarantined?: boolean;
  quarantineReason?: string;
  sourceVersion?: string;
  status?: string;
}

export interface TableQueryParams {
  authContext: ReadAuthContext;
  scopeView?: DataScopeView;
  projectedColumns?: readonly string[];
  search?: string;
  searchCaseSensitive?: boolean;
  filters?: FilterGroup | ParameterizedFilterClause;
  facets?: TableFacetFilters;
  sort?: readonly SortSpec[];
  offset?: number;
  limit?: number;
  page?: number;
  pageSize?: number;
  cursor?: string;
  maxPageSize?: number;
  maxProjectedColumns?: number;
  filterLimits?: FilterGuardLimits;
  timeoutMs?: number;
  signal?: AbortSignal;
  auditLogger?: RuleAuditLogger;
  logger?: EventLogger;
  redactionPolicy?: RedactionPolicy;
  redactSensitiveCells?: boolean;
  /** Strictly optional, default-off opt-in to attach row/page issue annotations */
  includeIssues?: boolean;
  issueOptions?: IssueHighlightingOptions;
}

export interface CursorPayload {
  v: 1;
  tenantId: string;
  scopeView: DataScopeView;
  snapshotVersion: string;
  checksumSha256: string;
  sortSpecHash: string;
  filterHash: string;
  lastSortValues: readonly (string | number | null)[];
  lastOriginalRowIndex: number;
  issuedAt: string;
  signature: string;
}

export interface RowLineageMetadata {
  rowId: string;
  originalRowIndex: number;
  sourceVersion: string;
  modifiedByRules: readonly string[];
  changedColumns: readonly string[];
  quarantineReason: string | null;
  isModified: boolean;
  checksumRef: string;
}

export interface TableQueryRow {
  rowId: string;
  originalRowIndex: number;
  status: string;
  values: Readonly<Record<string, string>>;
  lineage: RowLineageMetadata;
  cellIssues?: readonly CellIssueAnnotation[];
}

export interface TableFacetCounts {
  totalInScope: number;
  filteredTotal: number;
  modifiedCount: number;
  unmodifiedCount: number;
  quarantinedCount: number;
  activeCount: number;
  byRuleId: Readonly<Record<string, number>>;
  byQuarantineReason: Readonly<Record<string, number>>;
  byStatus: Readonly<Record<string, number>>;
}

export interface TableQueryResult {
  scopeView: DataScopeView;
  snapshotVersion: string;
  checksumSha256: string;
  projectedColumns: readonly string[];
  availableColumns: readonly string[];
  rows: readonly TableQueryRow[];
  totalCount: number;
  filteredCount: number;
  page: number;
  pageSize: number;
  offset: number;
  hasNextPage: boolean;
  hasPreviousPage: boolean;
  nextCursor: string | null;
  facets: TableFacetCounts;
  durationMs: number;
  issueRollup?: IssueSeverityRollup;
}

export interface BoundedSliceOptions {
  maxSliceRows?: number;
  maxEstimatedBytes?: number;
  neutralizeFormulas?: boolean;
  includeHeaders?: boolean;
}

export interface BoundedSliceResult {
  scopeView: DataScopeView;
  snapshotVersion: string;
  checksumSha256: string;
  columns: readonly string[];
  rows: readonly Readonly<Record<string, string>>[];
  lineage: readonly RowLineageMetadata[];
  rowCount: number;
  truncated: boolean;
  estimatedBytes: number;
  formulasNeutralized: boolean;
  preservedFileVerified: boolean;
}
