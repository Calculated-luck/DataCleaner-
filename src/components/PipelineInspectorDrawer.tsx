import { useEffect } from 'react';
import {
  Activity,
  CheckCircle2,
  FileText,
  Filter,
  Layers,
  RotateCcw,
  ShieldAlert,
  X,
} from 'lucide-react';
import type { PreservedDataset, ProcessedRow, CleaningRuleConfig, PipelineRunSummary, AuditEvent } from '../types/pipeline';
import { shortHash } from '../utils/hash';

interface PipelineInspectorDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  dataset: PreservedDataset | null;
  processedRows: readonly ProcessedRow[];
  rules: CleaningRuleConfig | null;
  currentRun: PipelineRunSummary | null;
  auditEvents: readonly AuditEvent[];
  onSelectTab: (tab: 'quarantined' | 'cleaned' | 'original') => void;
  onResetFilters: () => void;
}

export function PipelineInspectorDrawer({
  isOpen,
  onClose,
  dataset,
  processedRows,
  rules,
  currentRun,
  auditEvents,
  onSelectTab,
  onResetFilters,
}: PipelineInspectorDrawerProps) {
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const cleanedCount = processedRows.filter((r) => r.status === 'cleaned' || r.status === 'approved_override').length;
  const quarantinedCount = processedRows.filter((r) => r.status === 'quarantined').length;
  const excludedCount = processedRows.filter((r) => r.status === 'excluded').length;
  const totalRows = dataset?.rows.length ?? processedRows.length;
  const checksum = dataset?.sha256 ?? '0000000000000000';
  const recentEvents = [...auditEvents].slice(-6).reverse();

  return (
    <div className="fixed inset-0 z-50 overflow-hidden" role="dialog" aria-modal="true" aria-label="Pipeline Inspector Drawer">
      <div className="absolute inset-0 bg-slate-950/60 backdrop-blur-xs transition-opacity" onClick={onClose} />

      <div className="absolute inset-y-0 right-0 max-w-full flex pl-10">
        <div className="w-screen max-w-md bg-surface-raised border-l border-border shadow-2xl flex flex-col">
          {/* Header */}
          <div className="p-5 border-b border-border flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="p-2 rounded-xl bg-primary/10 text-primary">
                <Activity className="h-5 w-5" aria-hidden="true" />
              </div>
              <div>
                <h2 className="font-display text-lg font-bold text-text">Pipeline Inspector</h2>
                <p className="text-xs text-text-muted">Live telemetry &amp; session execution state</p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close inspector"
              className="p-2 rounded-xl hover:bg-surface text-text-muted hover:text-text cursor-pointer"
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>

          {/* Body Content */}
          <div className="flex-1 overflow-y-auto p-5 space-y-6">
            {/* Active Dataset & Checksum */}
            <div className="glass-subtle rounded-2xl p-4 space-y-2">
              <div className="flex items-center justify-between text-xs font-bold text-text-muted">
                <span>Active Dataset</span>
                <span className="font-mono">{dataset?.fileExtension.toUpperCase() || 'CSV'}</span>
              </div>
              <p className="font-display text-base font-bold text-text truncate">
                {dataset?.fileName || 'No dataset loaded'}
              </p>
              <div className="pt-2 border-t border-border flex items-center justify-between text-xs font-mono">
                <span className="text-text-muted">SHA-256 Checksum</span>
                <span className="font-bold text-primary" title={checksum}>
                  {shortHash(checksum, 8, 8)}
                </span>
              </div>
            </div>

            {/* Row Reconciliation Telemetry */}
            <div className="space-y-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-text-muted">Row Reconciliation</h3>
              <div className="grid grid-cols-2 gap-3">
                <div className="glass-subtle rounded-xl p-3 space-y-1">
                  <span className="text-xs text-text-muted">Total Uploaded</span>
                  <p className="font-mono text-xl font-bold text-text">{totalRows}</p>
                </div>
                <div className="glass-subtle rounded-xl p-3 space-y-1">
                  <span className="text-xs text-emerald-700 dark:text-emerald-300">Cleaned / Kept</span>
                  <p className="font-mono text-xl font-bold text-emerald-700 dark:text-emerald-300">{cleanedCount}</p>
                </div>
                <div className="glass-subtle rounded-xl p-3 space-y-1">
                  <span className="text-xs text-amber-700 dark:text-amber-300">Quarantined</span>
                  <p className="font-mono text-xl font-bold text-amber-700 dark:text-amber-300">{quarantinedCount}</p>
                </div>
                <div className="glass-subtle rounded-xl p-3 space-y-1">
                  <span className="text-xs text-rose-700 dark:text-rose-300">Excluded</span>
                  <p className="font-mono text-xl font-bold text-rose-700 dark:text-rose-300">{excludedCount}</p>
                </div>
              </div>
            </div>

            {/* Rules & Run Meta */}
            <div className="space-y-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-text-muted">Execution Metadata</h3>
              <div className="glass-subtle rounded-2xl p-4 space-y-2.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-text-muted">Rule Version</span>
                  <span className="font-mono font-bold text-text">{rules?.version || 'v1.0.0'}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-text-muted">Active Run ID</span>
                  <span className="font-mono font-bold text-text">{currentRun?.runId || 'RUN-LIVE'}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-text-muted">Audit Events Logged</span>
                  <span className="font-mono font-bold text-text">{auditEvents.length}</span>
                </div>
              </div>
            </div>

            {/* Quick Actions */}
            <div className="space-y-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-text-muted">Quick Navigation</h3>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    onSelectTab('quarantined');
                    onClose();
                  }}
                  className="inline-flex items-center justify-center gap-1.5 p-3 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 text-amber-900 dark:text-amber-200 text-xs font-bold cursor-pointer"
                >
                  <ShieldAlert className="h-4 w-4" aria-hidden="true" />
                  <span>Quarantine ({quarantinedCount})</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onSelectTab('cleaned');
                    onClose();
                  }}
                  className="inline-flex items-center justify-center gap-1.5 p-3 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-900 dark:text-emerald-200 text-xs font-bold cursor-pointer"
                >
                  <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                  <span>Cleaned View</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onSelectTab('original');
                    onClose();
                  }}
                  className="inline-flex items-center justify-center gap-1.5 p-3 rounded-xl bg-surface border border-border text-text text-xs font-bold cursor-pointer"
                >
                  <FileText className="h-4 w-4 text-text-muted" aria-hidden="true" />
                  <span>Original Preserved</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onResetFilters();
                    onClose();
                  }}
                  className="inline-flex items-center justify-center gap-1.5 p-3 rounded-xl bg-surface border border-border text-text text-xs font-bold cursor-pointer"
                >
                  <RotateCcw className="h-4 w-4 text-text-muted" aria-hidden="true" />
                  <span>Reset Filters</span>
                </button>
              </div>
            </div>

            {/* Recent Pipeline Events */}
            <div className="space-y-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-text-muted">Recent Events</h3>
              <div className="space-y-1.5 max-h-48 overflow-y-auto">
                {recentEvents.map((ev) => (
                  <div key={ev.id} className="glass-subtle rounded-xl p-2.5 text-xs font-mono space-y-0.5">
                    <div className="flex items-center justify-between text-[11px] text-text-muted">
                      <span>{ev.id}</span>
                      <span className="font-semibold text-primary">{ev.action}</span>
                    </div>
                    <p className="text-text truncate">{ev.reason}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
