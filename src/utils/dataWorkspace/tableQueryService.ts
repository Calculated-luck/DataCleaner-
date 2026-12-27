import type { CellIssue, ProcessedRow, RawRow } from '../../types/pipeline';
import { computeDatasetDiff, type RowDiffSummary } from '../cellDiffEngine';
import { neutralizeFormulaInjection } from '../cleaningRules';
import { computeSha256FromText } from '../hash';
import { parseStrictCalendarDate } from '../rulesEngine/executors/dateAndTypeExecutor';
import {
  createRedactionTracker,
  redactDiagnosticMessage,
  redactValue,
} from '../rulesEngine/piiRedactor';
import type { RedactionPolicy } from '../rulesEngine/types';
import {
  assertDatasetReadAccess,
  assertLimit,
  DEFAULT_MAX_PAGE_SIZE,
  DEFAULT_MAX_PROJECTED_COLUMNS,
  DEFAULT_MAX_SLICE_BYTES,
  DEFAULT_MAX_SLICE_ROWS,
  DEFAULT_QUERY_TIMEOUT_MS,
  enforceTimeout,
  normalizeSafeSearchQuery,
  resolveDatasetChecksum,
  validateAndCompileFilter,
  verifyPreservedReadOnly,
} from './accessAndSafetyGuards';
import { buildIssueAnnotations } from './issueHighlightingService';
import type { CellIssueAnnotation, IssueSeverityRollup } from './profilingTypes';
import type {
  BoundedSliceOptions,
  BoundedSliceResult,
  CursorPayload,
  DataScopeView,
  DataWorkspaceDatasetRef,
  RowLineageMetadata,
  SortSpec,
  TableFacetCounts,
  TableFacetFilters,
  TableQueryParams,
  TableQueryResult,
  TableQueryRow,
} from './types';
import { DataWorkspaceError } from './types';

export const DEFAULT_PAGE_SIZE = 50;

const CURSOR_SIGNING_SALT = 'CleanDataWorkspaceCursorV1';

interface InternalRowRecord {
  rowId: string;
  originalRowIndex: number;
  status: string;
  values: Record<string, string>;
  lineage: RowLineageMetadata;
}

