import { useCallback, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  CheckCheck,
  Edit3,
  History,
  Lock,
  RotateCcw,
  Search,
  ShieldAlert,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import { type AriaSortValue, usePagedSort } from '../hooks/usePagedSort';
import type {
  CleaningRuleConfig,
  ColumnSchemaRule,
  HumanActionType,
  PreservedDataset,
  ProcessedRow,
  RawRow,
} from '../types/pipeline';
import {
  evaluateKeepEligibility,
  getAmbiguousDateOptions,
  ISSUE_CODE_LABEL,
  validateSingleRowValues,
} from '../utils/pipelineEngine';
import { Button, PageHeader, Pagination } from './ui';

interface DataTablesViewProps {
  dataset: PreservedDataset;
  processedRows: ProcessedRow[];
  schema: ColumnSchemaRule[];
  rules: CleaningRuleConfig;
  canUndo: boolean;
  undoCount: number;
  lastUndoLabel?: string;
  onUndo: () => void;
  onHumanDecision: (
    sourceRow: number,
    action: HumanActionType,
    note: string,
    editedValues: Record<string, string> | null
  ) => void;
  onBulkHumanDecision: (
    sourceRows: number[],
    action: 'keep_as_is' | 'exclude' | 'apply_suggestions',
    note?: string
  ) => void;
  onRestoreRow: (sourceRow: number) => void;
  onInspectLineage: (row: ProcessedRow) => void;
}

type TableSubTab = 'quarantined' | 'cleaned' | 'excluded' | 'original';

interface SortableThProps {
  label: string;
  sortKey: string;
  ariaSort: AriaSortValue;
  onSort: (key: string) => void;
  className?: string;
  mono?: boolean;
}

function SortableTh({
  label,
  sortKey,
  ariaSort,
  onSort,
  className = '',
  mono = false,
}: SortableThProps) {
  const Icon =
    ariaSort === 'ascending' ? ArrowUp : ariaSort === 'descending' ? ArrowDown : ArrowUpDown;

  return (
    <th scope="col" aria-sort={ariaSort} className={className}>
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className={`group inline-flex w-full items-center gap-1.5 text-left cursor-pointer rounded-sm text-white hover:text-white/90 focus-visible:outline-2 focus-visible:outline-white/80 ${
          mono ? 'font-mono' : ''
        }`}
        aria-label={`Sort by ${label}${
          ariaSort === 'ascending'
            ? ' (currently ascending)'
            : ariaSort === 'descending'
            ? ' (currently descending)'
            : ''
        }`}
      >
        <span>{label}</span>
        <Icon
          className={`h-3.5 w-3.5 shrink-0 transition-opacity ${
            ariaSort === 'none' ? 'opacity-45 group-hover:opacity-90' : 'opacity-100'
          }`}
          aria-hidden="true"
        />
      </button>
    </th>
  );
}

export function DataTablesView({
  dataset,
  processedRows,
  schema,
  rules,
  canUndo,
  undoCount,
  lastUndoLabel,
  onUndo,
  onHumanDecision,
  onBulkHumanDecision,
  onRestoreRow,
  onInspectLineage,
}: DataTablesViewProps) {
  const [subTab, setSubTab] = useState<TableSubTab>(() =>
    processedRows.some((r) => r.status === 'quarantined') ? 'quarantined' : 'cleaned'
  );
  const [search, setSearch] = useState('');
  const [reasonFilter, setReasonFilter] = useState('ALL');
  const [editingRow, setEditingRow] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState<Record<string, string>>({});
  const [reviewNote, setReviewNote] = useState('');
  const [actionRowNoteId, setActionRowNoteId] = useState<{ row: number; action: 'keep_as_is' | 'exclude' } | null>(null);
  const [bulkExcludePrompt, setBulkExcludePrompt] = useState(false);
  const [bulkExcludeNote, setBulkExcludeNote] = useState('');

  const quarantinedRows = useMemo(
    () => processedRows.filter((r) => r.status === 'quarantined'),
    [processedRows]
  );
  const cleanedRows = useMemo(
    () => processedRows.filter((r) => r.status === 'cleaned' || r.status === 'approved_override'),
    [processedRows]
  );
  const excludedRows = useMemo(
    () => processedRows.filter((r) => r.status === 'excluded'),
    [processedRows]
  );

  const allReasonCodes = useMemo(() => {
    const set = new Set<string>();
    quarantinedRows.forEach((r) => r.reasonCodes.forEach((c) => set.add(c)));
    return Array.from(set).sort();
  }, [quarantinedRows]);

  const filterBySearch = (values: Record<string, string>, extra = '') => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      Object.values(values).some((v) => String(v).toLowerCase().includes(q)) ||
      extra.toLowerCase().includes(q)
    );
  };

  const visibleQuarantined = useMemo(() => {
    return quarantinedRows.filter((r) => {
      if (reasonFilter !== 'ALL' && !r.reasonCodes.includes(reasonFilter as never)) return false;
      return filterBySearch(r.cleanedValues, `${r.sourceRow} ${r.reasonCodes.join(' ')}`);
    });
  }, [quarantinedRows, reasonFilter, search]);

  const visibleCleaned = useMemo(
    () => cleanedRows.filter((r) => filterBySearch(r.cleanedValues, String(r.sourceRow))),
    [cleanedRows, search]
  );

  const visibleExcluded = useMemo(
    () =>
      excludedRows.filter((r) =>
        filterBySearch(r.originalValues, `${r.sourceRow} ${r.reasonCodes.join(' ')} ${r.humanDecision?.note || ''}`)
      ),
    [excludedRows, search]
  );

  const visibleOriginal = useMemo(
    () => dataset.rows.filter((r) => filterBySearch(r.values, String(r.sourceRow))),
    [dataset.rows, search]
  );

  const getQuarantinedSortValue = useCallback((row: ProcessedRow, key: string) => {
    if (key === '__row') return row.sourceRow;
    if (key === '__reasons') return row.reasonCodes.join(', ');
    return row.cleanedValues[key] ?? '';
  }, []);

  const getCleanedSortValue = useCallback(
    (row: ProcessedRow, key: string) => {
      if (key === '__row') return row.sourceRow;
      if (key === '__status') {
        if (row.status === 'approved_override') return 'Kept (warning confirmed)';
        const fixed = dataset.headers.filter(
          (h) => (row.originalValues[h] ?? '') !== (row.cleanedValues[h] ?? '')
        ).length;
        return fixed > 0 ? `Cleaned (${fixed} fixed)` : 'Clean';
      }
      return row.cleanedValues[key] ?? '';
    },
    [dataset.headers]
  );

  const getExcludedSortValue = useCallback((row: ProcessedRow, key: string) => {
    if (key === '__row') return row.sourceRow;
    if (key === '__reason') return row.humanDecision?.note || row.reasonCodes.join(', ');
    return row.originalValues[key] ?? '';
  }, []);

  const getOriginalSortValue = useCallback((row: RawRow, key: string) => {
    if (key === '__row') return row.sourceRow;
    return row.values[key] ?? '';
  }, []);

  const quarantinedSort = usePagedSort(visibleQuarantined, {
    getSortValue: getQuarantinedSortValue,
    resetKey: `${dataset.id}|${search}|${reasonFilter}`,
  });

  const cleanedSort = usePagedSort(visibleCleaned, {
    getSortValue: getCleanedSortValue,
    resetKey: `${dataset.id}|${search}`,
  });

  const excludedSort = usePagedSort(visibleExcluded, {
    getSortValue: getExcludedSortValue,
    resetKey: `${dataset.id}|${search}`,
  });

  const originalSort = usePagedSort(visibleOriginal, {
    getSortValue: getOriginalSortValue,
    resetKey: `${dataset.id}|${search}`,
  });

  const startEdit = (row: ProcessedRow) => {
    setActionRowNoteId(null);
    setEditingRow(row.sourceRow);
    setEditDraft({ ...row.cleanedValues });
    setReviewNote('');
  };

  const cancelEdit = () => {
    setEditingRow(null);
    setEditDraft({});
    setReviewNote('');
  };

  const saveEdit = (sourceRow: number) => {
    onHumanDecision(sourceRow, 'correct', reviewNote, editDraft);
    cancelEdit();
  };

  const editValidationIssues = useMemo(() => {
    if (editingRow === null) return [];
    const issues = validateSingleRowValues(dataset.headers, editDraft, schema, rules);
    const pkCol = rules.primaryKeyColumn;
    if (pkCol && rules.quarantineDuplicateKeys && dataset.headers.includes(pkCol)) {
      const draftKey = (editDraft[pkCol] ?? '').trim();
      if (draftKey) {
        const others = processedRows
          .filter(
            (r) =>
              r.sourceRow !== editingRow &&
              r.status !== 'excluded' &&
              (r.cleanedValues[pkCol] ?? '').trim() === draftKey
          )
          .map((r) => r.sourceRow);
        if (others.length > 0) {
          issues.push({
            column: pkCol,
            code: 'DUPLICATE_KEY',
            severity: 'invalid',
            rawValue: draftKey,
            message: `Duplicate key "${draftKey}" conflicts with row(s) ${others.join(', ')}.`,
            autoFixable: false,
          });
        }
      }
    }
    return issues;
  }, [editingRow, editDraft, dataset.headers, schema, rules, processedRows]);

  const totalUploaded = dataset.rows.length;
  const accountedTotal = cleanedRows.length + quarantinedRows.length + excludedRows.length;
  const isReconciled = accountedTotal === totalUploaded;

  const eligibleBulkKeepRows = useMemo(
    () => visibleQuarantined.filter((r) => evaluateKeepEligibility(r).canKeep),
    [visibleQuarantined]
  );

  return (
    <div className="space-y-6 animate-glass-in">
      <PageHeader
        title="Review data & quarantine queue"
        description="Doubtful records are never silently deleted. Failing edits stay in Quarantine, duplicate IDs re-check automatically, and every action supports undo."
        actions={
          canUndo ? (
            <Button
              variant="secondary"
              onClick={onUndo}
              title={lastUndoLabel ? `Undo: ${lastUndoLabel}` : 'Undo last review action'}
            >
              <Undo2 className="h-4 w-4 text-primary" aria-hidden="true" />
              <span>Undo</span>
              <span className="font-mono text-xs opacity-70">({undoCount})</span>
            </Button>
          ) : undefined
        }
      />

      {/* Live Reconciliation Count Bar: Clean + Quarantined + Excluded = Total */}
      <div className="glass-subtle rounded-2xl px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs sm:text-sm">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 tabular-nums font-semibold">
          <span className="text-emerald-700 dark:text-emerald-300">
            Clean <strong className="font-mono text-base">{cleanedRows.length}</strong>
          </span>
          <span className="text-slate-400">+</span>
          <span className="text-rose-700 dark:text-rose-300">
            Quarantined <strong className="font-mono text-base">{quarantinedRows.length}</strong>
          </span>
          <span className="text-slate-400">+</span>
          <span className="text-slate-700 dark:text-slate-300">
            Excluded <strong className="font-mono text-base">{excludedRows.length}</strong>
          </span>
          <span className="text-slate-400">=</span>
          <span className="text-slate-950 dark:text-white">
            Total <strong className="font-mono text-base">{totalUploaded}</strong>
          </span>
        </div>
        <span
          className={`font-semibold text-xs ${
            isReconciled
              ? 'text-emerald-700 dark:text-emerald-300'
              : 'text-rose-700 dark:text-rose-300'
          }`}
        >
          {isReconciled
            ? 'All uploaded rows accounted for · raw file unaltered'
            : `Count mismatch (${accountedTotal} vs ${totalUploaded})`}
        </span>
      </div>

      {/* Sub-navigation Segmented Tabs + Search Bar */}
      <div className="glass-panel rounded-2xl p-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: 'quarantined', label: 'Quarantine', count: quarantinedRows.length },
              { id: 'cleaned', label: 'Cleaned', count: cleanedRows.length },
              { id: 'excluded', label: 'Excluded', count: excludedRows.length },
              { id: 'original', label: 'Original', count: dataset.rows.length },
            ] as const
          ).map((tab) => {
            const active = subTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSubTab(tab.id)}
                className={`g-hover-ring g-hover-ring-sm inline-flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold transition-all cursor-pointer whitespace-nowrap tabular-nums ${
                  active
                    ? tab.id === 'quarantined' && tab.count > 0
                      ? 'bg-[#EA4335] text-white'
                      : 'bg-[#1a73e8] text-white dark:bg-[#4285F4]'
                    : 'text-slate-700 dark:text-slate-300 hover:bg-white/60 dark:hover:bg-white/10'
                }`}
              >
                <span>{tab.label}</span>
                <span className="font-mono text-xs opacity-90">{tab.count}</span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2 flex-1 sm:flex-none justify-end">
          {subTab === 'quarantined' && allReasonCodes.length > 0 && (
            <select
              aria-label="Filter quarantine by reason code"
              value={reasonFilter}
              onChange={(e) => setReasonFilter(e.target.value)}
              className="glass-subtle rounded-xl px-3 py-2 text-xs font-semibold text-slate-900 dark:text-white"
            >
              <option value="ALL" className="bg-white dark:bg-slate-900">
                All reason codes
              </option>
              {allReasonCodes.map((code) => (
                <option key={code} value={code} className="bg-white dark:bg-slate-900">
                  {ISSUE_CODE_LABEL[code] || code}
                </option>
              ))}
            </select>
          )}
          <div className="relative min-w-[200px] flex-1 sm:flex-none">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-500"
              aria-hidden="true"
            />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search rows…"
              className="glass-subtle w-full rounded-xl pl-9 pr-3 py-2 text-sm text-slate-900 dark:text-white placeholder:text-slate-500 dark:placeholder:text-slate-400 focus:outline-2 focus:outline-teal-500"
            />
          </div>
        </div>
      </div>

      {/* QUARANTINE TABLE WITH INLINE HUMAN-IN-THE-LOOP REVIEW */}
      {subTab === 'quarantined' && (
        <section className="glass-panel rounded-3xl overflow-hidden">
          {visibleQuarantined.length > 0 && (
            <div className="px-5 py-3.5 border-b border-slate-900/10 dark:border-white/10 flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs sm:text-sm font-semibold text-slate-700 dark:text-slate-200 tabular-nums">
                Bulk actions for {visibleQuarantined.length} visible row{visibleQuarantined.length === 1 ? '' : 's'}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                {visibleQuarantined.some((r) => r.issues.some((i) => i.suggestedValue)) && (
                  <button
                    type="button"
                    onClick={() =>
                      onBulkHumanDecision(
                        visibleQuarantined.map((r) => r.sourceRow),
                        'apply_suggestions'
                      )
                    }
                    className="g-hover-ring g-hover-ring-sm inline-flex items-center gap-1.5 rounded-xl bg-[#34A853] hover:bg-[#2d9249] px-3 py-1.5 text-xs font-bold text-white cursor-pointer whitespace-nowrap"
                  >
                    <CheckCheck className="h-3.5 w-3.5" aria-hidden="true" />
                    Apply suggested fixes
                  </button>
                )}
                <button
                  type="button"
                  disabled={eligibleBulkKeepRows.length === 0}
                  title={
                    eligibleBulkKeepRows.length === 0
                      ? 'Keep is blocked on rows with missing required fields, out-of-range values, duplicate IDs, or ambiguous dates.'
                      : `Confirm warnings on ${eligibleBulkKeepRows.length} eligible row(s)`
                  }
                  onClick={() =>
                    onBulkHumanDecision(
                      eligibleBulkKeepRows.map((r) => r.sourceRow),
                      'keep_as_is'
                    )
                  }
                  className="g-hover-ring g-hover-ring-sm glass-subtle rounded-xl px-3 py-1.5 text-xs font-bold text-slate-900 dark:text-white hover:bg-white/80 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap disabled:opacity-45 disabled:cursor-not-allowed"
                >
                  Keep warnings ({eligibleBulkKeepRows.length})
                </button>
                {bulkExcludePrompt ? (
                  <div className="inline-flex flex-wrap items-center gap-1.5">
                    <input
                      type="text"
                      value={bulkExcludeNote}
                      onChange={(e) => setBulkExcludeNote(e.target.value)}
                      placeholder="Exclusion reason…"
                      className="rounded-lg px-2.5 py-1 text-xs bg-white dark:bg-slate-900 border border-slate-900/20 dark:border-white/20 text-slate-900 dark:text-white w-44"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        onBulkHumanDecision(
                          visibleQuarantined.map((r) => r.sourceRow),
                          'exclude',
                          bulkExcludeNote
                        );
                        setBulkExcludePrompt(false);
                        setBulkExcludeNote('');
                      }}
                      className="rounded-lg bg-rose-600 hover:bg-rose-700 px-2.5 py-1 text-xs font-bold text-white cursor-pointer"
                    >
                      Confirm
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setBulkExcludePrompt(false);
                        setBulkExcludeNote('');
                      }}
                      className="rounded-lg px-2 py-1 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-900/10 cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setBulkExcludePrompt(true)}
                    className="g-hover-ring g-hover-ring-sm rounded-xl border border-[#EA4335]/40 px-3 py-1.5 text-xs font-bold text-[#c5221f] dark:text-[#f28b82] hover:bg-[#EA4335]/12 cursor-pointer whitespace-nowrap"
                  >
                    Exclude all visible
                  </button>
                )}
              </div>
            </div>
          )}
          {visibleQuarantined.length === 0 ? (
            <div className="p-12 text-center space-y-2">
              <ShieldAlert className="h-10 w-10 mx-auto text-teal-600 dark:text-teal-400" aria-hidden="true" />
              <h3 className="font-display text-xl font-bold text-slate-950 dark:text-white">
                {quarantinedRows.length === 0 ? 'Quarantine queue is clear' : 'No matching rows'}
              </h3>
              <p className="text-sm text-slate-600 dark:text-slate-300">
                {quarantinedRows.length === 0
                  ? 'All records passed validation or were resolved during review.'
                  : 'Try clearing your search or reason filter.'}
              </p>
            </div>
          ) : (
            <>
              <div className="overflow-auto max-h-[65vh]">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="text-white text-xs font-semibold">
                      <SortableTh
                        label="Row"
                        sortKey="__row"
                        ariaSort={quarantinedSort.getAriaSort('__row')}
                        onSort={quarantinedSort.toggleSort}
                        className="sticky top-0 left-0 z-30 bg-slate-950 dark:bg-slate-900 border-r border-white/10 py-3.5 px-4 whitespace-nowrap"
                      />
                      {dataset.headers.map((h) => (
                        <SortableTh
                          key={h}
                          label={h}
                          sortKey={h}
                          ariaSort={quarantinedSort.getAriaSort(h)}
                          onSort={quarantinedSort.toggleSort}
                          mono
                          className="sticky top-0 z-20 bg-slate-950 dark:bg-slate-900 py-3.5 px-3 whitespace-nowrap"
                        />
                      ))}
                      <SortableTh
                        label="Reason codes"
                        sortKey="__reasons"
                        ariaSort={quarantinedSort.getAriaSort('__reasons')}
                        onSort={quarantinedSort.toggleSort}
                        className="sticky top-0 z-20 bg-slate-950 dark:bg-slate-900 py-3.5 px-3 whitespace-nowrap"
                      />
                      <th
                        scope="col"
                        className="sticky top-0 z-20 bg-slate-950 dark:bg-slate-900 py-3.5 px-4 text-right whitespace-nowrap"
                      >
                        Human review
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-900/10 dark:divide-white/10">
                    {quarantinedSort.pagedItems.map((row) => {
                      const isEditing = editingRow === row.sourceRow;
                      const notePrompt =
                        actionRowNoteId?.row === row.sourceRow ? actionRowNoteId : null;
                      const keepInfo = evaluateKeepEligibility(row);
                      return (
                        <tr key={row.sourceRow} className="align-top">
                          <td className="sticky left-0 z-10 bg-surface-raised border-r border-border py-3.5 px-4 font-mono font-semibold text-slate-700 dark:text-slate-300 tabular-nums whitespace-nowrap">
                            #{row.sourceRow}
                          </td>
                        {dataset.headers.map((h) => {
                          const cellIssues = row.issues.filter((i) => i.column === h);
                          const hasInvalid = cellIssues.some((i) => i.severity === 'invalid');
                          const hasWarn = cellIssues.some((i) => i.severity === 'warning');
                          const val = row.cleanedValues[h] ?? '';
                          const suggestion = cellIssues.find((i) => i.suggestedValue)?.suggestedValue;
                          const isAmbiguousDate = cellIssues.some((i) => i.code === 'AMBIGUOUS_DATE');
                          const dateChoices = isAmbiguousDate
                            ? getAmbiguousDateOptions(isEditing ? editDraft[h] ?? val : val)
                            : null;

                          if (isEditing) {
                            const draftIssue = editValidationIssues.find((i) => i.column === h);
                            const editDateChoices =
                              draftIssue?.code === 'AMBIGUOUS_DATE'
                                ? getAmbiguousDateOptions(editDraft[h] ?? '')
                                : dateChoices;
                            return (
                              <td key={h} className="py-3 px-2 min-w-[160px]">
                                <input
                                  type="text"
                                  value={editDraft[h] ?? ''}
                                  onChange={(e) =>
                                    setEditDraft((prev) => ({ ...prev, [h]: e.target.value }))
                                  }
                                  className={`w-full rounded-lg px-2.5 py-1.5 font-mono text-xs border bg-white dark:bg-slate-900 text-slate-950 dark:text-white ${
                                    draftIssue
                                      ? 'border-rose-500'
                                      : 'border-slate-900/20 dark:border-white/20'
                                  }`}
                                />
                                {editDateChoices && (
                                  <div className="mt-1.5 flex flex-col gap-1">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setEditDraft((prev) => ({ ...prev, [h]: editDateChoices.dmyIso }))
                                      }
                                      className="text-left rounded-md px-2 py-0.5 text-[11px] font-semibold bg-amber-500/15 text-amber-900 dark:text-amber-200 hover:bg-amber-500/25 cursor-pointer"
                                    >
                                      DD/MM → {editDateChoices.dmyIso}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setEditDraft((prev) => ({ ...prev, [h]: editDateChoices.mdyIso }))
                                      }
                                      className="text-left rounded-md px-2 py-0.5 text-[11px] font-semibold bg-amber-500/15 text-amber-900 dark:text-amber-200 hover:bg-amber-500/25 cursor-pointer"
                                    >
                                      MM/DD → {editDateChoices.mdyIso}
                                    </button>
                                  </div>
                                )}
                                {suggestion && editDraft[h] !== suggestion && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setEditDraft((prev) => ({ ...prev, [h]: suggestion }))
                                    }
                                    className="mt-1 text-[11px] font-semibold text-[#1a73e8] dark:text-[#8ab4f8] hover:underline cursor-pointer"
                                  >
                                    Use {suggestion}
                                  </button>
                                )}
                                {draftIssue && (
                                  <p className="mt-1 text-[11px] text-rose-700 dark:text-rose-300 leading-snug">
                                    {draftIssue.message}
                                  </p>
                                )}
                              </td>
                            );
                          }

                          return (
                            <td
                              key={h}
                              title={cellIssues.map((i) => i.message).join(' | ') || undefined}
                              className={`py-3.5 px-3 font-mono text-xs whitespace-nowrap ${
                                hasInvalid
                                  ? 'bg-rose-500/14 text-rose-900 dark:text-rose-200 font-semibold'
                                  : hasWarn
                                  ? 'bg-amber-500/14 text-amber-900 dark:text-amber-200 font-semibold'
                                  : 'text-slate-900 dark:text-slate-100'
                              }`}
                            >
                              {val === '' ? (
                                <span className="italic opacity-80">(missing)</span>
                              ) : (
                                val
                              )}
                              {cellIssues.length > 0 && (
                                <span className="block font-sans text-[11px] font-medium opacity-90 mt-0.5 max-w-[200px] truncate">
                                  {cellIssues.map((i) => ISSUE_CODE_LABEL[i.code] || i.code).join(', ')}
                                </span>
                              )}
                              {dateChoices && (
                                <div className="mt-1.5 flex flex-col gap-1 font-sans">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onHumanDecision(
                                        row.sourceRow,
                                        'correct',
                                        `Selected DD/MM/YYYY format (${val} → ${dateChoices.dmyIso})`,
                                        { ...row.cleanedValues, [h]: dateChoices.dmyIso }
                                      )
                                    }
                                    className="text-left rounded-md px-2 py-0.5 text-[11px] font-semibold bg-white/80 dark:bg-slate-900/70 border border-amber-500/40 text-amber-900 dark:text-amber-200 hover:bg-amber-500/20 cursor-pointer whitespace-nowrap"
                                  >
                                    DD/MM → {dateChoices.dmyIso}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onHumanDecision(
                                        row.sourceRow,
                                        'correct',
                                        `Selected MM/DD/YYYY format (${val} → ${dateChoices.mdyIso})`,
                                        { ...row.cleanedValues, [h]: dateChoices.mdyIso }
                                      )
                                    }
                                    className="text-left rounded-md px-2 py-0.5 text-[11px] font-semibold bg-white/80 dark:bg-slate-900/70 border border-amber-500/40 text-amber-900 dark:text-amber-200 hover:bg-amber-500/20 cursor-pointer whitespace-nowrap"
                                  >
                                    MM/DD → {dateChoices.mdyIso}
                                  </button>
                                </div>
                              )}
                            </td>
                          );
                        })}

                        <td className="py-3.5 px-3 min-w-[210px]">
                          <p className="text-xs font-mono font-semibold text-rose-800 dark:text-rose-200">
                            {row.reasonCodes.join(' · ')}
                          </p>
                          <p className="mt-1 text-xs text-slate-600 dark:text-slate-300 leading-snug">
                            {row.issues.map((i) => i.message).join(' ')}
                          </p>
                        </td>

                        <td className="py-3.5 px-4 text-right min-w-[230px]">
                          {isEditing ? (
                            <div className="space-y-2 text-left">
                              <input
                                type="text"
                                placeholder="Audit note (optional)…"
                                value={reviewNote}
                                onChange={(e) => setReviewNote(e.target.value)}
                                className="w-full rounded-lg px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-900/20 dark:border-white/20 text-slate-900 dark:text-white"
                              />
                              <p
                                className={`text-[11px] font-medium ${
                                  editValidationIssues.length === 0
                                    ? 'text-emerald-700 dark:text-emerald-300'
                                    : 'text-amber-800 dark:text-amber-300'
                                }`}
                              >
                                {editValidationIssues.length === 0
                                  ? 'Ready — saving will move this row to Cleaned.'
                                  : `${editValidationIssues.length} issue(s) remain — saving keeps this row in Quarantine.`}
                              </p>
                              <div className="flex items-center justify-end gap-2">
                                <button
                                  type="button"
                                  onClick={cancelEdit}
                                  className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-900/10 dark:hover:bg-white/10 cursor-pointer"
                                >
                                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  onClick={() => saveEdit(row.sourceRow)}
                                  className="inline-flex items-center gap-1 rounded-lg bg-[#1a73e8] hover:bg-[#1558b0] dark:bg-[#4285F4] dark:hover:bg-[#5c98f6] px-3 py-1.5 text-xs font-bold text-white cursor-pointer"
                                >
                                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                                  Save &amp; recheck
                                </button>
                              </div>
                            </div>
                          ) : notePrompt ? (
                            <div className="space-y-2 text-left">
                              <input
                                type="text"
                                placeholder={
                                  notePrompt.action === 'keep_as_is'
                                    ? 'Confirm why this warning is valid…'
                                    : 'Reason to exclude…'
                                }
                                value={reviewNote}
                                onChange={(e) => setReviewNote(e.target.value)}
                                className="w-full rounded-lg px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-900/20 dark:border-white/20 text-slate-900 dark:text-white"
                              />
                              <div className="flex items-center justify-end gap-2">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setActionRowNoteId(null);
                                    setReviewNote('');
                                  }}
                                  className="rounded-lg px-2.5 py-1 text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-900/10 cursor-pointer"
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    onHumanDecision(row.sourceRow, notePrompt.action, reviewNote, null);
                                    setActionRowNoteId(null);
                                    setReviewNote('');
                                  }}
                                  className={`rounded-lg px-3 py-1 text-xs font-bold text-white cursor-pointer ${
                                    notePrompt.action === 'exclude'
                                      ? 'bg-rose-600 hover:bg-rose-700'
                                      : 'bg-[#1a73e8] hover:bg-[#1558b0]'
                                  }`}
                                >
                                  Confirm
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="space-y-1.5">
                              <div className="flex flex-wrap items-center justify-end gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => startEdit(row)}
                                  className="inline-flex items-center gap-1 rounded-lg bg-[#1a73e8] hover:bg-[#1558b0] dark:bg-[#4285F4] dark:hover:bg-[#5c98f6] px-2.5 py-1.5 text-xs font-bold text-white cursor-pointer whitespace-nowrap"
                                >
                                  <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                                  Correct
                                </button>
                                <button
                                  type="button"
                                  disabled={!keepInfo.canKeep}
                                  title={keepInfo.summaryReason}
                                  onClick={() => {
                                    cancelEdit();
                                    setActionRowNoteId({ row: row.sourceRow, action: 'keep_as_is' });
                                  }}
                                  className="glass-subtle inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-slate-900 dark:text-white hover:bg-white/80 dark:hover:bg-slate-700/70 cursor-pointer whitespace-nowrap disabled:opacity-45 disabled:cursor-not-allowed"
                                >
                                  {!keepInfo.canKeep && (
                                    <Lock className="h-3 w-3 opacity-80" aria-hidden="true" />
                                  )}
                                  Keep
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    cancelEdit();
                                    setActionRowNoteId({ row: row.sourceRow, action: 'exclude' });
                                  }}
                                  className="rounded-lg border border-rose-500/35 px-2.5 py-1.5 text-xs font-semibold text-rose-700 dark:text-rose-300 hover:bg-rose-500/12 cursor-pointer whitespace-nowrap"
                                >
                                  Exclude
                                </button>
                                <button
                                  type="button"
                                  onClick={() => onInspectLineage(row)}
                                  aria-label={`Inspect lineage for row ${row.sourceRow}`}
                                  className="rounded-lg p-1.5 text-slate-600 dark:text-slate-300 hover:bg-slate-900/10 dark:hover:bg-white/10 cursor-pointer"
                                >
                                  <History className="h-4 w-4" aria-hidden="true" />
                                </button>
                              </div>
                              {!keepInfo.canKeep && (
                                <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
                                  Keep blocked — {keepInfo.summaryReason}
                                </p>
                              )}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <Pagination
              label="Quarantine table pagination"
              page={quarantinedSort.page}
              totalPages={quarantinedSort.totalPages}
              pageSize={quarantinedSort.pageSize}
              totalItems={quarantinedSort.totalItems}
              startIndex={quarantinedSort.startIndex}
              endIndex={quarantinedSort.endIndex}
              onPageChange={quarantinedSort.setPage}
              onPageSizeChange={quarantinedSort.setPageSize}
            />
            </>
          )}
        </section>
      )}

      {/* CLEANED OUTPUT TABLE */}
      {subTab === 'cleaned' && (
        <section className="glass-panel rounded-3xl overflow-hidden">
          {visibleCleaned.length === 0 ? (
            <div className="p-12 text-center space-y-2">
              <p className="font-display text-xl font-bold text-slate-950 dark:text-white">
                No cleaned rows yet
              </p>
              <p className="text-sm text-slate-600 dark:text-slate-300">
                Review quarantined rows or relax strict schema rules to populate cleaned output.
              </p>
            </div>
          ) : (
            <>
              <div className="overflow-auto max-h-[65vh]">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="text-white text-xs font-semibold">
                      <SortableTh
                        label="Source row"
                        sortKey="__row"
                        ariaSort={cleanedSort.getAriaSort('__row')}
                        onSort={cleanedSort.toggleSort}
                        className="sticky top-0 left-0 z-30 bg-slate-950 dark:bg-slate-900 border-r border-white/10 py-3.5 px-4 whitespace-nowrap"
                      />
                      {dataset.headers.map((h) => (
                        <SortableTh
                          key={h}
                          label={h}
                          sortKey={h}
                          ariaSort={cleanedSort.getAriaSort(h)}
                          onSort={cleanedSort.toggleSort}
                          mono
                          className="sticky top-0 z-20 bg-slate-950 dark:bg-slate-900 py-3.5 px-3 whitespace-nowrap"
                        />
                      ))}
                      <SortableTh
                        label="Status"
                        sortKey="__status"
                        ariaSort={cleanedSort.getAriaSort('__status')}
                        onSort={cleanedSort.toggleSort}
                        className="sticky top-0 z-20 bg-slate-950 dark:bg-slate-900 py-3.5 px-3 whitespace-nowrap"
                      />
                      <th
                        scope="col"
                        className="sticky top-0 z-20 bg-slate-950 dark:bg-slate-900 py-3.5 px-4 text-right whitespace-nowrap"
                      >
                        Lineage
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-900/8 dark:divide-white/8">
                    {cleanedSort.pagedItems.map((row) => {
                      const changedCols = dataset.headers.filter(
                        (h) => (row.originalValues[h] ?? '') !== (row.cleanedValues[h] ?? '')
                      );
                      return (
                        <tr key={row.sourceRow} className="hover:bg-white/35 dark:hover:bg-white/5">
                          <td className="sticky left-0 z-10 bg-surface-raised border-r border-border py-3 px-4 font-mono text-xs font-semibold tabular-nums text-slate-700 dark:text-slate-300">
                            #{row.sourceRow}
                          </td>
                        {dataset.headers.map((h) => {
                          const wasChanged = changedCols.includes(h);
                          return (
                            <td
                              key={h}
                              title={
                                wasChanged
                                  ? `Was: "${row.originalValues[h] || '(empty)'}"`
                                  : undefined
                              }
                              className={`py-3 px-3 font-mono text-xs whitespace-nowrap ${
                                wasChanged
                                  ? 'bg-teal-500/12 text-teal-900 dark:text-teal-200 font-semibold'
                                  : 'text-slate-900 dark:text-slate-100'
                              }`}
                            >
                              {row.cleanedValues[h] === '' ? (
                                <span className="italic opacity-60">(empty)</span>
                              ) : (
                                row.cleanedValues[h]
                              )}
                            </td>
                          );
                        })}
                        <td className="py-3 px-3 text-xs font-semibold whitespace-nowrap">
                          {row.status === 'approved_override' ? (
                            <span className="text-amber-700 dark:text-amber-300">
                              Kept (warning confirmed)
                            </span>
                          ) : changedCols.length > 0 ? (
                            <span className="text-emerald-700 dark:text-emerald-300">
                              Cleaned ({changedCols.length} fixed)
                            </span>
                          ) : (
                            <span className="text-slate-600 dark:text-slate-400">Clean</span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-3">
                            {row.humanDecision && (
                              <button
                                type="button"
                                onClick={() => onRestoreRow(row.sourceRow)}
                                className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700 dark:text-amber-300 hover:underline cursor-pointer whitespace-nowrap"
                              >
                                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                                Restore
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => onInspectLineage(row)}
                              className="inline-flex items-center gap-1.5 text-xs font-semibold text-teal-700 dark:text-teal-300 hover:underline cursor-pointer whitespace-nowrap"
                            >
                              <History className="h-3.5 w-3.5" aria-hidden="true" />
                              Trace
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <Pagination
              label="Cleaned table pagination"
              page={cleanedSort.page}
              totalPages={cleanedSort.totalPages}
              pageSize={cleanedSort.pageSize}
              totalItems={cleanedSort.totalItems}
              startIndex={cleanedSort.startIndex}
              endIndex={cleanedSort.endIndex}
              onPageChange={cleanedSort.setPage}
              onPageSizeChange={cleanedSort.setPageSize}
            />
            </>
          )}
        </section>
      )}

      {/* EXCLUDED TABLE */}
      {subTab === 'excluded' && (
        <section className="glass-panel rounded-3xl overflow-hidden">
          {visibleExcluded.length === 0 ? (
            <div className="p-12 text-center space-y-2">
              <Trash2 className="h-9 w-9 mx-auto text-slate-400" aria-hidden="true" />
              <p className="font-display text-xl font-bold text-slate-950 dark:text-white">
                No excluded records
              </p>
              <p className="text-sm text-slate-600 dark:text-slate-300">
                Exact duplicates and rows excluded during human review appear here with full provenance.
              </p>
            </div>
          ) : (
            <>
              <div className="overflow-auto max-h-[65vh]">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="text-white text-xs font-semibold">
                      <SortableTh
                        label="Source row"
                        sortKey="__row"
                        ariaSort={excludedSort.getAriaSort('__row')}
                        onSort={excludedSort.toggleSort}
                        className="sticky top-0 left-0 z-30 bg-slate-950 dark:bg-slate-900 border-r border-white/10 py-3.5 px-4 whitespace-nowrap"
                      />
                      {dataset.headers.map((h) => (
                        <SortableTh
                          key={h}
                          label={h}
                          sortKey={h}
                          ariaSort={excludedSort.getAriaSort(h)}
                          onSort={excludedSort.toggleSort}
                          mono
                          className="sticky top-0 z-20 bg-slate-950 dark:bg-slate-900 py-3.5 px-3 whitespace-nowrap"
                        />
                      ))}
                      <SortableTh
                        label="Exclusion reason"
                        sortKey="__reason"
                        ariaSort={excludedSort.getAriaSort('__reason')}
                        onSort={excludedSort.toggleSort}
                        className="sticky top-0 z-20 bg-slate-950 dark:bg-slate-900 py-3.5 px-3 whitespace-nowrap"
                      />
                      <th
                        scope="col"
                        className="sticky top-0 z-20 bg-slate-950 dark:bg-slate-900 py-3.5 px-4 text-right whitespace-nowrap"
                      >
                        Lineage
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-900/8 dark:divide-white/8">
                    {excludedSort.pagedItems.map((row) => (
                      <tr key={row.sourceRow} className="opacity-90 hover:opacity-100">
                        <td className="sticky left-0 z-10 bg-surface-raised border-r border-border py-3 px-4 font-mono text-xs font-semibold tabular-nums text-slate-700 dark:text-slate-300">
                          #{row.sourceRow}
                        </td>
                      {dataset.headers.map((h) => (
                        <td key={h} className="py-3 px-3 font-mono text-xs text-slate-700 dark:text-slate-300 whitespace-nowrap">
                          {row.originalValues[h] || '—'}
                        </td>
                      ))}
                      <td className="py-3 px-3 text-xs text-rose-700 dark:text-rose-300">
                        {row.humanDecision?.note || row.reasonCodes.join(', ')}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-3">
                          <button
                            type="button"
                            onClick={() => onRestoreRow(row.sourceRow)}
                            className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700 dark:text-amber-300 hover:underline cursor-pointer whitespace-nowrap"
                          >
                            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                            Restore
                          </button>
                          <button
                            type="button"
                            onClick={() => onInspectLineage(row)}
                            className="inline-flex items-center gap-1.5 text-xs font-semibold text-teal-700 dark:text-teal-300 hover:underline cursor-pointer whitespace-nowrap"
                          >
                            <History className="h-3.5 w-3.5" aria-hidden="true" />
                            Trace
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination
              label="Excluded table pagination"
              page={excludedSort.page}
              totalPages={excludedSort.totalPages}
              pageSize={excludedSort.pageSize}
              totalItems={excludedSort.totalItems}
              startIndex={excludedSort.startIndex}
              endIndex={excludedSort.endIndex}
              onPageChange={excludedSort.setPage}
              onPageSizeChange={excludedSort.setPageSize}
            />
            </>
          )}
        </section>
      )}

      {/* ORIGINAL PRESERVED RAW DATA */}
      {subTab === 'original' && (
        <section className="glass-panel rounded-3xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-900/10 dark:border-white/10 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-slate-800 dark:text-slate-200">
              Read-only snapshot of uploaded file ({dataset.fileName})
            </span>
            <span className="font-mono text-slate-600 dark:text-slate-400">
              SHA-256: {dataset.sha256.slice(0, 20)}…
            </span>
          </div>
          <div className="overflow-auto max-h-[65vh]">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="text-white text-xs font-semibold">
                  <SortableTh
                    label="Source row"
                    sortKey="__row"
                    ariaSort={originalSort.getAriaSort('__row')}
                    onSort={originalSort.toggleSort}
                    className="sticky top-0 left-0 z-30 bg-slate-950 dark:bg-slate-900 border-r border-white/10 py-3.5 px-4 whitespace-nowrap"
                  />
                  {dataset.headers.map((h) => (
                    <SortableTh
                      key={h}
                      label={h}
                      sortKey={h}
                      ariaSort={originalSort.getAriaSort(h)}
                      onSort={originalSort.toggleSort}
                      mono
                      className="sticky top-0 z-20 bg-slate-950 dark:bg-slate-900 py-3.5 px-3 whitespace-nowrap"
                    />
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-900/8 dark:divide-white/8">
                {originalSort.pagedItems.map((r) => (
                  <tr key={r.sourceRow} className="hover:bg-white/30 dark:hover:bg-white/5">
                    <td className="sticky left-0 z-10 bg-surface-raised border-r border-border py-3 px-4 font-mono text-xs font-semibold tabular-nums text-slate-700 dark:text-slate-300">
                      #{r.sourceRow}
                    </td>
                    {dataset.headers.map((h) => (
                      <td key={h} className="py-3 px-3 font-mono text-xs text-slate-900 dark:text-slate-100 whitespace-nowrap">
                        {r.values[h] === '' ? (
                          <span className="italic text-amber-700 dark:text-amber-300">(missing)</span>
                        ) : (
                          r.values[h]
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pagination
            label="Original table pagination"
            page={originalSort.page}
            totalPages={originalSort.totalPages}
            pageSize={originalSort.pageSize}
            totalItems={originalSort.totalItems}
            startIndex={originalSort.startIndex}
            endIndex={originalSort.endIndex}
            onPageChange={originalSort.setPage}
            onPageSizeChange={originalSort.setPageSize}
          />
        </section>
      )}
    </div>
  );
}
