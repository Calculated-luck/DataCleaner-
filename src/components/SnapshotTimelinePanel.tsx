import { useMemo, useState } from 'react';
import {
  BookmarkPlus,
  GitCompareArrows,
  History,
  RotateCcw,
} from 'lucide-react';
import {
  compareSnapshots,
  type SnapshotRecord,
} from '../utils/snapshotTimeline';
import { Button } from './ui';

interface SnapshotTimelinePanelProps {
  snapshots: SnapshotRecord[];
  onSaveCheckpoint: (label: string) => void;
  onRestoreSnapshot: (id: string) => void;
}

function formatDelta(value: number): string {
  if (value === 0) return '0';
  return value > 0 ? `+${value}` : String(value);
}

export function SnapshotTimelinePanel({
  snapshots,
  onSaveCheckpoint,
  onRestoreSnapshot,
}: SnapshotTimelinePanelProps) {
  const [label, setLabel] = useState('');
  const [compareAId, setCompareAId] = useState('');
  const [compareBId, setCompareBId] = useState('');
  const [confirmRestoreId, setConfirmRestoreId] = useState<string | null>(null);

  const effectiveA =
    snapshots.find((s) => s.id === compareAId) ?? snapshots[0] ?? null;
  const effectiveB =
    snapshots.find((s) => s.id === compareBId) ??
    snapshots[snapshots.length - 1] ??
    null;

  const comparison = useMemo(() => {
    if (!effectiveA || !effectiveB || snapshots.length < 2) return null;
    return compareSnapshots(effectiveA, effectiveB);
  }, [effectiveA, effectiveB, snapshots.length]);

  const handleCreate = () => {
    const trimmed = label.trim();
    const fallback = `Checkpoint ${snapshots.length + 1}`;
    onSaveCheckpoint(trimmed || fallback);
    setLabel('');
  };

  return (
    <section className="glass-panel rounded-3xl p-6 sm:p-7 space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-sm font-bold text-text">
            <History className="h-4 w-4 text-primary" aria-hidden="true" />
            <span>Snapshot timeline &amp; checkpoints</span>
          </div>
          <p className="text-xs text-text-muted">
            Capture immutable checkpoints of cleaned rows, rules, and reviewer notes, compare deltas, or restore an earlier state.
          </p>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleCreate();
          }}
          className="flex flex-wrap items-center gap-2"
        >
          <input
            type="text"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="Checkpoint name…"
            aria-label="Checkpoint name"
            className="rounded-xl border border-border bg-surface px-3 py-2 text-xs text-text placeholder:text-text-muted focus:outline-2 focus:outline-focus-ring w-48"
          />
          <Button type="submit" variant="primary">
            <BookmarkPlus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Save Checkpoint</span>
          </Button>
        </form>
      </div>

      {snapshots.length === 0 ? (
        <div className="glass-subtle rounded-2xl p-5 text-xs text-text-muted">
          No checkpoints captured yet. A baseline snapshot is recorded automatically after cleaning completes.
        </div>
      ) : (
        <div className="space-y-5">
          {/* Chronological checkpoint list */}
          <ol className="relative space-y-2.5 border-l border-border pl-5">
            {snapshots.map((snap, idx) => {
              const noteCount = Object.keys(snap.rowNotes).length;
              const isConfirming = confirmRestoreId === snap.id;
              return (
                <li
                  key={snap.id}
                  className="relative rounded-2xl border border-border bg-surface px-4 py-3 flex flex-wrap items-center justify-between gap-3"
                >
                  <span
                    className={`absolute -left-[25px] top-4 h-2.5 w-2.5 rounded-full border-2 border-surface-raised ${
                      idx === 0 ? 'bg-success' : 'bg-primary'
                    }`}
                    aria-hidden="true"
                  />
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-text truncate">
                        {snap.label}
                      </span>
                      <span className="font-mono text-[11px] text-text-muted">
                        {snap.rules.version}
                      </span>
                      {idx === 0 && (
                        <span className="text-[11px] font-semibold text-success">
                          Baseline
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-text-muted tabular-nums">
                      {new Date(snap.timestamp).toLocaleString()} · Cleaned{' '}
                      <strong className="text-text font-mono">{snap.cleanedCount}</strong> · Quarantined{' '}
                      <strong className="text-text font-mono">{snap.quarantinedCount}</strong> · Changed cells{' '}
                      <strong className="text-text font-mono">{snap.changedCellCount}</strong>
                      {noteCount > 0 && (
                        <>
                          {' '}· Notes <strong className="text-text font-mono">{noteCount}</strong>
                        </>
                      )}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {isConfirming ? (
                      <>
                        <span className="text-xs font-medium text-attention">
                          Restore this checkpoint?
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            onRestoreSnapshot(snap.id);
                            setConfirmRestoreId(null);
                          }}
                          className="rounded-lg bg-primary px-2.5 py-1.5 text-xs font-semibold text-on-primary hover:opacity-90 cursor-pointer"
                        >
                          Confirm
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmRestoreId(null)}
                          className="rounded-lg px-2 py-1.5 text-xs font-medium text-text-muted hover:text-text cursor-pointer"
                        >
                          Cancel
                        </button>
                      </>
                    ) : (
                      <Button
                        variant="secondary"
                        onClick={() => setConfirmRestoreId(snap.id)}
                      >
                        <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Restore</span>
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>

          {/* Two-snapshot comparison */}
          {snapshots.length >= 2 && comparison && (
            <div className="glass-subtle rounded-2xl p-5 space-y-4">
              <div className="flex items-center gap-2 text-xs font-bold text-text">
                <GitCompareArrows className="h-4 w-4 text-primary" aria-hidden="true" />
                <span>Compare two checkpoints</span>
              </div>

              <div className="grid sm:grid-cols-2 gap-3">
                <label className="space-y-1">
                  <span className="text-[11px] font-semibold text-text-muted">Snapshot A (From)</span>
                  <select
                    value={effectiveA?.id ?? ''}
                    onChange={(e) => setCompareAId(e.target.value)}
                    className="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-xs font-medium text-text focus:outline-2 focus:outline-focus-ring"
                  >
                    {snapshots.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.label} ({new Date(s.timestamp).toLocaleTimeString()})
                      </option>
                    ))}
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="text-[11px] font-semibold text-text-muted">Snapshot B (To)</span>
                  <select
                    value={effectiveB?.id ?? ''}
                    onChange={(e) => setCompareBId(e.target.value)}
                    className="w-full rounded-xl border border-border bg-surface-raised px-3 py-2 text-xs font-medium text-text focus:outline-2 focus:outline-focus-ring"
                  >
                    {snapshots.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.label} ({new Date(s.timestamp).toLocaleTimeString()})
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {[
                  { label: 'Cleaned delta', val: comparison.cleanedDelta },
                  { label: 'Quarantined delta', val: comparison.quarantinedDelta },
                  { label: 'Modified cells delta', val: comparison.modifiedCellsDelta },
                  { label: 'Notes delta', val: comparison.notesDelta },
                ].map((metric) => (
                  <div
                    key={metric.label}
                    className="rounded-xl border border-border bg-surface-raised px-3.5 py-2.5"
                  >
                    <p className="text-[11px] text-text-muted">{metric.label}</p>
                    <p
                      className={`font-mono text-lg font-bold tabular-nums ${
                        metric.val === 0 ? 'text-text-muted' : 'text-primary'
                      }`}
                    >
                      {formatDelta(metric.val)}
                    </p>
                  </div>
                ))}
              </div>

              {comparison.ruleChanges.length > 0 ? (
                <div className="rounded-xl border border-border bg-surface-raised overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-border text-text-muted font-semibold">
                        <th className="py-2 px-3">Rule changed</th>
                        <th className="py-2 px-3 font-mono">Snapshot A</th>
                        <th className="py-2 px-3 font-mono">Snapshot B</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border font-mono">
                      {comparison.ruleChanges.map((rc) => (
                        <tr key={rc.field}>
                          <td className="py-2 px-3 font-sans font-medium text-text">{rc.field}</td>
                          <td className="py-2 px-3 text-text-muted">{String(rc.before)}</td>
                          <td className="py-2 px-3 text-primary font-semibold">{String(rc.after)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="text-xs text-text-muted">
                  {comparison.isIdentical
                    ? 'Snapshots are identical across row counts, cell changes, notes, and active rules.'
                    : 'Active rule configuration is unchanged between these two checkpoints.'}
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
