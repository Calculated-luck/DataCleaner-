import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  HardDrive,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { formatBytes } from '../utils/fileValidation';
import { shortHash } from '../utils/hash';
import { isDemoDatasetFileName } from '../utils/demoDatasets';
import type { ReconciliationReport } from '../utils/reconcileStorage';
import {
  clearTemporaryArtifactsAndCache,
  deletePreservedSession,
  getStorageUsageSummary,
  listLocalSessions,
  loadPreservedSessionFile,
  type LocalSessionSummary,
  runStorageReconciliation,
  type StorageUsageSummary,
} from '../utils/sessionStorageManager';
import { AccessibleModal, StatusBadge } from './workspace/WorkspacePrimitives';

export interface SessionManagerModalProps {
  isOpen: boolean;
  onClose: () => void;
  activeFileName?: string | null;
  preservedListVersion?: number;
  onResumeFile: (file: File) => void | Promise<void>;
  onSessionsChanged?: () => void;
  onNotify?: (message: string) => void;
}

function formatTimestamp(iso: string | null): string {
  if (!iso) return 'Not yet run';
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return iso;
  try {
    return new Date(parsed).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export function SessionManagerModal({
  isOpen,
  onClose,
  activeFileName,
  preservedListVersion = 0,
  onResumeFile,
  onSessionsChanged,
  onNotify,
}: SessionManagerModalProps) {
  const [sessions, setSessions] = useState<LocalSessionSummary[]>([]);
  const [usage, setUsage] = useState<StorageUsageSummary | null>(null);
  const [reconciliation, setReconciliation] = useState<ReconciliationReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [reconciling, setReconciling] = useState(false);
  const [resumingKey, setResumingKey] = useState<string | null>(null);
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);
  const [deletingKey, setDeletingKey] = useState<string | null>(null);
  const [confirmClearCache, setConfirmClearCache] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  const refreshAll = useCallback(async () => {
    setLoading(true);
    try {
      const [list, est] = await Promise.all([
        listLocalSessions(),
        getStorageUsageSummary(),
      ]);
      setSessions(list);
      setUsage(est);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isOpen) {
      setConfirmDeleteKey(null);
      setConfirmClearCache(false);
      setFeedback(null);
      return;
    }
    void refreshAll();
  }, [isOpen, preservedListVersion, refreshAll]);

  const handleResume = async (session: LocalSessionSummary) => {
    setResumingKey(session.storageKey);
    setFeedback(null);
    try {
      const file = await loadPreservedSessionFile(session.storageKey);
      if (!file) {
        setFeedback({
          kind: 'error',
          text: `Original file for "${session.fileName}" is no longer available in browser storage.`,
        });
        return;
      }
      onClose();
      await onResumeFile(file);
    } catch {
      setFeedback({
        kind: 'error',
        text: `Could not restore "${session.fileName}". Try reconciling storage.`,
      });
    } finally {
      setResumingKey(null);
    }
  };

  const handleConfirmDelete = async (session: LocalSessionSummary) => {
    setDeletingKey(session.storageKey);
    setFeedback(null);
    try {
      await deletePreservedSession(session.storageKey);
      setConfirmDeleteKey(null);
      await refreshAll();
      onSessionsChanged?.();
      const msg = `Deleted preserved session "${session.fileName}".`;
      setFeedback({ kind: 'success', text: msg });
      onNotify?.(msg);
    } catch {
      setFeedback({
        kind: 'error',
        text: `Could not delete "${session.fileName}".`,
      });
    } finally {
      setDeletingKey(null);
    }
  };

  const handleReconcile = async () => {
    setReconciling(true);
    setFeedback(null);
    try {
      const report = await runStorageReconciliation();
      setReconciliation(report);
      await refreshAll();
      if (report.skipped) {
        setFeedback({
          kind: 'error',
          text: report.reason || 'Storage reconciliation skipped (IndexedDB unavailable).',
        });
      } else if (report.ok) {
        setFeedback({
          kind: 'success',
          text: `Reconciliation complete: ${report.healthyCount} healthy preserved file${report.healthyCount === 1 ? '' : 's'}, 0 issues.`,
        });
      } else {
        setFeedback({
          kind: 'error',
          text: `Reconciliation found ${report.issues.length} integrity issue${report.issues.length === 1 ? '' : 's'}.`,
        });
      }
    } finally {
      setReconciling(false);
    }
  };

  const handleClearTempCache = () => {
    const result = clearTemporaryArtifactsAndCache();
    setConfirmClearCache(false);
    const totalCleared = result.clearedLocalStorageKeys.length + result.clearedSessionStorageKeys;
    const msg =
      totalCleared > 0
        ? `Cleared ${totalCleared} temporary cache item${totalCleared === 1 ? '' : 's'}. Preserved original files remain untouched.`
        : 'Temporary cache is already clean. Preserved original files remain untouched.';
    setFeedback({ kind: 'success', text: msg });
    onNotify?.(msg);
    onSessionsChanged?.();
  };

  return (
    <AccessibleModal
      isOpen={isOpen}
      onClose={onClose}
      title="Local Sessions & Storage"
      description="Manage preserved originals stored in IndexedDB, inspect browser storage usage, reconcile integrity, or clear temporary caches."
      maxWidthClass="max-w-3xl"
      footer={
        <div className="flex w-full items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => void refreshAll()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 px-3.5 py-2 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-white dark:hover:bg-slate-100 px-4 py-2 text-sm font-bold text-white dark:text-slate-950 transition-colors cursor-pointer"
          >
            Close
          </button>
        </div>
      }
    >
      <div className="space-y-6">
        {feedback && (
          <div
            role="status"
            aria-live="polite"
            className={`rounded-xl border px-4 py-3 text-xs sm:text-sm font-semibold flex items-start gap-2.5 ${
              feedback.kind === 'success'
                ? 'border-emerald-300 dark:border-emerald-800/70 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-900 dark:text-emerald-200'
                : 'border-amber-300 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200'
            }`}
          >
            {feedback.kind === 'success' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
            ) : (
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" aria-hidden="true" />
            )}
            <span>{feedback.text}</span>
          </div>
        )}

        {/* Storage Usage & Reconciliation Summary */}
        <section className="grid sm:grid-cols-2 gap-4">
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
                <HardDrive className="h-4 w-4 text-teal-600 dark:text-teal-400" aria-hidden="true" />
                <span>Browser Storage</span>
              </div>
              {usage?.supported && usage.percentUsed !== null && (
                <span className="font-mono text-xs font-bold tabular-nums text-slate-600 dark:text-slate-300">
                  {usage.percentUsed.toFixed(1)}%
                </span>
              )}
            </div>
            {usage?.supported && usage.usageBytes !== null && usage.quotaBytes !== null ? (
              <>
                <p className="text-xs text-slate-600 dark:text-slate-300 tabular-nums">
                  Using <strong className="font-mono">{formatBytes(usage.usageBytes)}</strong> of{' '}
                  <strong className="font-mono">{formatBytes(usage.quotaBytes)}</strong> estimated quota.
                </p>
                <div
                  role="progressbar"
                  aria-label="Estimated browser storage usage"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(usage.percentUsed ?? 0)}
                  className="h-2 w-full rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden"
                >
                  <div
                    className="h-full rounded-full bg-teal-600 dark:bg-teal-400 transition-[width] duration-200"
                    style={{ width: `${Math.max(2, Math.min(100, usage.percentUsed ?? 0))}%` }}
                  />
                </div>
              </>
            ) : (
              <p className="text-xs text-slate-600 dark:text-slate-400">
                Storage quota estimation is unavailable in this browser context. Local IndexedDB sessions continue to work normally.
              </p>
            )}
          </div>

          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 p-4 flex flex-col justify-between gap-3">
            <div className="flex items-start justify-between gap-2">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
                  <ShieldCheck className="h-4 w-4 text-[#1a73e8] dark:text-[#8ab4f8]" aria-hidden="true" />
                  <span>Integrity Reconciliation</span>
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  {reconciliation
                    ? reconciliation.skipped
                      ? 'Reconciliation skipped'
                      : `${reconciliation.scannedCount} scanned · ${reconciliation.healthyCount} healthy · ${reconciliation.issues.length} issue${reconciliation.issues.length === 1 ? '' : 's'}`
                    : 'Verify preserved blobs match their SHA-256 metadata.'}
                </p>
              </div>
              {reconciliation && (
                <StatusBadge
                  size="sm"
                  status={reconciliation.skipped ? 'neutral' : reconciliation.ok ? 'success' : 'warning'}
                  label={reconciliation.skipped ? 'Skipped' : reconciliation.ok ? 'Healthy' : 'Issues'}
                />
              )}
            </div>
            <div>
              <button
                type="button"
                onClick={() => void handleReconcile()}
                disabled={reconciling}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 px-3 py-1.5 text-xs font-bold text-slate-800 dark:text-slate-100 disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${reconciling ? 'animate-spin' : ''}`} aria-hidden="true" />
                <span>{reconciling ? 'Checking…' : 'Reconcile now'}</span>
              </button>
            </div>
          </div>
        </section>

        {/* Preserved Sessions List */}
        <section className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
              <Database className="h-4 w-4 text-teal-600 dark:text-teal-400" aria-hidden="true" />
              <span>Preserved Original Sessions ({sessions.length})</span>
            </h3>
            <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              Stored locally · never leaves your device
            </span>
          </div>

          {loading ? (
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 p-6 text-center text-sm text-slate-500 dark:text-slate-400">
              Loading preserved sessions…
            </div>
          ) : sessions.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 p-6 text-center space-y-1">
              <p className="text-sm font-bold text-slate-800 dark:text-slate-200">
                No preserved files yet
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Upload a dataset or load a synthetic demo dataset to preserve an unaltered copy here.
              </p>
            </div>
          ) : (
            <ul className="space-y-2.5">
              {sessions.map((session) => {
                const isActive = activeFileName === session.fileName;
                const isDemo = isDemoDatasetFileName(session.fileName);
                const confirmingDelete = confirmDeleteKey === session.storageKey;
                const isBusy = resumingKey === session.storageKey || deletingKey === session.storageKey;

                return (
                  <li
                    key={session.storageKey}
                    className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/80 p-4 space-y-3"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-sm font-bold text-slate-950 dark:text-white break-all">
                            {session.fileName}
                          </span>
                          {isActive && (
                            <StatusBadge size="sm" status="info" label="Active" />
                          )}
                          {isDemo && (
                            <StatusBadge size="sm" status="warning" label="Synthetic Demo Data" />
                          )}
                          {!session.blobAvailable && (
                            <StatusBadge size="sm" status="error" label="Blob missing" />
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600 dark:text-slate-400 tabular-nums">
                          <span>{formatBytes(session.sizeBytes)}</span>
                          <span aria-hidden="true">·</span>
                          <span
                            className="font-mono"
                            title={`Full SHA-256: ${session.checksumSha256}`}
                          >
                            SHA-256: {shortHash(session.checksumSha256)}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>Last run: {formatTimestamp(session.lastRunAt)}</span>
                          {session.qualityScore !== null && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-bold text-emerald-700 dark:text-emerald-400">
                                Quality {session.qualityScore}%
                              </span>
                            </>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={!session.blobAvailable || isBusy}
                          onClick={() => void handleResume(session)}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-[#1a73e8] hover:bg-[#1765cc] dark:bg-[#4285F4] dark:hover:bg-[#5c98f6] disabled:opacity-45 px-3 py-1.5 text-xs font-bold text-white cursor-pointer"
                        >
                          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{resumingKey === session.storageKey ? 'Loading…' : 'Resume Session'}</span>
                        </button>
                        {!confirmingDelete && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => setConfirmDeleteKey(session.storageKey)}
                            aria-label={`Delete session ${session.fileName}`}
                            className="inline-flex items-center gap-1 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-rose-400 hover:text-rose-700 dark:hover:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 px-2.5 py-1.5 text-xs font-bold text-slate-600 dark:text-slate-300 cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Delete</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {confirmingDelete && (
                      <div
                        role="alert"
                        className="rounded-xl border border-rose-300 dark:border-rose-800/70 bg-rose-50 dark:bg-rose-950/40 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3"
                      >
                        <p className="text-xs font-semibold text-rose-900 dark:text-rose-200">
                          Permanently delete this preserved original from browser storage?
                        </p>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteKey(null)}
                            className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-xs font-bold text-slate-700 dark:text-slate-200 cursor-pointer"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={deletingKey === session.storageKey}
                            onClick={() => void handleConfirmDelete(session)}
                            className="rounded-lg bg-rose-600 hover:bg-rose-700 px-2.5 py-1 text-xs font-bold text-white cursor-pointer"
                          >
                            {deletingKey === session.storageKey ? 'Deleting…' : 'Confirm delete'}
                          </button>
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {/* Clear Temporary Artifacts / Reset Local Cache */}
        <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1 max-w-lg">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                Temporary Artifacts &amp; Local Cache
              </h3>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                Clears temporary caches, run-history cache, and session storage. Your{' '}
                <strong className="text-slate-800 dark:text-slate-200">
                  preserved original files in IndexedDB are NOT deleted
                </strong>{' '}
                by this action.
              </p>
            </div>
            {!confirmClearCache && (
              <button
                type="button"
                onClick={() => setConfirmClearCache(true)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-900/50 px-3 py-2 text-xs font-bold text-amber-900 dark:text-amber-200 cursor-pointer shrink-0"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Clear Temporary Artifacts / Reset Local Cache</span>
              </button>
            )}
          </div>

          {confirmClearCache && (
            <div
              role="alert"
              className="rounded-xl border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-900 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3"
            >
              <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                Confirm clearing temporary caches and run history? Preserved originals stay safe.
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmClearCache(false)}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 px-2.5 py-1 text-xs font-bold text-slate-700 dark:text-slate-200 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleClearTempCache}
                  className="rounded-lg bg-amber-600 hover:bg-amber-700 px-2.5 py-1 text-xs font-bold text-white cursor-pointer"
                >
                  Confirm clear cache
                </button>
              </div>
            </div>
          )}
        </section>
      </div>
    </AccessibleModal>
  );
}
