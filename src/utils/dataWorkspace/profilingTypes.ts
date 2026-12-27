import type { EventLogger } from '../eventLog';
import type {
  RuleAuditLogger,
  RuleValidationResult,
  SafeExecutionResult,
  SchemaValidationContext,
} from '../rulesEngine/phase2Types';
import type {
  RecommendationContext,
  RecommendationResult,
  RuleHistoryService,
} from '../rulesEngine';
import type { RuleConfigService } from '../rulesEngine/ruleConfigService';
import type {
  PreviewOptions,
  PreviewResult,
  RedactionPolicy,
  RuleConfig,
  RuleScope,
} from '../rulesEngine/types';
import type {
  DataScopeView,
  ReadAuthContext,
  SamplingMetadata,
} from './types';

// ---------------------------------------------------------------------------
// 1. Deep Column Profiling Contracts
// ---------------------------------------------------------------------------

export interface TopValueEntry {
  value: string;
  count: number;
  percentage: number;
  masked: boolean;
  isOther?: boolean;
}

export interface StringShapeSignature {
  signature: string;
  count: number;
  percentage: number;
}

export interface PrimaryKeyCandidateReport {
  isCandidate: boolean;
  score: number;
  reason: string;
  nullBlocking: boolean;
  duplicateCount: number;
}

export interface CompositeKeyCandidateHint {
  columns: readonly string[];
  score: number;
  uniquenessRatio: number;
  duplicateGroupCount: number;
  reason: string;
}

export interface NumericDeepStats {
  finiteCount: number;
  zeroCount: number;
  negativeCount: number;
  min: number | null;
  max: number | null;
  mean: number | null;
  stdDev: number | null;
  p1: number | null;
  p5: number | null;
  p25: number | null;
  q1: number | null;
  p50: number | null;
  median: number | null;
  p75: number | null;
  q3: number | null;
  p95: number | null;
  p99: number | null;
  iqr: number | null;
  iqrOutlierCount: number;
  zScoreOutlierCount: number;
}

export interface StringShapeStats {
  minLength: number;
  maxLength: number;
  avgLength: number;
  charClassRatios: {
    alpha: number;
    numeric: number;
    whitespace: number;
    punctuation: number;
    controlOrNonAscii: number;
  };
  patternSignatures: readonly StringShapeSignature[];
}

export interface DateConsistencyProfile {
  parseableCount: number;
  unparseableCount: number;
  minIso: string | null;
  maxIso: string | null;
  formatDistribution: {
    ISO: number;
    DMY: number;
    MDY: number;
    YMD: number;
    excel_serial: number;
    unparseable: number;
  };
  formatConsistencyRatio: number;
  ambiguousDateCount: number;
  timezoneConsistency: {
    zCount: number;
    explicitOffsetCount: number;
    missingOffsetCount: number;
    mixedOffsets: boolean;
    distinctOffsets: readonly string[];
  };
}

export interface CategoricalSkewProfile {
  entropyBits: number;
  normalizedEntropy: number;
  dominantValueSkewRatio: number;
  singletonCount: number;
  rareCategoryCount: number;
  booleanTokenConsistency: number | null;
}

export interface ColumnDeepProfile {
  columnName: string;
  inferredSemanticType: SemanticColumnType;
  isSensitiveColumn: boolean;
  totalRows: number;
  nullCount: number;
  emptyCount: number;
  whitespaceOnlyCount: number;
  nullLikeTokenCount: number;
  effectiveMissingRate: number;
  nonMissingCount: number;
  distinctCount: number;
  isDistinctEstimate: boolean;
  cardinalityRatio: number;
  duplicateValueCount: number;
  duplicateFrequencyRate: number;
  uniqueKeyCandidate: PrimaryKeyCandidateReport;
  topValues: readonly TopValueEntry[];
  numeric?: NumericDeepStats;
  stringShape?: StringShapeStats;
  dateConsistency?: DateConsistencyProfile;
  categoricalSkew?: CategoricalSkewProfile;
  issueSummary?: ColumnIssueSummary;
}

