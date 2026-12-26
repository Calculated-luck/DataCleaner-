import { useMemo, useState } from 'react';
import {
  CheckCircle2,
  GitCompareArrows,
  Play,
  Search,
  Trash2,
} from 'lucide-react';
import type { AuditEvent, PipelineRunSummary } from '../types/pipeline';
import { shortHash } from '../utils/hash';

interface AuditAndCompareViewProps {
  auditEvents: AuditEvent[];
  savedRuns: PipelineRunSummary[];
  currentRun: PipelineRunSummary | null;
  onRerunAndSaveSnapshot: () => void;
  onClearHistory: () => void;
}

export function AuditAndCompareView({
  auditEvents,
  savedRuns,
  currentRun,
  onRerunAndSaveSnapshot,
  onClearHistory,
}: AuditAndCompareViewProps) {
  const [actorFilter, setActorFilter] = useState<'all' | 'auto-rule' | 'human-review' | 'system'>('all');
  const [search, setSearch] = useState('');
  const [runAId, setRunAId] = useState<string>('');
  const [runBId, setRunBId] = useState<string>('');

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

  return (
    <div className="space-y-8 animate-glass-in">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1.5">
          <p className="text-sm sm:text-base font-bold text-teal-700 dark:text-teal-300">
            Stage 9 · Explainable audit trail &amp; repeatability check
          </p>
          <h1 className="font-display text-4xl sm:text-5xl font-extrabold tracking-tight text-slate-950 dark:text-white">
            Audit log &amp; run comparison
          </h1>
          <p className="text-base text-slate-600 dark:text-slate-300">
            Every rule transform and human decision traces back to its exact source row.
          </p>
        </div>
        <button
          type="button"
          onClick={onRerunAndSaveSnapshot}
          className="g-hover-ring inline-flex items-center gap-2 rounded-xl bg-[#1a73e8] hover:bg-[#1765cc] dark:bg-[#4285F4] dark:hover:bg-[#5c98f6] px-5 py-2.5 text-sm font-bold text-white transition-colors cursor-pointer whitespace-nowrap"
        >
          <Play className="h-4 w-4" aria-hidden="true" />
          <span>Re-run &amp; compare</span>
        </button>
      </div>

      {/* Step 7 Repeatability / Compare Two Runs Panel */}
      <section className="glass-panel rounded-3xl p-6 sm:p-7 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-sm font-bold text-slate-950 dark:text-white">
              <GitCompareArrows className="h-4 w-4 text-teal-700 dark:text-teal-300" aria-hidden="true" />
              <span>Repeatability verification (Compare saved runs)</span>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-300">
              Re-running the same dataset with the same rule version must produce identical output fingerprints.
            </p>
          </div>
          {savedRuns.length > 0 && (
            <button
              type="button"
              onClick={onClearHistory}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-300 cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              Clear saved runs
            </button>
          )}
        </div>

        {savedRuns.length < 2 ? (
          <div className="glass-subtle rounded-2xl p-5 flex flex-wrap items-center justify-between gap-4">
            <p className="text-sm text-slate-700 dark:text-slate-300">
              {savedRuns.length === 1
                ? 'One snapshot recorded. Click “Re-run & compare” to execute the pipeline again and verify identical outputs.'
                : 'No snapshots saved yet. Click “Re-run & compare” to record your first reproducibility snapshot.'}
            </p>
            <button
              type="button"
              onClick={onRerunAndSaveSnapshot}
              className="glass-panel rounded-xl px-4 py-2 text-xs font-bold text-slate-950 dark:text-white hover:bg-white/75 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
            >
              Save snapshot now
            </button>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="grid sm:grid-cols-2 gap-4">
              <label className="space-y-1.5">
                <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">Run A (baseline)</span>
                <select
                  value={effectiveRunA?.runId || ''}
                  onChange={(e) => setRunAId(e.target.value)}
                  className="glass-subtle w-full rounded-xl px-3.5 py-2.5 text-xs font-mono font-semibold text-slate-900 dark:text-white"
                >
                  {savedRuns.map((r) => (
                    <option key={r.runId} value={r.runId} className="bg-white dark:bg-slate-900">
                      {r.runId} · {r.datasetName} · {r.ruleVersion} ({new Date(r.timestamp).toLocaleTimeString()})
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1.5">
                <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">Run B (comparison)</span>
                <select
                  value={effectiveRunB?.runId || ''}
                  onChange={(e) => setRunBId(e.target.value)}
                  className="glass-subtle w-full rounded-xl px-3.5 py-2.5 text-xs font-mono font-semibold text-slate-900 dark:text-white"
                >
                  {savedRuns.map((r) => (
                    <option key={r.runId} value={r.runId} className="bg-white dark:bg-slate-900">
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
                      ? 'bg-teal-500/12 border-teal-600/30 text-teal-900 dark:text-teal-200'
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
                      <tr className="border-b border-slate-900/12 dark:border-white/12 text-slate-600 dark:text-slate-300 font-semibold">
                        <th className="py-2.5 pr-4">Metric</th>
                        <th className="py-2.5 px-3 font-mono">Run A ({effectiveRunA.ruleVersion})</th>
                        <th className="py-2.5 px-3 font-mono">Run B ({effectiveRunB.ruleVersion})</th>
                        <th className="py-2.5 pl-3 text-right">Delta</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-900/8 dark:divide-white/8 tabular-nums font-mono">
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
                            <td className="py-2.5 pr-4 font-sans font-semibold text-slate-800 dark:text-slate-200">
                              {m.label}
                            </td>
                            <td className="py-2.5 px-3 text-slate-700 dark:text-slate-300">{m.a}</td>
                            <td className="py-2.5 px-3 text-slate-950 dark:text-white font-semibold">{m.b}</td>
                            <td
                              className={`py-2.5 pl-3 text-right font-semibold ${
                                diff === 0
                                  ? 'text-teal-700 dark:text-teal-300'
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
        <div className="p-5 sm:p-6 border-b border-slate-900/10 dark:border-white/10 flex flex-wrap items-center justify-between gap-3">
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
                className={`g-hover-ring g-hover-ring-sm rounded-xl px-3.5 py-1.5 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  actorFilter === btn.id
                    ? 'bg-[#1a73e8] text-white dark:bg-[#4285F4]'
                    : 'text-slate-700 dark:text-slate-300 hover:bg-white/60 dark:hover:bg-white/10'
                }`}
              >
                {btn.label}
              </button>
            ))}
          </div>

          <div className="relative min-w-[220px]">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-500"
              aria-hidden="true"
            />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter audit events…"
              className="glass-subtle w-full rounded-xl pl-9 pr-3 py-2 text-sm text-slate-900 dark:text-white placeholder:text-slate-500 focus:outline-2 focus:outline-teal-500"
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-950/90 dark:bg-slate-950/70 text-white font-semibold">
                <th className="py-3 px-4 whitespace-nowrap">Event ID</th>
                <th className="py-3 px-3 whitespace-nowrap">Source row</th>
                <th className="py-3 px-3 whitespace-nowrap">Column</th>
                <th className="py-3 px-3 whitespace-nowrap">Actor</th>
                <th className="py-3 px-3 whitespace-nowrap">Action</th>
                <th className="py-3 px-3 whitespace-nowrap">Before → After</th>
                <th className="py-3 px-4">Reason</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-900/8 dark:divide-white/8">
              {filteredEvents.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-sm text-slate-600 dark:text-slate-400">
                    No matching audit events.
                  </td>
                </tr>
              ) : (
                filteredEvents.map((ev) => (
                  <tr key={ev.id} className="hover:bg-white/30 dark:hover:bg-white/5 align-top">
                    <td className="py-3 px-4 font-mono text-slate-600 dark:text-slate-400 whitespace-nowrap">
                      {ev.id}
                    </td>
                    <td className="py-3 px-3 font-mono font-semibold tabular-nums text-slate-900 dark:text-white whitespace-nowrap">
                      {ev.sourceRow === 0 ? 'File' : `#${ev.sourceRow}`}
                    </td>
                    <td className="py-3 px-3 font-mono text-slate-800 dark:text-slate-200 whitespace-nowrap">
                      {ev.column}
                    </td>
                    <td
                      className={`py-3 px-3 font-semibold whitespace-nowrap ${
                        ev.actor === 'human-review'
                          ? 'text-amber-700 dark:text-amber-300'
                          : ev.actor === 'system'
                          ? 'text-sky-700 dark:text-sky-300'
                          : 'text-teal-700 dark:text-teal-300'
                      }`}
                    >
                      {ev.actor}
                    </td>
                    <td className="py-3 px-3 font-mono font-semibold text-slate-900 dark:text-white whitespace-nowrap">
                      {ev.action}
                    </td>
                    <td className="py-3 px-3 font-mono text-slate-700 dark:text-slate-300 max-w-[260px] break-words">
                      <span className="opacity-75">{ev.beforeValue || '∅'}</span> →{' '}
                      <span className="font-semibold text-slate-950 dark:text-white">
                        {ev.afterValue || '∅'}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-slate-700 dark:text-slate-300 min-w-[220px]">
                      {ev.reason}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
