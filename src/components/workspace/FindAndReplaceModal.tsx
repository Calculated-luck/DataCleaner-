import { useState, useMemo } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Columns3,
  Edit3,
  Eye,
  RefreshCw,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { ProcessedRow } from '../../types/pipeline';
import { previewFindAndReplace, type FindReplacePreviewResult } from '../../utils/findReplaceService';
import { AccessibleModal } from './WorkspacePrimitives';

interface FindAndReplaceModalProps {
  isOpen: boolean;
  onClose: () => void;
  processedRows: readonly ProcessedRow[];
  headers: readonly string[];
  onApply: (options: {
    searchQuery: string;
    replaceValue: string;
    selectedColumns: string[];
    matchCase: boolean;
    matchWholeCell: boolean;
    isRegex: boolean;
  }) => void;
}

export function FindAndReplaceModal({
  isOpen,
  onClose,
  processedRows,
  headers,
  onApply,
}: FindAndReplaceModalProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [replaceValue, setReplaceValue] = useState('');
  const [selectedColumns, setSelectedColumns] = useState<string[]>(() => [...headers]);
  const [matchCase, setMatchCase] = useState(false);
  const [matchWholeCell, setMatchWholeCell] = useState(false);
  const [isRegex, setIsRegex] = useState(false);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const preview = useMemo<FindReplacePreviewResult>(() => {
    if (!searchQuery) {
      return { matchedCellCount: 0, affectedRowCount: 0, samples: [] };
    }
    return previewFindAndReplace(processedRows, {
      searchQuery,
      replaceValue,
      selectedColumns,
      matchCase,
      matchWholeCell,
      isRegex,
    });
  }, [processedRows, searchQuery, replaceValue, selectedColumns, matchCase, matchWholeCell, isRegex]);

  const handleToggleColumn = (col: string) => {
    setSelectedColumns((prev) =>
      prev.includes(col) ? prev.filter((c) => c !== col) : [...prev, col]
    );
  };

  const handleSelectAllCols = () => {
    if (selectedColumns.length === headers.length) {
      setSelectedColumns([]);
    } else {
      setSelectedColumns([...headers]);
    }
  };

  const handleExecuteApply = () => {
    if (!searchQuery || preview.matchedCellCount === 0 || preview.regexError) return;
    onApply({
      searchQuery,
      replaceValue,
      selectedColumns,
      matchCase,
      matchWholeCell,
      isRegex,
    });
    setSuccessMsg(`Successfully replaced ${preview.matchedCellCount} cell(s) across ${preview.affectedRowCount} row(s).`);
    window.setTimeout(() => {
      setSuccessMsg(null);
      onClose();
    }, 1200);
  };

  if (!isOpen) return null;

  return (
    <AccessibleModal
      isOpen={isOpen}
      onClose={onClose}
      title="Scoped Find & Replace"
      description="Perform literal or safe regular expression search and replace across selected columns with non-destructive dry-run preview."
      maxWidthClass="max-w-2xl"
      footer={
        <div className="flex w-full items-center justify-between gap-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-4 py-2 text-sm font-bold text-slate-700 dark:text-slate-200 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!searchQuery || preview.matchedCellCount === 0 || Boolean(preview.regexError)}
            onClick={handleExecuteApply}
            className="inline-flex items-center gap-2 rounded-xl bg-teal-600 hover:bg-teal-700 disabled:opacity-40 px-5 py-2 text-sm font-bold text-white cursor-pointer"
          >
            <span>Apply Changes ({preview.matchedCellCount})</span>
          </button>
        </div>
      }
    >
      <div className="space-y-5">
        {successMsg && (
          <div role="status" className="rounded-xl bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-300 dark:border-emerald-800 p-3 text-sm font-bold text-emerald-900 dark:text-emerald-200 flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
            <span>{successMsg}</span>
          </div>
        )}

        {/* Inputs */}
        <div className="grid sm:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label htmlFor="find-query" className="block text-xs font-bold text-slate-700 dark:text-slate-300">
              Find query
            </label>
            <div className="relative">
              <Search className="absolute left-3 top-3 h-4 w-4 text-slate-400" aria-hidden="true" />
              <input
                id="find-query"
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search text or regex…"
                className="w-full glass-subtle rounded-xl pl-9 pr-3.5 py-2.5 text-sm font-mono text-slate-900 dark:text-white"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="replace-query" className="block text-xs font-bold text-slate-700 dark:text-slate-300">
              Replace with
            </label>
            <input
              id="replace-query"
              type="text"
              value={replaceValue}
              onChange={(e) => setReplaceValue(e.target.value)}
              placeholder="Replacement value (leave blank to delete)"
              className="w-full glass-subtle rounded-xl px-3.5 py-2.5 text-sm font-mono text-slate-900 dark:text-white"
            />
          </div>
        </div>

        {/* Options Toggles */}
        <div className="flex flex-wrap items-center gap-4 text-xs font-semibold text-slate-700 dark:text-slate-300">
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={matchCase}
              onChange={(e) => setMatchCase(e.target.checked)}
              className="rounded border-slate-300 text-teal-600 focus:ring-teal-500"
            />
            <span>Match Case</span>
          </label>
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={matchWholeCell}
              onChange={(e) => setMatchWholeCell(e.target.checked)}
              className="rounded border-slate-300 text-teal-600 focus:ring-teal-500"
            />
            <span>Match Whole Cell</span>
          </label>
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={isRegex}
              onChange={(e) => setIsRegex(e.target.checked)}
              className="rounded border-slate-300 text-teal-600 focus:ring-teal-500"
            />
            <span>Use Regex (ReDoS-Safe)</span>
          </label>
        </div>

        {/* Column Scope Selector */}
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs font-bold text-slate-700 dark:text-slate-300">
            <span>Column Scope ({selectedColumns.length} of {headers.length} selected)</span>
            <button
              type="button"
              onClick={handleSelectAllCols}
              className="text-teal-700 dark:text-teal-300 hover:underline cursor-pointer"
            >
              {selectedColumns.length === headers.length ? 'Deselect all' : 'Select all'}
            </button>
          </div>
          <div className="flex flex-wrap gap-1.5 max-h-32 overflow-y-auto p-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60">
            {headers.map((col) => {
              const isSel = selectedColumns.includes(col);
              return (
                <button
                  key={col}
                  type="button"
                  onClick={() => handleToggleColumn(col)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-mono font-semibold transition-all cursor-pointer ${
                    isSel
                      ? 'bg-teal-600 text-white shadow-sm'
                      : 'bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                  }`}
                >
                  {col}
                </button>
              );
            })}
          </div>
        </div>

        {/* Dry-Run Preview Box */}
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-bold text-slate-900 dark:text-white">
              <Eye className="h-4 w-4 text-teal-600 dark:text-teal-400" aria-hidden="true" />
              <span>Dry-Run Preview</span>
            </div>
            {preview.matchedCellCount > 0 && (
              <span className="font-mono text-xs font-bold px-2 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 tabular-nums">
                {preview.matchedCellCount} match{preview.matchedCellCount === 1 ? '' : 'es'} across {preview.affectedRowCount} row{preview.affectedRowCount === 1 ? '' : 's'}
              </span>
            )}
          </div>

          {preview.regexError ? (
            <div className="text-xs font-semibold text-rose-700 dark:text-rose-300 flex items-center gap-1.5">
              <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{preview.regexError}</span>
            </div>
          ) : preview.samples.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Enter a search query above to preview matching cell transformations.
            </p>
          ) : (
            <ul className="space-y-1.5 max-h-36 overflow-y-auto font-mono text-xs">
              {preview.samples.map((s, idx) => (
                <li key={idx} className="flex items-center justify-between gap-2 bg-white dark:bg-slate-900 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800">
                  <span className="text-slate-500">Row #{s.sourceRow} · {s.column}:</span>
                  <div className="flex items-center gap-2">
                    <span className="line-through text-rose-600 dark:text-rose-400">{s.beforeValue}</span>
                    <span>→</span>
                    <span className="font-bold text-emerald-600 dark:text-emerald-400">{s.afterValue}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </AccessibleModal>
  );
}