function toBase64(str: string): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(str, 'utf8').toString('base64url');
  }
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64(b64: string): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(b64, 'base64url').toString('utf8');
  }
  const padded = b64.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64.length + 3) % 4);
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function safeEqualStrings(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function extractAvailableColumns(datasetRef: DataWorkspaceDatasetRef): string[] {
  const seen = new Set<string>();
  const declared = datasetRef.headers ?? datasetRef.dataset?.headers ?? [];
  for (const h of declared) {
    if (typeof h === 'string' && h.trim()) seen.add(h);
  }
  const rawRows = datasetRef.rawRows ?? datasetRef.dataset?.rows ?? [];
  for (const r of rawRows) {
    if (r?.values) {
      for (const k of Object.keys(r.values)) {
        if (k.trim()) seen.add(k);
      }
    }
  }
  for (const r of datasetRef.executionResult?.cleanedRows ?? []) {
    if (r?.values) {
      for (const k of Object.keys(r.values)) {
        if (k.trim()) seen.add(k);
      }
    }
  }
  for (const r of datasetRef.processedRows ?? []) {
    if (r?.cleanedValues) {
      for (const k of Object.keys(r.cleanedValues)) {
        if (k.trim()) seen.add(k);
      }
    }
  }
  return Array.from(seen);
}

function buildSyntheticProcessedRows(
  datasetRef: DataWorkspaceDatasetRef,
  rawRows: readonly RawRow[]
): ProcessedRow[] {
  if (Array.isArray(datasetRef.processedRows)) {
    return datasetRef.processedRows as ProcessedRow[];
  }
  const exec = datasetRef.executionResult;
  if (!exec) return [];

  const rawMap = new Map<number, RawRow>(rawRows.map((r) => [r.sourceRow, r]));
  const out: ProcessedRow[] = [];
  const seen = new Set<number>();

  for (const row of exec.cleanedRows) {
    seen.add(row.sourceRow);
    const raw = rawMap.get(row.sourceRow);
    out.push({
      sourceRow: row.sourceRow,
      status: 'cleaned',
      originalValues: { ...(raw?.values ?? row.values) },
      cleanedValues: { ...row.values },
      issues: [],
      reasonCodes: [],
    });
  }

  for (const q of exec.quarantinedRecords) {
    if (seen.has(q.sourceRow)) continue;
    seen.add(q.sourceRow);
    const raw = rawMap.get(q.sourceRow);
    out.push({
      sourceRow: q.sourceRow,
      status: 'quarantined',
      originalValues: { ...(raw?.values ?? {}) },
      cleanedValues: { ...(raw?.values ?? {}) },
      issues: [
        {
          column: '*',
          code: 'SCHEMA_MISMATCH',
          severity: 'invalid',
          rawValue: '',
          message: q.diagnosticRedacted,
          autoFixable: false,
        },
      ],
      reasonCodes: ['SCHEMA_MISMATCH'],
    });
  }

  for (const s of exec.skippedRecords) {
    if (s.sourceRow === undefined || seen.has(s.sourceRow)) continue;
    seen.add(s.sourceRow);
    const raw = rawMap.get(s.sourceRow);
    out.push({
      sourceRow: s.sourceRow,
      status: 'excluded',
      originalValues: { ...(raw?.values ?? {}) },
      cleanedValues: { ...(raw?.values ?? {}) },
      issues: [],
      reasonCodes: [],
    });
  }

  return out;
}

function resolveScopedRowRecords(
  datasetRef: DataWorkspaceDatasetRef,
  scopeView: DataScopeView,
  availableColumns: readonly string[],
  checksumSha256: string,
  redactionPolicy?: RedactionPolicy
): InternalRowRecord[] {
  const rawRows = [...(datasetRef.rawRows ?? datasetRef.dataset?.rows ?? [])];
  const rawMap = new Map<number, RawRow>(rawRows.map((r) => [r.sourceRow, r]));
  const ruleSetVersion =
    datasetRef.ruleSetVersion ??
    datasetRef.executionResult?.ruleSetVersion ??
    datasetRef.cleaningRules?.version ??
    'v1.0.0';

  if (scopeView === 'original_preserved') {
    return rawRows.map((raw) => ({
      rowId: `row-${raw.sourceRow}`,
      originalRowIndex: raw.sourceRow,
      status: 'preserved',
      values: { ...raw.values },
      lineage: {
        rowId: `row-${raw.sourceRow}`,
        originalRowIndex: raw.sourceRow,
        sourceVersion: 'original',
        modifiedByRules: [],
        changedColumns: [],
        quarantineReason: null,
        isModified: false,
        checksumRef: checksumSha256,
      },
    }));
  }

  const synthProcessed = buildSyntheticProcessedRows(datasetRef, rawRows);
  const diffResult = computeDatasetDiff(rawRows, synthProcessed, [...availableColumns]);
  const diffByRow: Record<number, RowDiffSummary> = diffResult.rowsBySourceRow;

  const exec = datasetRef.executionResult;
  if (exec) {
    const quarantinedByRow = new Map<number, typeof exec.quarantinedRecords>();
    for (const q of exec.quarantinedRecords) {
      const list = quarantinedByRow.get(q.sourceRow) ?? [];
      list.push(q);
      quarantinedByRow.set(q.sourceRow, list);
    }

    const imputationsByRow = new Map<number, string[]>();
    for (const imp of exec.imputations ?? []) {
      const rowNum = imp.sourceRowIndex ?? imp.rowIndex;
      const list = imputationsByRow.get(rowNum) ?? [];
      if (!list.includes(imp.strategy)) list.push(imp.strategy);
      imputationsByRow.set(rowNum, list);
    }

    const ruleTargetLookup = new Map<string, readonly string[]>(
      (datasetRef.ruleConfigs ?? []).map((r) => [r.ruleId, r.targetFields])
    );
    const modifiedTelemetryRules = exec.telemetry.filter((t) => t.modifiedCells > 0);

    if (scopeView === 'current_cleaned') {
      return exec.cleanedRows.map((row) => {
        const diff = diffByRow[row.sourceRow];
        const changedColumns = diff ? [...diff.changedColumns] : [];
        const ruleIds = new Set<string>(imputationsByRow.get(row.sourceRow) ?? []);

        if (changedColumns.length > 0) {
          for (const tel of modifiedTelemetryRules) {
            const targets = ruleTargetLookup.get(tel.ruleId);
            if (!targets || targets.length === 0 || targets.includes('*')) {
              ruleIds.add(tel.ruleId);
            } else if (changedColumns.some((c) => targets.includes(c))) {
              ruleIds.add(tel.ruleId);
            }
          }
          if (ruleIds.size === 0 && modifiedTelemetryRules.length > 0) {
            for (const tel of modifiedTelemetryRules) {
              ruleIds.add(tel.ruleId);
            }
          }
        }

        const isModified = changedColumns.length > 0 || ruleIds.size > 0;
        return {
          rowId: `row-${row.sourceRow}`,
          originalRowIndex: row.sourceRow,
          status: 'cleaned',
          values: { ...row.values },
          lineage: {
            rowId: `row-${row.sourceRow}`,
            originalRowIndex: row.sourceRow,
            sourceVersion: ruleSetVersion,
            modifiedByRules: Array.from(ruleIds),
            changedColumns,
            quarantineReason: null,
            isModified,
            checksumRef: checksumSha256,
          },
        };
      });
    }

    // scopeView === 'quarantined'
    return exec.quarantinedRecords.map((rec) => {
      const orig = rawMap.get(rec.sourceRow);
      const diff = diffByRow[rec.sourceRow];
      const changedColumns = diff ? [...diff.changedColumns] : [];
      const rowRecords = quarantinedByRow.get(rec.sourceRow) ?? [rec];
      const ruleIds = Array.from(new Set(rowRecords.map((r) => r.ruleId)));
      const reasonRaw = rowRecords
        .map((r) => r.diagnosticRedacted || r.reasonCode)
        .filter(Boolean)
        .join(' | ');
      const quarantineReason = redactDiagnosticMessage(reasonRaw, redactionPolicy).message;

      return {
        rowId: `row-${rec.sourceRow}`,
        originalRowIndex: rec.sourceRow,
        status: 'quarantined',
        values: { ...(orig?.values ?? {}) },
        lineage: {
          rowId: `row-${rec.sourceRow}`,
          originalRowIndex: rec.sourceRow,
          sourceVersion: ruleSetVersion,
          modifiedByRules: ruleIds,
          changedColumns,
          quarantineReason,
          isModified: changedColumns.length > 0,
          checksumRef: checksumSha256,
        },
      };
    });
  }

  if (Array.isArray(datasetRef.processedRows)) {
    const filteredProcessed = datasetRef.processedRows.filter((p) =>
      scopeView === 'quarantined'
        ? p.status === 'quarantined'
        : p.status !== 'quarantined' && p.status !== 'excluded'
    );
    return filteredProcessed.map((p) => {
      const diff = diffByRow[p.sourceRow];
      const changedColumns = diff ? [...diff.changedColumns] : [];
      const issues: readonly CellIssue[] = p.issues ?? [];
      const ruleIds = Array.from(new Set([...p.reasonCodes, ...issues.map((i) => i.code)]));
      const qRaw =
        p.status === 'quarantined'
          ? issues.map((i) => i.message || i.code).join(' | ') || p.reasonCodes.join(', ')
          : null;
      const quarantineReason = qRaw
        ? redactDiagnosticMessage(qRaw, redactionPolicy).message
        : null;

      return {
        rowId: `row-${p.sourceRow}`,
        originalRowIndex: p.sourceRow,
        status: p.status,
        values: { ...p.cleanedValues },
        lineage: {
          rowId: `row-${p.sourceRow}`,
          originalRowIndex: p.sourceRow,
          sourceVersion: ruleSetVersion,
          modifiedByRules: ruleIds,
          changedColumns,
          quarantineReason,
          isModified: changedColumns.length > 0,
          checksumRef: checksumSha256,
        },
      };
    });
  }

  if (scopeView === 'quarantined') {
    return [];
  }

  return rawRows.map((raw) => ({
    rowId: `row-${raw.sourceRow}`,
    originalRowIndex: raw.sourceRow,
    status: 'cleaned',
    values: { ...raw.values },
    lineage: {
      rowId: `row-${raw.sourceRow}`,
      originalRowIndex: raw.sourceRow,
      sourceVersion: ruleSetVersion,
      modifiedByRules: [],
      changedColumns: [],
      quarantineReason: null,
      isModified: false,
      checksumRef: checksumSha256,
    },
  }));
}

interface ParsedSortKey {
  isNull: boolean;
  kind: 'null' | 'number' | 'date' | 'string';
  num: number;
  str: string;
}

function extractSortKey(raw: string | undefined): ParsedSortKey {
  const s = raw === undefined || raw === null ? '' : String(raw).trim();
  if (s === '') {
    return { isNull: true, kind: 'null', num: 0, str: '' };
  }

  const numCandidate = s.replace(/[$€£₹¥,\s]/g, '');
  if (/^-?\d+(?:\.\d+)?$/.test(numCandidate)) {
    const n = Number(numCandidate);
    if (Number.isFinite(n)) {
      return { isNull: false, kind: 'number', num: n, str: s };
    }
  }

  if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
    const parsed = parseStrictCalendarDate(s, { ambiguousPolicy: 'iso' });
    if (parsed.ok && parsed.utcMs !== undefined) {
      return { isNull: false, kind: 'date', num: parsed.utcMs, str: s };
    }
  }

  return { isNull: false, kind: 'string', num: 0, str: s };
}

