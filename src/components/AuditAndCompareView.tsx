import { useMemo, useState } from 'react';
import {
  CheckCircle2,
  GitCompareArrows,
  Play,
  Search,
  Trash2,
  Columns,
  ListTree,
  AlertCircle,
  FileCheck,
} from 'lucide-react';
import type { AuditEvent, PipelineRunSummary, PreservedDataset, ProcessedRow } from '../types/pipeline';
import type { DatasetDiffResult } from '../utils/cellDiffEngine';
import { shortHash } from '../utils/hash';
import type { SnapshotRecord } from '../utils/snapshotTimeline';
import { SnapshotTimelinePanel } from './SnapshotTimelinePanel';
import { Button, PageHeader } from './ui';

interface AuditAndCompareViewProps {
  auditEvents: AuditEvent[];
  savedRuns: PipelineRunSummary[];
  currentRun: PipelineRunSummary | null;
  snapshots: SnapshotRecord[];
  dataset: PreservedDataset | null;
  processedRows: readonly ProcessedRow[];
  datasetDiff: DatasetDiffResult;
  onSaveCheckpoint: (label: string) => void;
  onRestoreSnapshot: (id: string) => void;
  onRerunAndSaveSnapshot: () => void;
  onClearHistory: () => void;
}

export function AuditAndCompareView({
  auditEvents,
  savedRuns,
  currentRun,
  snapshots,
  dataset,
  processedRows,
  datasetDiff,
  onSaveCheckpoint,
  onRestoreSnapshot,
  onRerunAndSaveSnapshot,
  onClearHistory,
}: AuditAndCompareViewProps) {
  const [subView, setSubView] = useState<'audit' | 'split-diff'>('audit');
  const [actorFilter, setActorFilter] = useState<'all' | 'auto-rule' | 'human-review' | 'system'>('all');
  const [search, setSearch] = useState('');
  const [runAId, setRunAId] = useState<string>('');
  const [runBId, setRunBId] = useState<string>('');
  const [changedOnly, setChangedOnly] = useState(false);

  const filteredEvents = useMemo(() => {
    const q = search.trim().toLowerCase();
    return auditEvents.filter((ev) => {
      if (actorFilter !== 'all' && ev.actor !== actorFilter) return false;
      if (!q) return true;
      return (
        ev.column.toLowerCase().includes(q) ||
        ev.action.toLowerCase().includes(q) ||
        ev.reason.toLowerCase().includes(q) ||
        ev.beforeValue.toLowerCase().includes(q) ||
        ev.afterValue.toLowerCase().includes(q) ||
        String(ev.sourceRow).includes(q)
      );
    });
  }, [auditEvents, actorFilter, search]);

  const effectiveRunA =
    savedRuns.find((r) => r.runId === runAId) ?? savedRuns[1] ?? savedRuns[0] ?? null;
  const effectiveRunB =
    savedRuns.find((r) => r.runId === runBId) ?? currentRun ?? savedRuns[0] ?? null;

  const isExactReproducible =
    effectiveRunA &&
    effectiveRunB &&
    effectiveRunA.datasetSha256 === effectiveRunB.datasetSha256 &&
    effectiveRunA.outputFingerprint === effectiveRunB.outputFingerprint;

  const headers = dataset?.headers ?? [];
  const rowsToCompare = useMemo(() => {
    if (!processedRows.length) return [];
    if (!changedOnly) return processedRows;
    return processedRows.filter((r) => {
      const diff = datasetDiff.rowsBySourceRow[r.sourceRow];
      return diff && diff.totalChangedCells > 0;
    });
  }, [processedRows, changedOnly, datasetDiff]);

  return (
    <div className="space-y-8 animate-glass-in">
      <PageHeader
        title="Audit log & split-screen diff"
        description="Trace every transformation, inspect reproducibility snapshots, and compare original vs. cleaned data side-by-side."
        actions={
          <div className="flex items-center gap-2">
            <div
              role="tablist"
              aria-label="View mode"
              className="inline-flex items-center rounded-xl border border-border bg-surface p-1 text-xs font-semibold"
            >
              <button
                type="button"
                role="tab"
                aria-selected={subView === 'audit'}
                onClick={() => setSubView('audit')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg transition-colors cursor-pointer ${
                  subView === 'audit'
                    ? 'bg-primary text-on-primary shadow-xs'
                    : 'text-text-muted hover:text-text'
                }`}
              >
                <ListTree className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Audit &amp; Runs</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={subView === 'split-diff'}
                onClick={() => setSubView('split-diff')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg transition-colors cursor-pointer ${
                  subView === 'split-diff'
                    ? 'bg-primary text-on-primary shadow-xs'
                    : 'text-text-muted hover:text-text'
                }`}
              >
                <Columns className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Split-Screen Diff</span>
              </button>
            </div>
            <Button variant="primary" onClick={onRerunAndSaveSnapshot}>
              <Play className="h-4 w-4" aria-hidden="true" />
              <span>Re-run &amp; compare</span>
            </Button>
          </div>
        }
      />

      {subView === 'split-diff' ? (
        /* Split-Screen Original vs Cleaned View */
        <section className="glass-panel rounded-3xl p-6 space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h3 className="font-display text-xl font-bold text-text">
                Split-Screen Original vs. Cleaned Comparison
              </h3>
              <p className="text-xs text-text-muted">
                Synchronized row alignment showing original preserved cells alongside cleaned output cells.
              </p>
            </div>
            <div className="flex items-center gap-3">
              <label className="inline-flex items-center gap-2 text-xs font-semibold text-text cursor-pointer">
                <input
                  type="checkbox"
                  checked={changedOnly}
                  onChange={(e) => setChangedOnly(e.target.checked)}
                  className="rounded border-border text-primary focus:ring-primary"
                />
                <span>Changed rows only ({datasetDiff.changedRowCount})</span>
              </label>
              <div className="flex items-center gap-2 font-mono text-xs">
                <span className="px-2.5 py-1 rounded-lg bg-primary/10 text-primary font-bold">
                  {datasetDiff.totalModifiedCells} modified
                </span>
                <span className="px-2.5 py-1 rounded-lg bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 font-bold">
                  {datasetDiff.totalFilledCells} filled
                </span>
                <span className="px-2.5 py-1 rounded-lg bg-amber-500/10 text-amber-700 dark:text-amber-300 font-bold">
                  {datasetDiff.totalClearedCells} cleared
                </span>
              </div>
            </div>
          </div>

          {!dataset || rowsToCompare.length === 0 ? (
            <div className="glass-subtle rounded-2xl p-12 text-center text-sm text-text-muted">
              {dataset ? 'No rows match the selected filter.' : 'Please load a dataset to view split-screen diff.'}
            </div>
          ) : (
            <div className="overflow-x-auto max-h-[70vh] rounded-2xl border border-border">
              <table className="w-full text-left border-collapse text-xs font-mono">
                <thead>
                  <tr className="bg-surface-raised text-text font-semibold border-b border-border sticky top-0 z-20">
                    <th className="p-3 w-16 whitespace-nowrap">Row #</th>
                    {headers.map((h) => (
                      <th key={h} className="p-3 whitespace-nowrap">
                        <div className="flex items-center justify-between gap-2">
                          <span>{h}</span>
                          {datasetDiff.columnChangeCounts[h] > 0 && (
                            <span className="px-1.5 py-0.5 rounded bg-primary/15 text-primary text-[10px]">
                              {datasetDiff.columnChangeCounts[h]}
                            </span>
                          )}
                        </div>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {rowsToCompare.map((row) => {
                    const rowDiff = datasetDiff.rowsBySourceRow[row.sourceRow];
                    const hasChanges = rowDiff && rowDiff.totalChangedCells > 0;

                    return (
                      <tr
                        key={row.sourceRow}
                        className={`hover:bg-surface transition-colors ${
                          hasChanges ? 'bg-primary/[0.03]' : ''
                        }`}
                      >
                        <td className="p-3 font-bold text-text tabular-nums align-top whitespace-nowrap">
                          #{row.sourceRow}
                          {hasChanges && (
                            <span className="block text-[10px] text-primary">
                              {rowDiff.totalChangedCells} change{rowDiff.totalChangedCells === 1 ? '' : 's'}
                            </span>
                          )}
                        </td>
                        {headers.map((h) => {
                          const cellDiff = rowDiff?.cells[h];
                          const isChanged = cellDiff && cellDiff.status !== 'unchanged';
                          const statusClass =
                            cellDiff?.status === 'modified'
                              ? 'bg-primary/15 text-text font-semibold border-l-2 border-primary'
                              : cellDiff?.status === 'filled'
                              ? 'bg-emerald-500/15 text-text font-semibold border-l-2 border-emerald-500'
                              : cellDiff?.status === 'cleared'
                              ? 'bg-amber-500/15 text-text font-semibold border-l-2 border-amber-500'
                              : 'text-text-muted';

                          return (
                            <td key={h} className={`p-3 align-top ${statusClass}`}>
                              <div className="space-y-1">
                                <div className="text-[11px] opacity-75 line-through">
                                  {cellDiff?.before || row.originalValues[h] || '∅'}
                                </div>
                                <div className="font-bold text-text">
                                  {cellDiff?.after || row.cleanedValues[h] || '∅'}
                                </div>
                              </div>
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : (
        /* Default Audit & Snapshots View */
        <>
          {/* Snapshot Timeline & Checkpoints */}
          <SnapshotTimelinePanel
            snapshots={snapshots}
            onSaveCheckpoint={onSaveCheckpoint}
            onRestoreSnapshot={onRestoreSnapshot}
          />

          {/* Step 7 Repeatability / Compare Two Runs Panel */}
          <section className="glass-panel rounded-3xl p-6 sm:p-7 space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-sm font-bold text-text">
                  <GitCompareArrows className="h-4 w-4 text-primary" aria-hidden="true" />
                  <span>Repeatability verification (Compare saved runs)</span>
                </div>
                <p className="text-xs text-text-muted">
                  Re-running the same dataset with the same rule version must produce identical output fingerprints.
                </p>
              </div>
              {savedRuns.length > 0 && (
                <button
                  type="button"
                  onClick={onClearHistory}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-text-muted hover:text-danger cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Clear saved runs
                </button>
              )}
            </div>

            {savedRuns.length < 2 ? (
              <div className="glass-subtle rounded-2xl p-5 flex flex-wrap items-center justify-between gap-4">
                <p className="text-sm text-text">
                  {savedRuns.length === 1
                    ? 'One snapshot recorded. Click “Re-run & compare” to execute the pipeline again and verify identical outputs.'
                    : 'No snapshots saved yet. Click “Re-run & compare” to record your first reproducibility snapshot.'}
                </p>
                <button
                  type="button"
                  onClick={onRerunAndSaveSnapshot}
                  className="glass-panel rounded-xl px-4 py-2 text-xs font-bold text-text hover:bg-surface cursor-pointer whitespace-nowrap"
                >
                  Save snapshot now
                </button>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="grid sm:grid-cols-2 gap-4">
                  <label className="space-y-1.5">
                    <span className="text-xs font-semibold text-text-muted">Run A (baseline)</span>
                    <select
                      value={effectiveRunA?.runId || ''}
                      onChange={(e) => setRunAId(e.target.value)}
                      className="glass-subtle w-full rounded-xl px-3.5 py-2.5 text-xs font-mono font-semibold text-text"
                    >
                      {savedRuns.map((r) => (
                        <option key={r.runId} value={r.runId} className="bg-surface text-text">
                          {r.runId} · {r.datasetName} · {r.ruleVersion} ({new Date(r.timestamp).toLocaleTimeString()})
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="space-y-1.5">
                    <span className="text-xs font-semibold text-text-muted">Run B (comparison)</span>
                    <select
                      value={effectiveRunB?.runId || ''}
                      onChange={(e) => setRunBId(e.target.value)}
                      className="glass-subtle w-full rounded-xl px-3.5 py-2.5 text-xs font-mono font-semibold text-text"
                    >
                      {savedRuns.map((r) => (
                        <option key={r.runId} value={r.runId} className="bg-surface text-text">
                          {r.runId} · {r.datasetName} · {r.ruleVersion} ({new Date(r.timestamp).toLocaleTimeString()})
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                {effectiveRunA && effectiveRunB && (
                  <>
                    <div
                      className={`rounded-2xl px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 border text-sm font-semibold ${
                        isExactReproducible
                          ? 'bg-emerald-500/12 border-emerald-600/30 text-emerald-900 dark:text-emerald-200'
                          : 'bg-amber-500/12 border-amber-600/30 text-amber-900 dark:text-amber-200'
                      }`}
                    >
                      <span className="inline-flex items-center gap-2">
                        <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                        {isExactReproducible
                          ? 'Deterministic match — Run A and Run B produced identical outputs.'
                          : 'Outputs differ between Run A and Run B (rule version or input changed).'}
                      </span>
                      <span className="font-mono text-xs tabular-nums">
                        {shortHash(effectiveRunA.outputFingerprint, 8, 6)} vs{' '}
                        {shortHash(effectiveRunB.outputFingerprint, 8, 6)}
                      </span>
                    </div>

                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="border-b border-border text-text-muted font-semibold">
                            <th className="py-2.5 pr-4">Metric</th>
                            <th className="py-2.5 px-3 font-mono">Run A ({effectiveRunA.ruleVersion})</th>
                            <th className="py-2.5 px-3 font-mono">Run B ({effectiveRunB.ruleVersion})</th>
                            <th className="py-2.5 pl-3 text-right">Delta</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border tabular-nums font-mono">
                          {[
                            {
                              label: 'Cleaned rows',
                              a: effectiveRunA.cleanedCount + effectiveRunA.overrideCount,
                              b: effectiveRunB.cleanedCount + effectiveRunB.overrideCount,
                            },
                            { label: 'Quarantined rows', a: effectiveRunA.quarantinedCount, b: effectiveRunB.quarantinedCount },
                            { label: 'Excluded rows', a: effectiveRunA.excludedCount, b: effectiveRunB.excludedCount },
                            { label: 'Exact duplicates removed', a: effectiveRunA.deduplicatedCount, b: effectiveRunB.deduplicatedCount },
                            { label: 'Audit events logged', a: effectiveRunA.auditEventCount, b: effectiveRunB.auditEventCount },
                          ].map((m) => {
                            const diff = m.b - m.a;
                            return (
                              <tr key={m.label}>
                                <td className="py-2.5 pr-4 font-sans font-semibold text-text">
                                  {m.label}
                                </td>
                                <td className="py-2.5 px-3 text-text-muted">{m.a}</td>
                                <td className="py-2.5 px-3 text-text font-semibold">{m.b}</td>
                                <td
                                  className={`py-2.5 pl-3 text-right font-semibold ${
                                    diff === 0
                                      ? 'text-emerald-700 dark:text-emerald-300'
                                      : 'text-amber-700 dark:text-amber-300'
                                  }`}
                                >
                                  {diff === 0 ? '0 (match)' : diff > 0 ? `+${diff}` : String(diff)}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </>
                )}
              </div>
            )}
          </section>

          {/* Full Filterable Row-Level Audit Trail */}
          <section className="glass-panel rounded-3xl overflow-hidden">
            <div className="p-5 sm:p-6 border-b border-border flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { id: 'all', label: 'All events' },
                    { id: 'auto-rule', label: 'Auto rules' },
                    { id: 'human-review', label: 'Human review' },
                    { id: 'system', label: 'System' },
                  ] as const
                ).map((btn) => (
                  <button
                    key={btn.id}
                    type="button"
                    onClick={() => setActorFilter(btn.id)}
                    className={`rounded-xl px-3.5 py-1.5 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                      actorFilter === btn.id
                        ? 'bg-primary text-on-primary'
                        : 'text-text-muted hover:text-text hover:bg-surface'
                    }`}
                  >
                    {btn.label}
                  </button>
                ))}
              </div>

              <div className="relative min-w-[220px]">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-text-muted"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Filter audit events…"
                  className="glass-subtle w-full rounded-xl pl-9 pr-3 py-2 text-sm text-text placeholder:text-text-muted focus:outline-2 focus:outline-primary"
                />
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-surface-raised text-text font-semibold border-b border-border">
                    <th className="py-3 px-4 whitespace-nowrap">Event ID</th>
                    <th className="py-3 px-3 whitespace-nowrap">Source row</th>
                    <th className="py-3 px-3 whitespace-nowrap">Column</th>
                    <th className="py-3 px-3 whitespace-nowrap">Actor</th>
                    <th className="py-3 px-3 whitespace-nowrap">Action</th>
                    <th className="py-3 px-3 whitespace-nowrap">Before → After</th>
                    <th className="py-3 px-4">Reason</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {filteredEvents.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-sm text-text-muted">
                        No matching audit events.
                      </td>
                    </tr>
                  ) : (
                    filteredEvents.map((ev) => (
                      <tr key={ev.id} className="hover:bg-surface align-top">
                        <td className="py-3 px-4 font-mono text-text-muted whitespace-nowrap">
                          {ev.id}
                        </td>
                        <td className="py-3 px-3 font-mono font-semibold tabular-nums text-text whitespace-nowrap">
                          {ev.sourceRow === 0 ? 'File' : `#${ev.sourceRow}`}
                        </td>
                        <td className="py-3 px-3 font-mono text-text whitespace-nowrap">
                          {ev.column}
                        </td>
                        <td
                          className={`py-3 px-3 font-semibold whitespace-nowrap ${
                            ev.actor === 'human-review'
                              ? 'text-amber-700 dark:text-amber-300'
                              : ev.actor === 'system'
                              ? 'text-sky-700 dark:text-sky-300'
                              : 'text-emerald-700 dark:text-emerald-300'
                          }`}
                        >
                          {ev.actor}
                        </td>
                        <td className="py-3 px-3 font-mono font-semibold text-text whitespace-nowrap">
                          {ev.action}
                        </td>
                        <td className="py-3 px-3 font-mono text-text max-w-[260px] break-words">
                          <span className="opacity-75">{ev.beforeValue || '∅'}</span> →{' '}
                          <span className="font-semibold text-text">
                            {ev.afterValue || '∅'}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-text-muted min-w-[220px]">
                          {ev.reason}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
