import type { EventLogger } from '../eventLog';
import type { RuleHistoryService } from '../rulesEngine';
import type { RuleAuditLogger } from '../rulesEngine/phase2Types';
import type { RuleConfigService } from '../rulesEngine/ruleConfigService';
import type { RedactionPolicy } from '../rulesEngine/types';
import type { DataScopeView, ReadAuthContext } from './types';

// ---------------------------------------------------------------------------
// 1. Snapshot Cache, Chunked Processing & Shared Options
// ---------------------------------------------------------------------------

export interface QualitySamplingMetadata {
  sampled: boolean;
  sampleSize: number;
  totalRows: number;
  maxSampleRows: number;
  totalColumns: number;
  profiledColumns: number;
  chunksProcessed: number;
  skippedColumns: readonly string[];
}

export interface QualitySnapshotCacheKey {
  tenantId: string;
  datasetId: string;
  checksumSha256: string;
  ruleSetVersion: string;
  runId: string;
  schemaVersion: string;
  historyHeadHash: string;
  scopeView: string;
  operation: string;
  optionsDigest: string;
}

export interface QualityNotModifiedResponse {
  notModified: true;
  etag: string;
  snapshotVersion: string;
  cacheKey: QualitySnapshotCacheKey;
  tenantId: string;
  datasetId: string;
  checkedAt: string;
}

export interface DuplicateNormalizationOptions {
  trim?: boolean;
  collapseWhitespace?: boolean;
  caseMode?: 'preserve' | 'lower' | 'upper';
  unicodeNormalize?: boolean;
  stripPunctuation?: boolean;
  treatNullsAsEqual?: boolean;
}

export type DuplicateSurvivorPolicy =
  | 'first'
  | 'last'
  | 'most_complete'
  | 'latest_timestamp';

export type QualityDimensionId =
  | 'completeness'
  | 'validity'
  | 'uniqueness'
  | 'consistency'
  | 'schema_conformance';

export type QualityDimensionWeights = Record<QualityDimensionId, number>;

export interface QualityAnalysisOptions {
  authContext: ReadAuthContext;
  scopeView?: Extract<DataScopeView, 'original_preserved' | 'current_cleaned'>;
  requiredColumns?: readonly string[];
  candidateKeyColumns?: readonly string[];
  customNullTokens?: readonly string[];
  weights?: Partial<QualityDimensionWeights>;
  normalization?: DuplicateNormalizationOptions;
  survivorStrategy?: DuplicateSurvivorPolicy;
  timestampColumn?: string;
  topKCoOccurrences?: number;
  maxDuplicateGroups?: number;
  maxPatterns?: number;
  chunkSize?: number;
  maxSampleRows?: number;
  maxColumns?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  ifNoneMatch?: string;
  forceRefresh?: boolean;
  verifyPreservedBytes?: boolean;
  historyService?: RuleHistoryService;
  configService?: RuleConfigService;
  auditLogger?: RuleAuditLogger;
  logger?: EventLogger;
  redactionPolicy?: RedactionPolicy;
  indexedDB?: IDBFactory | null;
  historyDbName?: string;
  nowIso?: () => string;
}

// ---------------------------------------------------------------------------
// 2. Missing & Duplicate Analysis Contracts
// ---------------------------------------------------------------------------

export interface MissingTokenFrequency {
  token: string;
  count: number;
  rate: number;
}

export interface MissingTokenBreakdown {
  trueNulls: number;
  emptyStrings: number;
  whitespaceOnly: number;
  nullLikeTokens: number;
  customNullTokens: number;
  totalMissing: number;
  missingRate: number;
  nullLikeTokenFrequencies?: readonly MissingTokenFrequency[];
}

export interface MissingnessPattern {
  patternId: string;
  missingColumns: readonly string[];
  rowCount: number;
  rowRate: number;
  includesRequiredFields: boolean;
  missingRequiredCount: number;
}

export interface MissingnessPairCoOccurrence {
  columnA: string;
  columnB: string;
  coMissingCount: number;
  coMissingRate: number;
  conditionalRateAGivenB: number;
  conditionalRateBGivenA: number;
}

export interface ColumnMissingAnalysis {
  columnName: string;
  required: boolean;
  totalRows: number;
  nonMissingCount: number;
  breakdown: MissingTokenBreakdown;
}

