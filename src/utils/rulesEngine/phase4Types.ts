import type { ColumnDataType, RawRow } from '../../types/pipeline';
import type { EventLogger } from '../eventLog';
import type {
  ExecutionErrorPolicy,
  QuarantinedExecutionRecord,
  RuleAuditLogger,
  RuleExecutionTelemetry,
  RuleValidationResult,
  SchemaDriftEntry,
  SchemaValidationContext,
  SkippedExecutionRecord,
} from './phase2Types';
import type { RuleConfigService } from './ruleConfigService';
import type {
  PreviewOptions,
  PreviewResult,
  RedactionPolicy,
  RuleCategoryId,
  RuleConfig,
  RuleParameterSchema,
  RuleScope,
  RuleSeverity,
  RulesEnginePersistenceOptions,
} from './types';

// ---------------------------------------------------------------------------
// 1. Safe Expression AST & Safety Contracts
// ---------------------------------------------------------------------------

export type ExpressionLiteralValue = string | number | boolean | null;

export type ExpressionAstNode =
  | { type: 'Literal'; value: ExpressionLiteralValue; offset: number }
  | { type: 'Identifier'; name: string; offset: number }
  | { type: 'RowField'; field: string; offset: number }
  | { type: 'ArrayLiteral'; elements: ExpressionAstNode[]; offset: number }
  | { type: 'Unary'; operator: '!' | '-' | '+'; argument: ExpressionAstNode; offset: number }
  | {
      type: 'Binary';
      operator:
        | '+'
        | '-'
        | '*'
        | '/'
        | '%'
        | '=='
        | '!='
        | '<'
        | '<='
        | '>'
        | '>='
        | '&&'
        | '||';
      left: ExpressionAstNode;
      right: ExpressionAstNode;
      offset: number;
    }
  | {
      type: 'Conditional';
      test: ExpressionAstNode;
      consequent: ExpressionAstNode;
      alternate: ExpressionAstNode;
      offset: number;
    }
  | { type: 'Call'; callee: string; args: ExpressionAstNode[]; offset: number };

export interface ExpressionSafetyViolation {
  code: string;
  offset: number;
  message: string;
}

export interface ExpressionSafetyLimits {
  maxExpressionLength?: number;
  maxAstDepth?: number;
  maxAstNodes?: number;
  maxEvalSteps?: number;
}

export interface CustomRuleSafetyReport {
  safe: boolean;
  violations: ExpressionSafetyViolation[];
  astDepth: number;
  astNodeCount: number;
  referencedFields: string[];
  usedFunctions: string[];
}

export interface CompiledSafeExpression {
  source: string;
  ast: ExpressionAstNode;
  safetyReport: CustomRuleSafetyReport;
  limits: Required<ExpressionSafetyLimits>;
}

export interface SafeExpressionEvalResult {
  ok: boolean;
  value: ExpressionLiteralValue;
  stepsUsed: number;
  error?: string;
}

// ---------------------------------------------------------------------------
// 2. Versioned Rule Templates & Custom Rules Contracts
// ---------------------------------------------------------------------------

export type RuleTemplateScope = 'global' | 'tenant';

export type RuleTemplateParameter = RuleParameterSchema;

export interface RuleTemplate {
  templateId: string;
  version: string;
  name: string;
  description: string;
  category: RuleCategoryId;
  templateScope: RuleTemplateScope;
  tenantId?: string;
  builtIn: boolean;
  deprecated: boolean;
  deprecationReason?: string;
  allowedColumnTypes: readonly ColumnDataType[];
  defaultParams: Record<string, unknown>;
  defaultSeverity: RuleSeverity;
  defaultPriority: number;
  parameterSchemas: readonly RuleTemplateParameter[];
  tags: readonly string[];
  createdAt: string;
  updatedAt: string;
}

export interface CreateTemplateInput {
  templateId: string;
  version?: string;
  name: string;
  description: string;
  category: RuleCategoryId;
  templateScope?: RuleTemplateScope;
  tenantId?: string;
  allowedColumnTypes: readonly ColumnDataType[];
  defaultParams: Record<string, unknown>;
  defaultSeverity?: RuleSeverity;
  defaultPriority?: number;
  parameterSchemas?: readonly RuleTemplateParameter[];
  tags?: readonly string[];
}