function compareSortKeys(a: ParsedSortKey, b: ParsedSortKey, spec: SortSpec): number {
  const nullsMode = spec.nulls ?? 'last';
  if (a.isNull && b.isNull) return 0;
  if (a.isNull) return nullsMode === 'first' ? -1 : 1;
  if (b.isNull) return nullsMode === 'first' ? 1 : -1;

  let cmp = 0;
  if (a.kind === 'number' && b.kind === 'number') {
    cmp = a.num === b.num ? 0 : a.num < b.num ? -1 : 1;
  } else if (a.kind === 'date' && b.kind === 'date') {
    cmp = a.num === b.num ? 0 : a.num < b.num ? -1 : 1;
  } else {
    cmp = a.str.localeCompare(b.str, undefined, { sensitivity: 'base' });
    if (cmp === 0) cmp = a.str.localeCompare(b.str);
  }

  return spec.direction === 'desc' ? -cmp : cmp;
}

function compareScalarKeyToCursor(
  rowVal: string | undefined,
  cursorVal: string | number | null,
  spec: SortSpec
): number {
  const a = extractSortKey(rowVal);
  const b: ParsedSortKey =
    cursorVal === null || cursorVal === undefined
      ? { isNull: true, kind: 'null', num: 0, str: '' }
      : typeof cursorVal === 'number'
      ? { isNull: false, kind: 'number', num: cursorVal, str: String(cursorVal) }
      : extractSortKey(cursorVal);
  return compareSortKeys(a, b, spec);
}