export interface ColumnProfileOptions {
  authContext: ReadAuthContext;
  scopeView?: Extract<DataScopeView, 'original_preserved' | 'current_cleaned'>;
  maxSampleRows?: number;
  maxColumns?: number;
  topN?: number;
  cardinalityThreshold?: number;
  includeIssueAnnotations?: boolean;
  issueAnnotationOptions?: Omit<IssueHighlightingContext, 'authContext'>;
  customNullTokens?: readonly string[];
  timeoutMs?: number;
  signal?: AbortSignal;
  auditLogger?: RuleAuditLogger;
  logger?: EventLogger;
  redactionPolicy?: RedactionPolicy;
  nowIso?: () => string;
}

export interface DatasetColumnProfileReport {
  profileId: string;
  scopeView: Extract<DataScopeView, 'original_preserved' | 'current_cleaned'>;
  snapshotVersion: string;
  checksumSha256: string;
  preservedFileVerified: boolean;
  tenantId: string;
  datasetId: string;
  generatedAt: string;
  totalRows: number;
  columnCount: number;
  samplingMetadata: SamplingMetadata;
  compositeKeyHints: readonly CompositeKeyCandidateHint[];
  columns: readonly ColumnDeepProfile[];
  issueSummary?: readonly ColumnIssueSummary[];
  issueRollup?: IssueSeverityRollup;
  issueAnnotations?: IssueHighlightingPayload;
}

// ---------------------------------------------------------------------------
// 2. Deterministic Issue Highlighting Metadata Contracts
// ---------------------------------------------------------------------------

export type IssueType =
  | 'missing_token'
  | 'empty_or_whitespace'
  | 'type_mismatch'
  | 'format_mismatch'
  | 'mixed_encoding'
  | 'duplicate_value'
  | 'duplicate_row'
  | 'constraint_violation'
  | 'statistical_outlier'
  | 'ambiguous_date';

export type IssueSeverity = 'info' | 'warning' | 'error' | 'critical';

export interface CellIssueAnnotation {
  columnName: string;
  rowId: string;
  rowIndex: number;
  issueType: IssueType;
  severity: IssueSeverity;
  code: string;
  message: string;
  sampleValueMasked: string;
}

export interface ColumnIssueSummary {
  columnName: string;
  totalIssues: number;
  byIssueType: Readonly<Record<IssueType, number>>;
  bySeverity: Readonly<Record<IssueSeverity, number>>;
  highestSeverity: IssueSeverity | null;
}

export interface IssueSeverityRollup {
  totalAnnotationsDetected: number;
  returnedAnnotationsCount: number;
  affectedRowCount: number;
  bySeverity: Readonly<Record<IssueSeverity, number>>;
  byIssueType: Readonly<Record<IssueType, number>>;
  topOffendingColumns: readonly {
    columnName: string;
    totalIssues: number;
    highestSeverity: IssueSeverity;
  }[];
}

export interface IssueHighlightingPayload {
  scopeView: DataScopeView;
  snapshotVersion: string;
  checksumSha256: string;
  annotations: readonly CellIssueAnnotation[];
  columnSummaries: readonly ColumnIssueSummary[];
  rollup: IssueSeverityRollup;
  truncated: boolean;
  omittedCount: number;
}

export interface IssueHighlightingOptions {
  scopeView?: DataScopeView;
  maxAnnotationsTotal?: number;
  maxAnnotationsPerColumn?: number;
  customNullTokens?: readonly string[];
  outlierMethod?: 'iqr' | 'z_score' | 'modified_z_score';
  redactionPolicy?: RedactionPolicy;
}

export interface IssueHighlightingContext extends IssueHighlightingOptions {
  authContext?: ReadAuthContext;
  schemaContext?: SchemaValidationContext;
  ruleConfigs?: readonly RuleConfig[];
  typeDetections?: readonly TypeDetectionResult[];
  timeoutMs?: number;
  signal?: AbortSignal;
  auditLogger?: RuleAuditLogger;
  nowIso?: () => string;
}

