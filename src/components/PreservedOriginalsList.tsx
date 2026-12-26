import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Download, HardDrive, Trash2 } from 'lucide-react';
import { formatBytes } from '../utils/fileValidation';
import { triggerDownload } from '../utils/fileParser';
import { shortHash } from '../utils/hash';
import {
  deletePreservedOriginal,
  getPreservedOriginalBlob,
  listPreservedOriginals,
  MAX_PRESERVED_ORIGINALS,
  type PreservedOriginalMetadata,
} from '../utils/preserveUploadedFile';
import { Button, EmptyState } from './ui';

interface PreservedOriginalsListProps {
  refreshVersion: number;
  preservationWarning: string | null;
  onNotify: (msg: string) => void;
}

export function PreservedOriginalsList({
  refreshVersion,
  preservationWarning,
  onNotify,
}: PreservedOriginalsListProps) {
  const [items, setItems] = useState<PreservedOriginalMetadata[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const loadList = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const list = await listPreservedOriginals();
      setItems(list);
    } catch (err) {
      setLoadError(
        err instanceof Error
          ? err.message
          : 'Browser storage is unavailable, so preserved originals could not be listed.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadList();
  }, [loadList, refreshVersion]);

  const handleDownload = async (record: PreservedOriginalMetadata) => {
    setBusyKey(record.storageKey);
    try {
      const found = await getPreservedOriginalBlob(record.storageKey);
      if (!found) {
        onNotify(`Original file "${record.sanitizedName}" is no longer in browser storage.`);
        await loadList();
        return;
      }
      triggerDownload(found.blob, record.sanitizedName, record.mimeType || 'application/octet-stream');
      onNotify(`Downloaded original file "${record.sanitizedName}".`);
    } catch (err) {
      onNotify(
        err instanceof Error
          ? `Could not download original: ${err.message}`
          : 'Could not download original file from browser storage.'
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleDelete = async (record: PreservedOriginalMetadata) => {
    setBusyKey(record.storageKey);
    try {
      await deletePreservedOriginal(record.storageKey);
      setConfirmDeleteKey(null);
      await loadList();
      onNotify(`Deleted preserved original "${record.sanitizedName}".`);
    } catch (err) {
      onNotify(
        err instanceof Error
          ? `Could not delete original: ${err.message}`
          : 'Could not delete original file from browser storage.'
      );
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <section className="glass-panel rounded-3xl p-6 sm:p-8 space-y-5 no-print">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <HardDrive className="h-4 w-4 text-primary" aria-hidden="true" />
            <h2 className="font-display text-2xl font-bold text-text">
              Preserved originals
            </h2>
          </div>
          <p className="text-sm text-text-muted">
            Original uploaded files are stored unaltered in your browser (IndexedDB), separate from cleaned outputs. Keeps at most {MAX_PRESERVED_ORIGINALS} files — the oldest file is removed automatically when a 6th unique file is saved.
          </p>
        </div>
        <span className="font-mono text-xs font-bold tabular-nums text-text-muted shrink-0">
          {items.length} / {MAX_PRESERVED_ORIGINALS} stored
        </span>
      </div>

      {preservationWarning && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-xl border border-attention/40 bg-attention/10 px-4 py-3 flex items-start gap-2.5 text-sm font-semibold text-attention"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{preservationWarning}</span>
        </div>
      )}

      {loadError && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-xl border border-danger/40 bg-danger/10 px-4 py-3 text-sm font-semibold text-danger"
        >
          {loadError}
        </div>
      )}

      {!loading && !loadError && items.length === 0 ? (
        <EmptyState
          icon={<HardDrive className="h-5 w-5" aria-hidden="true" />}
          title="No preserved uploads yet"
          text="Upload a CSV, XLSX, or XLS file to store an exact, verified backup locally in your browser."
        />
      ) : (
        <ul className="divide-y divide-border" aria-label="Preserved original uploaded files">
          {items.map((record) => {
            const isConfirming = confirmDeleteKey === record.storageKey;
            const isBusy = busyKey === record.storageKey;

            return (
              <li
                key={record.storageKey}
                className="py-4 flex flex-wrap items-center justify-between gap-4"
              >
                <div className="min-w-0 space-y-1">
                  <p className="font-mono text-sm font-bold text-text break-all">
                    {record.sanitizedName}
                  </p>
                  <p className="text-xs text-text-muted tabular-nums flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span>{formatBytes(record.sizeBytes)}</span>
                    <span title={record.checksumSha256} className="font-mono">
                      SHA-256: {shortHash(record.checksumSha256, 12, 8)}
                    </span>
                    <span>{new Date(record.preservedAt).toLocaleString()}</span>
                  </p>
                  {record.originalName !== record.sanitizedName && (
                    <p className="text-[11px] text-text-muted">
                      Original name: <span className="font-mono">{record.originalName}</span>
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={isBusy}
                    onClick={() => void handleDownload(record)}
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Download original</span>
                  </Button>

                  {isConfirming ? (
                    <div className="inline-flex items-center gap-1.5">
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={isBusy}
                        onClick={() => setConfirmDeleteKey(null)}
                      >
                        Cancel
                      </Button>
                      <Button
                        variant="danger"
                        size="sm"
                        loading={isBusy}
                        onClick={() => void handleDelete(record)}
                      >
                        Confirm delete
                      </Button>
                    </div>
                  ) : (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={isBusy}
                      onClick={() => setConfirmDeleteKey(record.storageKey)}
                      aria-label={`Delete preserved original ${record.sanitizedName}`}
                      className="text-danger"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Delete</span>
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
