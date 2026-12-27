import { useState } from 'react';
import {
  ArrowDownRight,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FileSpreadsheet,
  FileText,
  Info,
  Lock,
  ShieldCheck,
} from 'lucide-react';
import { useI18n } from '../../i18n/I18nContext';
import type { PreservedDataset } from '../../types/pipeline';
import type {
  CleanedStateComparisonReport,
  DataDashboardSummary,
  DataQualityScoreReport,
  DataScopeView,
  DatasetComparisonReport,
} from '../../utils/dataWorkspace';
import { ChecksumChip, StatusBadge } from './WorkspacePrimitives';

export interface DataDashboardHeaderProps {
  dataset: PreservedDataset;
  dashboardSummary: DataDashboardSummary | null;
  qualityScore: DataQualityScoreReport | null;
  cleanedComparison: CleanedStateComparisonReport | null;
  crossDatasetReport?: DatasetComparisonReport | null;
  scopeView: DataScopeView;
  onScopeViewChange: (scope: DataScopeView) => void;
  onOpenComparisonDrawer?: () => void;
}

export function DataDashboardHeader({
  dataset,
  dashboardSummary,
  qualityScore,
  cleanedComparison,
  crossDatasetReport,
  scopeView,
  onScopeViewChange,
  onOpenComparisonDrawer,
}: DataDashboardHeaderProps) {
  const { t, formatNumber, formatBytes } = useI18n();
  const [showFormulaBreakdown, setShowFormulaBreakdown] = useState(false);

  // File extension & icon
  const isExcel = dataset.fileExtension === 'xlsx' || dataset.fileExtension === 'xls';

  // Quality score grade styling
  const score = qualityScore?.overallScore ?? 0;
  const grade = qualityScore?.grade ?? 'C';

  const getGradeColorClasses = (g: string) => {
    switch (g.toUpperCase()) {
      case 'A':
        return 'text-emerald-700 bg-emerald-50 border-emerald-200 dark:text-emerald-300 dark:bg-emerald-950/50 dark:border-emerald-800';
      case 'B':
        return 'text-teal-700 bg-teal-50 border-teal-200 dark:text-teal-300 dark:bg-teal-950/50 dark:border-teal-800';
      case 'C':
        return 'text-amber-700 bg-amber-50 border-amber-200 dark:text-amber-300 dark:bg-amber-950/50 dark:border-amber-800';
      case 'D':
      case 'F':
      default:
        return 'text-rose-700 bg-rose-50 border-rose-200 dark:text-rose-300 dark:bg-rose-950/50 dark:border-rose-800';
    }
  };

  const schemaStatus = dashboardSummary?.schemaDrift.status ?? 'inferred';
  const schemaBadgeVariant =
    schemaStatus === 'match' ? 'success' : schemaStatus === 'changed' ? 'warning' : 'neutral';

  return (
    <div className="space-y-4">
      {/* 1. Preserved File Metadata Strip */}
      <section
        aria-label="Preserved file metadata and provenance"
        className="glass-panel rounded-2xl p-4 sm:p-5 flex flex-wrap items-center justify-between gap-4"
      >
        <div className="flex items-center gap-3.5 min-w-0">
          <div className="p-2.5 rounded-xl bg-teal-50 dark:bg-teal-950/60 border border-teal-200/80 dark:border-teal-800/80 text-teal-700 dark:text-teal-300 shrink-0">
            {isExcel ? (
              <FileSpreadsheet className="h-5 w-5" aria-hidden="true" />
            ) : (
              <FileText className="h-5 w-5" aria-hidden="true" />
            )}
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="font-display text-lg sm:text-xl font-bold text-slate-900 dark:text-white truncate">
                {dataset.fileName}
              </h2>
              <span className="text-xs uppercase font-bold tracking-wider px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700">
                .{dataset.fileExtension}
              </span>
              <span className="inline-flex items-center gap-1 text-xs font-semibold px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                <Lock className="h-3 w-3" aria-hidden="true" />
                <span>{t('status.preservedReadOnly')}</span>
              </span>
            </div>
            <div className="flex items-center gap-3 mt-1 text-xs text-slate-600 dark:text-slate-400 flex-wrap tabular-nums">
              <span>{formatBytes(dataset.fileSizeBytes)}</span>
              <span>·</span>
              <span>{formatNumber(dataset.rows.length)} {t('kpi.totalRows').toLowerCase()}</span>
              <span>·</span>
              <span>{formatNumber(dataset.headers.length)} {t('kpi.totalColumns').toLowerCase()}</span>
              {dataset.sheetName && (
                <>
                  <span>·</span>
                  <span>Sheet: {dataset.sheetName}</span>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          <ChecksumChip sha256={dataset.sha256} />
          <StatusBadge
            status={schemaBadgeVariant}
            label={t('kpi.schemaStatus', { status: schemaStatus })}
            size="sm"
          />
          {onOpenComparisonDrawer && (
            <button
              type="button"
              onClick={onOpenComparisonDrawer}
              className="text-xs font-semibold px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition-colors cursor-pointer"
            >
              {t('kpi.compareSchema')}
            </button>
          )}
        </div>
      </section>

      {/* 2. Quality Score & Delta Highlights Card */}
      <section
        aria-label="Dataset quality score and dimension breakdown"
        className="glass-panel rounded-2xl p-5 sm:p-6 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div
              className={`flex flex-col items-center justify-center h-16 w-16 sm:h-18 sm:w-18 rounded-2xl border-2 font-display font-extrabold shadow-sm ${getGradeColorClasses(
                grade
              )}`}
            >
              <span className="text-2xl sm:text-3xl leading-none">{grade}</span>
              <span className="text-[11px] font-bold tracking-tight opacity-90 mt-0.5">
                {score}/100
              </span>
            </div>

            <div>
              <div className="flex items-center gap-2">
                <h3 className="font-display text-lg sm:text-xl font-bold text-slate-900 dark:text-white">
                  {t('kpi.qualityScore')}
                </h3>
                <StatusBadge
                  status={score >= 80 ? 'success' : 'warning'}
                  label={score >= 80 ? t('status.complete') : t('status.needsAttention')}
                  size="sm"
                />
              </div>
              <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 mt-0.5">
                Composite reproducible score based on completeness, validity, uniqueness, consistency, and conformity.
              </p>
            </div>
          </div>

          {/* Before/After Delta Pills */}
          {cleanedComparison && (
            <div className="flex items-center gap-2 flex-wrap">
              <div className="flex items-center gap-1.5 px-3 py-1 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/80 text-emerald-800 dark:text-emerald-300 text-xs font-semibold tabular-nums">
                <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  Cleaned: {cleanedComparison.reconciliation.cleanedRowCount.toLocaleString()} rows
                </span>
              </div>
              {cleanedComparison.reconciliation.quarantinedRowCount > 0 && (
                <div className="flex items-center gap-1.5 px-3 py-1 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/80 text-amber-800 dark:text-amber-300 text-xs font-semibold tabular-nums">
                  <ArrowDownRight className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>
                    Quarantined: {cleanedComparison.reconciliation.quarantinedRowCount.toLocaleString()} rows
                  </span>
                </div>
              )}
              {typeof cleanedComparison.overallScoreDelta?.absoluteDelta === 'number' && (
                <div className="flex items-center gap-1 px-3 py-1 rounded-xl bg-teal-50 dark:bg-teal-950/40 border border-teal-200 dark:border-teal-800/80 text-teal-800 dark:text-teal-300 text-xs font-bold tabular-nums">
                  <span>Score Delta:</span>
                  <span>
                    {cleanedComparison.overallScoreDelta.absoluteDelta >= 0 ? '+' : ''}
                    {cleanedComparison.overallScoreDelta.absoluteDelta.toFixed(1)} pts
                  </span>
                </div>
              )}
            </div>
          )}
        </div>

        {/* 5 Quality Dimension Progress Bars */}
        {qualityScore && (
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 pt-3 border-t border-slate-200/80 dark:border-slate-800">
            {qualityScore.dimensions.map((dim) => (
              <div key={dim.dimension} className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-700 dark:text-slate-300 capitalize">
                    {dim.dimension}
                  </span>
                  <span className="font-bold tabular-nums text-slate-900 dark:text-white">
                    {Math.round(dim.score)}%
                  </span>
                </div>
                <div className="w-full bg-slate-200 dark:bg-slate-700/80 h-2 rounded-full overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${
                      dim.score >= 80
                        ? 'bg-emerald-500'
                        : dim.score >= 60
                        ? 'bg-teal-500'
                        : dim.score >= 40
                        ? 'bg-amber-500'
                        : 'bg-rose-500'
                    }`}
                    style={{ width: `${Math.min(100, Math.max(0, dim.score))}%` }}
                  />
                </div>
                <div className="text-[11px] text-slate-600 dark:text-slate-300 truncate">
                  Weight: {Math.round(dim.weight * 100)}%
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Expandable Formula Explanation */}
        <div className="pt-2">
          <button
            type="button"
            onClick={() => setShowFormulaBreakdown((v) => !v)}
            className="flex items-center gap-1.5 text-xs font-semibold text-teal-700 dark:text-teal-300 hover:underline cursor-pointer"
          >
            {showFormulaBreakdown ? (
              <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>
              {showFormulaBreakdown ? 'Hide formula calculation breakdown' : 'View quality score formula & weights'}
            </span>
          </button>

          {showFormulaBreakdown && qualityScore && (
            <div className="mt-2.5 p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 text-xs text-slate-600 dark:text-slate-300 space-y-1.5 animate-glass-in">
              <p className="font-semibold text-slate-900 dark:text-white">
                Formula: Overall Score = Σ (Dimension Score × Dimension Weight)
              </p>
              <p>
                Weights applied: Completeness (25%), Validity (25%), Uniqueness (20%), Consistency (15%), Conformity (15%).
              </p>
              <p className="text-[11px] text-slate-600 dark:text-slate-300">
                Grade bands: A (≥ 90), B (80–89), C (70–79), D (60–69), F (&lt; 60). Zero randomness, cryptographic snapshot integrity verified.
              </p>
            </div>
          )}
        </div>
      </section>

      {/* 3. Segmented Scope Switcher */}
      <nav
        aria-label="Dataset scope view selector"
        className="flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700/80 overflow-x-auto"
      >
        <button
          type="button"
          onClick={() => onScopeViewChange('current_cleaned')}
          className={`flex items-center gap-2 px-4 py-2 rounded-lg text-xs sm:text-sm font-semibold transition-all cursor-pointer whitespace-nowrap tabular-nums ${
            scopeView === 'current_cleaned'
              ? 'bg-white dark:bg-slate-900 text-teal-900 dark:text-teal-200 shadow-sm'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
          }`}
        >
          <CheckCircle2 className="h-3.5 w-3.5 text-teal-600 dark:text-teal-400" aria-hidden="true" />
          <span>Current (Cleaned)</span>
          {cleanedComparison && (
            <span className="text-xs px-1.5 py-0.5 rounded-md bg-teal-100 dark:bg-teal-900/60 text-teal-800 dark:text-teal-300 font-bold">
              {cleanedComparison.reconciliation.cleanedRowCount.toLocaleString()}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => onScopeViewChange('original_preserved')}
          className={`flex items-center gap-2 px-4 py-2 rounded-lg text-xs sm:text-sm font-semibold transition-all cursor-pointer whitespace-nowrap tabular-nums ${
            scopeView === 'original_preserved'
              ? 'bg-white dark:bg-slate-900 text-teal-900 dark:text-teal-200 shadow-sm'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
          }`}
        >
          <Lock className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
          <span>Original (Preserved)</span>
          <span className="text-xs px-1.5 py-0.5 rounded-md bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-300 font-bold">
            {dataset.rows.length.toLocaleString()}
          </span>
        </button>

        <button
          type="button"
          onClick={() => onScopeViewChange('quarantined')}
          className={`flex items-center gap-2 px-4 py-2 rounded-lg text-xs sm:text-sm font-semibold transition-all cursor-pointer whitespace-nowrap tabular-nums ${
            scopeView === 'quarantined'
              ? 'bg-white dark:bg-slate-900 text-teal-900 dark:text-teal-200 shadow-sm'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
          }`}
        >
          <ShieldCheck className="h-3.5 w-3.5 text-amber-500" aria-hidden="true" />
          <span>Quarantined (Review Needed)</span>
          {cleanedComparison && (
            <span className="text-xs px-1.5 py-0.5 rounded-md bg-amber-100 dark:bg-amber-900/60 text-amber-800 dark:text-amber-300 font-bold">
              {cleanedComparison.reconciliation.quarantinedRowCount.toLocaleString()}
            </span>
          )}
        </button>
      </nav>
    </div>
  );
}