// ---------------------------------------------------------------------------
// 3. Semantic Data Type Detection & Correction Planning Contracts
// ---------------------------------------------------------------------------

export type SemanticColumnType =
  | 'integer'
  | 'float'
  | 'currency'
  | 'boolean'
  | 'iso_date'
  | 'iso_datetime'
  | 'email'
  | 'phone'
  | 'url'
  | 'enum'
  | 'string';

export interface CompetingTypeCandidate {
  type: SemanticColumnType;
  score: number;
  matchedCount: number;
}

export interface ConflictingSampleMasked {
  rowId: string;
  rowIndex: number;
  maskedValue: string;
  reason: string;
}

export interface TypeDetectionResult {
  columnName: string;
  detectedType: SemanticColumnType;
  confidence: number;
  parseSuccessRatio: number;
  nonMissingCount: number;
  conflictCount: number;
  ambiguousDateDetected: boolean;
  competingCandidates: readonly CompetingTypeCandidate[];
  detectedEvidence: {
    currencySymbols: readonly string[];
    booleanTokenPairs: readonly string[];
    dominantDateOrder: 'ISO' | 'DMY' | 'MDY' | 'YMD' | 'AMBIGUOUS' | 'NONE';
    enumCardinality: number | null;
    regexPatternMatched?: string;
  };
  conflictingSamples: readonly ConflictingSampleMasked[];
}

export interface TypeConversionSpec {
  columnName: string;
  targetType: SemanticColumnType;
  dateOrder: 'DMY' | 'MDY' | 'YMD' | 'strict_reject';
  defaultSourceOffset: string;
  stripCurrencySymbols: boolean;
  decimalSeparator: '.' | ',';
  thousandsSeparator: ',' | '.' | ' ' | '';
  booleanTruthyTokens?: readonly string[];
  booleanFalsyTokens?: readonly string[];
  allowedEnumValues?: readonly string[];
  enumMap?: Readonly<Record<string, string>>;
  excelSerialDates?: boolean;
  failurePolicy: 'quarantine' | 'nullify' | 'skip';
}

export interface TypeCorrectionPlanItem {
  planId: string;
  columnName: string;
  currentSchemaType: string | null;
  targetSemanticType: SemanticColumnType;
  confidence: number;
  estimatedAffectedRows: number;
  estimatedFailureRows: number;
  conversionSpec: TypeConversionSpec;
  ruleDraft: RuleConfig;
  validation: RuleValidationResult;
  requiresExplicitApproval: true;
  previewHook: (options?: PreviewOptions) => Promise<PreviewResult>;
}

export interface TypeCorrectionPlanReport {
  planSetId: string;
  scopeView: DataScopeView;
  checksumSha256: string;
  preservedFileVerified: boolean;
  schemaVersion: string;
  detections: readonly TypeDetectionResult[];
  planItems: readonly TypeCorrectionPlanItem[];
  generatedAt: string;
}

export interface TypeCorrectionExecutionOptions {
  authContext: ReadAuthContext;
  explicitlyApproved: boolean;
  actorId?: string;
  scope?: RuleScope;
  schemaContext?: SchemaValidationContext;
  errorPolicy?: 'abort' | 'quarantine' | 'skip';
  auditLogger?: RuleAuditLogger;
  ruleSetVersion?: string;
  timeoutMs?: number;
  abortSignal?: AbortSignal;
}

// ---------------------------------------------------------------------------
// 4. AI-Assisted Per-Column Correction Recommendations Contracts
// ---------------------------------------------------------------------------

export interface RedactedColumnCorrectionPayload {
  payloadVersion: '1.0';
  checksumSha256: string;
  totalRows: number;
  columnCount: number;
  columns: readonly {
    columnName: string;
    inferredSemanticType: SemanticColumnType;
    confidence: number;
    effectiveMissingRate: number;
    duplicateFrequencyRate: number;
    issueCount: number;
    issueTypes: readonly IssueType[];
    patternSignatures: readonly string[];
    isSensitiveColumn: boolean;
  }[];
  redactionReport: {
    piiStripped: true;
    rawRowsExcluded: true;
    scrubbedCount: number;
  };
}