export interface DuplicateGroupDiagnostic {
  duplicateGroupId: string;
  keyDigestRedacted: string;
  matchColumns: readonly string[];
  survivorRowId: string;
  survivorRowIndex: number;
  duplicateRowIds: readonly string[];
  duplicateRowIndices: readonly number[];
  duplicateCount: number;
  totalGroupRows: number;
  normalizationApplied: readonly string[];
}

export interface DuplicateAnalysisSummary {
  matchScope: 'full_row' | 'key_columns';
  matchColumns: readonly string[];
  normalizationApplied: readonly string[];
  survivorStrategy: DuplicateSurvivorPolicy;
  totalRowsEvaluated: number;
  uniqueRowCount: number;
  duplicateGroupCount: number;
  duplicateRowCount: number;
  excessDuplicateCount: number;
  affectedRowRate: number;
  groups: readonly DuplicateGroupDiagnostic[];
  truncated: boolean;
  omittedGroupsCount: number;
}

export interface MissingAndDuplicateReport {
  notModified: false;
  reportId: string;
  scopeView: Extract<DataScopeView, 'original_preserved' | 'current_cleaned'>;
  snapshotVersion: string;
  etag: string;
  cacheHit: boolean;
  cacheKey: QualitySnapshotCacheKey;
  tenantId: string;
  datasetId: string;
  checksumSha256: string;
  preservedFileVerified: boolean;
  generatedAt: string;
  totalRows: number;
  columnCount: number;
  totalCells: number;
  datasetMissingBreakdown: MissingTokenBreakdown;
  rowMissingnessSummary: {
    rowsMissingZero: number;
    rowsMissingOne: number;
    rowsMissingTwoOrMore: number;
    rowsMissingTwoOrMoreRequired: number;
    requiredColumnsEvaluated: readonly string[];
  };
  missingByColumn: readonly ColumnMissingAnalysis[];
  missingnessPatterns: readonly MissingnessPattern[];
  missingnessPatternsTruncated: boolean;
  pairwiseCoOccurrence: readonly MissingnessPairCoOccurrence[];
  exactRowDuplicates: DuplicateAnalysisSummary;
  keyBasedDuplicates: DuplicateAnalysisSummary | null;
  evaluatedCandidateKeyColumns: readonly string[];
  samplingMetadata: QualitySamplingMetadata;
}

export type MissingAndDuplicateResponse =
  | MissingAndDuplicateReport
  | QualityNotModifiedResponse;

// ---------------------------------------------------------------------------
// 3. Reproducible Data Quality Score & History Contracts
// ---------------------------------------------------------------------------

export type QualityGradeBand = 'A' | 'B' | 'C' | 'D' | 'F';

export interface QualityDimensionScore {
  dimension: QualityDimensionId;
  score: number;
  weight: number;
  weightedContribution: number;
  penaltyPoints: number;
  formula: string;
  numerator: number;
  denominator: number;
  notes: string;
}

export interface QualityPenaltyItem {
  scope: 'column' | 'rule';
  targetId: string;
  dimension: QualityDimensionId;
  pointsLost: number;
  affectedCount: number;
  reasonCode: string;
  messageMasked: string;
}

export interface QualityScoreHistoryEntry {
  entryId: string;
  compositeKey: string;
  tenantId: string;
  datasetId: string;
  checksumSha256: string;
  ruleSetVersion: string;
  runId: string;
  schemaVersion: string;
  scopeView: Extract<DataScopeView, 'original_preserved' | 'current_cleaned'>;
  timestamp: string;
  overallScore: number;
  grade: QualityGradeBand;
  dimensionScores: Readonly<Record<QualityDimensionId, number>>;
  isCompensated?: boolean;
  compensatesRunId?: string;
}

export interface DataQualityScoreReport {
  notModified: false;
  reportId: string;
  scopeView: Extract<DataScopeView, 'original_preserved' | 'current_cleaned'>;
  snapshotVersion: string;
  etag: string;
  cacheHit: boolean;
  cacheKey: QualitySnapshotCacheKey;
  tenantId: string;
  datasetId: string;
  checksumSha256: string;
  preservedFileVerified: boolean;
  ruleSetVersion: string;
  runId: string;
  schemaVersion: string;
  generatedAt: string;
  overallScore: number;
  grade: QualityGradeBand;
  weights: QualityDimensionWeights;
  dimensions: readonly QualityDimensionScore[];
  dimensionMap: Readonly<Record<QualityDimensionId, QualityDimensionScore>>;
  penaltiesByColumn: readonly QualityPenaltyItem[];
  penaltiesByRule: readonly QualityPenaltyItem[];
  topPenalties: readonly QualityPenaltyItem[];
  samplingMetadata: QualitySamplingMetadata;
  notes: readonly string[];
}

