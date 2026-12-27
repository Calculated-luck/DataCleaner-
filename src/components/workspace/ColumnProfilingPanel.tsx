import React, { useState } from 'react';
import {
  AlertCircle,
  BarChart2,
  CheckCircle2,
  ChevronRight,
  Columns,
  Eye,
  FileQuestion,
  Hash,
  Layers,
  Sparkles,
} from 'lucide-react';
import type {
  ColumnDeepProfile,
  DatasetColumnProfileReport,
} from '../../utils/dataWorkspace';
import { AccessibleDrawer, StatusBadge } from './WorkspacePrimitives';

export interface ColumnProfilingPanelProps {
  profile: DatasetColumnProfileReport | null;
  className?: string;
}

export function ColumnProfilingPanel({ profile, className = '' }: ColumnProfilingPanelProps) {
  const [selectedColumnName, setSelectedColumnName] = useState<string | null>(null);

  const columns = profile?.columns ?? [];
  const selectedColumn: ColumnDeepProfile | null =
    columns.find((c) => c.columnName === selectedColumnName) ?? null;

  return (
    <section
      aria-label="Deep Column Profiling Matrix"
      className={`glass-panel rounded-3xl p-5 sm:p-7 space-y-6 ${className}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="font-display text-xl sm:text-2xl font-bold text-slate-900 dark:text-white">
              Deep Column Profiling & Semantic Types
            </h2>
            <span className="text-xs px-2.5 py-0.5 rounded-full bg-teal-50 dark:bg-teal-950/60 text-teal-700 dark:text-teal-300 font-semibold border border-teal-200 dark:border-teal-800">
              {columns.length} columns profiled
            </span>
          </div>
          <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 mt-1">
            Mutually exclusive missing breakdowns, semantic type detection confidence, shape statistics, and PII-masked distributions.
          </p>
        </div>
      </div>

      {/* Columns Grid / Table */}
      <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-2xl">
        <table className="w-full text-left border-collapse text-xs sm:text-sm">
          <thead>
            <tr className="bg-slate-100/80 dark:bg-slate-800/80 text-slate-700 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
              <th scope="col" className="py-3 px-4 font-bold">Column</th>
              <th scope="col" className="py-3 px-4 font-bold">Detected Type</th>
              <th scope="col" className="py-3 px-4 font-bold">Missingness</th>
              <th scope="col" className="py-3 px-4 font-bold">Distinct Values</th>
              <th scope="col" className="py-3 px-4 font-bold">Issues</th>
              <th scope="col" className="py-3 px-4 font-bold text-right">Details</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
            {columns.length === 0 ? (
              <tr>
                <td colSpan={6} className="text-center py-8 text-slate-500">
                  No column profile data available.
                </td>
              </tr>
            ) : (
              columns.map((col) => {
                const totalMissing =
                  col.nullCount + col.emptyCount + col.whitespaceOnlyCount + col.nullLikeTokenCount;
                const missingRate = (totalMissing / Math.max(1, col.totalRows)) * 100;
                const fatalCount =
                  (col.issueSummary?.bySeverity.critical ?? 0) +
                  (col.issueSummary?.bySeverity.error ?? 0);
                const warnCount = col.issueSummary?.bySeverity.warning ?? 0;

                return (
                  <tr
                    key={col.columnName}
                    className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                  >
                    <td className="py-3 px-4 font-mono font-semibold text-slate-900 dark:text-white">
                      {col.columnName}
                    </td>

                    <td className="py-3 px-4">
                      <div className="flex items-center gap-1.5">
                        <span className="font-semibold text-teal-800 dark:text-teal-300">
                          {col.inferredSemanticType}
                        </span>
                        {col.uniqueKeyCandidate.isCandidate && (
                          <span className="text-[11px] px-1.5 py-0.5 rounded bg-teal-50 dark:bg-teal-950 text-teal-700 dark:text-teal-300 font-bold tabular-nums">
                            {Math.round(col.uniqueKeyCandidate.score * 100)}%
                          </span>
                        )}
                      </div>
                    </td>

                    <td className="py-3 px-4">
                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-xs tabular-nums">
                          <span>{missingRate.toFixed(1)}%</span>
                          <span className="text-slate-500">({totalMissing})</span>
                        </div>
                        <div className="w-24 bg-slate-200 dark:bg-slate-700 h-1.5 rounded-full overflow-hidden">
                          <div
                            className={`h-full rounded-full ${
                              missingRate > 20
                                ? 'bg-rose-500'
                                : missingRate > 5
                                ? 'bg-amber-500'
                                : 'bg-emerald-500'
                            }`}
                            style={{ width: `${Math.min(100, Math.max(0, missingRate))}%` }}
                          />
                        </div>
                      </div>
                    </td>

                    <td className="py-3 px-4 tabular-nums">
                      <span className="font-semibold text-slate-800 dark:text-slate-200">
                        {col.distinctCount.toLocaleString()}
                      </span>
                      {col.uniqueKeyCandidate.isCandidate && (
                        <span className="ml-1.5 text-[10px] px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300 font-bold uppercase">
                          Key
                        </span>
                      )}
                    </td>

                    <td className="py-3 px-4">
                      {fatalCount > 0 ? (
                        <StatusBadge status="error" label={`${fatalCount} Fatal`} size="sm" />
                      ) : warnCount > 0 ? (
                        <StatusBadge status="warning" label={`${warnCount} Warn`} size="sm" />
                      ) : (
                        <StatusBadge status="success" label="Pass" size="sm" />
                      )}
                    </td>

                    <td className="py-3 px-4 text-right">
                      <button
                        type="button"
                        onClick={() => setSelectedColumnName(col.columnName)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold text-teal-700 dark:text-teal-300 hover:bg-teal-50 dark:hover:bg-teal-950 cursor-pointer transition-colors"
                      >
                        <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Inspect</span>
                      </button>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Deep Profiling Side Drawer */}
      <AccessibleDrawer
        isOpen={Boolean(selectedColumn)}
        onClose={() => setSelectedColumnName(null)}
        title={selectedColumn ? `Column Profiling: ${selectedColumn.columnName}` : 'Column Profiling'}
        description={`Detailed breakdown of distribution, missing tokens, shape metrics, and semantic detection.`}
      >
        {selectedColumn && (
          <div className="space-y-6 text-sm">
            {/* Quick stats pills */}
            <div className="grid grid-cols-2 gap-3">
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
                <span className="text-xs text-slate-500">Semantic Type</span>
                <p className="text-base font-bold text-slate-900 dark:text-white mt-0.5">
                  {selectedColumn.inferredSemanticType}
                </p>
                {selectedColumn.uniqueKeyCandidate.isCandidate && (
                  <span className="text-[11px] text-teal-600 dark:text-teal-400 font-semibold">
                    Key score: {Math.round(selectedColumn.uniqueKeyCandidate.score * 100)}%
                  </span>
                )}
              </div>

              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
                <span className="text-xs text-slate-500">Distinct Values</span>
                <p className="text-base font-bold text-slate-900 dark:text-white mt-0.5">
                  {selectedColumn.distinctCount.toLocaleString()}
                </p>
                <span className="text-[11px] text-slate-500">
                  of {selectedColumn.totalRows.toLocaleString()} total rows
                </span>
              </div>
            </div>

            {/* Mutually Exclusive Missingness Breakdown */}
            <div className="space-y-3">
              <h3 className="font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <FileQuestion className="h-4 w-4 text-amber-500" aria-hidden="true" />
                <span>Mutually Exclusive Missingness Breakdown</span>
              </h3>

              <div className="space-y-2 p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
                <div className="flex items-center justify-between text-xs">
                  <span>Standard Nulls (null / undefined):</span>
                  <span className="font-bold tabular-nums">{selectedColumn.nullCount}</span>
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span>Empty Strings (""):</span>
                  <span className="font-bold tabular-nums">{selectedColumn.emptyCount}</span>
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span>Whitespace-Only:</span>
                  <span className="font-bold tabular-nums">{selectedColumn.whitespaceOnlyCount}</span>
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span>Null-like Tokens ("N/A", "none", "NaN"):</span>
                  <span className="font-bold tabular-nums">{selectedColumn.nullLikeTokenCount}</span>
                </div>
                <div className="pt-2 border-t border-slate-200 dark:border-slate-700 flex items-center justify-between text-xs font-bold">
                  <span>Total Missing:</span>
                  <span className="tabular-nums text-rose-600 dark:text-rose-400">
                    {selectedColumn.nullCount +
                      selectedColumn.emptyCount +
                      selectedColumn.whitespaceOnlyCount +
                      selectedColumn.nullLikeTokenCount}{' '}
                    ({(selectedColumn.effectiveMissingRate * 100).toFixed(1)}%)
                  </span>
                </div>
              </div>
            </div>

            {/* Numeric or Text Shape Statistics */}
            {selectedColumn.numeric && (
              <div className="space-y-3">
                <h3 className="font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <Hash className="h-4 w-4 text-teal-500" aria-hidden="true" />
                  <span>Numeric Shape Statistics</span>
                </h3>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 tabular-nums text-xs">
                  <div>
                    <span className="text-slate-500 block">Min</span>
                    <span className="font-bold text-slate-900 dark:text-white">
                      {selectedColumn.numeric.min ?? '—'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Max</span>
                    <span className="font-bold text-slate-900 dark:text-white">
                      {selectedColumn.numeric.max ?? '—'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Mean</span>
                    <span className="font-bold text-slate-900 dark:text-white">
                      {selectedColumn.numeric.mean !== null
                        ? selectedColumn.numeric.mean.toFixed(2)
                        : '—'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Median</span>
                    <span className="font-bold text-slate-900 dark:text-white">
                      {selectedColumn.numeric.median !== null
                        ? selectedColumn.numeric.median.toFixed(2)
                        : '—'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Std Dev</span>
                    <span className="font-bold text-slate-900 dark:text-white">
                      {selectedColumn.numeric.stdDev !== null
                        ? selectedColumn.numeric.stdDev.toFixed(2)
                        : '—'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">IQR</span>
                    <span className="font-bold text-slate-900 dark:text-white">
                      {selectedColumn.numeric.iqr !== null
                        ? selectedColumn.numeric.iqr.toFixed(2)
                        : '—'}
                    </span>
                  </div>
                </div>
              </div>
            )}

            {/* PII-Masked Top Value Distributions */}
            {selectedColumn.topValues && selectedColumn.topValues.length > 0 && (
              <div className="space-y-3">
                <h3 className="font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <BarChart2 className="h-4 w-4 text-cyan-500" aria-hidden="true" />
                  <span>Top Value Frequencies (PII-Masked)</span>
                </h3>

                <div className="space-y-2">
                  {selectedColumn.topValues.slice(0, 10).map((tv) => (
                    <div
                      key={tv.value}
                      className="p-2 rounded-lg bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700/60"
                    >
                      <div className="flex items-center justify-between text-xs mb-1">
                        <span className="font-mono font-medium truncate max-w-[200px]">
                          {tv.value}
                        </span>
                        <span className="tabular-nums font-bold text-slate-700 dark:text-slate-300">
                          {tv.count.toLocaleString()} (
                          {((tv.count / Math.max(1, selectedColumn.totalRows)) * 100).toFixed(1)}%)
                        </span>
                      </div>
                      <div className="w-full bg-slate-200 dark:bg-slate-700 h-1.5 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-teal-500 rounded-full"
                          style={{
                            width: `${(tv.count / Math.max(1, selectedColumn.totalRows)) * 100}%`,
                          }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </AccessibleDrawer>
    </section>
  );
}