function toCursorScalar(raw: string | undefined): string | number | null {
  const key = extractSortKey(raw);
  if (key.isNull) return null;
  if (key.kind === 'number') return key.num;
  return key.str;
}

function validateAndNormalizeSortSpecs(
  sortInput: readonly SortSpec[] | undefined,
  availableColumns: readonly string[]
): SortSpec[] {
  if (!sortInput || sortInput.length === 0) return [];
  const colSet = new Set(availableColumns);
  const out: SortSpec[] = [];
  for (const spec of sortInput) {
    if (!spec || typeof spec.column !== 'string' || !colSet.has(spec.column)) {
      throw new DataWorkspaceError(
        'INVALID_QUERY',
        `Unknown sort column "${String(spec?.column ?? '')}".`
      );
    }
    if (spec.direction !== 'asc' && spec.direction !== 'desc') {
      throw new DataWorkspaceError(
        'INVALID_QUERY',
        `Invalid sort direction "${String(spec.direction)}". Must be "asc" or "desc".`
      );
    }
    if (spec.nulls !== undefined && spec.nulls !== 'first' && spec.nulls !== 'last') {
      throw new DataWorkspaceError(
        'INVALID_QUERY',
        `Invalid sort nulls placement "${String(spec.nulls)}".`
      );
    }
    out.push({
      column: spec.column,
      direction: spec.direction,
      nulls: spec.nulls ?? 'last',
    });
  }
  return out;
}

function matchesFacetFilters(row: InternalRowRecord, facets: TableFacetFilters | undefined): boolean {
  if (!facets) return true;
  if (facets.isModified !== undefined && row.lineage.isModified !== facets.isModified) {
    return false;
  }
  if (
    facets.modifiedByRuleId &&
    !row.lineage.modifiedByRules.includes(facets.modifiedByRuleId)
  ) {
    return false;
  }
  if (facets.quarantined !== undefined) {
    const isQ = row.status === 'quarantined' || row.lineage.quarantineReason !== null;
    if (isQ !== facets.quarantined) return false;
  }
  if (facets.quarantineReason) {
    const qr = (row.lineage.quarantineReason ?? '').toLowerCase();
    if (!qr.includes(facets.quarantineReason.toLowerCase())) return false;
  }
  if (facets.sourceVersion && row.lineage.sourceVersion !== facets.sourceVersion) {
    return false;
  }
  if (facets.status && row.status !== facets.status) {
    return false;
  }
  return true;
}

function computeFacetCounts(
  inScopeRows: readonly InternalRowRecord[],
  filteredCount: number
): TableFacetCounts {
  let modifiedCount = 0;
  let unmodifiedCount = 0;
  let quarantinedCount = 0;
  let activeCount = 0;
  const byRuleId: Record<string, number> = {};
  const byQuarantineReason: Record<string, number> = {};
  const byStatus: Record<string, number> = {};

  for (const row of inScopeRows) {
    if (row.lineage.isModified) modifiedCount += 1;
    else unmodifiedCount += 1;

    if (row.status === 'quarantined') quarantinedCount += 1;
    else activeCount += 1;

    byStatus[row.status] = (byStatus[row.status] ?? 0) + 1;

    for (const rId of row.lineage.modifiedByRules) {
      byRuleId[rId] = (byRuleId[rId] ?? 0) + 1;
    }

    if (row.lineage.quarantineReason) {
      byQuarantineReason[row.lineage.quarantineReason] =
        (byQuarantineReason[row.lineage.quarantineReason] ?? 0) + 1;
    }
  }

  return {
    totalInScope: inScopeRows.length,
    filteredTotal: filteredCount,
    modifiedCount,
    unmodifiedCount,
    quarantinedCount,
    activeCount,
    byRuleId,
    byQuarantineReason,
    byStatus,
  };
}

async function signCursorBody(bodyWithoutSig: Omit<CursorPayload, 'signature'>): Promise<string> {
  const canonical = JSON.stringify(bodyWithoutSig);
  const digest = await computeSha256FromText(`${CURSOR_SIGNING_SALT}:${canonical}`);
  return digest.slice(0, 24);
}