export interface TemplateInstantiationRequest {
  templateId: string;
  version?: string;
  ruleId: string;
  name?: string;
  targetFields: string[];
  scope: RuleScope;
  paramOverrides?: Record<string, unknown>;
  enabled?: boolean;
  priority?: number;
  severity?: RuleSeverity;
  dependsOn?: RuleConfig['dependsOn'];
  schemaContext?: SchemaValidationContext;
  persist?: boolean;
  actor?: string;
  reason?: string;
}

export interface TemplateInstantiationResult {
  success: boolean;
  template: RuleTemplate;
  rule?: RuleConfig;
  validation: RuleValidationResult;
  errors: Array<{ code: string; field: string; message: string }>;
}

export type CustomRuleKind = 'declarative_expression' | 'bounded_transform' | 'lookup_mapping';

export type DeclarativeExpressionMode = 'predicate_quarantine' | 'transform_value';

export type CustomRuleDefinition =
  | {
      kind: 'declarative_expression';
      expression: string;
      mode: DeclarativeExpressionMode;
      reasonCode?: string;
      reasonMessage?: string;
      limits?: ExpressionSafetyLimits;
    }
  | {
      kind: 'bounded_transform';
      trimWhitespace?: boolean;
      collapseWhitespace?: boolean;
      caseMode?: 'preserve' | 'lower' | 'upper' | 'title';
      stripPrefix?: string;
      stripSuffix?: string;
      regexFind?: string;
      regexReplace?: string;
      maxReplacements?: number;
    }
  | {
      kind: 'lookup_mapping';
      aliasMap: Record<string, string>;
      caseInsensitive?: boolean;
      fallbackPolicy?: 'keep' | 'quarantine' | 'default';
      defaultValue?: string;
    };

export interface CreateCustomRuleRequest {
  ruleId: string;
  name: string;
  description?: string;
  targetFields: string[];
  scope: RuleScope;
  priority?: number;
  severity?: RuleSeverity;
  enabled?: boolean;
  definition: CustomRuleDefinition;
  schemaContext?: SchemaValidationContext;
  persist?: boolean;
  actor?: string;
  reason?: string;
}

export interface CustomRuleValidationOutcome {
  valid: boolean;
  rule?: RuleConfig;
  safetyReport?: CustomRuleSafetyReport;
  validation?: RuleValidationResult;
  errors: Array<{ code: string; field: string; message: string }>;
}

// ---------------------------------------------------------------------------
// 3. Append-Only Rule History & Compensating Undo Contracts
// ---------------------------------------------------------------------------

export type RuleHistoryEntityType = 'rule_config' | 'rule_run' | 'template' | 'recommendation';

export type RuleHistoryChangeType =
  | 'config_created'
  | 'config_updated'
  | 'config_toggled'
  | 'config_deleted'
  | 'run_executed'
  | 'run_rejected'
  | 'run_rolled_back'
  | 'run_compensated'
  | 'template_instantiated'
  | 'recommendations_applied';

export type RuleHistoryStatus =
  | 'applied'
  | 'validation_rejected'
  | 'rolled_back'
  | 'compensated'
  | 'restored';

export interface RuleHistoryEntry {
  readonly entryId: string;
  readonly sequence: number;
  readonly previousEntryHash: string;
  readonly entryHash: string;
  readonly scopeKey: string;
  readonly entityType: RuleHistoryEntityType;
  readonly entityId: string;
  readonly version: number;
  readonly actor: string;
  readonly timestamp: string;
  readonly changeType: RuleHistoryChangeType;
  readonly diffRedacted: string;
  readonly redacted: boolean;
  readonly checksumSha256: string;
  readonly ruleSetVersion: string;
  readonly runId?: string;
  readonly status: RuleHistoryStatus;
  readonly compensatesRunId?: string;
  readonly idempotencyKey?: string;
  readonly metadata: Readonly<Record<string, string | number | boolean>>;
}

export interface CompensatingSnapshot {
  readonly snapshotId: string;
  readonly scopeKey: string;
  readonly runId?: string;
  readonly checksumSha256: string;
  readonly ruleSetVersion: string;
  readonly rulesSnapshot: readonly RuleConfig[];
  readonly cleanedRows: readonly RawRow[];
  readonly quarantinedRecords: readonly QuarantinedExecutionRecord[];
  readonly skippedRecords: readonly SkippedExecutionRecord[];
  readonly telemetry: readonly RuleExecutionTelemetry[];
  readonly derivedSummary: {
    readonly totalRows: number;
    readonly cleanedCount: number;
    readonly quarantinedCount: number;
    readonly skippedCount: number;
  };
  readonly capturedAt: string;
}

