import { ArrowRight } from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { DatasetProfile, WorkspaceTab } from '../types/pipeline';

interface HeroOverviewPageProps {
  isDark: boolean;
  beforeProfile: DatasetProfile | null;
  afterProfile: DatasetProfile | null;
  rowSplitCounts: { cleaned: number; override: number; quarantined: number; excluded: number };
  onNavigate: (tab: WorkspaceTab) => void;
}

const QUALITY_CURVE_DATA = [
  { stage: 'Raw', clean: 20, issues: 80 },
  { stage: 'Validate', clean: 34, issues: 66 },
  { stage: 'Profile', clean: 46, issues: 54 },
  { stage: 'Schema', clean: 62, issues: 38 },
  { stage: 'Rules', clean: 79, issues: 21 },
  { stage: 'Quarantine', clean: 92, issues: 8 },
  { stage: 'Verified', clean: 100, issues: 0 },
];

const PRODUCT_PILLARS = [
  {
    index: '01.',
    colorClass: 'text-[#4285F4]',
    title: 'Quarantine first',
    detail: 'Ambiguous records are isolated with reason codes, never silently dropped.',
  },
  {
    index: '02.',
    colorClass: 'text-[#34A853]',
    title: 'Row-level provenance',
    detail: 'Every edit traces back to its unaltered source row with SHA-256 proof.',
  },
  {
    index: '03.',
    colorClass: 'text-[#d99b00] dark:text-[#FBBC05]',
    title: 'Repeatable runs',
    detail: 'Same input and rule version always produce identical, comparable outputs.',
  },
];

