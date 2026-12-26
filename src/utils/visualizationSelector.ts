import type {
  CleaningRuleConfig,
  DatasetProfile,
  IssueCode,
  PipelineRunSummary,
  ProcessedRow,
  RawRow,
} from '../types/pipeline';
import { ISSUE_CODE_LABEL } from './pipelineEngine';

export type CompositionSegmentKey =
  | 'cleaned'
  | 'remaining'
  | 'quarantined'
  | 'skipped';

export interface VisualizationKpi {
  key: 'total' | 'cleaned' | 'remaining' | 'quarantined' | 'skipped';
  label: string;
  count: number;
  pct: number;
}

export interface CompositionSegment {
  key: CompositionSegmentKey;
  label: string;
  description: string;
  count: number;
  pct: number;
  colorToken: 'success' | 'primary' | 'danger' | 'muted';
}

export type BeforeAfterMetricKey =
  | 'validRows'
  | 'missingOrNull'
  | 'typeMismatches'
  | 'duplicates'
  | 'outlierOrConstraintViolations';

export interface BeforeAfterMetric {
  key: BeforeAfterMetricKey;
  label: string;
  shortLabel: string;
  description: string;
  before: number;
  after: number;
  delta: number;
  higherIsBetter: boolean;
  improved: boolean;
}

export interface RemainingWorkItem {
  key: string;
  label: string;
  count: number;
  pct: number;
  invalidCount: number;
  warningCount: number;
  sampleIssue?: string;
}

export interface SchemaComparisonStatus {
  status: 'match' | 'changed' | 'single_run' | 'none';
  label: string;
  detail: string;
  latestRunId: string | null;
  latestRuleVersion: string | null;
  latestTimestamp: string | null;
  previousRunId: string | null;
}

export interface VisualizationReconciliation {
  totalRows: number;
  segmentSum: number;
  isReconciled: boolean;
  pctSum: number;
  isPctReconciled: boolean;
}

export interface PipelineVisualizationPayload {
  state: 'loading' | 'empty' | 'partial' | 'complete';
  totalRows: number;
  processedCount: number;
  unprocessedCount: number;
  checksumSha256: string | null;
  activeRuleVersion: string | null;
  activeRuleLabel: string | null;
  kpis: {
    total: VisualizationKpi;
    cleaned: VisualizationKpi;
    remaining: VisualizationKpi;
    quarantined: VisualizationKpi;
    skipped: VisualizationKpi;
  };
  segments: CompositionSegment[];
  beforeAfter: BeforeAfterMetric[];
  remainingWork: {
    totalPendingIssues: number;
    byColumn: RemainingWorkItem[];
    byRule: RemainingWorkItem[];
  };
  schemaComparison: SchemaComparisonStatus;
  reconciliation: VisualizationReconciliation;
  screenReaderSummary: string;
}

export interface BuildPipelineVisualizationInput {
  rawRows: RawRow[] | null | undefined;
  processedRows: ProcessedRow[] | null | undefined;
  activeRules: CleaningRuleConfig | null | undefined;
  beforeProfile?: DatasetProfile | null;
  afterProfile?: DatasetProfile | null;
  checksumSha256?: string | null;
  latestRun?: PipelineRunSummary | null;
  previousRun?: PipelineRunSummary | null;
  isLoading?: boolean;
  headers?: string[];
}

const TYPE_MISMATCH_CODES = new Set<IssueCode>([
  'INVALID_TYPE',
  'INVALID_DATE',
  'INVALID_EMAIL',
  'OCR_TYPO_SUSPECT',
  'NON_ISO_DATE',
  'AMBIGUOUS_DATE',
  'SCHEMA_MISMATCH',
]);

const DUPLICATE_CODES = new Set<IssueCode>(['DUPLICATE_EXACT', 'DUPLICATE_KEY']);

const CONSTRAINT_OR_OUTLIER_CODES = new Set<IssueCode>([
  'OUT_OF_RANGE',
  'OUTLIER_IQR',
]);

const NULL_TOKENS = new Set([
  '',
  'na',
  'n/a',
  'null',
  'none',
  'nan',
  'nil',
  '-',
  '?',
  'tbd',
]);

/**
 * Deterministic largest-remainder rounding to 1 decimal place (tenths).
 * Guarantees non-zero total arrays sum to exactly 100.0%.
 */