export interface HistoryIntegrityIssue {
  sequence: number;
  entryId: string;
  code: 'BROKEN_CHAIN_LINK' | 'HASH_MISMATCH' | 'SEQUENCE_GAP' | 'INVALID_GENESIS';
  message: string;
}

export interface HistoryIntegrityReport {
  valid: boolean;
  totalEntries: number;
  headHash: string;
  issues: HistoryIntegrityIssue[];
}

export type UndoErrorCode =
  | 'RUN_NOT_FOUND'
  | 'ALREADY_UNDONE'
  | 'VERSION_CONFLICT'
  | 'CHECKSUM_MISMATCH'
  | 'SNAPSHOT_MISSING'
  | 'INVALID_TARGET';

export interface UndoRuleRunRequest {
  runId: string;
  scope?: RuleScope;
  actor: string;
  reason: string;
  expectedChecksumSha256?: string;
  preservedFileBytes?: ArrayBuffer;
  expectedHistorySequence?: number;
  expectedRuleSetVersion?: string;
  allowRetryAfterFailure?: boolean;
  configService?: RuleConfigService;
  auditLogger?: RuleAuditLogger;
  errorPolicy?: ExecutionErrorPolicy;
}

export interface UndoRuleRunResult {
  success: boolean;
  errorCode?: UndoErrorCode;
  errorMessage?: string;
  compensatedRunId: string;
  compensatingEntry?: RuleHistoryEntry;
  restoredSnapshot?: CompensatingSnapshot;
  checksumVerified: boolean;
  reconciledState: {
    ruleSetVersion: string;
    activeRuleCount: number;
    cleanedCount: number;
    quarantinedCount: number;
    skippedCount: number;
  };
}

// ---------------------------------------------------------------------------
// 4. Dataset Profiler & Personalized AI Recommendation Contracts
// ---------------------------------------------------------------------------

export interface ColumnRecommendationSignal {
  column: string;
  inferredType: ColumnDataType;
  rowCount: number;
  missingCount: number;
  missingRate: number;
  nullTokensDetected: string[];
  whitespaceNoiseCount: number;
  whitespaceNoiseRate: number;
  inconsistentCaseCount: number;
  inconsistentCaseRate: number;
  controlCharCount: number;
  delimiterNoiseCount: number;
  mixedTypeRate: number;
  dateSignals: {
    isoCount: number;
    dmyOnlyCount: number;
    mdyOnlyCount: number;
    ambiguousSlashCount: number;
    excelSerialCount: number;
    invalidDateCount: number;
    hasMixedFormats: boolean;
  };
  numericSignals: {
    numericCount: number;
    currencyLikeCount: number;
    booleanLikeCount: number;
    min?: number;
    max?: number;
    q1?: number;
    q3?: number;
    iqrOutlierCount: number;
    zScoreOutlierCount: number;
  };
  distinctCardinality: number;
  nonPiiSampleTokens: string[];
  isSensitiveColumn: boolean;
  maskedFormatPatterns: string[];
}

export interface SchemaDriftSignal {
  column: string;
  kind: SchemaDriftEntry['kind'];
  previousColumn?: string;
  previousType?: ColumnDataType;
  currentType?: ColumnDataType;
}

export interface DatasetRecommendationProfile {
  profileId: string;
  sampledRowCount: number;
  totalRowCount: number;
  columnCount: number;
  checksumSha256: string;
  exactDuplicateRowCount: number;
  exactDuplicateRate: number;
  candidateKeyColumns: Array<{
    columns: string[];
    uniquenessRatio: number;
    duplicateGroupCount: number;
  }>;
  columns: ColumnRecommendationSignal[];
  schemaDriftSignals: SchemaDriftSignal[];
  compareSchemasStatus: string;
  profiledAt: string;
}

