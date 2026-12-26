import { useEffect } from 'react';
import { ArrowRight, X } from 'lucide-react';
import type { AuditEvent, ProcessedRow } from '../types/pipeline';

interface LineageModalProps {
  row: ProcessedRow | null;
  headers: string[];
  auditEvents: AuditEvent[];
  onClose: () => void;
}

export function LineageModal({ row, headers, auditEvents, onClose }: LineageModalProps) {
  useEffect(() => {
    if (!row) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [row, onClose]);

  if (!row) return null;

  const rowEvents = auditEvents.filter((ev) => ev.sourceRow === row.sourceRow);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/55 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="lineage-modal-title"
      onClick={onClose}
    >
      <div
        className="glass-nav w-full max-w-3xl max-h-[86vh] overflow-y-auto rounded-3xl p-6 sm:p-8 space-y-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-xs font-mono font-semibold text-teal-700 dark:text-teal-300">
              Data provenance lineage · Source row #{row.sourceRow}
            </p>
            <h2
              id="lineage-modal-title"
              className="font-display text-2xl sm:text-3xl font-bold text-slate-950 dark:text-white mt-0.5"
            >
              Row transformation history
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close lineage dialog"
            className="glass-subtle rounded-xl p-2 text-slate-700 dark:text-slate-200 hover:bg-white/80 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        {/* Before vs After Cell Diff */}
        <div className="space-y-2">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white">
            Original vs. current values
          </h3>
          <div className="overflow-x-auto rounded-2xl border border-slate-900/10 dark:border-white/10">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="bg-slate-950/90 dark:bg-slate-950/70 text-white font-semibold">
                  <th className="py-2.5 px-3 font-mono">Column</th>
                  <th className="py-2.5 px-3">Original raw</th>
                  <th className="py-2.5 px-2 text-center" aria-hidden="true" />
                  <th className="py-2.5 px-3">Current value</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-900/8 dark:divide-white/8">
                {headers.map((h) => {
                  const orig = row.originalValues[h] ?? '';
                  const curr = row.cleanedValues[h] ?? '';
                  const diff = orig !== curr;
                  return (
                    <tr key={h} className={diff ? 'bg-teal-500/10' : ''}>
                      <td className="py-2.5 px-3 font-mono font-semibold text-slate-900 dark:text-white">
                        {h}
                      </td>
                      <td className="py-2.5 px-3 font-mono text-slate-700 dark:text-slate-300">
                        {orig === '' ? '(missing)' : orig}
                      </td>
                      <td className="py-2.5 px-2 text-center text-slate-400">
                        {diff && <ArrowRight className="h-3.5 w-3.5 inline text-teal-600 dark:text-teal-400" />}
                      </td>
                      <td
                        className={`py-2.5 px-3 font-mono ${
                          diff
                            ? 'font-bold text-teal-800 dark:text-teal-200'
                            : 'text-slate-800 dark:text-slate-200'
                        }`}
                      >
                        {curr === '' ? '(empty)' : curr}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* Recorded Audit Events for This Row */}
        <div className="space-y-3">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white">
            Recorded audit events ({rowEvents.length})
          </h3>
          {rowEvents.length === 0 ? (
            <p className="text-sm text-slate-600 dark:text-slate-400">
              No modifications or quarantine flags were triggered — this row passed validation unaltered.
            </p>
          ) : (
            <div className="space-y-2.5">
              {rowEvents.map((ev) => (
                <div key={ev.id} className="glass-subtle rounded-2xl p-4 space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-mono font-bold text-slate-950 dark:text-white">
                      {ev.action} · {ev.column}
                    </span>
                    <span className="text-slate-500 dark:text-slate-400 font-mono">
                      {ev.actor} · {ev.ruleVersion}
                    </span>
                  </div>
                  <p className="text-xs text-slate-700 dark:text-slate-200">{ev.reason}</p>
                  <p className="text-xs font-mono text-slate-600 dark:text-slate-400 pt-0.5">
                    {ev.beforeValue || '∅'} → {ev.afterValue || '∅'}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