export function allocatePercentages(counts: number[]): number[] {
  const safeCounts = counts.map((c) => (Number.isFinite(c) && c > 0 ? c : 0));
  const total = safeCounts.reduce((sum, c) => sum + c, 0);
  if (total === 0) return safeCounts.map(() => 0);

  const targetTenths = 1000;
  const exactTenths = safeCounts.map((c) => (c / total) * targetTenths);
  const floored = exactTenths.map((v) => Math.floor(v + 1e-12));
  let remainder = targetTenths - floored.reduce((sum, v) => sum + v, 0);

  const order = exactTenths
    .map((v, idx) => ({ idx, frac: v - floored[idx] }))
    .sort((a, b) => {
      if (Math.abs(b.frac - a.frac) > 1e-12) return b.frac - a.frac;
      return a.idx - b.idx;
    });

  for (let i = 0; i < order.length && remainder > 0; i++) {
    floored[order[i].idx] += 1;
    remainder -= 1;
  }

  return floored.map((t) => Number((t / 10).toFixed(1)));
}

function sumIssueCodes(
  countsByCode: Record<string, number> | undefined,
  codes: Set<IssueCode>
): number {
  if (!countsByCode) return 0;
  let total = 0;
  for (const code of codes) {
    const val = countsByCode[code];
    if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
      total += val;
    }
  }
  return total;
}

function countIssuesInRows(rows: ProcessedRow[], codes: Set<IssueCode>): number {
  let total = 0;
  for (const row of rows) {
    if (!Array.isArray(row.issues)) continue;
    for (const issue of row.issues) {
      if (codes.has(issue.code)) total += 1;
    }
  }
  return total;
}

function countMissingInRawRows(rows: RawRow[], headers?: string[]): number {
  let missing = 0;
  for (const row of rows) {
    const values = row.values ?? {};
    const keys = headers && headers.length > 0 ? headers : Object.keys(values);
    for (const k of keys) {
      const normalized = String(values[k] ?? '').trim().toLowerCase();
      if (NULL_TOKENS.has(normalized)) missing += 1;
    }
  }
  return missing;
}

function countMissingInCleanedRows(rows: ProcessedRow[], headers?: string[]): number {
  let missing = 0;
  for (const row of rows) {
    const values = row.cleanedValues ?? {};
    const keys = headers && headers.length > 0 ? headers : Object.keys(values);
    for (const k of keys) {
      if (String(values[k] ?? '').trim() === '') missing += 1;
    }
  }
  return missing;
}

function deriveSchemaComparison(
  latestRun: PipelineRunSummary | null | undefined,
  previousRun: PipelineRunSummary | null | undefined
): SchemaComparisonStatus {
  if (!latestRun) {
    return {
      status: 'none',
      label: 'No comparison run yet',
      detail: 'Run the pipeline to record a deterministic output fingerprint.',
      latestRunId: null,
      latestRuleVersion: null,
      latestTimestamp: null,
      previousRunId: null,
    };
  }

  if (!previousRun) {
    return {
      status: 'single_run',
      label: 'Baseline recorded',
      detail: `Single run (${latestRun.ruleVersion}) captured; re-run to verify repeatability.`,
      latestRunId: latestRun.runId,
      latestRuleVersion: latestRun.ruleVersion,
      latestTimestamp: latestRun.timestamp,
      previousRunId: null,
    };
  }

  const sameInput = latestRun.datasetSha256 === previousRun.datasetSha256;
  const sameOutput = latestRun.outputFingerprint === previousRun.outputFingerprint;

  if (sameInput && sameOutput) {
    return {
      status: 'match',
      label: 'Schema comparison matched',
      detail: `Identical output fingerprint against ${previousRun.runId} (${latestRun.ruleVersion}).`,
      latestRunId: latestRun.runId,
      latestRuleVersion: latestRun.ruleVersion,
      latestTimestamp: latestRun.timestamp,
      previousRunId: previousRun.runId,
    };
  }

  return {
    status: 'changed',
    label: 'Outputs changed vs. prior run',
    detail: sameInput
      ? `Rule policy or review edits changed output compared to ${previousRun.runId}.`
      : `Dataset checksum changed compared to ${previousRun.runId}.`,
    latestRunId: latestRun.runId,
    latestRuleVersion: latestRun.ruleVersion,
    latestTimestamp: latestRun.timestamp,
    previousRunId: previousRun.runId,
  };
}