export interface RedactedRecommendationPayload {
  payloadVersion: '1.0';
  profileId: string;
  sampledRowCount: number;
  totalRowCount: number;
  columnCount: number;
  exactDuplicateRowCount: number;
  exactDuplicateRate: number;
  candidateKeyColumns: Array<{
    columns: string[];
    uniquenessRatio: number;
    duplicateGroupCount: number;
  }>;
  columns: Array<{
    column: string;
    inferredType: ColumnDataType;
    missingRate: number;
    whitespaceNoiseRate: number;
    inconsistentCaseRate: number;
    controlCharCount: number;
    delimiterNoiseCount: number;
    mixedTypeRate: number;
    dateSignals: ColumnRecommendationSignal['dateSignals'];
    numericSignals: ColumnRecommendationSignal['numericSignals'];
    distinctCardinality: number;
    isSensitiveColumn: boolean;
    maskedFormatPatterns: string[];
  }>;
  schemaDriftSignals: SchemaDriftSignal[];
  redactionReport: {
    piiStripped: true;
    rawRowsExcluded: true;
    scrubbedFieldsCount: number;
  };
}

export interface RuleRecommendationProviderContext {
  timeoutMs: number;
  signal?: AbortSignal;
  scope?: RuleScope;
}

export interface ProviderSuggestedRuleDraft {
  category: RuleCategoryId;
  name?: string;
  targetFields: string[];
  params: Record<string, unknown>;
  priority?: number;
  severity?: RuleSeverity;
  confidence?: number;
  rationale?: string;
}

export interface RuleRecommendationProvider {
  readonly providerId: string;
  suggestRules: (
    redactedPayload: RedactedRecommendationPayload,
    context: RuleRecommendationProviderContext
  ) => Promise<ProviderSuggestedRuleDraft[]>;
}

export type RuleRecommendationSource = 'ai_provider' | 'heuristic_fallback';

export interface RuleRecommendation {
  recommendationId: string;
  ruleDraft: RuleConfig;
  category: RuleCategoryId;
  targetColumns: string[];
  confidence: number;
  impactScore: number;
  estimatedAffectedRows: number;
  estimatedAffectedCells: number;
  rationale: string;
  source: RuleRecommendationSource;
  fallbackReason?: string;
  warnings: string[];
  requiresExplicitApproval: true;
  autoApplied: false;
  previewHook: (options?: PreviewOptions) => Promise<PreviewResult>;
}

export interface RecommendationContext {
  scope?: RuleScope;
  schemaContext?: SchemaValidationContext;
  existingRules?: readonly RuleConfig[];
  maxSampleRows?: number;
  maxRecommendations?: number;
  provider?: RuleRecommendationProvider;
  allowExternalProvider?: boolean;
  timeoutMs?: number;
  abortSignal?: AbortSignal;
  redactionPolicy?: RedactionPolicy;
  auditLogger?: RuleAuditLogger;
  logger?: EventLogger;
  nowIso?: () => string;
}

export interface RecommendationResult {
  recommendationSetId: string;
  source: RuleRecommendationSource;
  fallbackReason?: string;
  profile: DatasetRecommendationProfile;
  outboundPayloadRedacted: RedactedRecommendationPayload;
  recommendations: RuleRecommendation[];
  rejectedProviderDraftsCount: number;
  generatedAt: string;
  auditEventId?: string;
}

export interface ApprovalGateToken {
  readonly approvalTokenId: string;
  readonly recommendationSetId: string;
  readonly approvedIds: readonly string[];
  readonly actor: string;
  readonly reason: string;
  readonly createdAt: string;
  readonly payloadHash: string;
}

export interface RecommendationBatchApplyRequest {
  recommendationResult: RecommendationResult;
  approvalToken: ApprovalGateToken;
  explicitConfirm: boolean;
  configService: RuleConfigService;
  schemaContext?: SchemaValidationContext;
  auditLogger?: RuleAuditLogger;
  historyService?: {
    appendHistoryEntry: (input: {
      scope?: RuleScope;
      entityType: RuleHistoryEntityType;
      entityId: string;
      version: number;
      actor: string;
      changeType: RuleHistoryChangeType;
      diffSummary: string;
      checksumSha256: string;
      ruleSetVersion: string;
      status: RuleHistoryStatus;
      metadata?: Record<string, unknown>;
    }) => Promise<RuleHistoryEntry>;
  };
  ruleSetVersion?: string;
}

export interface RecommendationBatchApplyResult {
  applied: boolean;
  appliedRuleIds: string[];
  skippedRuleIds: string[];
  validationErrors: Array<{ ruleId: string; message: string }>;
  auditEventId?: string;
  historyEntryId?: string;
}

export interface Phase4ServiceOptions extends RulesEnginePersistenceOptions {
  auditLogger?: RuleAuditLogger;
  redactionPolicy?: RedactionPolicy;
}