async function encodeCursor(bodyWithoutSig: Omit<CursorPayload, 'signature'>): Promise<string> {
  const signature = await signCursorBody(bodyWithoutSig);
  const full: CursorPayload = { ...bodyWithoutSig, signature };
  return toBase64(JSON.stringify(full));
}

async function decodeAndVerifyCursor(
  token: string,
  expected: {
    tenantId: string;
    scopeView: DataScopeView;
    snapshotVersion: string;
    checksumSha256: string;
    sortSpecHash: string;
    filterHash: string;
  }
): Promise<CursorPayload> {
  let parsed: CursorPayload;
  try {
    const rawJson = fromBase64(token);
    parsed = JSON.parse(rawJson) as CursorPayload;
  } catch {
    throw new DataWorkspaceError('INVALID_CURSOR', 'Malformed cursor token.');
  }

  if (
    !parsed ||
    typeof parsed !== 'object' ||
    parsed.v !== 1 ||
    typeof parsed.signature !== 'string' ||
    typeof parsed.tenantId !== 'string' ||
    typeof parsed.scopeView !== 'string' ||
    typeof parsed.snapshotVersion !== 'string' ||
    typeof parsed.checksumSha256 !== 'string' ||
    typeof parsed.sortSpecHash !== 'string' ||
    typeof parsed.filterHash !== 'string' ||
    !Array.isArray(parsed.lastSortValues) ||
    typeof parsed.lastOriginalRowIndex !== 'number'
  ) {
    throw new DataWorkspaceError('INVALID_CURSOR', 'Cursor payload structure is invalid.');
  }

  const { signature, ...unsigned } = parsed;
  const expectedSig = await signCursorBody(unsigned);
  if (!safeEqualStrings(signature, expectedSig)) {
    throw new DataWorkspaceError('INVALID_CURSOR', 'Cursor signature verification failed.');
  }

  if (parsed.tenantId !== expected.tenantId) {
    throw new DataWorkspaceError('INVALID_CURSOR', 'Cursor does not belong to caller tenant.');
  }
  if (parsed.scopeView !== expected.scopeView) {
    throw new DataWorkspaceError('INVALID_CURSOR', 'Cursor scopeView does not match query.');
  }
  if (parsed.sortSpecHash !== expected.sortSpecHash || parsed.filterHash !== expected.filterHash) {
    throw new DataWorkspaceError(
      'INVALID_CURSOR',
      'Cursor sort or filter signature does not match current query.'
    );
  }
  if (
    parsed.snapshotVersion !== expected.snapshotVersion ||
    parsed.checksumSha256 !== expected.checksumSha256
  ) {
    throw new DataWorkspaceError(
      'STALE_CURSOR',
      'Dataset snapshot or rule version changed since cursor was issued.'
    );
  }

  return parsed;
}

function projectRowValues(
  row: InternalRowRecord,
  projectedColumns: readonly string[],
  redactSensitive: boolean,
  redactionPolicy?: RedactionPolicy
): Record<string, string> {
  const out: Record<string, string> = {};
  const tracker = redactSensitive ? createRedactionTracker() : undefined;
  for (const col of projectedColumns) {
    const rawVal = row.values[col] ?? '';
    if (redactSensitive) {
      out[col] = redactValue(rawVal, col, redactionPolicy, tracker).value;
    } else {
      out[col] = rawVal;
    }
  }
  return out;
}