function buildRemainingWorkBreakdowns(
  quarantinedRows: ProcessedRow[],
  unprocessedCount: number
): {
  totalPendingIssues: number;
  byColumn: RemainingWorkItem[];
  byRule: RemainingWorkItem[];
} {
  const colMap = new Map<
    string,
    { count: number; invalidCount: number; warningCount: number; sampleIssue?: string }
  >();
  const ruleMap = new Map<
    string,
    { label: string; count: number; invalidCount: number; warningCount: number }
  >();

  let totalPendingIssues = 0;

  for (const row of quarantinedRows) {
    const issues = Array.isArray(row.issues) ? row.issues : [];
    if (issues.length === 0) {
      totalPendingIssues += 1;
      const entry = colMap.get('(row-level)') ?? {
        count: 0,
        invalidCount: 0,
        warningCount: 0,
        sampleIssue: 'Quarantined without cell issue code',
      };
      entry.count += 1;
      entry.invalidCount += 1;
      colMap.set('(row-level)', entry);

      const rule = ruleMap.get('UNSPECIFIED') ?? {
        label: 'Unclassified quarantine',
        count: 0,
        invalidCount: 0,
        warningCount: 0,
      };
      rule.count += 1;
      rule.invalidCount += 1;
      ruleMap.set('UNSPECIFIED', rule);
      continue;
    }

    for (const issue of issues) {
      totalPendingIssues += 1;
      const colKey = issue.column || '(row-level)';
      const colEntry = colMap.get(colKey) ?? {
        count: 0,
        invalidCount: 0,
        warningCount: 0,
        sampleIssue: issue.message,
      };
      colEntry.count += 1;
      if (issue.severity === 'invalid') colEntry.invalidCount += 1;
      else colEntry.warningCount += 1;
      if (!colEntry.sampleIssue && issue.message) colEntry.sampleIssue = issue.message;
      colMap.set(colKey, colEntry);

      const ruleKey = issue.code || 'UNKNOWN';
      const ruleEntry = ruleMap.get(ruleKey) ?? {
        label: ISSUE_CODE_LABEL[ruleKey] || ruleKey,
        count: 0,
        invalidCount: 0,
        warningCount: 0,
      };
      ruleEntry.count += 1;
      if (issue.severity === 'invalid') ruleEntry.invalidCount += 1;
      else ruleEntry.warningCount += 1;
      ruleMap.set(ruleKey, ruleEntry);
    }
  }

  if (unprocessedCount > 0) {
    totalPendingIssues += unprocessedCount;
    colMap.set('(unprocessed rows)', {
      count: unprocessedCount,
      invalidCount: 0,
      warningCount: unprocessedCount,
      sampleIssue: 'Raw rows not yet processed by the cleaning pipeline',
    });
    ruleMap.set('PENDING_RUN', {
      label: 'Pending pipeline execution',
      count: unprocessedCount,
      invalidCount: 0,
      warningCount: unprocessedCount,
    });
  }

  const colSorted = Array.from(colMap.entries()).sort((a, b) => {
    if (b[1].count !== a[1].count) return b[1].count - a[1].count;
    return a[0].localeCompare(b[0]);
  });
  const colPcts = allocatePercentages(colSorted.map(([, v]) => v.count));

  const byColumn: RemainingWorkItem[] = colSorted.map(([key, val], idx) => ({
    key,
    label: key,
    count: val.count,
    pct: colPcts[idx],
    invalidCount: val.invalidCount,
    warningCount: val.warningCount,
    sampleIssue: val.sampleIssue,
  }));

  const ruleSorted = Array.from(ruleMap.entries()).sort((a, b) => {
    if (b[1].count !== a[1].count) return b[1].count - a[1].count;
    return a[0].localeCompare(b[0]);
  });
  const rulePcts = allocatePercentages(ruleSorted.map(([, v]) => v.count));

  const byRule: RemainingWorkItem[] = ruleSorted.map(([key, val], idx) => ({
    key,
    label: val.label,
    count: val.count,
    pct: rulePcts[idx],
    invalidCount: val.invalidCount,
    warningCount: val.warningCount,
  }));

  return { totalPendingIssues, byColumn, byRule };
}

/**
 * Single deterministic selector deriving all KPIs, composition segments,
 * Before vs. After metrics, remaining-work items, and schema-comparison status
 * for CleanData's inline SVG visualization suite.
 */
