import { useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Brain,
  Check,
  CheckCircle2,
  Clock,
  Eye,
  Lightbulb,
  Play,
  RotateCcw,
  Shield,
  ShieldAlert,
  Sparkles,
  TrendingUp,
  X,
} from 'lucide-react';
import type { DataInsightItem } from '../../utils/dataWorkspace';
import type { PreviewResult, RuleConfig, SafeExecutionResult } from '../../utils/rulesEngine';
import { AccessibleModal, StatusBadge } from './WorkspacePrimitives';

export interface RecommendationsAndInsightsPanelProps {
  insights: readonly DataInsightItem[];
  recommendations: readonly RuleConfig[];
  previewResult: PreviewResult | null;
  isPreviewRunning: boolean;
  isExecutingRules: boolean;
  onRunPreview: (rules: readonly RuleConfig[]) => Promise<PreviewResult | null>;
  onClearPreview: () => void;
  onApplyRules: (rules: readonly RuleConfig[]) => Promise<SafeExecutionResult | null>;
  className?: string;
}

export function RecommendationsAndInsightsPanel({
  insights,
  recommendations,
  previewResult,
  isPreviewRunning,
  isExecutingRules,
  onRunPreview,
  onClearPreview,
  onApplyRules,
  className = '',
}: RecommendationsAndInsightsPanelProps) {
  const [selectedRuleIds, setSelectedRuleIds] = useState<string[]>(() =>
    recommendations.map((r) => r.ruleId)
  );
  const [isPreviewModalOpen, setIsPreviewModalOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<'recommendations' | 'insights'>('recommendations');
  const [executionSuccessNotice, setExecutionSuccessNotice] = useState<string | null>(null);

  const toggleSelectRule = (ruleId: string) => {
    setSelectedRuleIds((prev) =>
      prev.includes(ruleId) ? prev.filter((id) => id !== ruleId) : [...prev, ruleId]
    );
  };

  const selectedRules = recommendations.filter((r) => selectedRuleIds.includes(r.ruleId));

  const handleTriggerPreview = async () => {
    if (selectedRules.length === 0) return;
    const res = await onRunPreview(selectedRules);
    if (res) {
      setIsPreviewModalOpen(true);
    }
  };

  const handleConfirmAndApply = async () => {
    if (selectedRules.length === 0 || !previewResult) return;
    const res = await onApplyRules(selectedRules);
    if (res && res.status === 'completed') {
      setIsPreviewModalOpen(false);
      setExecutionSuccessNotice(
        `Successfully applied ${selectedRules.length} rule${selectedRules.length === 1 ? '' : 's'} (${res.cleanedRowsCount} cleaned rows, ${res.quarantinedCount} quarantined).`
      );
    }
  };

  return (
    <section
      aria-label="Dataset Recommendations and AI Insights"
      className={`glass-panel rounded-3xl p-5 sm:p-7 space-y-6 ${className}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="font-display text-xl sm:text-2xl font-bold text-slate-900 dark:text-white">
              AI Insights & Safe Rule Recommendations
            </h2>
            <span className="text-xs px-2.5 py-0.5 rounded-full bg-teal-50 dark:bg-teal-950/60 text-teal-700 dark:text-teal-300 font-semibold border border-teal-200 dark:border-teal-800">
              Dry-Run Gated
            </span>
          </div>
          <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 mt-1">
            Deterministic rules and grounded insights generated from your dataset's shape. All rule applications require an explicit dry-run preview before execution.
          </p>
        </div>

        {/* Tab switch between Rule Recommendations and Grounded AI Insights */}
        <div className="flex items-center gap-1.5 p-1 rounded-xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700">
          <button
            type="button"
            onClick={() => setActiveTab('recommendations')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
              activeTab === 'recommendations'
                ? 'bg-white dark:bg-slate-900 text-teal-900 dark:text-teal-200 shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Lightbulb className="h-3.5 w-3.5 text-amber-500" aria-hidden="true" />
            <span>Rules ({recommendations.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('insights')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
              activeTab === 'insights'
                ? 'bg-white dark:bg-slate-900 text-teal-900 dark:text-teal-200 shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Brain className="h-3.5 w-3.5 text-teal-500" aria-hidden="true" />
            <span>AI Insights ({insights.length})</span>
          </button>
        </div>
      </div>

      {/* Execution Feedback Notification */}
      {executionSuccessNotice && (
        <div
          role="status"
          aria-live="polite"
          className="p-4 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-xs sm:text-sm text-emerald-900 dark:text-emerald-200 flex items-center justify-between gap-3 animate-glass-in"
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" aria-hidden="true" />
            <span>{executionSuccessNotice}</span>
          </div>
          <button
            type="button"
            onClick={() => setExecutionSuccessNotice(null)}
            className="p-1 rounded text-emerald-700 hover:text-emerald-900 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Main Tab Content */}
      {activeTab === 'recommendations' && (
        <div className="space-y-4">
          {/* Action bar for running dry-run preview */}
          <div className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700/80">
            <div className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 font-medium">
              <Shield className="h-4 w-4 text-teal-600 dark:text-teal-400" aria-hidden="true" />
              <span>
                {selectedRules.length} of {recommendations.length} recommended rules selected
              </span>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  setSelectedRuleIds(
                    selectedRuleIds.length === recommendations.length
                      ? []
                      : recommendations.map((r) => r.ruleId)
                  )
                }
                className="text-xs font-semibold text-teal-700 dark:text-teal-300 hover:underline cursor-pointer"
              >
                {selectedRuleIds.length === recommendations.length ? 'Deselect All' : 'Select All'}
              </button>

              <button
                type="button"
                disabled={selectedRules.length === 0 || isPreviewRunning}
                onClick={handleTriggerPreview}
                className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold text-white shadow-sm transition-all cursor-pointer ${
                  selectedRules.length > 0 && !isPreviewRunning
                    ? 'bg-teal-600 hover:bg-teal-700'
                    : 'bg-slate-400 dark:bg-slate-700 cursor-not-allowed opacity-60'
                }`}
              >
                <Eye className="h-4 w-4" aria-hidden="true" />
                <span>{isPreviewRunning ? 'Simulating Dry-Run...' : 'Dry-Run Preview'}</span>
              </button>
            </div>
          </div>

          {/* Recommendations List */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {recommendations.length === 0 ? (
              <div className="col-span-2 text-center py-8 text-xs text-slate-500">
                No automatic rule recommendations detected for this dataset.
              </div>
            ) : (
              recommendations.map((rule) => {
                const isSelected = selectedRuleIds.includes(rule.ruleId);
                return (
                  <div
                    key={rule.ruleId}
                    onClick={() => toggleSelectRule(rule.ruleId)}
                    className={`p-4 rounded-2xl border transition-all cursor-pointer text-left space-y-2.5 ${
                      isSelected
                        ? 'border-teal-500 bg-teal-50/40 dark:bg-teal-950/20 shadow-sm'
                        : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 bg-white dark:bg-slate-900/60'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleSelectRule(rule.ruleId)}
                          onClick={(e) => e.stopPropagation()}
                          className="h-4 w-4 rounded text-teal-600 focus:ring-teal-500 cursor-pointer"
                        />
                        <h4 className="font-bold text-sm text-slate-900 dark:text-white">
                          {rule.name ?? rule.ruleId}
                        </h4>
                      </div>
                      <span className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                        {rule.category}
                      </span>
                    </div>

                    <p className="text-xs text-slate-600 dark:text-slate-400">
                      {rule.description}
                    </p>

                    <div className="flex items-center gap-2 pt-1 text-[11px] text-slate-500 flex-wrap">
                      <span className="font-mono">
                        Scope: {rule.scope.datasetId ? 'dataset' : rule.scope.tenantId ? 'tenant' : 'global'}
                      </span>
                      <span>·</span>
                      <span className="font-mono">Priority: {rule.priority}</span>
                      {rule.targetFields && rule.targetFields.length > 0 && (
                        <>
                          <span>·</span>
                          <span className="font-mono truncate max-w-[150px]">
                            Col: {rule.targetFields.join(', ')}
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Grounded AI Data Insights */}
      {activeTab === 'insights' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {insights.length === 0 ? (
            <div className="col-span-2 text-center py-8 text-xs text-slate-500">
              No anomaly or hotspot insights identified.
            </div>
          ) : (
            insights.map((insight) => (
              <div
                key={insight.insightId}
                className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 space-y-2.5"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <Sparkles className="h-4 w-4 text-teal-500 shrink-0" aria-hidden="true" />
                    <h4 className="font-bold text-sm text-slate-900 dark:text-white">
                      {insight.title}
                    </h4>
                  </div>
                  <span className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded-full bg-teal-50 dark:bg-teal-950 text-teal-700 dark:text-teal-300 shrink-0">
                    {insight.category.replace(/_/g, ' ')}
                  </span>
                </div>

                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  {insight.rationale}
                </p>

                {insight.suggestedAction && (
                  <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700/60 text-xs text-slate-700 dark:text-slate-300 space-y-1">
                    <span className="font-semibold text-slate-900 dark:text-white block">
                      Suggested Remediation:
                    </span>
                    <p className="text-[11px] text-slate-500">
                      {insight.suggestedAction.label}
                      {insight.suggestedAction.targetColumn
                        ? ` on column "${insight.suggestedAction.targetColumn}"`
                        : ''}
                    </p>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {/* Dry-Run Approval Gating Modal */}
      <AccessibleModal
        isOpen={isPreviewModalOpen}
        onClose={() => {
          setIsPreviewModalOpen(false);
          onClearPreview();
        }}
        title="Dry-Run Preview Approval Gate"
        description="Review simulated rule transformations and PII-redacted sample diffs before committing."
        maxWidthClass="max-w-3xl"
        footer={
          <div className="flex items-center justify-between w-full">
            <span className="text-xs text-slate-500 font-medium">
              Atomic commit with cryptographic rollback protection.
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setIsPreviewModalOpen(false);
                  onClearPreview();
                }}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!previewResult || isExecutingRules}
                onClick={handleConfirmAndApply}
                className={`inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-xs font-semibold text-white shadow-sm cursor-pointer ${
                  previewResult && !isExecutingRules
                    ? 'bg-emerald-600 hover:bg-emerald-700'
                    : 'bg-slate-400 cursor-not-allowed opacity-60'
                }`}
              >
                <Check className="h-4 w-4" aria-hidden="true" />
                <span>{isExecutingRules ? 'Executing...' : 'Confirm & Apply Rules'}</span>
              </button>
            </div>
          </div>
        }
      >
        {previewResult && (
          <div className="space-y-4 text-xs">
            {/* Impact stats strip */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 tabular-nums">
              <div>
                <span className="text-slate-500 block">Evaluated Rows</span>
                <span className="font-bold text-slate-900 dark:text-white text-sm">
                  {previewResult.counts.rows.evaluated.toLocaleString()}
                </span>
              </div>
              <div>
                <span className="text-slate-500 block">Modified Rows</span>
                <span className="font-bold text-teal-600 dark:text-teal-400 text-sm">
                  {previewResult.counts.rows.modified.toLocaleString()}
                </span>
              </div>
              <div>
                <span className="text-slate-500 block">Unchanged Rows</span>
                <span className="font-bold text-slate-700 dark:text-slate-300 text-sm">
                  {previewResult.counts.rows.unchanged.toLocaleString()}
                </span>
              </div>
              <div>
                <span className="text-slate-500 block">Duration</span>
                <span className="font-bold text-slate-900 dark:text-white text-sm">
                  {previewResult.durationMs.toFixed(1)} ms
                </span>
              </div>
            </div>

            {/* Truncation warning if sample cap was reached */}
            {previewResult.truncated && (
              <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200 flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" aria-hidden="true" />
                <span>{previewResult.truncationReasons.join(' ')}</span>
              </div>
            )}

            {/* Masked Sample Diffs Table */}
            <div className="space-y-2">
              <h4 className="font-bold text-slate-900 dark:text-white">
                Simulated Transformation Diffs (PII-Masked)
              </h4>

              {previewResult.aggregateSamples.length === 0 ? (
                <div className="text-center py-6 text-slate-500">
                  No cells modified in the sampled rows. Rules passed cleanly without mutation.
                </div>
              ) : (
                <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-x-auto max-h-60">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead className="bg-slate-100 dark:bg-slate-800/80 sticky top-0">
                      <tr>
                        <th className="py-2 px-3 font-bold">Row</th>
                        <th className="py-2 px-3 font-bold">Column</th>
                        <th className="py-2 px-3 font-bold">Before Value</th>
                        <th className="py-2 px-3 font-bold">After Value</th>
                        <th className="py-2 px-3 font-bold">Reason</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800 font-mono">
                      {previewResult.aggregateSamples.map((sample, sIdx) => (
                        <tr
                          key={`${sample.sourceRow}-${sample.column}-${sIdx}`}
                          className="hover:bg-slate-50 dark:hover:bg-slate-800/40"
                        >
                          <td className="py-1.5 px-3 font-sans text-slate-500">
                            #{sample.sourceRow}
                          </td>
                          <td className="py-1.5 px-3 font-semibold text-slate-900 dark:text-white font-sans">
                            {sample.column}
                          </td>
                          <td className="py-1.5 px-3 text-rose-600 dark:text-rose-400 bg-rose-50/50 dark:bg-rose-950/20">
                            {sample.beforeValue || '<empty>'}
                          </td>
                          <td className="py-1.5 px-3 text-emerald-600 dark:text-emerald-400 bg-emerald-50/50 dark:bg-emerald-950/20">
                            {sample.afterValue || '<empty>'}
                          </td>
                          <td className="py-1.5 px-3 font-sans text-slate-600 dark:text-slate-400">
                            {sample.reason ?? sample.status}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}
      </AccessibleModal>
    </section>
  );
}
