import type { DataScopeView, ReadAuthContext } from './types';
import type { ParameterizedFilterClause, FilterGroup } from './types';

// ---------------------------------------------------------------------------
// Dataset Comparison Types
// ---------------------------------------------------------------------------

export type ComparisonMode =
  | 'cross_upload'
  | 'preserved_vs_cleaned'
  | 'preserved_vs_quarantined'
  | 'run_vs_run';

export interface KeyMutationRecord {
  keyDigestRedacted: string;
  changeType: 'added' | 'removed' | 'mutated';
  changedColumns: readonly string[];
  columnDiffsMasked: Readonly<Record<string, { baselineValue: string; targetValue: string }>>;
}

export interface KeyLevelDiffSummary {
  keyColumns: readonly string[];
  totalBaselineKeys: number;
  totalTargetKeys: number;
  addedKeysCount: number;
  removedKeysCount: number;
  mutatedKeysCount: number;
  unchangedKeysCount: number;
  mutationCountsByColumn: Readonly<Record<string, number>>;
  sampleMutations: readonly KeyMutationRecord[];
  truncated: boolean;
}

export interface DuplicateShiftSummary {
  baselineExactDuplicateCount: number;
  targetExactDuplicateCount: number;
  exactDuplicateDelta: number;
  baselineKeyDuplicateCount: number;
  targetKeyDuplicateCount: number;
  keyDuplicateDelta: number;
}

export interface ColumnComparisonReportItem {
  columnName: string;
  status: 'common' | 'added' | 'removed' | 'type_changed' | 'nullability_changed';
  baselineType?: string;
  targetType?: string;
  baselineNullRate: number;
  targetNullRate: number;
  nullRateDelta: number;
  baselineTrueNulls: number;
  targetTrueNulls: number;
}

export interface DatasetComparisonOptions {
  authContext: ReadAuthContext;
  mode?: ComparisonMode;
  baselineScopeView?: DataScopeView;
  targetScopeView?: DataScopeView;
  keyColumns?: readonly string[];
  normalization?: {
    trim?: boolean;
    caseMode?: 'lower' | 'upper' | 'none';
    unicodeNormalize?: boolean;
  };
  maxSampleMutations?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  ifNoneMatch?: string;
  forceRefresh?: boolean;
}

export interface DatasetComparisonReport {
  notModified: false;
  reportId: string;
  comparisonMode: ComparisonMode;
  baselineScopeView: DataScopeView;
  targetScopeView: DataScopeView;
  etag: string;
  snapshotVersion: string;
  cacheHit: boolean;
  generatedAt: string;
  tenantId: string;
  baselineDatasetId: string;
  targetDatasetId: string;
  baselineChecksumSha256: string;
  targetChecksumSha256: string;
  rowReconciliation: {
  baselineRowCount: number;
  targetRowCount: number;
  netRowDelta: number;
  percentRowDelta: number;
  };
  columnReconciliation: {
  baselineColumnCount: number;
  targetColumnCount: number;
  commonColumns: readonly string[];
  addedColumns: readonly string[];
  removedColumns: readonly string[];
  schemaDriftSummary: string;
  };
  keyLevelDiff: KeyLevelDiffSummary | null;
  duplicateShift: DuplicateShiftSummary;
  columnComparison: readonly ColumnComparisonReportItem[];
  qualityScoreDelta: {
  baselineOverallScore: number | null;
  targetOverallScore: number | null;
  scoreDelta: number | null;
  gradeTransition: string;
  dimensionDeltas: Readonly<Record<string, number>>;
  } | null;
  plainLanguageSummaries: readonly string[];
  samplingMetadata: {
  sampled: boolean;
  maxSampleMutations: number;
  mutationsTruncated: boolean;
  };
}

export interface DatasetComparisonNotModified {
  notModified: true;
  etag: string;
  snapshotVersion: string;
  checkedAt: string;
}

export type DatasetComparisonResponse = DatasetComparisonReport | DatasetComparisonNotModified;

// ---------------------------------------------------------------------------
// Interactive Charts Types
// ---------------------------------------------------------------------------

export type ChartTypeId =
  | 'distribution'
  | 'histogram'
  | 'missingness_heatmap'
  | 'before_after_bars'
  | 'run_trendline';

export interface ChartAxisMeta {
  label: string;
  unit?: string;
  scale?: 'linear' | 'log' | 'categorical';
  domainMin?: number;
  domainMax?: number;
}

export interface ChartBucket {
  label: string;
  count: number;
  percentage: number;
  lowerBound?: number;
  upperBound?: number;
  inclusiveUpper?: boolean;
  subCategory?: string;
  redacted?: boolean;
}

export interface ChartDrillDownToken {
  v: 1;
  tenantId: string;
  datasetId: string;
  scopeView: DataScopeView;
  checksumSha256: string;
  chartType: ChartTypeId;
  filterClause: ParameterizedFilterClause | FilterGroup;
  bucketLabel: string;
  issuedAt: string;
}

export interface ChartSeriesPayload {
  seriesId: string;
  title: string;
  xAxis: ChartAxisMeta;
  yAxis: ChartAxisMeta;
  buckets: readonly ChartBucket[];
  drillDownTokens: Readonly<Record<string, ChartDrillDownToken>>;
  downsampled: boolean;
  totalCount: number;
}