export function HeroOverviewPage({
  isDark,
  beforeProfile,
  afterProfile,
  rowSplitCounts,
  onNavigate,
}: HeroOverviewPageProps) {
  const axisColor = isDark ? '#cad5e8' : '#334155';
  const gridColor = isDark ? 'rgba(226, 238, 255, 0.11)' : 'rgba(15, 23, 42, 0.08)';
  const tooltipBg = isDark ? 'rgba(12, 17, 28, 0.94)' : 'rgba(255, 255, 255, 0.96)';
  const tooltipBorder = isDark ? 'rgba(226, 238, 255, 0.18)' : 'rgba(15, 23, 42, 0.12)';

  const beforePct = beforeProfile ? beforeProfile.completenessPct : 85;
  const afterPct = afterProfile ? afterProfile.completenessPct : 100;
  const totalRows =
    rowSplitCounts.cleaned +
    rowSplitCounts.override +
    rowSplitCounts.quarantined +
    rowSplitCounts.excluded;

  return (
    <div className="space-y-10 sm:space-y-14 py-4 sm:py-8 animate-glass-in">
      {/* Bold Minimal Hero Split */}
      <section className="grid lg:grid-cols-12 gap-8 lg:gap-10 items-stretch">
        {/* Left Copy Column */}
        <div className="lg:col-span-6 flex flex-col justify-center gap-7 sm:gap-8">
          <p className="text-sm sm:text-base font-bold text-[#1a73e8] dark:text-[#8ab4f8] tracking-wide">
            CleanData · Public Dataset Pipeline
          </p>

          <h1 className="font-display text-5xl sm:text-6xl xl:text-[4.9rem] font-extrabold leading-[0.98] tracking-tight text-slate-950 dark:text-white">
            Clean data.{' '}
            <span className="prism-text">Zero guesswork.</span>
          </h1>

          <p className="text-lg sm:text-2xl leading-relaxed text-slate-700 dark:text-slate-200 max-w-xl font-medium">
            Transform messy CSV and Excel files into verified, audit-ready datasets—with full provenance for every single row.
          </p>

          <div className="flex flex-wrap items-center gap-4 pt-1">
            <button
              type="button"
              onClick={() => onNavigate('upload')}
              className="g-hover-ring inline-flex items-center gap-2.5 rounded-2xl bg-slate-950 hover:bg-slate-900 dark:bg-white dark:hover:bg-slate-100 px-7 py-4 text-base font-bold text-white dark:text-slate-950 shadow-lg shadow-slate-950/15 dark:shadow-black/30 transition-all duration-150 cursor-pointer whitespace-nowrap"
            >
              <span>Open workspace</span>
              <ArrowRight className="h-5 w-5 stroke-[2.5]" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => onNavigate('profile')}
              className="g-hover-ring glass-subtle inline-flex items-center gap-2 rounded-2xl px-6 py-4 text-base font-bold text-slate-950 dark:text-white hover:bg-white/80 dark:hover:bg-slate-800/80 transition-all duration-150 cursor-pointer whitespace-nowrap"
            >
              <span>View profile</span>
            </button>
          </div>

          <div className="pt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm font-semibold text-slate-600 dark:text-slate-300">
            <span>10 stages</span>
            <span aria-hidden="true">·</span>
            <span>SHA-256 verified</span>
            <span aria-hidden="true">·</span>
            <span>No silent deletes</span>
          </div>
        </div>

        {/* Right Hero Data Chart Visual */}
        <div className="g-hover-ring lg:col-span-6 glass-panel rounded-[2rem] p-6 sm:p-8 flex flex-col justify-between gap-6">
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <div>
              <h2 className="font-display text-2xl sm:text-3xl font-extrabold text-slate-950 dark:text-white tracking-tight">
                Data quality trajectory
              </h2>
              <p className="text-sm text-slate-600 dark:text-slate-300">
                Verified records rise as unresolved anomalies drop.
              </p>
            </div>
            <div className="flex items-center gap-4 text-xs font-bold">
              <span className="text-[#1a73e8] dark:text-[#8ab4f8]">Verified %</span>
              <span className="text-[#d93025] dark:text-[#f28b82]">Unresolved %</span>
            </div>
          </div>

          <div className="h-[290px] sm:h-[330px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart
                data={QUALITY_CURVE_DATA}
                margin={{ top: 10, right: 12, left: -16, bottom: 4 }}
              >
                <defs>
                  <linearGradient id="heroPrismCleanGrad" x1="0" y1="0" x2="1" y2="0">
                    <stop offset="0%" stopColor="#4285F4" stopOpacity={0.42} />
                    <stop offset="100%" stopColor="#34A853" stopOpacity={0.42} />
                  </linearGradient>
                  <linearGradient id="heroPrismIssuesGrad" x1="0" y1="0" x2="1" y2="0">
                    <stop offset="0%" stopColor="#EA4335" stopOpacity={0.34} />
                    <stop offset="100%" stopColor="#FBBC05" stopOpacity={0.28} />
                  </linearGradient>
                  <linearGradient id="heroCleanStroke" x1="0" y1="0" x2="1" y2="0">
                    <stop offset="0%" stopColor="#4285F4" />
                    <stop offset="100%" stopColor="#34A853" />
                  </linearGradient>
                  <linearGradient id="heroIssueStroke" x1="0" y1="0" x2="1" y2="0">
                    <stop offset="0%" stopColor="#EA4335" />
                    <stop offset="100%" stopColor="#FBBC05" />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke={gridColor} vertical={false} />
                <XAxis dataKey="stage" tick={{ fill: axisColor, fontSize: 12, fontWeight: 600 }} />
                <YAxis domain={[0, 100]} unit="%" tick={{ fill: axisColor, fontSize: 12 }} />
                <Tooltip
                  formatter={(value, name) => [
                    `${value}%`,
                    name === 'clean' ? 'Verified quality' : 'Unresolved issues',
                  ]}
                  contentStyle={{
                    backgroundColor: tooltipBg,
                    border: `1px solid ${tooltipBorder}`,
                    borderRadius: '14px',
                    color: isDark ? '#f5f8ff' : '#0f172a',
                    fontSize: '13px',
                    fontWeight: 600,
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="issues"
                  stroke="url(#heroIssueStroke)"
                  strokeWidth={3}
                  fill="url(#heroPrismIssuesGrad)"
                />
                <Area
                  type="monotone"
                  dataKey="clean"
                  stroke="url(#heroCleanStroke)"
                  strokeWidth={3.5}
                  fill="url(#heroPrismCleanGrad)"
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>

          {/* Minimal Live Snapshot Footer inside Hero Visual */}
          <div className="grid grid-cols-3 gap-4 pt-4 border-t border-slate-900/12 dark:border-white/14 tabular-nums">
            <div>
              <p className="text-xs font-semibold text-slate-600 dark:text-slate-400">Raw completeness</p>
              <p className="font-display text-2xl sm:text-3xl font-extrabold text-slate-950 dark:text-white">
                {beforePct.toFixed(0)}%
              </p>
            </div>
            <div>
              <p className="text-xs font-semibold text-slate-600 dark:text-slate-400">Cleaned output</p>
              <p className="font-display text-2xl sm:text-3xl font-extrabold text-[#188038] dark:text-[#81c995]">
                {afterPct.toFixed(0)}%
              </p>
            </div>
            <div>
              <p className="text-xs font-semibold text-slate-600 dark:text-slate-400">Loaded rows</p>
              <p className="font-display text-2xl sm:text-3xl font-extrabold text-[#1a73e8] dark:text-[#8ab4f8]">
                {totalRows || 5}
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Minimal 3-Pillar Product Review Strip */}
      <section className="grid md:grid-cols-3 gap-5">
        {PRODUCT_PILLARS.map((pillar) => (
          <div
            key={pillar.title}
            className="g-hover-ring glass-panel rounded-3xl p-7 sm:p-8 space-y-2.5 transition-transform duration-150 hover:-translate-y-0.5"
          >
            <p className={`font-mono text-sm font-bold ${pillar.colorClass}`}>
              {pillar.index}
            </p>
            <h3 className="font-display text-2xl font-extrabold text-slate-950 dark:text-white tracking-tight">
              {pillar.title}
            </h3>
            <p className="text-base leading-relaxed text-slate-600 dark:text-slate-300">
              {pillar.detail}
            </p>
          </div>
        ))}
      </section>
    </div>
  );
}