export interface ColumnCorrectionProviderContext {
  timeoutMs: number;
  signal?: AbortSignal;
  scope?: RuleScope;
}

export interface ProviderColumnCorrectionDraft {
  columnName: string;
  targetType?: SemanticColumnType;
  issueType?: IssueType;
  category: RuleConfig['category'];
  name?: string;
  params: Record<string, unknown>;
  confidence?: number;
  rationale?: string;
  failurePolicy?: 'quarantine' | 'nullify' | 'skip';
}

export interface ColumnCorrectionProvider {
  readonly providerId: string;
  suggestColumnCorrections: (
    redactedPayload: RedactedColumnCorrectionPayload,
    context: ColumnCorrectionProviderContext
  ) => Promise<ProviderColumnCorrectionDraft[]>;
}

export interface ColumnCorrectionRecommendation {
  recommendationId: string;
  columnName: string;
  targetType?: SemanticColumnType;
  issueType: IssueType;
  severity: IssueSeverity;
  ruleDraft: RuleConfig;
  validation: RuleValidationResult;
  confidence: number;
  impactRatio: number;
  rankScore: number;
  rationale: string;
  estimatedAffectedRows: number;
  estimatedFailedRows: number;
  failurePolicy: 'quarantine' | 'nullify' | 'skip';
  source: 'ai_provider' | 'heuristic_fallback';
  fallbackReason?: string;
  previewHook: (options?: PreviewOptions) => Promise<PreviewResult>;
  requiresExplicitApproval: true;
  autoApplied: false;
}

export interface ColumnCorrectionContext {
  authContext: ReadAuthContext;
  scope?: RuleScope;
  scopeView?: Extract<DataScopeView, 'original_preserved' | 'current_cleaned'>;
  schemaContext?: SchemaValidationContext;
  existingRules?: readonly RuleConfig[];
  maxSampleRows?: number;
  maxRecommendations?: number;
  provider?: ColumnCorrectionProvider;
  rulesProvider?: RecommendationContext['provider'];
  allowExternalProvider?: boolean;
  timeoutMs?: number;
  abortSignal?: AbortSignal;
  redactionPolicy?: RedactionPolicy;
  auditLogger?: RuleAuditLogger;
  logger?: EventLogger;
  nowIso?: () => string;
}

export interface CorrectionRecommendationResult {
  recommendationSetId: string;
  source: 'ai_provider' | 'heuristic_fallback';
  fallbackReason?: string;
  checksumSha256: string;
  outboundPayloadRedacted: RedactedColumnCorrectionPayload;
  baseRulesResult: RecommendationResult;
  recommendations: readonly ColumnCorrectionRecommendation[];
  rejectedProviderDraftsCount: number;
  generatedAt: string;
  auditEventId?: string;
}

export interface ColumnCorrectionApprovalRequest {
  authContext: ReadAuthContext;
  approvedRecommendationIds: readonly string[];
  explicitlyConfirmed: boolean;
  actorId: string;
  reason?: string;
  scope?: RuleScope;
  schemaContext?: SchemaValidationContext;
  configService?: RuleConfigService;
  historyService?: RuleHistoryService;
  auditLogger?: RuleAuditLogger;
  ruleSetVersion?: string;
  errorPolicy?: 'abort' | 'quarantine' | 'skip';
  timeoutMs?: number;
  abortSignal?: AbortSignal;
}

export interface ColumnCorrectionApprovalResult {
  executed: boolean;
  approvedRecommendationIds: readonly string[];
  appliedRuleIds: readonly string[];
  rejectedRuleIds: readonly string[];
  validationErrors: readonly { ruleId: string; message: string }[];
  executionResult?: SafeExecutionResult;
  auditEventId?: string;
}
