import { Check } from 'lucide-react';
import type { PipelineStageInfo, WorkspaceTab } from '../types/pipeline';

interface PipelineStepperProps {
  stages: PipelineStageInfo[];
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

export function PipelineStepper({ stages, onSelectTab }: PipelineStepperProps) {
  return (
    <section
      aria-label="10-stage cleaning pipeline"
      className="glass-panel rounded-2xl px-4 py-3.5 sm:px-5"
    >
      <div className="flex items-center justify-between gap-4 mb-2.5">
        <h2 className="text-xs font-semibold text-slate-600 dark:text-slate-300">
          End-to-end 10-stage pipeline
        </h2>
        <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
          {stages.filter((s) => s.status === 'complete').length} / {stages.length} complete
        </span>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-5 lg:grid-cols-10 gap-1.5">
        {stages.map((st) => {
          const isComplete = st.status === 'complete';
          const isAttention = st.status === 'attention';
          return (
            <button
              key={st.stage}
              type="button"
              onClick={() => onSelectTab(STAGE_TO_TAB[st.stage] || 'upload')}
              className={`group flex items-center gap-2 rounded-xl px-2.5 py-2 text-left transition-all duration-150 cursor-pointer border ${
                isComplete
                  ? 'bg-teal-500/12 border-teal-600/25 dark:bg-teal-400/14 dark:border-teal-300/25 text-slate-900 dark:text-slate-50 hover:bg-teal-500/20'
                  : isAttention
                  ? 'bg-amber-500/12 border-amber-600/30 dark:bg-amber-400/14 dark:border-amber-300/30 text-slate-900 dark:text-slate-50 hover:bg-amber-500/20'
                  : 'bg-white/30 dark:bg-slate-900/30 border-slate-900/8 dark:border-slate-100/10 text-slate-600 dark:text-slate-400 hover:bg-white/55 dark:hover:bg-slate-800/50'
              }`}
              title={`${st.stage}. ${st.title} — ${st.description}`}
            >
              <span
                className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-[11px] font-mono font-semibold tabular-nums ${
                  isComplete
                    ? 'bg-teal-600 text-white dark:bg-teal-400 dark:text-slate-950'
                    : isAttention
                    ? 'bg-amber-500 text-slate-950'
                    : 'bg-slate-900/10 dark:bg-white/10 text-slate-700 dark:text-slate-300'
                }`}
              >
                {isComplete ? <Check className="h-3 w-3 stroke-[2.5]" /> : st.stage}
              </span>
              <span className="truncate text-xs font-semibold leading-none whitespace-nowrap">
                {st.shortTitle}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
