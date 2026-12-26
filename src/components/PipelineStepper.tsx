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
              className={`g-hover-ring g-hover-ring-sm group flex items-center gap-2 rounded-xl px-2.5 py-2 text-left transition-all duration-150 cursor-pointer border ${
                isComplete
                  ? 'bg-[#34A853]/12 border-[#34A853]/28 dark:bg-[#34A853]/16 dark:border-[#81c995]/28 text-slate-950 dark:text-slate-50 hover:bg-[#34A853]/18'
                  : isAttention
                  ? 'bg-[#FBBC05]/16 border-[#FBBC05]/40 dark:bg-[#FBBC05]/16 dark:border-[#FBBC05]/35 text-slate-950 dark:text-slate-50 hover:bg-[#FBBC05]/24'
                  : 'bg-white/35 dark:bg-slate-900/35 border-slate-900/10 dark:border-slate-100/12 text-slate-600 dark:text-slate-400 hover:bg-white/60 dark:hover:bg-slate-800/55'
              }`}
              title={`${st.stage}. ${st.title} — ${st.description}`}
            >
              <span
                className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-[11px] font-mono font-semibold tabular-nums ${
                  isComplete
                    ? 'bg-[#34A853] text-white'
                    : isAttention
                    ? 'bg-[#FBBC05] text-slate-950'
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
