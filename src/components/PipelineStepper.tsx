import { useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronUp, Circle } from 'lucide-react';
import { useI18n } from '../i18n/I18nContext';
import type { PipelineStageInfo, WorkspaceTab } from '../types/pipeline';

interface PipelineStepperProps {
  stages: PipelineStageInfo[];
  activeTab?: WorkspaceTab;
  onSelectTab: (tab: WorkspaceTab) => void;
}

const STAGE_TO_TAB: Record<number, WorkspaceTab> = {
  1: 'upload',
  2: 'upload',
  3: 'upload',
  4: 'profile',
  5: 'profile',
  6: 'profile',
  7: 'rules',
  8: 'data',
  9: 'audit',
  10: 'export',
};

function getConnectorClass(left: PipelineStageInfo['status'], right: PipelineStageInfo['status']) {
  if (left === 'complete' && right === 'complete') return 'bg-success';
  if (left === 'attention' || right === 'attention') return 'bg-attention';
  return 'bg-border';
}

export function PipelineStepper({ stages, activeTab, onSelectTab }: PipelineStepperProps) {
  const { t, formatNumber, formatPercent } = useI18n();
  const [mobileOpen, setMobileOpen] = useState(false);

  const getStatusMeta = (status: PipelineStageInfo['status']) => {
    if (status === 'complete') {
      return {
        label: t('status.complete'),
        ariaLabel: t('status.complete'),
        Icon: CheckCircle2,
        textClass: 'text-success',
        nodeClass: 'bg-success text-on-primary border-success',
        segmentClass: 'bg-success',
      };
    }
    if (status === 'attention') {
      return {
        label: t('status.attention'),
        ariaLabel: t('status.needsAttention'),
        Icon: AlertTriangle,
        textClass: 'text-attention',
        nodeClass: 'bg-attention text-on-primary border-attention',
        segmentClass: 'bg-attention',
      };
    }
    return {
      label: t('status.pending'),
      ariaLabel: t('status.pending'),
      Icon: Circle,
      textClass: 'text-text-muted',
      nodeClass: 'bg-surface-raised text-text-muted border-border',
      segmentClass: 'bg-border',
    };
  };

  const totalCount = stages.length;
  const completedCount = stages.filter((s) => s.status === 'complete').length;
  const attentionCount = stages.filter((s) => s.status === 'attention').length;
  const progressPct = totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 0;

  const currentTabStages = stages.filter((s) => activeTab && STAGE_TO_TAB[s.stage] === activeTab);
  const currentStage =
    currentTabStages[0] ??
    stages.find((s) => s.status === 'attention') ??
    stages.find((s) => s.status !== 'complete') ??
    stages[stages.length - 1];

  const progressSummary =
    attentionCount > 0
      ? t(
          attentionCount === 1 ? 'stepper.progressAttention' : 'stepper.progressAttentionPlural',
          {
            completed: formatNumber(completedCount),
            total: formatNumber(totalCount),
            attention: formatNumber(attentionCount),
          }
        )
      : t('stepper.progressSimple', {
          completed: formatNumber(completedCount),
          total: formatNumber(totalCount),
        });

  return (
    <nav
      aria-label={t('stepper.navAria')}
      className="glass-panel rounded-2xl px-4 py-4 sm:px-6"
    >
      {/* Desktop: Single connected horizontal progress line with 10 steps */}
      <div className="hidden lg:block space-y-3">
        <div className="flex items-center justify-between gap-4">
          <p className="text-xs font-bold text-text">
            {t('stepper.title')}
            {currentTabStages.length > 0 && (
              <span className="ml-2 font-medium text-text-muted">
                ·{' '}
                {currentTabStages.length === 1
                  ? t('stepper.viewingStage', { stage: formatNumber(currentTabStages[0].stage) })
                  : t('stepper.viewingStages', {
                      start: formatNumber(currentTabStages[0].stage),
                      end: formatNumber(currentTabStages[currentTabStages.length - 1].stage),
                    })}
              </span>
            )}
          </p>
          <p className="text-xs font-mono font-semibold tabular-nums text-text-muted">
            {progressSummary} ({formatPercent(progressPct, 0)})
          </p>
        </div>

        <ol className="grid grid-cols-10">
          {stages.map((st, idx) => {
            const targetTab = STAGE_TO_TAB[st.stage] || 'upload';
            const isCurrent = Boolean(activeTab && targetTab === activeTab);
            const meta = getStatusMeta(st.status);
            const StatusIcon = meta.Icon;
            const prevStage = idx > 0 ? stages[idx - 1] : undefined;
            const nextStage = idx < totalCount - 1 ? stages[idx + 1] : undefined;

            const ariaLabel = t(
              isCurrent ? 'stepper.stageAriaCurrent' : 'stepper.stageAria',
              {
                stage: formatNumber(st.stage),
                total: formatNumber(totalCount),
                title: st.title,
                status: meta.ariaLabel,
              }
            );

            return (
              <li key={st.stage} className="relative min-w-0">
                {prevStage && (
                  <span
                    aria-hidden="true"
                    className={`pointer-events-none absolute left-0 right-1/2 top-[24px] h-[2px] ${getConnectorClass(prevStage.status, st.status)}`}
                  />
                )}
                {nextStage && (
                  <span
                    aria-hidden="true"
                    className={`pointer-events-none absolute left-1/2 right-0 top-[24px] h-[2px] ${getConnectorClass(st.status, nextStage.status)}`}
                  />
                )}

                <button
                  type="button"
                  onClick={() => onSelectTab(targetTab)}
                  aria-label={ariaLabel}
                  aria-current={isCurrent ? 'step' : undefined}
                  title={`${st.stage}. ${st.title} — ${st.description}`}
                  className={`group relative z-10 w-full flex flex-col items-center text-center gap-1.5 rounded-xl px-1 py-2 transition-colors cursor-pointer ${
                    isCurrent
                      ? 'bg-primary/5 border border-primary/50'
                      : 'border border-transparent hover:bg-surface/60'
                  }`}
                >
                  <span
                    className={`relative z-10 flex h-8 w-8 items-center justify-center rounded-full border-2 text-xs font-mono font-bold tabular-nums transition-colors ${
                      isCurrent && st.status === 'pending'
                        ? 'bg-primary text-on-primary border-primary'
                        : meta.nodeClass
                    } ${isCurrent ? 'ring-2 ring-primary/30 ring-offset-2 ring-offset-surface' : ''}`}
                  >
                    {st.stage}
                  </span>

                  <span
                    className={`w-full truncate px-1 text-xs leading-tight ${
                      isCurrent
                        ? 'font-bold text-text'
                        : 'font-semibold text-text-muted group-hover:text-text'
                    }`}
                  >
                    {st.shortTitle}
                  </span>

                  <span
                    className={`inline-flex items-center gap-1 text-[11px] font-semibold leading-none whitespace-nowrap ${meta.textClass}`}
                  >
                    <StatusIcon className="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span>{meta.label}</span>
                  </span>

                  {isCurrent && (
                    <span
                      aria-hidden="true"
                      className="mt-0.5 h-0.5 w-6 rounded-full bg-primary"
                    />
                  )}
                </button>
              </li>
            );
          })}
        </ol>
      </div>

      {/* Mobile & Tablet: Progress bar with current step name + expandable list */}
      <div className="lg:hidden space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-semibold text-text-muted tabular-nums">
              {t('stepper.stepOf', {
                current: formatNumber(currentStage?.stage ?? 1),
                total: formatNumber(totalCount),
              })}{' '}
              · {progressSummary}
            </p>
            <p className="font-display text-base font-bold text-text truncate">
              {currentStage?.title ?? t('stepper.title')}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setMobileOpen((prev) => !prev)}
            aria-expanded={mobileOpen}
            aria-controls="mobile-pipeline-steps"
            aria-label={mobileOpen ? t('stepper.collapseAria') : t('stepper.expandAria')}
            className="inline-flex items-center gap-1.5 rounded-xl bg-surface border border-border px-3 py-1.5 text-xs font-bold text-text cursor-pointer whitespace-nowrap shrink-0 hover:bg-surface-raised"
          >
            <span>{mobileOpen ? t('stepper.hideSteps') : t('stepper.allSteps')}</span>
            {mobileOpen ? (
              <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>
        </div>

        <div
          role="progressbar"
          aria-label={t('stepper.progressBarAria')}
          aria-valuemin={0}
          aria-valuemax={totalCount}
          aria-valuenow={completedCount}
          aria-valuetext={`${progressSummary} (${formatPercent(progressPct, 0)})`}
          className="h-2.5 w-full rounded-full bg-surface border border-border overflow-hidden"
        >
          <div
            className="h-full bg-success transition-[width] duration-300"
            style={{ width: `${progressPct}%` }}
          />
        </div>

        {mobileOpen && (
          <ol
            id="mobile-pipeline-steps"
            aria-label={t('stepper.navAria')}
            className="pt-2 border-t border-border space-y-1"
          >
            {stages.map((st) => {
              const targetTab = STAGE_TO_TAB[st.stage] || 'upload';
              const isCurrent = Boolean(activeTab && targetTab === activeTab);
              const meta = getStatusMeta(st.status);
              const StatusIcon = meta.Icon;
              const ariaLabel = t(
                isCurrent ? 'stepper.stageAriaCurrent' : 'stepper.stageAria',
                {
                  stage: formatNumber(st.stage),
                  total: formatNumber(totalCount),
                  title: st.title,
                  status: meta.ariaLabel,
                }
              );

              return (
                <li key={st.stage}>
                  <button
                    type="button"
                    onClick={() => {
                      onSelectTab(targetTab);
                      setMobileOpen(false);
                    }}
                    aria-label={ariaLabel}
                    aria-current={isCurrent ? 'step' : undefined}
                    className={`w-full flex items-center justify-between gap-3 py-2.5 px-3 rounded-xl text-left transition-colors cursor-pointer border ${
                      isCurrent
                        ? 'bg-surface border-primary/50'
                        : 'border-transparent hover:bg-surface'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-[11px] font-mono font-bold tabular-nums ${
                          isCurrent && st.status === 'pending'
                            ? 'bg-primary text-on-primary border-primary'
                            : meta.nodeClass
                        }`}
                      >
                        {st.stage}
                      </span>
                      <div className="min-w-0">
                        <span
                          className={`block truncate text-sm ${
                            isCurrent ? 'font-bold text-text' : 'font-medium text-text-muted'
                          }`}
                        >
                          {st.title}
                        </span>
                        {isCurrent && (
                          <span className="block text-[11px] font-semibold text-primary">
                            {t('stepper.currentTab')}
                          </span>
                        )}
                      </div>
                    </div>

                    <span
                      className={`inline-flex items-center gap-1 text-xs font-semibold shrink-0 whitespace-nowrap ${meta.textClass}`}
                    >
                      <StatusIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>{meta.label}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </nav>
  );
}
