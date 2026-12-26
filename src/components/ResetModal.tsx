import { useState } from 'react';
import { RotateCcw, ShieldAlert, X } from 'lucide-react';
import { Button } from './ui';

export type ResetScope = 'session' | 'workspace';

interface ResetModalProps {
  open: boolean;
  onClose: () => void;
  onConfirmReset: (scope: ResetScope) => void;
}

export function ResetModal({ open, onClose, onConfirmReset }: ResetModalProps) {
  const [scope, setScope] = useState<ResetScope>('session');
  const [typedConfirm, setTypedConfirm] = useState('');

  if (!open) return null;

  const canConfirm = scope === 'session' || typedConfirm.trim().toUpperCase() === 'RESET';

  const handleConfirm = () => {
    if (!canConfirm) return;
    onConfirmReset(scope);
    setTypedConfirm('');
    setScope('session');
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="reset-dialog-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50"
    >
      <div className="glass-panel w-full max-w-lg rounded-2xl p-6 space-y-5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <RotateCcw className="h-5 w-5 text-danger shrink-0" aria-hidden="true" />
            <h2 id="reset-dialog-title" className="font-display text-xl font-extrabold text-text">
              Reset application state
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close reset dialog"
            className="rounded-lg p-1.5 text-text-muted hover:text-text hover:bg-surface cursor-pointer"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <fieldset className="space-y-2.5">
          <legend className="text-xs font-bold text-text-muted">Choose reset scope</legend>

          <label className="flex items-start gap-3 rounded-xl bg-surface border border-border p-3.5 cursor-pointer">
            <input
              type="radio"
              name="reset-scope"
              value="session"
              checked={scope === 'session'}
              onChange={() => setScope('session')}
              className="mt-1 accent-primary"
            />
            <span className="space-y-0.5 text-sm">
              <strong className="block font-bold text-text">Session / UI Reset (default)</strong>
              <span className="block text-xs text-text-muted">
                Remounts all forms, filters, uploaders, and table controls; clears Undo history, active errors, and inline style overrides. Keeps saved runs and rule presets intact.
              </span>
            </span>
          </label>

          <label className="flex items-start gap-3 rounded-xl bg-surface border border-border p-3.5 cursor-pointer">
            <input
              type="radio"
              name="reset-scope"
              value="workspace"
              checked={scope === 'workspace'}
              onChange={() => setScope('workspace')}
              className="mt-1 accent-danger"
            />
            <span className="space-y-0.5 text-sm">
              <strong className="block font-bold text-danger">Workspace Reset (clears saved history)</strong>
              <span className="block text-xs text-text-muted">
                Clears saved run snapshots and custom rule presets from browser storage, resets UI/CSS state, and reloads the clean Slide 2 sample dataset.
              </span>
            </span>
          </label>
        </fieldset>

        {scope === 'workspace' && (
          <div className="space-y-2 rounded-xl bg-surface border border-danger/40 p-3.5">
            <p className="flex items-center gap-1.5 text-xs font-bold text-danger">
              <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              Type RESET to confirm clearing saved runs and presets.
            </p>
            <input
              type="text"
              value={typedConfirm}
              onChange={(e) => setTypedConfirm(e.target.value)}
              placeholder="RESET"
              aria-label="Type RESET to confirm workspace reset"
              className="w-full rounded-lg bg-surface-raised border border-border px-3 py-2 text-sm font-mono text-text"
            />
          </div>
        )}

        <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-border">
          <Button variant="secondary" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant={scope === 'workspace' ? 'danger' : 'primary'}
            size="sm"
            disabled={!canConfirm}
            onClick={handleConfirm}
          >
            {scope === 'workspace' ? 'Reset workspace' : 'Reset session & UI'}
          </Button>
        </div>
      </div>
    </div>
  );
}