async function executeQueryCore(
  datasetRef: DataWorkspaceDatasetRef,
  queryParams: TableQueryParams
): Promise<{
  authTenantId: string;
  scopeView: DataScopeView;
  snapshotVersion: string;
  checksumSha256: string;
  preservedVerified: boolean;
  availableColumns: string[];
  projectedColumns: string[];
  sortSpecs: SortSpec[];
  sortSpecHash: string;
  filterHash: string;
  inScopeRows: InternalRowRecord[];
  filteredSortedRows: InternalRowRecord[];
  facets: TableFacetCounts;
  startMs: number;
  deadlineMs: number;
}> {
  const startMs = Date.now();
  const timeoutMs = Math.max(0, Math.floor(queryParams.timeoutMs ?? DEFAULT_QUERY_TIMEOUT_MS));
  const deadlineMs = startMs + timeoutMs;
  const scopeView: DataScopeView = queryParams.scopeView ?? 'current_cleaned';

  const auth = await assertDatasetReadAccess(datasetRef, queryParams.authContext, {
    auditLogger: queryParams.auditLogger,
    redactionPolicy: queryParams.redactionPolicy,
  });
  enforceTimeout(deadlineMs, queryParams.signal, 'table query auth');

  let checksumSha256 = resolveDatasetChecksum(datasetRef);
  let preservedVerified = checksumSha256 !== 'unknown-checksum';
  if (datasetRef.preservedFileBytes) {
    const verified = await verifyPreservedReadOnly(datasetRef);
    checksumSha256 = verified.checksumSha256;
    preservedVerified = verified.verified;
  }

  const availableColumns = extractAvailableColumns(datasetRef);
  const maxProjected = queryParams.maxProjectedColumns ?? DEFAULT_MAX_PROJECTED_COLUMNS;

  let projectedColumns: string[];
  if (queryParams.projectedColumns !== undefined) {
    if (!Array.isArray(queryParams.projectedColumns) || queryParams.projectedColumns.length === 0) {
      throw new DataWorkspaceError(
        'INVALID_QUERY',
        'projectedColumns must be a non-empty array when specified.'
      );
    }
    assertLimit(queryParams.projectedColumns.length, maxProjected, 'projectedColumns');
    const colSet = new Set(availableColumns);
    for (const col of queryParams.projectedColumns) {
      if (typeof col !== 'string' || !colSet.has(col)) {
        throw new DataWorkspaceError(
          'INVALID_QUERY',
          `Unknown projected column "${String(col)}".`
        );
      }
    }
    projectedColumns = Array.from(new Set(queryParams.projectedColumns));
  } else {
    projectedColumns = availableColumns.slice(0, maxProjected);
  }

  const compiledFilter = validateAndCompileFilter(
    queryParams.filters,
    availableColumns,
    queryParams.filterLimits
  );
  const searchLiteral = normalizeSafeSearchQuery(
    queryParams.search,
    queryParams.filterLimits?.maxSearchLength
  );
  const sortSpecs = validateAndNormalizeSortSpecs(queryParams.sort, availableColumns);

  const inScopeRows = resolveScopedRowRecords(
    datasetRef,
    scopeView,
    availableColumns,
    checksumSha256,
    queryParams.redactionPolicy
  );
  enforceTimeout(deadlineMs, queryParams.signal, 'table row resolution');

  const runId =
    datasetRef.executionResult?.runId ??
    datasetRef.latestRun?.runId ??
    'no-run';
  const ruleSetVersion =
    datasetRef.ruleSetVersion ??
    datasetRef.executionResult?.ruleSetVersion ??
    datasetRef.cleaningRules?.version ??
    'v1.0.0';

  const snapshotSeed = `${checksumSha256}:${scopeView}:${ruleSetVersion}:${runId}:${inScopeRows.length}`;
  const snapshotHash = await computeSha256FromText(snapshotSeed);
  const snapshotVersion = `snap-${snapshotHash.slice(0, 12)}`;

  const sortCanonical =
    sortSpecs.map((s) => `${s.column}:${s.direction}:${s.nulls ?? 'last'}`).join('|') || 'DEFAULT';
  const filterCanonical = JSON.stringify({
    filter: compiledFilter.normalizedSignature,
    search: searchLiteral,
    searchCaseSensitive: queryParams.searchCaseSensitive === true,
    facets: queryParams.facets ?? null,
  });
  const [sortSpecHash, filterHash] = await Promise.all([
    computeSha256FromText(sortCanonical).then((h) => h.slice(0, 16)),
    computeSha256FromText(filterCanonical).then((h) => h.slice(0, 16)),
  ]);

  const redactSensitive = queryParams.redactSensitiveCells === true;
  const searchCaseSensitive = queryParams.searchCaseSensitive === true;
  const searchNeedle = searchCaseSensitive ? searchLiteral : searchLiteral.toLowerCase();

  // Filter rows deterministically
  const filteredRows: InternalRowRecord[] = [];
  for (let i = 0; i < inScopeRows.length; i++) {
    if (i % 500 === 0) enforceTimeout(deadlineMs, queryParams.signal, 'table filter');
    const row = inScopeRows[i];

    if (!matchesFacetFilters(row, queryParams.facets)) continue;
    if (!compiledFilter.predicate(row.values)) continue;

    if (searchNeedle.length > 0) {
      let hit = false;
      const tracker = redactSensitive ? createRedactionTracker() : undefined;
      for (const col of availableColumns) {
        let cell = row.values[col] ?? '';
        if (redactSensitive) {
          cell = redactValue(cell, col, queryParams.redactionPolicy, tracker).value;
        }
        const hay = searchCaseSensitive ? cell : cell.toLowerCase();
        if (hay.includes(searchNeedle)) {
          hit = true;
          break;
        }
      }
      if (!hit) continue;
    }

    filteredRows.push(row);
  }

  // Deterministic multi-column sort with strict originalRowIndex tie-breaker
  filteredRows.sort((a, b) => {
    for (const spec of sortSpecs) {
      const cmp = compareSortKeys(
        extractSortKey(a.values[spec.column]),
        extractSortKey(b.values[spec.column]),
        spec
      );
      if (cmp !== 0) return cmp;
    }
    return a.originalRowIndex - b.originalRowIndex;
  });
  enforceTimeout(deadlineMs, queryParams.signal, 'table sort');

  const facets = computeFacetCounts(inScopeRows, filteredRows.length);

  return {
    authTenantId: auth.tenantId,
    scopeView,
    snapshotVersion,
    checksumSha256,
    preservedVerified,
    availableColumns,
    projectedColumns,
    sortSpecs,
    sortSpecHash,
    filterHash,
    inScopeRows,
    filteredSortedRows: filteredRows,
    facets,
    startMs,
    deadlineMs,
  };
}

