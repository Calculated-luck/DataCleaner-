import { useMemo, useState } from 'react';
import {
  Check,
  Edit3,
  History,
  RotateCcw,
  Search,
  ShieldAlert,
  CheckCheck,
  Trash2,
  X,
} from 'lucide-react';
import type {
  CleaningRuleConfig,
  ColumnSchemaRule,
  HumanActionType,
  PreservedDataset,
  ProcessedRow,
} from '../types/pipeline';
import {
  ISSUE_CODE_LABEL,
  validateSingleRowValues,
} from '../utils/pipelineEngine';

interface DataTablesViewProps {
  dataset: PreservedDataset;
  processedRows: ProcessedRow[];
  schema: ColumnSchemaRule[];
  rules: CleaningRuleConfig;
  onHumanDecision: (
    sourceRow: number,
    action: HumanActionType,
    note: string,
    editedValues: Record<string, string> | null
  ) => void;
  onBulkHumanDecision: (sourceRows: number[], action: 'keep_as_is' | 'exclude' | 'apply_suggestions') => void;
  onRestoreRow: (sourceRow: number) => void;
  onInspectLineage: (row: ProcessedRow) => void;
}

type TableSubTab = 'quarantined' | 'cleaned' | 'excluded' | 'original';

export function DataTablesView({
  dataset,
  processedRows,
  schema,
  rules,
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
    return validateSingleRowValues(dataset.headers, editDraft, schema, rules);
  }, [editingRow, editDraft, dataset.headers, schema, rules]);

  return (
    <div className="space-y-6 animate-glass-in">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1.5">
          <p className="text-sm sm:text-base font-bold text-teal-700 dark:text-teal-300">
            Stage 8 · Cleaned vs. quarantine split &amp; human review
          </p>
          <h1 className="font-display text-4xl sm:text-5xl font-extrabold tracking-tight text-slate-950 dark:text-white">
            Review data &amp; quarantine queue
          </h1>
          <p className="text-base text-slate-600 dark:text-slate-300">
            Doubtful records are never silently deleted. Correct, keep as-is, exclude, or restore — every decision is logged.
          </p>
        </div>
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
                  onClick={() =>
                    onBulkHumanDecision(
                      visibleQuarantined.map((r) => r.sourceRow),
                      'keep_as_is'
                    )
                  }
                  className="g-hover-ring g-hover-ring-sm glass-subtle rounded-xl px-3 py-1.5 text-xs font-bold text-slate-900 dark:text-white hover:bg-white/80 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
                >
                  Keep all visible
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onBulkHumanDecision(
                      visibleQuarantined.map((r) => r.sourceRow),
                      'exclude'
                    )
                  }
                  className="g-hover-ring g-hover-ring-sm rounded-xl border border-[#EA4335]/40 px-3 py-1.5 text-xs font-bold text-[#c5221f] dark:text-[#f28b82] hover:bg-[#EA4335]/12 cursor-pointer whitespace-nowrap"
                >
                  Exclude all visible
                </button>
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
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="bg-slate-950/90 dark:bg-slate-950/70 text-white text-xs font-semibold">
                    <th className="py-3.5 px-4 whitespace-nowrap">Row</th>
                    {dataset.headers.map((h) => (
                      <th key={h} className="py-3.5 px-3 font-mono whitespace-nowrap">
                        {h}
                      </th>
                    ))}
                    <th className="py-3.5 px-3 whitespace-nowrap">Reason codes</th>
                    <th className="py-3.5 px-4 text-right whitespace-nowrap">Human review</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-900/10 dark:divide-white/10">
                  {visibleQuarantined.map((row) => {
                    const isEditing = editingRow === row.sourceRow;
                    const notePrompt =
                      actionRowNoteId?.row === row.sourceRow ? actionRowNoteId : null;
                    return (
                      <tr key={row.sourceRow} className="align-top">
                        <td className="py-3.5 px-4 font-mono font-semibold text-slate-700 dark:text-slate-300 tabular-nums whitespace-nowrap">
                          #{row.sourceRow}
                        </td>
                        {dataset.headers.map((h) => {
                          const cellIssues = row.issues.filter((i) => i.column === h);
                          const hasInvalid = cellIssues.some((i) => i.severity === 'invalid');
                          const hasWarn = cellIssues.some((i) => i.severity === 'warning');
                          const val = row.cleanedValues[h] ?? '';
                          const suggestion = cellIssues.find((i) => i.suggestedValue)?.suggestedValue;

                          if (isEditing) {
                            const draftIssue = editValidationIssues.find((i) => i.column === h);
                            return (
                              <td key={h} className="py-3 px-2 min-w-[140px]">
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
                                {suggestion && editDraft[h] !== suggestion && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setEditDraft((prev) => ({ ...prev, [h]: suggestion }))
                                    }
                                    className="mt-1 text-[11px] font-semibold text-teal-700 dark:text-teal-300 hover:underline cursor-pointer"
                                  >
                                    Use {suggestion}
                                  </button>
                                )}
                                {draftIssue && (
                                  <p className="mt-1 text-[11px] text-rose-700 dark:text-rose-300">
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
                            </td>
                          );
                        })}

                        <td className="py-3.5 px-3 min-w-[200px]">
                          <p className="text-xs font-mono font-semibold text-rose-800 dark:text-rose-200">
                            {row.reasonCodes.join(' · ')}
                          </p>
                          <p className="mt-1 text-xs text-slate-600 dark:text-slate-300 leading-snug">
                            {row.issues.map((i) => i.message).join(' ')}
                          </p>
                        </td>

                        <td className="py-3.5 px-4 text-right min-w-[210px]">
                          {isEditing ? (
                            <div className="space-y-2 text-left">
                              <input
                                type="text"
                                placeholder="Audit note (optional)…"
                                value={reviewNote}
                                onChange={(e) => setReviewNote(e.target.value)}
                                className="w-full rounded-lg px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-900/20 dark:border-white/20 text-slate-900 dark:text-white"
                              />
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
                                  className="inline-flex items-center gap-1 rounded-lg bg-teal-600 hover:bg-teal-700 dark:bg-teal-400 dark:hover:bg-teal-300 px-3 py-1.5 text-xs font-bold text-white dark:text-slate-950 cursor-pointer"
                                >
                                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                                  Save fix
                                </button>
                              </div>
                            </div>
                          ) : notePrompt ? (
                            <div className="space-y-2 text-left">
                              <input
                                type="text"
                                placeholder={
                                  notePrompt.action === 'keep_as_is'
                                    ? 'Reason to keep as-is…'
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
                                      : 'bg-teal-600 hover:bg-teal-700'
                                  }`}
                                >
                                  Confirm
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="flex flex-wrap items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => startEdit(row)}
                                className="inline-flex items-center gap-1 rounded-lg bg-teal-600 hover:bg-teal-700 dark:bg-teal-400 dark:hover:bg-teal-300 px-2.5 py-1.5 text-xs font-bold text-white dark:text-slate-950 cursor-pointer whitespace-nowrap"
                              >
                                <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                                Correct
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  cancelEdit();
                                  setActionRowNoteId({ row: row.sourceRow, action: 'keep_as_is' });
                                }}
                                className="glass-subtle rounded-lg px-2.5 py-1.5 text-xs font-semibold text-slate-900 dark:text-white hover:bg-white/80 dark:hover:bg-slate-700/70 cursor-pointer whitespace-nowrap"
                              >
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
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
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
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="bg-slate-950/90 dark:bg-slate-950/70 text-white text-xs font-semibold">
                    <th className="py-3.5 px-4 whitespace-nowrap">Source row</th>
                    {dataset.headers.map((h) => (
                      <th key={h} className="py-3.5 px-3 font-mono whitespace-nowrap">
                        {h}
                      </th>
                    ))}
                    <th className="py-3.5 px-3 whitespace-nowrap">Status</th>
                    <th className="py-3.5 px-4 text-right whitespace-nowrap">Lineage</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-900/8 dark:divide-white/8">
                  {visibleCleaned.map((row) => {
                    const changedCols = dataset.headers.filter(
                      (h) => (row.originalValues[h] ?? '') !== (row.cleanedValues[h] ?? '')
                    );
                    return (
                      <tr key={row.sourceRow} className="hover:bg-white/35 dark:hover:bg-white/5">
                        <td className="py-3 px-4 font-mono text-xs font-semibold tabular-nums text-slate-700 dark:text-slate-300">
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
                              Approved override
                            </span>
                          ) : changedCols.length > 0 ? (
                            <span className="text-teal-700 dark:text-teal-300">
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
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="bg-slate-950/90 dark:bg-slate-950/70 text-white text-xs font-semibold">
                    <th className="py-3.5 px-4 whitespace-nowrap">Source row</th>
                    {dataset.headers.map((h) => (
                      <th key={h} className="py-3.5 px-3 font-mono whitespace-nowrap">
                        {h}
                      </th>
                    ))}
                    <th className="py-3.5 px-3 whitespace-nowrap">Exclusion reason</th>
                    <th className="py-3.5 px-4 text-right whitespace-nowrap">Lineage</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-900/8 dark:divide-white/8">
                  {visibleExcluded.map((row) => (
                    <tr key={row.sourceRow} className="opacity-90 hover:opacity-100">
                      <td className="py-3 px-4 font-mono text-xs font-semibold tabular-nums text-slate-700 dark:text-slate-300">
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
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="bg-slate-950/90 dark:bg-slate-950/70 text-white text-xs font-semibold">
                  <th className="py-3.5 px-4 whitespace-nowrap">Source row</th>
                  {dataset.headers.map((h) => (
                    <th key={h} className="py-3.5 px-3 font-mono whitespace-nowrap">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-900/8 dark:divide-white/8">
                {visibleOriginal.map((r) => (
                  <tr key={r.sourceRow} className="hover:bg-white/30 dark:hover:bg-white/5">
                    <td className="py-3 px-4 font-mono text-xs font-semibold tabular-nums text-slate-700 dark:text-slate-300">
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
        </section>
      )}
    </div>
  );
}
