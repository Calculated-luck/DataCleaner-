import type {
  AuditEvent,
  CleaningRuleConfig,
  ColumnSchemaRule,
  DatasetProfile,
  PipelineRunSummary,
  ProcessedRow,
} from '../types/pipeline';

export interface SnapshotRecord {
  id: string;
  label: string;
  timestamp: string;
  rules: CleaningRuleConfig;
  schema: ColumnSchemaRule[];
  processedRows: ProcessedRow[];
  auditEvents: AuditEvent[];
  afterProfile: DatasetProfile | null;
  summary: PipelineRunSummary | null;
  cleanedCount: number;
  quarantinedCount: number;
  changedCellCount: number;
  rowNotes: Record<number, string>;
}

export interface CreateSnapshotParams {
  id?: string;
  label: string;
  timestamp?: string;
  rules: CleaningRuleConfig;
  schema: ColumnSchemaRule[];
  processedRows: ProcessedRow[];
  auditEvents: AuditEvent[];
  afterProfile: DatasetProfile | null;
  summary: PipelineRunSummary | null;
  changedCellCount: number;
  rowNotes?: Record<number, string>;
}

export interface RuleDiffItem {
  field: keyof CleaningRuleConfig;
  before: unknown;
  after: unknown;
}

export interface SnapshotComparison {
  snapshotA: SnapshotRecord;
  snapshotB: SnapshotRecord;
  cleanedDelta: number;
  quarantinedDelta: number;
  modifiedCellsDelta: number;
  notesDelta: number;
  ruleChanges: RuleDiffItem[];
  isIdentical: boolean;
}

export interface RestoredSnapshotState {
  id: string;
  label: string;
  rules: CleaningRuleConfig;
  schema: ColumnSchemaRule[];
  processedRows: ProcessedRow[];
  auditEvents: AuditEvent[];
  afterProfile: DatasetProfile | null;
  summary: PipelineRunSummary | null;
  rowNotes: Record<number, string>;
}

function deepClone<T>(value: T): T {
  if (typeof structuredClone === 'function') {
    return structuredClone(value);
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

let snapshotSeq = 0;

function generateSnapshotId(timestamp: string): string {
  snapshotSeq += 1;
  const compact = timestamp.replace(/[^0-9]/g, '').slice(0, 14) || Date.now().toString();
  return `snap-${compact}-${snapshotSeq.toString(36)}`;
}

function countNonEmptyNotes(notes: Record<number, string>): number {
  let count = 0;
  for (const val of Object.values(notes)) {
    if (typeof val === 'string' && val.trim().length > 0) count += 1;
  }
  return count;
}

function diffRuleConfigs(
  beforeRules: CleaningRuleConfig,
  afterRules: CleaningRuleConfig
): RuleDiffItem[] {
  const keys = Array.from(
    new Set([
      ...(Object.keys(beforeRules) as Array<keyof CleaningRuleConfig>),
      ...(Object.keys(afterRules) as Array<keyof CleaningRuleConfig>),
    ])
  ).sort();

  const changes: RuleDiffItem[] = [];
  for (const field of keys) {
    const a = beforeRules[field];
    const b = afterRules[field];
    if (JSON.stringify(a) !== JSON.stringify(b)) {
      changes.push({ field, before: a, after: b });
    }
  }
  return changes;
}

/**
 * Creates a strictly immutable snapshot by deep-cloning mutable inputs.
 */
export function createSnapshot(params: CreateSnapshotParams): SnapshotRecord {
  const timestamp = params.timestamp ?? new Date().toISOString();
  const clonedRows = deepClone(params.processedRows);
  const clonedNotes: Record<number, string> = {};
  if (params.rowNotes) {
    for (const [k, v] of Object.entries(params.rowNotes)) {
      if (typeof v === 'string' && v.trim().length > 0) {
        clonedNotes[Number(k)] = v;
      }
    }
  }

  const cleanedCount = clonedRows.filter(
    (r) => r.status === 'cleaned' || r.status === 'approved_override'
  ).length;
  const quarantinedCount = clonedRows.filter((r) => r.status === 'quarantined').length;

  return {
    id: params.id ?? generateSnapshotId(timestamp),
    label: params.label.trim() || 'Checkpoint',
    timestamp,
    rules: deepClone(params.rules),
    schema: deepClone(params.schema),
    processedRows: clonedRows,
    auditEvents: deepClone(params.auditEvents),
    afterProfile: params.afterProfile ? deepClone(params.afterProfile) : null,
    summary: params.summary ? deepClone(params.summary) : null,
    cleanedCount,
    quarantinedCount,
    changedCellCount: Math.max(0, Math.floor(params.changedCellCount)),
    rowNotes: clonedNotes,
  };
}

/**
 * Appends a snapshot immutably, optionally capping total retained checkpoints
 * while always preserving the earliest baseline snapshot when trimming.
 */
export function addSnapshot(
  timeline: readonly SnapshotRecord[],
  snapshot: SnapshotRecord,
  maxSnapshots = 20
): SnapshotRecord[] {
  const next = [...timeline, snapshot];
  if (next.length <= maxSnapshots || maxSnapshots < 2) {
    return next.slice(-Math.max(1, maxSnapshots));
  }
  // Keep index 0 (initial baseline) plus the most recent (maxSnapshots - 1) checkpoints
  return [next[0], ...next.slice(-(maxSnapshots - 1))];
}

/**
 * Compares two snapshots and returns metric deltas plus changed rule fields.
 */
export function compareSnapshots(
  snapshotA: SnapshotRecord,
  snapshotB: SnapshotRecord
): SnapshotComparison {
  const cleanedDelta = snapshotB.cleanedCount - snapshotA.cleanedCount;
  const quarantinedDelta = snapshotB.quarantinedCount - snapshotA.quarantinedCount;
  const modifiedCellsDelta = snapshotB.changedCellCount - snapshotA.changedCellCount;
  const notesDelta =
    countNonEmptyNotes(snapshotB.rowNotes) - countNonEmptyNotes(snapshotA.rowNotes);
  const ruleChanges = diffRuleConfigs(snapshotA.rules, snapshotB.rules);

  const isIdentical =
    cleanedDelta === 0 &&
    quarantinedDelta === 0 &&
    modifiedCellsDelta === 0 &&
    notesDelta === 0 &&
    ruleChanges.length === 0;

  return {
    snapshotA,
    snapshotB,
    cleanedDelta,
    quarantinedDelta,
    modifiedCellsDelta,
    notesDelta,
    ruleChanges,
    isIdentical,
  };
}

/**
 * Returns a deep-cloned restorable copy of a snapshot by ID, preserving the
 * stored checkpoint itself from any future mutation.
 */
export function restoreSnapshot(
  timeline: readonly SnapshotRecord[],
  id: string
): RestoredSnapshotState | null {
  const found = timeline.find((s) => s.id === id);
  if (!found) return null;

  return {
    id: found.id,
    label: found.label,
    rules: deepClone(found.rules),
    schema: deepClone(found.schema),
    processedRows: deepClone(found.processedRows),
    auditEvents: deepClone(found.auditEvents),
    afterProfile: found.afterProfile ? deepClone(found.afterProfile) : null,
    summary: found.summary ? deepClone(found.summary) : null,
    rowNotes: deepClone(found.rowNotes),
  };
}