export type DataQualityScoreResponse =
  | DataQualityScoreReport
  | QualityNotModifiedResponse;

// ---------------------------------------------------------------------------
// 4. Before/After Cleaned State Comparison & Attribution Contracts
// ---------------------------------------------------------------------------

export type DeltaDirection = 'improved' | 'regressed' | 'unchanged';

export interface MetricDelta {
  before: number;
  after: number;
  absoluteDelta: number;
  percentDelta: number | null;
  direction: DeltaDirection;
}

export interface ColumnComparisonDelta {
  columnName: string;
  missingCount: MetricDelta;
  missingRate: MetricDelta;
  trueNulls: MetricDelta;
  emptyStrings: MetricDelta;
  whitespaceOnly: MetricDelta;
  nullLikeTokens: MetricDelta;
  duplicateValueCount: MetricDelta;
  typeAndFormatIssues: MetricDelta;
  encodingIssues: MetricDelta;
  outlierAndConstraintIssues: MetricDelta;
  totalIssues: MetricDelta;
}

export type RuleAttributionChangeType =
  | 'rule_execution'
  | 'undo_compensation'
  | 'schema_change'
  | 'unattributed';

export interface RuleRunAttribution {
  ruleId: string;
  ruleName?: string;
  runId: string;
  changeType: RuleAttributionChangeType;
  impactSummary: string;
  affectedColumns: readonly string[];
  affectedRows: number;
  modifiedCells?: number;
  quarantinedRows?: number;
  droppedRows?: number;
  scoreDeltaEstimate: number;
  timestamp?: string;
  compensatesRunId?: string;
}

export interface QuarantineDeltaSummary {
  beforeQuarantinedCount: number;
  afterQuarantinedCount: number;
  netDelta: number;
  beforeQuarantineRate: number;
  afterQuarantineRate: number;
  byReasonCode: readonly {
    reasonCode: string;
    count: number;
  }[];
}

export interface ComparisonSummaryStatement {
  statementId: string;
  category: 'headline' | 'columns' | 'quarantine' | 'risk' | 'rollback';
  message: string;
}

export interface CleanedStateComparisonReport {
  notModified: false;
  reportId: string;
  snapshotVersion: string;
  etag: string;
  cacheHit: boolean;
  cacheKey: QualitySnapshotCacheKey;
  tenantId: string;
  datasetId: string;
  checksumSha256: string;
  preservedFileVerified: boolean;
  ruleSetVersion: string;
  runId: string;
  schemaVersion: string;
  generatedAt: string;
  reconciliation: {
    originalRowCount: number;
    cleanedRowCount: number;
    quarantinedRowCount: number;
    droppedRowCount: number;
    reconciliationBalanced: boolean;
    unaccountedDelta: number;
    retentionRate: number;
    quarantineRate: number;
    dropRate: number;
  };
  beforeScore: number;
  afterScore: number;
  beforeGrade: QualityGradeBand;
  afterGrade: QualityGradeBand;
  gradeTransition: string;
  overallScoreDelta: MetricDelta;
  dimensionDeltas: Readonly<Record<QualityDimensionId, MetricDelta>>;
  overallDeltas: {
    missingCells: MetricDelta;
    missingRate: MetricDelta;
    trueNulls: MetricDelta;
    emptyStrings: MetricDelta;
    whitespaceOnly: MetricDelta;
    nullLikeTokens: MetricDelta;
    exactDuplicateRows: MetricDelta;
    exactDuplicateRate: MetricDelta;
    keyDuplicateRows: MetricDelta;
    keyDuplicateRate: MetricDelta;
    typeAndSchemaMismatches: MetricDelta;
    encodingIssues: MetricDelta;
    outlierAndConstraintViolations: MetricDelta;
  };
  schemaDrift: {
    status: string;
    totalDriftCount: number;
    schemaVersionBefore: string;
    schemaVersionAfter: string;
  };
  quarantineDelta: QuarantineDeltaSummary;
  columnDeltas: readonly ColumnComparisonDelta[];
  attributions: readonly RuleRunAttribution[];
  isRestoredOrCompensated: boolean;
  compensatedRunId: string | null;
  remainingRiskCount: number;
  summaryStatements: readonly ComparisonSummaryStatement[];
}

export type CleanedStateComparisonResponse =
  | CleanedStateComparisonReport
  | QualityNotModifiedResponse;
