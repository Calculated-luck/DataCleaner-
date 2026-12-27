import React from 'react';
import {
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  Columns,
  GitCompare,
  Layers,
  Sparkles,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import type {
  CleanedStateComparisonReport,
  DatasetComparisonReport,
  SchemaDriftSummary,
} from '../../utils/dataWorkspace';
import { StatusBadge } from './WorkspacePrimitives';

export interface SchemaAndComparePanelProps {
  cleanedComparison: CleanedStateComparisonReport | null;
  crossDatasetReport?: DatasetComparisonReport | null;
  schemaDrift?: SchemaDriftSummary | null;
  className?: string;
}

export function SchemaAndComparePanel({
  cleanedComparison,
  crossDatasetReport,
  schemaDrift,
  className = '',
}: SchemaAndComparePanelProps) {
  const isDatasetComparison = Boolean(crossDatasetReport);
  const summaries = crossDatasetReport
    ? crossDatasetReport.plainLanguageSummaries
    : cleanedComparison
    ? cleanedComparison.summaryStatements.map((s) => s.message)
    : [];

  const baselineRowCount = crossDatasetReport
    ? crossDatasetReport.rowReconciliation.baselineRowCount
    : cleanedComparison?.reconciliation.originalRowCount ?? 0;

  const targetRowCount = crossDatasetReport
    ? crossDatasetReport.rowReconciliation.targetRowCount
    : cleanedComparison?.reconciliation.cleanedRowCount ?? 0;

  const quarantinedRowCount = cleanedComparison
    ? cleanedComparison.reconciliation.quarantinedRowCount
    : 0;

  const netRowDelta = crossDatasetReport
    ? crossDatasetReport.rowReconciliation.netRowDelta
    : cleanedComparison
    ? cleanedComparison.reconciliation.cleanedRowCount - cleanedComparison.reconciliation.originalRowCount
    : 0;

  const percentRowDelta = crossDatasetReport
    ? crossDatasetReport.rowReconciliation.percentRowDelta
    : cleanedComparison && cleanedComparison.reconciliation.originalRowCount > 0
    ? (netRowDelta / cleanedComparison.reconciliation.originalRowCount) * 100
    : 0;

  const hasReport = Boolean(crossDatasetReport || cleanedComparison);

  return (
    <section
      aria-label="Schema Drift & Dataset Comparison Panel"
      className={`glass-panel rounded-3xl p-5 sm:p-7 space-y-6 ${className}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="font-display text-xl sm:text-2xl font-bold text-slate-900 dark:text-white">
              Schema Drift & State Comparison
            </h2>
            <StatusBadge
              status={
                schemaDrift?.status === 'match'
                  ? 'success'
                  : schemaDrift?.status === 'changed'
                  ? 'warning'
                  : 'neutral'
              }
              label={
                schemaDrift?.status === 'match'
                  ? 'Schema Matched'
                  : schemaDrift?.status === 'changed'
                  ? 'Drift Detected'
                  : 'Schema Inferred'
              }
            />
          </div>
          <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 mt-1">
            Cryptographic reconciliation between preserved originals, cleaned outputs, and cross-dataset snapshots.
          </p>
        </div>
      </div>

      {/* 1. Plain Language Reconciliation Summaries */}
      {summaries.length > 0 && (
        <div className="p-4 rounded-2xl bg-teal-50/80 dark:bg-teal-950/40 border border-teal-200/80 dark:border-teal-800/80 space-y-1.5">
          <div className="flex items-center gap-2 text-xs font-bold text-teal-900 dark:text-teal-200 uppercase tracking-wider">
            <Sparkles className="h-3.5 w-3.5 text-teal-600 dark:text-teal-400" aria-hidden="true" />
            <span>Reconciliation Takeaways</span>
          </div>
          <ul className="space-y-1 text-xs text-teal-950 dark:text-teal-100 list-disc list-inside">
            {summaries.map((summary, idx) => (
              <li key={idx}>{summary}</li>
            ))}
          </ul>
        </div>
      )}

      {/* 2. Row & Column Reconciliation Metrics */}
      {hasReport && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
          <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-1">
            <span className="text-slate-500 font-medium">Baseline Rows</span>
            <p className="text-lg font-bold text-slate-900 dark:text-white tabular-nums">
              {baselineRowCount.toLocaleString()}
            </p>
            <span className="text-[11px] text-slate-400">Preserved original</span>
          </div>

          <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-1">
            <span className="text-slate-500 font-medium">Cleaned / Target Rows</span>
            <p className="text-lg font-bold text-slate-900 dark:text-white tabular-nums">
              {targetRowCount.toLocaleString()}
            </p>
            <span className="text-[11px] text-emerald-600 dark:text-emerald-400 font-medium">
              {isDatasetComparison ? 'Target dataset rows' : 'Passed all validation rules'}
            </span>
          </div>

          <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-1">
            <span className="text-slate-500 font-medium">Quarantined Rows</span>
            <p className="text-lg font-bold text-slate-900 dark:text-white tabular-nums">
              {quarantinedRowCount.toLocaleString()}
            </p>
            <span className="text-[11px] text-amber-600 dark:text-amber-400 font-medium">
              Requires review / override
            </span>
          </div>

          <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-1">
            <span className="text-slate-500 font-medium">Net Delta</span>
            <p className="text-lg font-bold text-slate-900 dark:text-white tabular-nums">
              {netRowDelta >= 0 ? '+' : ''}
              {netRowDelta.toLocaleString()} ({percentRowDelta.toFixed(1)}%)
            </p>
            <span className="text-[11px] text-slate-400">Total count change</span>
          </div>
        </div>
      )}

      {/* 3. Schema Drift Table */}
      {schemaDrift && schemaDrift.entries.length > 0 && (
        <div className="space-y-3">
          <div className="flex items-center justify-between text-xs">
            <h3 className="font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
              <Columns className="h-4 w-4 text-teal-600 dark:text-teal-400" aria-hidden="true" />
              <span>Detected Schema Changes ({schemaDrift.entries.length})</span>
            </h3>
            <span className="text-slate-500">Version: {schemaDrift.schemaVersion}</span>
          </div>

          <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-slate-100 dark:bg-slate-800/80 text-slate-700 dark:text-slate-300">
                <tr>
                  <th scope="col" className="py-2.5 px-3.5 font-bold">Column</th>
                  <th scope="col" className="py-2.5 px-3.5 font-bold">Change Type</th>
                  <th scope="col" className="py-2.5 px-3.5 font-bold">Baseline</th>
                  <th scope="col" className="py-2.5 px-3.5 font-bold">Target</th>
                  <th scope="col" className="py-2.5 px-3.5 font-bold">Detail</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {schemaDrift.entries.map((entry, idx) => (
                  <tr key={idx} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="py-2.5 px-3.5 font-mono font-semibold text-slate-900 dark:text-white">
                      {entry.column}
                    </td>
                    <td className="py-2.5 px-3.5">
                      <span className="text-[11px] uppercase font-bold tracking-wider px-2 py-0.5 rounded bg-amber-50 dark:bg-amber-950 text-amber-800 dark:text-amber-300">
                        {entry.kind}
                      </span>
                    </td>
                    <td className="py-2.5 px-3.5 text-slate-600 dark:text-slate-400">
                      {entry.previousType ?? entry.previousColumn ?? '—'}
                    </td>
                    <td className="py-2.5 px-3.5 text-slate-900 dark:text-white font-medium">
                      {entry.currentType ?? '—'}
                    </td>
                    <td className="py-2.5 px-3.5 text-slate-500">
                      {entry.previousColumn
                        ? `Renamed from ${entry.previousColumn}`
                        : entry.kind.replace(/_/g, ' ')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 4. Key-Level Diff Summary (if primary keys exist on cross-dataset comparison) */}
      {crossDatasetReport?.keyLevelDiff && (
        <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-2 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-bold text-slate-900 dark:text-white">
              Primary Key Level Mutation Analysis
            </span>
            <span className="text-slate-500">
              Keys: {crossDatasetReport.keyLevelDiff.keyColumns.join(', ')}
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 tabular-nums">
            <div>
              <span className="text-slate-500 block">Unchanged Keys</span>
              <span className="font-bold text-emerald-600 dark:text-emerald-400">
                {crossDatasetReport.keyLevelDiff.unchangedKeysCount.toLocaleString()}
              </span>
            </div>
            <div>
              <span className="text-slate-500 block">Mutated Keys</span>
              <span className="font-bold text-amber-600 dark:text-amber-400">
                {crossDatasetReport.keyLevelDiff.mutatedKeysCount.toLocaleString()}
              </span>
            </div>
            <div>
              <span className="text-slate-500 block">Added Keys</span>
              <span className="font-bold text-teal-600 dark:text-teal-400">
                {crossDatasetReport.keyLevelDiff.addedKeysCount.toLocaleString()}
              </span>
            </div>
            <div>
              <span className="text-slate-500 block">Removed Keys</span>
              <span className="font-bold text-rose-600 dark:text-rose-400">
                {crossDatasetReport.keyLevelDiff.removedKeysCount.toLocaleString()}
              </span>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