/**
 * Parameterized, read-only Interactive Data Table query service supporting:
 * - Tenant/owner/role fail-closed authorization
 * - Column projection validation & sensitive cell redaction
 * - Literal substring search (never raw regex)
 * - Injection-safe parameterized AND/OR filter trees
 * - Scoped views (`original_preserved`, `current_cleaned`, `quarantined`) & facet filters
 * - Multi-column type-aware sorting with deterministic `originalRowIndex` tie-breaker
 * - Both offset/page and cryptographically signed snapshot-bound keyset cursor pagination
 */
export async function queryDatasetTable(
  datasetRef: DataWorkspaceDatasetRef,
  queryParams: TableQueryParams
): Promise<TableQueryResult> {
  const core = await executeQueryCore(datasetRef, queryParams);

  const maxPageSize = queryParams.maxPageSize ?? DEFAULT_MAX_PAGE_SIZE;
  const requestedLimit = queryParams.limit ?? queryParams.pageSize ?? DEFAULT_PAGE_SIZE;
  if (typeof requestedLimit !== 'number' || !Number.isFinite(requestedLimit) || requestedLimit < 1) {
    throw new DataWorkspaceError('INVALID_QUERY', 'limit/pageSize must be >= 1.');
  }
  const pageSize = assertLimit(requestedLimit, maxPageSize, 'pageSize');

  if (queryParams.offset !== undefined && queryParams.offset < 0) {
    throw new DataWorkspaceError('INVALID_QUERY', 'offset must be >= 0.');
  }
  if (queryParams.page !== undefined && queryParams.page < 1) {
    throw new DataWorkspaceError('INVALID_QUERY', 'page must be >= 1.');
  }
  if (
    queryParams.cursor &&
    ((queryParams.offset !== undefined && queryParams.offset > 0) ||
      (queryParams.page !== undefined && queryParams.page > 1))
  ) {
    throw new DataWorkspaceError(
      'INVALID_QUERY',
      'Cannot combine keyset cursor with explicit offset or page > 1.'
    );
  }

  let pagedInternal: InternalRowRecord[];
  let effectiveOffset = 0;

  if (queryParams.cursor) {
    const cursorPayload = await decodeAndVerifyCursor(queryParams.cursor, {
      tenantId: core.authTenantId,
      scopeView: core.scopeView,
      snapshotVersion: core.snapshotVersion,
      checksumSha256: core.checksumSha256,
      sortSpecHash: core.sortSpecHash,
      filterHash: core.filterHash,
    });

    const startIdx = core.filteredSortedRows.findIndex((row) => {
      for (let i = 0; i < core.sortSpecs.length; i++) {
        const spec = core.sortSpecs[i];
        const cmp = compareScalarKeyToCursor(
          row.values[spec.column],
          cursorPayload.lastSortValues[i] ?? null,
          spec
        );
        if (cmp !== 0) return cmp > 0;
      }
      return row.originalRowIndex > cursorPayload.lastOriginalRowIndex;
    });

    if (startIdx === -1) {
      effectiveOffset = core.filteredSortedRows.length;
      pagedInternal = [];
    } else {
      effectiveOffset = startIdx;
      pagedInternal = core.filteredSortedRows.slice(startIdx, startIdx + pageSize);
    }
  } else {
    if (queryParams.offset !== undefined) {
      effectiveOffset = Math.floor(queryParams.offset);
    } else if (queryParams.page !== undefined) {
      effectiveOffset = (Math.floor(queryParams.page) - 1) * pageSize;
    }
    pagedInternal = core.filteredSortedRows.slice(effectiveOffset, effectiveOffset + pageSize);
  }

  enforceTimeout(core.deadlineMs, queryParams.signal, 'table pagination');

  const redactSensitive = queryParams.redactSensitiveCells === true;
  const rows: TableQueryRow[] = pagedInternal.map((r) => ({
    rowId: r.rowId,
    originalRowIndex: r.originalRowIndex,
    status: r.status,
    values: projectRowValues(
      r,
      core.projectedColumns,
      redactSensitive,
      queryParams.redactionPolicy
    ),
    lineage: r.lineage,
  }));

  const hasNextPage = effectiveOffset + pagedInternal.length < core.filteredSortedRows.length;
  const hasPreviousPage = effectiveOffset > 0;
  const lastRow =
    pagedInternal.length > 0 ? pagedInternal[pagedInternal.length - 1] : undefined;

  const nextCursor =
    hasNextPage && lastRow
      ? await encodeCursor({
          v: 1,
          tenantId: core.authTenantId,
          scopeView: core.scopeView,
          snapshotVersion: core.snapshotVersion,
          checksumSha256: core.checksumSha256,
          sortSpecHash: core.sortSpecHash,
          filterHash: core.filterHash,
          lastSortValues: core.sortSpecs.map((s) => toCursorScalar(lastRow.values[s.column])),
          lastOriginalRowIndex: lastRow.originalRowIndex,
          issuedAt: new Date().toISOString(),
        })
      : null;

  const page = Math.floor(effectiveOffset / pageSize) + 1;

  let issueRollup: IssueSeverityRollup | undefined;
  let finalRows: TableQueryRow[] = rows;

  if (queryParams.includeIssues === true) {
    const issuePayload = await buildIssueAnnotations(datasetRef, {
      ...queryParams.issueOptions,
      scopeView: core.scopeView,
      authContext: queryParams.authContext,
      redactionPolicy: queryParams.redactionPolicy,
      auditLogger: queryParams.auditLogger,
      signal: queryParams.signal,
      timeoutMs: Math.max(50, core.deadlineMs - Date.now()),
    });
    const projectedSet = new Set(core.projectedColumns);
    const byRowIdx = new Map<number, CellIssueAnnotation[]>();
    for (const ann of issuePayload.annotations) {
      if (ann.columnName === '*' || projectedSet.has(ann.columnName)) {
        const list = byRowIdx.get(ann.rowIndex) ?? [];
        list.push(ann);
        byRowIdx.set(ann.rowIndex, list);
      }
    }
    finalRows = rows.map((r) => ({
      ...r,
      cellIssues: byRowIdx.get(r.originalRowIndex) ?? [],
    }));
    issueRollup = issuePayload.rollup;
  }

  return {
    scopeView: core.scopeView,
    snapshotVersion: core.snapshotVersion,
    checksumSha256: core.checksumSha256,
    projectedColumns: core.projectedColumns,
    availableColumns: core.availableColumns,
    rows: finalRows,
    totalCount: core.inScopeRows.length,
    filteredCount: core.filteredSortedRows.length,
    page,
    pageSize,
    offset: effectiveOffset,
    hasNextPage,
    hasPreviousPage,
    nextCursor,
    facets: core.facets,
    durationMs: Math.max(0, Date.now() - core.startMs),
    ...(issueRollup ? { issueRollup } : {}),
  };
}