export function buildPipelineVisualizationPayload(
  input: BuildPipelineVisualizationInput
): PipelineVisualizationPayload {
  const rawRows = Array.isArray(input.rawRows) ? input.rawRows : [];
  const processedRows = Array.isArray(input.processedRows) ? input.processedRows : [];
  const headers = input.headers;
  const activeRules = input.activeRules ?? null;
  const beforeProfile = input.beforeProfile ?? null;
  const afterProfile = input.afterProfile ?? null;
  const checksum =
    typeof input.checksumSha256 === 'string' && input.checksumSha256.trim().length > 0
      ? input.checksumSha256.trim()
      : null;

  const cleanedRows = processedRows.filter(
    (r) => r.status === 'cleaned' || r.status === 'approved_override'
  );
  const quarantinedRows = processedRows.filter((r) => r.status === 'quarantined');
  const skippedRows = processedRows.filter((r) => r.status === 'excluded');

  // Reconcile unprocessed raw rows cleanly by sourceRow set (fallback to length difference)
  const processedRowIds = new Set(processedRows.map((r) => r.sourceRow));
  const unprocessedRawCount = rawRows.reduce(
    (count, row) => (processedRowIds.has(row.sourceRow) ? count : count + 1),
    0
  );

  const cleanedCount = cleanedRows.length;
  const quarantinedCount = quarantinedRows.length;
  const skippedCount = skippedRows.length;
  const remainingCount = unprocessedRawCount;

  const segmentSum = cleanedCount + remainingCount + quarantinedCount + skippedCount;
  const totalRows = segmentSum;
  const processedCount = cleanedCount + quarantinedCount + skippedCount;

  const [cleanedPct, remainingPct, quarantinedPct, skippedPct] = allocatePercentages([
    cleanedCount,
    remainingCount,
    quarantinedCount,
    skippedCount,
  ]);

  const pctSum =
    totalRows === 0
      ? 0
      : Number((cleanedPct + remainingPct + quarantinedPct + skippedPct).toFixed(1));

  const segments: CompositionSegment[] = [
    {
      key: 'cleaned',
      label: 'Cleaned',
      description: 'Rows passing validation or approved during review',
      count: cleanedCount,
      pct: cleanedPct,
      colorToken: 'success',
    },
    {
      key: 'remaining',
      label: 'Remaining to Clean',
      description: 'Source rows not yet processed in the current run',
      count: remainingCount,
      pct: remainingPct,
      colorToken: 'primary',
    },
    {
      key: 'quarantined',
      label: 'Quarantined/Invalid',
      description: 'Rows held back for review due to invalid or ambiguous values',
      count: quarantinedCount,
      pct: quarantinedPct,
      colorToken: 'danger',
    },
    {
      key: 'skipped',
      label: 'Skipped/Duplicate',
      description: 'Exact duplicate rows or records excluded during review',
      count: skippedCount,
      pct: skippedPct,
      colorToken: 'muted',
    },
  ];

  // Before vs. After metrics
  const activeAfterRows = [...cleanedRows, ...quarantinedRows];

  const beforeTypeMismatches = beforeProfile
    ? sumIssueCodes(beforeProfile.issueCountsByCode, TYPE_MISMATCH_CODES)
    : countIssuesInRows(processedRows, TYPE_MISMATCH_CODES);
  const afterTypeMismatches = countIssuesInRows(activeAfterRows, TYPE_MISMATCH_CODES);

  const beforeDuplicates = beforeProfile
    ? Math.max(0, beforeProfile.exactDuplicateRows + beforeProfile.duplicateKeyRows)
    : countIssuesInRows(processedRows, DUPLICATE_CODES);
  const afterDuplicates = countIssuesInRows(activeAfterRows, new Set<IssueCode>(['DUPLICATE_KEY']));

  const beforeConstraints = beforeProfile
    ? sumIssueCodes(beforeProfile.issueCountsByCode, CONSTRAINT_OR_OUTLIER_CODES)
    : countIssuesInRows(processedRows, CONSTRAINT_OR_OUTLIER_CODES);
  const afterConstraints = countIssuesInRows(activeAfterRows, CONSTRAINT_OR_OUTLIER_CODES);

  const beforeMissing = beforeProfile
    ? Math.max(0, beforeProfile.missingCells)
    : countMissingInRawRows(rawRows, headers);
  const afterMissing = afterProfile
    ? Math.max(0, afterProfile.missingCells)
    : countMissingInCleanedRows(cleanedRows, headers);

  const beforeValidRows =
    beforeProfile && totalRows > 0
      ? Math.max(
          0,
          totalRows -
            Math.min(
              totalRows,
              beforeProfile.exactDuplicateRows +
                beforeProfile.duplicateKeyRows +
                quarantinedCount
            )
        )
      : cleanedRows.filter((r) => {
          if (!headers || headers.length === 0) return true;
          return headers.every((h) => (r.originalValues[h] ?? '') === (r.cleanedValues[h] ?? ''));
        }).length;
  const afterValidRows = cleanedCount;

  const makeMetric = (
    key: BeforeAfterMetricKey,
    label: string,
    shortLabel: string,
    description: string,
    before: number,
    after: number,
    higherIsBetter: boolean
  ): BeforeAfterMetric => {
    const delta = after - before;
    const improved = higherIsBetter ? delta >= 0 : delta <= 0;
    return { key, label, shortLabel, description, before, after, delta, higherIsBetter, improved };
  };

  const beforeAfter: BeforeAfterMetric[] = [
    makeMetric(
      'validRows',
      'Valid rows',
      'Valid',
      'Rows ready for downstream use without blocking issues',
      beforeValidRows,
      afterValidRows,
      true
    ),
    makeMetric(
      'missingOrNull',
      'Missing or null cells',
      'Missing',
      'Empty values and normalized null tokens across dataset cells',
      beforeMissing,
      afterMissing,
      false
    ),
    makeMetric(
      'typeMismatches',
      'Type mismatches',
      'Types',
      'Invalid dates, emails, numbers, OCR suspects, or schema mismatches',
      beforeTypeMismatches,
      afterTypeMismatches,
      false
    ),
    makeMetric(
      'duplicates',
      'Duplicates',
      'Duplicates',
      'Exact duplicate rows and colliding primary keys',
      beforeDuplicates,
      afterDuplicates,
      false
    ),
    makeMetric(
      'outlierOrConstraintViolations',
      'Outlier / constraint violations',
      'Constraints',
      'Numeric out-of-range bounds and IQR statistical outliers',
      beforeConstraints,
      afterConstraints,
      false
    ),
  ];

  const remainingWork = buildRemainingWorkBreakdowns(quarantinedRows, remainingCount);
  const schemaComparison = deriveSchemaComparison(input.latestRun, input.previousRun);

  let state: PipelineVisualizationPayload['state'] = 'complete';
  if (input.isLoading) {
    state = 'loading';
  } else if (totalRows === 0) {
    state = 'empty';
  } else if (remainingCount > 0) {
    state = 'partial';
  }

  const screenReaderSummary =
    state === 'loading'
      ? 'Loading pipeline visualization metrics.'
      : state === 'empty'
      ? 'No dataset rows loaded yet. Upload a CSV or Excel file to view cleaning analytics.'
      : `Total ${totalRows} rows: ${cleanedCount} cleaned (${cleanedPct}%), ${remainingCount} remaining (${remainingPct}%), ${quarantinedCount} quarantined (${quarantinedPct}%), and ${skippedCount} skipped or duplicate (${skippedPct}%). ${remainingWork.totalPendingIssues} pending issues remain.`;

  return {
    state,
    totalRows,
    processedCount,
    unprocessedCount: remainingCount,
    checksumSha256: checksum,
    activeRuleVersion: activeRules?.version ?? null,
    activeRuleLabel: activeRules?.label ?? null,
    kpis: {
      total: {
        key: 'total',
        label: 'Total rows',
        count: totalRows,
        pct: totalRows === 0 ? 0 : 100,
      },
      cleaned: {
        key: 'cleaned',
        label: 'Cleaned',
        count: cleanedCount,
        pct: cleanedPct,
      },
      remaining: {
        key: 'remaining',
        label: 'Remaining / uncleaned',
        count: remainingCount,
        pct: remainingPct,
      },
      quarantined: {
        key: 'quarantined',
        label: 'Quarantined / invalid',
        count: quarantinedCount,
        pct: quarantinedPct,
      },
      skipped: {
        key: 'skipped',
        label: 'Skipped / duplicate',
        count: skippedCount,
        pct: skippedPct,
      },
    },
    segments,
    beforeAfter,
    remainingWork,
    schemaComparison,
    reconciliation: {
      totalRows,
      segmentSum,
      isReconciled: segmentSum === totalRows,
      pctSum,
      isPctReconciled: totalRows === 0 ? pctSum === 0 : Math.abs(pctSum - 100) < 0.001,
    },
    screenReaderSummary,
  };
}
