export type ColumnDataType = 'string' | 'number' | 'integer' | 'date' | 'boolean' | 'email';

export type IssueSeverity = 'invalid' | 'warning';

export type IssueCode =
  | 'MISSING_REQUIRED'
  | 'MISSING_OPTIONAL'
  | 'DUPLICATE_EXACT'
  | 'DUPLICATE_KEY'
  | 'INVALID_TYPE'
  | 'OCR_TYPO_SUSPECT'
  | 'OUT_OF_RANGE'
  | 'INCONSISTENT_CASE'
  | 'LEADING_TRAILING_SPACE'
  | 'NON_ISO_DATE'
  | 'AMBIGUOUS_DATE'
  | 'INVALID_DATE'
  | 'INVALID_EMAIL'
  | 'SCHEMA_MISMATCH'
  | 'OUTLIER_IQR'
  | 'NULL_TOKEN';

export type RowStatus = 'cleaned' | 'quarantined' | 'approved_override' | 'excluded';

export type HumanActionType = 'correct' | 'keep_as_is' | 'exclude';

export type DateDisambiguation = 'strict_quarantine' | 'dmy' | 'mdy';

export type TextCasingMode = 'none' | 'title_case' | 'upper_case' | 'lower_case';

export interface RawRow {
  /** 1-based original row number from the uploaded file (excluding header) */
  sourceRow: number;
  values: Record<string, string>;
}

export interface ColumnSchemaRule {
  column: string;
  expectedType: ColumnDataType;
  required: boolean;
  unique: boolean;
  min?: number;
  max?: number;
  allowNegative?: boolean;
  /** Comma-separated allowed categorical values (optional enum check) */
  allowedValues?: string[];
  /** Optional regex pattern for string format validation */
  pattern?: string;
  casingMode: TextCasingMode;
  trimWhitespace: boolean;
}

export interface CleaningRuleConfig {
  version: string;
  label: string;
  trimWhitespace: boolean;
  normalizeNullTokens: boolean;
  normalizeTextCasing: boolean;
  parseUnambiguousDates: boolean;
  dateDisambiguation: DateDisambiguation;
  deduplicateExactRows: boolean;
  quarantineDuplicateKeys: boolean;
  primaryKeyColumn: string;
  autoFixOcrDigits: boolean; // OFF by default (safe rule: ambiguous values quarantined!)
  quarantineOutOfRange: boolean;
  quarantineMissingRequired: boolean;
  quarantineMissingOptional: boolean;
  detectOutliersIqr: boolean;
}

export interface RuleRecipePreset {
  id: string;
  name: string;
  savedAt: string;
  rules: CleaningRuleConfig;
  schema?: ColumnSchemaRule[];
}

export interface CellIssue {
  column: string;
  code: IssueCode;
  severity: IssueSeverity;
  rawValue: string;
  message: string;
  autoFixable: boolean;
  suggestedValue?: string;
}

export interface ConfirmedWarningRecord {
  column: string;
  code: IssueCode;
  rawValue: string;
}

export interface ProcessedRow {
  sourceRow: number;
  status: RowStatus;
  originalValues: Record<string, string>;
  cleanedValues: Record<string, string>;
  issues: CellIssue[];
  reasonCodes: IssueCode[];
  humanDecision?: {
    action: HumanActionType;
    note: string;
    timestamp: string;
    previousValues?: Record<string, string>;
    confirmedWarnings?: ConfirmedWarningRecord[];
  };
}

export interface AuditEvent {
  id: string;
  timestamp: string;
  sourceRow: number;
  column: string;
  ruleId: string;
  ruleVersion: string;
  actor: 'auto-rule' | 'human-review' | 'system';
  action: 'TRIM' | 'NORMALIZE_NULL' | 'NORMALIZE_CASE' | 'FORMAT_DATE' | 'DEDUPLICATE' | 'QUARANTINE' | 'OCR_FIX' | 'HUMAN_CORRECT' | 'HUMAN_KEEP' | 'HUMAN_EXCLUDE' | 'PRESERVE_ORIGINAL' | 'SCHEMA_CHECK';
  beforeValue: string;
  afterValue: string;
  reason: string;
  statusAfter: string;
}

export interface ColumnProfile {
  column: string;
  inferredType: ColumnDataType;
  totalCount: number;
  nonNullCount: number;
  missingCount: number;
  missingPct: number;
  uniqueCount: number;
  nullTokenCount: number;
  invalidTypeCount: number;
  numericStats?: {
    min: number;
    max: number;
    mean: number;
    median: number;
  };
  sampleValues: string[];
  topValues: Array<{ value: string; count: number }>;
}

export interface DatasetProfile {
  rowCount: number;
  columnCount: number;
  totalCells: number;
  missingCells: number;
  completenessPct: number;
  exactDuplicateRows: number;
  duplicateKeyRows: number;
  issueCountsByCode: Record<string, number>;
  invalidIssueCount: number;
  warningIssueCount: number;
  columns: ColumnProfile[];
}

export interface FileValidationResult {
  valid: boolean;
  fileName: string;
  fileExtension: string;
  fileSizeBytes: number;
  sheetName: string;
  availableSheets: string[];
  encodingNote: string;
  checks: Array<{
    name: string;
    passed: boolean;
    detail: string;
  }>;
}

export interface PreservedDataset {
  id: string;
  fileName: string;
  fileExtension: string;
  fileSizeBytes: number;
  sheetName: string;
  availableSheets: string[];
  uploadedAt: string;
  sha256: string;
  rawCsvText: string;
  headers: string[];
  rows: RawRow[];
  validation: FileValidationResult;
  sourceKind: 'upload' | 'sample';
  sampleTitle?: string;
}

export interface PipelineRunSummary {
  runId: string;
  timestamp: string;
  datasetName: string;
  datasetSha256: string;
  outputFingerprint: string;
  ruleVersion: string;
  ruleConfig: CleaningRuleConfig;
  schemaSnapshot: ColumnSchemaRule[];
  totalRows: number;
  cleanedCount: number;
  quarantinedCount: number;
  excludedCount: number;
  overrideCount: number;
  deduplicatedCount: number;
  auditEventCount: number;
  beforeCompletenessPct: number;
  afterCompletenessPct: number;
  issueCountsBefore: Record<string, number>;
}

export type WorkspaceTab = 'home' | 'upload' | 'profile' | 'rules' | 'data' | 'audit' | 'export';

export interface PipelineStageInfo {
  stage: number;
  title: string;
  shortTitle: string;
  description: string;
  status: 'complete' | 'active' | 'pending' | 'attention';
  detail?: string;
}
