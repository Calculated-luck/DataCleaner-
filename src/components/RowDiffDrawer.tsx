import { useEffect, useState } from 'react';
import { ArrowRight, StickyNote, Trash2, X } from 'lucide-react';
import type { ProcessedRow } from '../types/pipeline';
import type { CellDiffStatus, RowDiffSummary } from '../utils/cellDiffEngine';
import { Button } from './ui';

interface RowDiffDrawerProps {
  row: ProcessedRow | null;
  diff: RowDiffSummary | null;
  headers: string[];
  note: string;
  onSaveNote: (sourceRow: number, text: string) => void;
  onDeleteNote: (sourceRow: number) => void;
  onClose: () => void;
}

const STATUS_STYLE: Record<CellDiffStatus, { label: string; badgeClass: string; rowClass: string }> = {
  unchanged: {
    label: 'Unchanged',
    badgeClass: 'text-text-muted border-border bg-surface',
    rowClass: '',
  },
  modified: {
    label: 'Modified',
    badgeClass: 'text-primary border-primary/35 bg-primary/10',
    rowClass: 'bg-primary/5',
  },
  filled: {
    label: 'Filled',
    badgeClass: 'text-success border-success/35 bg-success/10',
    rowClass: 'bg-success/5',
  },
  cleared: {
    label: 'Cleared',
    badgeClass: 'text-attention border-attention/35 bg-attention/10',
    rowClass: 'bg-attention/5',
  },
};

export function RowDiffDrawer({
  row,
  diff,
  headers,
  note,
  onSaveNote,
  onDeleteNote,
  onClose,
}: RowDiffDrawerProps) {
  const [noteDraft, setNoteDraft] = useState(note);

  useEffect(() => {
    setNoteDraft(note);
  }, [note, row?.sourceRow]);

  useEffect(() => {
    if (!row) return;
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handleEsc);
    return () => document.removeEventListener('keydown', handleEsc);
  }, [row, onClose]);

  if (!row || !diff) return null;

  const allColumns = Array.from(
    new Set([...headers, ...Object.keys(diff.cells)])
  );
  const changedCount = diff.totalChangedCells;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-950/45 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="row-diff-drawer-title"
      onClick={onClose}
    >
      <aside
        className="relative flex h-full w-full max-w-2xl flex-col border-l border-border bg-surface-raised text-text shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex items-start justify-between gap-4 border-b border-border px-6 py-5">
          <div className="space-y-1">
            <h2
              id="row-diff-drawer-title"
              className="font-display text-xl font-bold text-text tabular-nums"
            >
              Row #{row.sourceRow} · Raw vs. Cleaned
            </h2>
            <p className="text-xs text-text-muted">
              Status: <span className="font-semibold text-text capitalize">{row.status.replace('_', ' ')}</span>
              {' · '}
              {changedCount === 0
                ? 'No cell differences'
                : `${changedCount} cell${changedCount === 1 ? '' : 's'} changed`}
              {diff.missingRawRow ? ' · Raw row matched from embedded snapshot' : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close row diff drawer"
            className="rounded-xl p-2 text-text-muted hover:bg-surface hover:text-text cursor-pointer"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </header>

        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
          {/* Side-by-side comparison table */}
          <div className="rounded-2xl border border-border overflow-hidden">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-surface border-b border-border text-text-muted font-semibold">
                  <th className="py-2.5 px-3">Column</th>
                  <th className="py-2.5 px-3">Before (Raw)</th>
                  <th className="py-2.5 px-1 text-center w-6" aria-hidden="true" />
                  <th className="py-2.5 px-3">After (Cleaned)</th>
                  <th className="py-2.5 px-3 text-right">Change</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {allColumns.map((col) => {
                  const cell = diff.cells[col] ?? {
                    column: col,
                    before: row.originalValues[col] ?? '',
                    after: row.cleanedValues[col] ?? '',
                    status: 'unchanged' as CellDiffStatus,
                  };
                  const style = STATUS_STYLE[cell.status];
                  return (
                    <tr key={col} className={style.rowClass}>
                      <td className="py-2.5 px-3 font-mono font-semibold text-text whitespace-nowrap">
                        {col}
                      </td>
                      <td className="py-2.5 px-3 font-mono text-text-muted break-words max-w-[180px]">
                        {cell.before === '' ? (
                          <span className="italic opacity-70">(empty)</span>
                        ) : (
                          cell.before
                        )}
                      </td>
                      <td className="py-2.5 px-1 text-center text-text-muted">
                        {cell.status !== 'unchanged' && (
                          <ArrowRight className="h-3.5 w-3.5 mx-auto" aria-hidden="true" />
                        )}
                      </td>
                      <td className="py-2.5 px-3 font-mono font-semibold text-text break-words max-w-[180px]">
                        {cell.after === '' ? (
                          <span className="italic opacity-70 font-normal">(empty)</span>
                        ) : (
                          cell.after
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right whitespace-nowrap">
                        <span
                          className={`inline-block rounded-md border px-2 py-0.5 text-[11px] font-semibold ${style.badgeClass}`}
                        >
                          {style.label}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Row note section */}
          <section className="rounded-2xl border border-border bg-surface p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="inline-flex items-center gap-1.5 text-sm font-semibold text-text">
                <StickyNote className="h-4 w-4 text-attention" aria-hidden="true" />
                Reviewer note
              </h3>
              {note.trim().length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    onDeleteNote(row.sourceRow);
                    setNoteDraft('');
                  }}
                  className="inline-flex items-center gap-1 text-xs font-medium text-danger hover:underline cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Delete note
                </button>
              )}
            </div>
            <textarea
              rows={3}
              value={noteDraft}
              onChange={(e) => setNoteDraft(e.target.value)}
              placeholder="Add an audit note or context for this row…"
              className="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-xs text-text placeholder:text-text-muted focus:outline-2 focus:outline-focus-ring resize-none"
            />
            <div className="flex justify-end">
              <Button
                variant="primary"
                onClick={() => {
                  const trimmed = noteDraft.trim();
                  if (!trimmed) onDeleteNote(row.sourceRow);
                  else onSaveNote(row.sourceRow, trimmed);
                }}
              >
                Save note
              </Button>
            </div>
          </section>
        </div>

        <footer className="flex items-center justify-end border-t border-border px-6 py-3.5">
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
        </footer>
      </aside>
    </div>
  );
}