/**
 * Bounded, read-only export/copy slice service reusing the exact table query
 * filters, projections, and sorting while enforcing strict row and byte caps
 * and spreadsheet formula-injection neutralization (`neutralizeFormulaInjection`).
 */
export async function sliceDatasetRows(
  datasetRef: DataWorkspaceDatasetRef,
  queryParams: TableQueryParams,
  sliceOptions: BoundedSliceOptions = {}
): Promise<BoundedSliceResult> {
  const core = await executeQueryCore(datasetRef, queryParams);

  const maxSliceRows = Math.max(
    1,
    Math.floor(sliceOptions.maxSliceRows ?? DEFAULT_MAX_SLICE_ROWS)
  );
  const maxEstimatedBytes = Math.max(
    256,
    Math.floor(sliceOptions.maxEstimatedBytes ?? DEFAULT_MAX_SLICE_BYTES)
  );
  const neutralizeFormulas = sliceOptions.neutralizeFormulas !== false;
  const redactSensitive = queryParams.redactSensitiveCells === true;

  const slicedRows: Array<Readonly<Record<string, string>>> = [];
  const slicedLineage: RowLineageMetadata[] = [];
  let estimatedBytes = 0;
  let truncated = false;

  for (let i = 0; i < core.filteredSortedRows.length; i++) {
    if (i % 250 === 0) enforceTimeout(core.deadlineMs, queryParams.signal, 'slice rows');
    if (slicedRows.length >= maxSliceRows) {
      truncated = true;
      break;
    }

    const row = core.filteredSortedRows[i];
    const projected = projectRowValues(
      row,
      core.projectedColumns,
      redactSensitive,
      queryParams.redactionPolicy
    );

    let rowBytes = 32;
    for (const col of core.projectedColumns) {
      const val = projected[col] ?? '';
      const finalVal = neutralizeFormulas ? neutralizeFormulaInjection(val) : val;
      projected[col] = finalVal;
      rowBytes += col.length * 2 + finalVal.length * 2 + 8;
    }

    if (estimatedBytes + rowBytes > maxEstimatedBytes && slicedRows.length > 0) {
      truncated = true;
      break;
    }

    estimatedBytes += rowBytes;
    slicedRows.push(Object.freeze(projected));
    slicedLineage.push(row.lineage);
  }

  return {
    scopeView: core.scopeView,
    snapshotVersion: core.snapshotVersion,
    checksumSha256: core.checksumSha256,
    columns: core.projectedColumns,
    rows: slicedRows,
    lineage: slicedLineage,
    rowCount: slicedRows.length,
    truncated,
    estimatedBytes,
    formulasNeutralized: neutralizeFormulas,
    preservedFileVerified: core.preservedVerified,
  };
}