export type ChartEmptyStateCode =
  | 'empty_dataset'
  | 'no_numeric_columns'
  | 'insufficient_history'
  | 'all_values_null'
  | 'no_missing_values';

export interface ChartEmptyState {
  empty: true;
  code: ChartEmptyStateCode;
  reason: string;
}

export interface InteractiveChartsOptions {
  authContext: ReadAuthContext;
  scopeView?: DataScopeView;
  chartTypes?: readonly ChartTypeId[];
  targetColumns?: readonly string[];
  histogramStrategy?: 'equal_width' | 'freedman_diaconis' | 'quantile';
  maxBins?: number;
  maxCategories?: number;
  maxMatrixColumns?: number;
  maxRowBuckets?: number;
  maxTrendPoints?: number;
  maxSampleRows?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  ifNoneMatch?: string;
  forceRefresh?: boolean;
}

export interface InteractiveChartsPayload {
  notModified: false;
  etag: string;
  snapshotVersion: string;
  cacheHit: boolean;
  generatedAt: string;
  tenantId: string;
  datasetId: string;
  scopeView: DataScopeView;
  charts: Readonly<Record<ChartTypeId, ChartSeriesPayload | ChartEmptyState>>;
}

export interface InteractiveChartsNotModified {
  notModified: true;
  etag: string;
  snapshotVersion: string;
  checkedAt: string;
}

export type InteractiveChartsResponse = InteractiveChartsPayload | InteractiveChartsNotModified;

// ---------------------------------------------------------------------------
// AI Data Insights Types
// ---------------------------------------------------------------------------

export type InsightCategory =
  | 'anomalous_correlation'
  | 'skew_hotspot'
  | 'drift_hotspot'
  | 'remediation_priority'
  | 'rule_undo_takeaway';

export interface InsightMetricRef {
  metricId: string;
  sourceReport: string;
  columnName?: string;
  observedValue: number | string;
  unit?: string;
}

export interface RedactedInsightContextPayload {
  tenantId: string;
  datasetId: string;
  totalRows: number;
  totalColumns: number;
  overallQualityScore: number | null;
  qualityGrade: string;
  columnNamesMasked: readonly string[];
  aggregateMetrics: Readonly<Record<string, number | string>>;
  metricRegistrySummary: readonly { metricId: string; sourceReport: string; observedValue: number | string }[];
}

export interface DataInsightItem {
  insightId: string;
  category: InsightCategory;
  title: string;
  rationale: string;
  severity: 'info' | 'warning' | 'critical';
  confidence: number; // 0..1
  estimatedAffectedRows: number;
  metricRefs: readonly InsightMetricRef[];
  suggestedAction?: {
    actionType: 'configure_rule' | 'inspect_rows' | 'undo_run' | 'review_drift';
    label: string;
    targetRuleId?: string;
    targetColumn?: string;
    requiresExplicitApproval: true;
    autoApplied: false;
  };
}

export type InsightSource = 'ai_provider' | 'heuristic_fallback';

export interface AiDataInsightsResult {
  reportId: string;
  etag: string;
  snapshotVersion: string;
  generatedAt: string;
  tenantId: string;
  datasetId: string;
  source: InsightSource;
  fallbackReason?: string;
  insights: readonly DataInsightItem[];
  groundingValidationPassed: boolean;
}

export interface InsightProviderAdapter {
  generateInsights(context: RedactedInsightContextPayload, signal?: AbortSignal): Promise<readonly DataInsightItem[]>;
}

export interface AiDataInsightsOptions {
  authContext: ReadAuthContext;
  scopeView?: DataScopeView;
  providerAdapter?: InsightProviderAdapter;
  timeoutMs?: number;
  signal?: AbortSignal;
}

// ---------------------------------------------------------------------------
// Profiling Reports & TTL Artifacts Types
// ---------------------------------------------------------------------------

export interface ProfilingReportSummarySection {
  sectionId: string;
  title: string;
  narrative: string;
  keyMetrics: Readonly<Record<string, number | string>>;
}

export interface ProfilingReportEnvelope {
  reportId: string;
  reportSchemaVersion: string;
  idempotencyKey: string;
  tenantId: string;
  datasetId: string;
  checksumSha256: string;
  ruleSetVersion: string;
  runId: string;
  schemaVersion: string;
  generatedAt: string;
  sourceScopeView: DataScopeView;
  statistics: any;
  columnProfiles: any;
  issueHighlightRollup: any;
  missingAndDuplicates: any;
  qualityScore: any;
  comparisonDelta: any;
  baselineComparison?: any;
  executiveSummaries: readonly ProfilingReportSummarySection[];
  replayed?: boolean;
}

export interface ProfilingReportArtifact {
  artifactId: string;
  reportId: string;
  format: 'json' | 'markdown_summary';
  mimeType: string;
  content: string;
  sizeBytes: number;
  checksumSha256: string;
  createdAt: string;
  expiresAt: string;
  redacted: boolean;
}

export interface ProfilingReportOptions {
  authContext: ReadAuthContext;
  scopeView?: DataScopeView;
  baselineDatasetRef?: any;
  ttlMs?: number;
  includeArtifactFormats?: readonly ('json' | 'markdown_summary')[];
  forceRegenerate?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface ArtifactCleanupResult {
  removedCount: number;
  remainingCount: number;
  freedEstimatedBytes: number;
  cleanedAt: string;
}
