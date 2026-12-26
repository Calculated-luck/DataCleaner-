import { useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronUp, Circle } from 'lucide-react';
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

function getStatusMeta(status: PipelineStageInfo['status']) {
  if (status === 'complete') {
    return {
      label: 'Done',
      ariaLabel: 'Complete',
      Icon: CheckCircle2,
      textClass: 'text-success',
      nodeClass: 'bg-success text-on-primary border-success',
    };
  }
  if (status === 'attention') {
    return {
      label: 'Attention',
      ariaLabel: 'Needs attention',
      Icon: AlertTriangle,
      textClass: 'text-attention',
      nodeClass: 'bg-attention text-on-primary border-attention',
    };
  }
  return {
    label: 'Pending',
    ariaLabel: 'Pending',
    Icon: Circle,
    textClass: 'text-text-muted',
    nodeClass: 'bg-surface text-text-muted border-border',
  };
}

export function PipelineStepper({ stages, activeTab, onSelectTab }: PipelineStepperProps) {
  const [mobileOpen, setMobileOpen] = useState(false);

  const completedCount = stages.filter((s) => s.status === 'complete').length;
  const totalCount = stages.length;
  const progressPct = totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 0;

  // Determine the current visible step label for mobile header
  const currentTabStages = stages.filter((s) => activeTab && STAGE_TO_TAB[s.stage] === activeTab);
  const currentStage =
    currentTabStages[0] ??
    stages.find((s) => s.status === 'attention') ??
    stages.find((s) => s.status !== 'complete') ??
    stages[stages.length - 1];

  return (
    <nav
      aria-label="10-stage cleaning pipeline"
      className="glass-panel rounded-2xl px-4 py-4 sm:px-6"
    >
      {/* Desktop: Single connected horizontal progress line with 10 steps */}
      <div className="hidden lg:block space-y-4">
        <div className="flex items-center justify-between gap-4">
          <p className="text-xs font-bold text-text-muted">
            Pipeline progress
          </p>
          <p className="text-xs font-mono font-semibold tabular-nums text-text-muted">
            {completedCount} / {totalCount} complete ({progressPct}%)
          </p>
        </div>

        <div className="relative">
          {/* Background track + completed fill running through step circles */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-[18px] left-[5%] right-[5%] h-[2px] bg-border"
          >
            <div
              className="h-full bg-success transition-[width] duration-300"
              style={{
                width: `${
                  totalCount > 1
                    ? Math.max(0, Math.min(100, ((completedCount - 1) / (totalCount - 1)) * 100))
                    : progressPct
                }%`,
              }}
            />
          </div>

          <ol className="relative grid grid-cols-10 gap-1">
            {stages.map((st) => {
              const targetTab = STAGE_TO_TAB[st.stage] || 'upload';
              const isCurrent = Boolean(activeTab && targetTab === activeTab);
              const meta = getStatusMeta(st.status);
              const StatusIcon = meta.Icon;
              const ariaLabel = `Stage ${st.stage}: ${st.title} — ${meta.ariaLabel}${isCurrent ? ' (current view)' : ''}`;

              return (
                <li key={st.stage} className="min-w-0">
                  <button
                    type="button"
                    onClick={() => onSelectTab(targetTab)}
                    aria-label={ariaLabel}
                    aria-current={isCurrent ? 'step' : undefined}
                    title={`${st.stage}. ${st.title} — ${st.description}`}
                    className={`group w-full flex flex-col items-center text-center gap-1.5 rounded-xl px-1 py-1.5 transition-colors cursor-pointer ${
                      isCurrent
                        ? 'bg-surface ring-1 ring-primary/50'
                        : 'hover:bg-surface'
                    }`}
                  >
                    <span
                      className={`relative z-10 flex h-8 w-8 items-center justify-center rounded-full border-2 text-xs font-mono font-bold tabular-nums transition-colors ${
                        isCurrent && st.status === 'pending'
                          ? 'bg-primary text-on-primary border-primary'
                          : meta.nodeClass
                      }`}
                    >
                      {st.stage}
                    </span>

                    <span
                      className={`w-full truncate text-xs leading-tight ${
                        isCurrent ? 'font-bold text-text' : 'font-semibold text-text-muted group-hover:text-text'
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
                  </button>
                </li>
              );
            })}
          </ol>
        </div>
      </div>

      {/* Mobile & Tablet: Compact progress bar with current step name + expandable list */}
      <div className="lg:hidden space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-semibold text-text-muted tabular-nums">
              Step {currentStage?.stage ?? 1} of {totalCount} · {completedCount} complete
            </p>
            <p className="font-display text-base font-bold text-text truncate">
              {currentStage?.title ?? 'Pipeline'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setMobileOpen((prev) => !prev)}
            aria-expanded={mobileOpen}
            aria-controls="mobile-pipeline-steps"
            aria-label={mobileOpen ? 'Collapse pipeline steps' : 'Expand all 10 pipeline steps'}
            className="inline-flex items-center gap-1.5 rounded-xl bg-surface border border-border px-3 py-1.5 text-xs font-bold text-text cursor-pointer whitespace-nowrap shrink-0"
          >
            <span>{mobileOpen ? 'Hide steps' : 'All steps'}</span>
            {mobileOpen ? (
              <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>
        </div>

        <div
          role="progressbar"
          aria-label="Pipeline completion progress"
          aria-valuemin={0}
          aria-valuemax={totalCount}
          aria-valuenow={completedCount}
          className="h-2 w-full rounded-full bg-surface border border-border overflow-hidden"
        >
          <div
            className="h-full bg-success transition-[width] duration-300"
            style={{ width: `${progressPct}%` }}
          />
        </div>

        {mobileOpen && (
          <ol
            id="mobile-pipeline-steps"
            className="pt-2 border-t border-border divide-y divide-border"
          >
            {stages.map((st) => {
              const targetTab = STAGE_TO_TAB[st.stage] || 'upload';
              const isCurrent = Boolean(activeTab && targetTab === activeTab);
              const meta = getStatusMeta(st.status);
              const StatusIcon = meta.Icon;
              const ariaLabel = `Stage ${st.stage}: ${st.title} — ${meta.ariaLabel}${isCurrent ? ' (current view)' : ''}`;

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
                    className={`w-full flex items-center justify-between gap-3 py-2.5 px-2.5 rounded-lg text-left transition-colors cursor-pointer ${
                      isCurrent ? 'bg-surface' : 'hover:bg-surface'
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
                      <span
                        className={`truncate text-sm ${
                          isCurrent ? 'font-bold text-text' : 'font-medium text-text-muted'
                        }`}
                      >
                        {st.title}
                      </span>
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
