import { ArrowRight, GitCompareArrows, Play, RotateCcw } from 'lucide-react';
import type {
  CleaningRuleConfig,
  DateDisambiguation,
  PipelineRunSummary,
} from '../types/pipeline';

interface RulesViewProps {
  headers: string[];
  rules: CleaningRuleConfig;
  latestRun: PipelineRunSummary | null;
  onUpdateRules: (patch: Partial<CleaningRuleConfig>) => void;
  onResetSafeDefaults: () => void;
  onRunPipeline: () => void;
  onProceedToData: () => void;
}

interface RuleToggleItem {
  key: keyof Pick<
    CleaningRuleConfig,
    | 'trimWhitespace'
    | 'normalizeNullTokens'
    | 'normalizeTextCasing'
    | 'parseUnambiguousDates'
    | 'deduplicateExactRows'
    | 'quarantineDuplicateKeys'
    | 'quarantineMissingRequired'
    | 'quarantineOutOfRange'
    | 'quarantineMissingOptional'
  >;
  title: string;
  description: string;
  tag: string;
}

const SAFE_RULES: RuleToggleItem[] = [
  {
    key: 'trimWhitespace',
    title: 'Trim leading & trailing spaces',
    description: 'Removes invisible surrounding spaces like "  Bhopal  " → "Bhopal" with audit logging.',
    tag: 'Safe transform',
  },
  {
    key: 'normalizeNullTokens',
    title: 'Standardize null placeholder tokens',
    description: 'Converts NULL, N/A, ??, NaN, and missing markers into canonical empty values.',
    tag: 'Safe transform',
  },
  {
    key: 'normalizeTextCasing',
    title: 'Normalize inconsistent text casing',
    description: 'Applies each column’s schema casing rule (e.g., "indore" → "Indore", "pune" → "Pune").',
    tag: 'Safe transform',
  },
  {
    key: 'parseUnambiguousDates',
    title: 'Parse unambiguous dates to ISO 8601',
    description: 'Normalizes clear dates like "13-Feb-26" → "2026-02-13". Ambiguous dates follow the policy below.',
    tag: 'Safe transform',
  },
  {
    key: 'deduplicateExactRows',
    title: 'Deduplicate exact duplicate rows',
    description: 'Keeps the first occurrence and logs removed exact duplicates. Original file stays untouched.',
    tag: 'Safe transform',
  },
  {
    key: 'quarantineDuplicateKeys',
    title: 'Quarantine conflicting duplicate IDs',
    description: 'Rows sharing the same primary key with different values are never deleted—sent to Quarantine.',
    tag: 'Quarantine gate',
  },
  {
    key: 'quarantineMissingRequired',
    title: 'Quarantine missing required fields',
    description: 'Prevents incomplete records (such as missing city) from entering cleaned analysis output.',
    tag: 'Quarantine gate',
  },
  {
    key: 'quarantineOutOfRange',
    title: 'Quarantine out-of-range numeric values',
    description: 'Flags negative or invalid bounds (such as quantity = -4) for human decision.',
    tag: 'Quarantine gate',
  },
  {
    key: 'quarantineMissingOptional',
    title: 'Quarantine missing optional fields',
    description: 'Off by default. Enable for strict datasets where every cell must be populated.',
    tag: 'Strict option',
  },
];

const DATE_POLICIES: Array<{ value: DateDisambiguation; title: string; detail: string }> = [
  {
    value: 'strict_quarantine',
    title: 'Quarantine ambiguous dates (Recommended)',
    detail: 'Dates like 03/04/2026 are sent to Quarantine instead of guessing.',
  },
  {
    value: 'dmy',
    title: 'Assume Day-First (DD/MM/YYYY)',
    detail: 'Parses 03/04/2026 deterministically as 2026-04-03 and logs the rule.',
  },
  {
    value: 'mdy',
    title: 'Assume Month-First (MM/DD/YYYY)',
    detail: 'Parses 03/04/2026 deterministically as 2026-03-04 and logs the rule.',
  },
];

export function RulesView({
  headers,
  rules,
  latestRun,
  onUpdateRules,
  onResetSafeDefaults,
  onRunPipeline,
  onProceedToData,
}: RulesViewProps) {
  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <p className="text-sm font-semibold text-teal-700 dark:text-teal-300">
            Stage 7 · Explicit, versioned rule engine
          </p>
          <h1 className="font-display text-3xl sm:text-4xl font-extrabold tracking-tight text-slate-950 dark:text-white">
            Safe cleaning rules
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            Same input + same rule version produces identical outputs, verified by fingerprint.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={onResetSafeDefaults}
            className="glass-subtle inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold text-slate-900 dark:text-white hover:bg-white/75 dark:hover:bg-slate-800/75 transition-colors cursor-pointer whitespace-nowrap"
          >
            <RotateCcw className="h-4 w-4" aria-hidden="true" />
            <span>Safe defaults</span>
          </button>
          <button
            type="button"
            onClick={onRunPipeline}
            className="inline-flex items-center gap-2 rounded-xl bg-teal-600 hover:bg-teal-700 dark:bg-teal-400 dark:hover:bg-teal-300 px-5 py-2.5 text-sm font-bold text-white dark:text-slate-950 transition-colors cursor-pointer whitespace-nowrap"
          >
            <Play className="h-4 w-4" aria-hidden="true" />
            <span>Run &amp; record snapshot</span>
          </button>
        </div>
      </div>

      {/* Rule Version & Primary Key Config */}
      <section className="glass-panel rounded-3xl p-6 sm:p-7 grid md:grid-cols-3 gap-5">
        <label className="space-y-1.5">
          <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">
            Rule version ID
          </span>
          <input
            type="text"
            value={rules.version}
            onChange={(e) => onUpdateRules({ version: e.target.value })}
            className="glass-subtle w-full rounded-xl px-3.5 py-2.5 font-mono text-sm font-semibold text-slate-950 dark:text-white focus:outline-2 focus:outline-teal-500"
          />
        </label>
        <label className="space-y-1.5">
          <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">
            Policy label
          </span>
          <input
            type="text"
            value={rules.label}
            onChange={(e) => onUpdateRules({ label: e.target.value })}
            className="glass-subtle w-full rounded-xl px-3.5 py-2.5 text-sm font-semibold text-slate-950 dark:text-white focus:outline-2 focus:outline-teal-500"
          />
        </label>
        <label className="space-y-1.5">
          <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">
            Primary key column
          </span>
          <select
            value={rules.primaryKeyColumn}
            onChange={(e) => onUpdateRules({ primaryKeyColumn: e.target.value })}
            className="glass-subtle w-full rounded-xl px-3.5 py-2.5 font-mono text-sm font-semibold text-slate-950 dark:text-white focus:outline-2 focus:outline-teal-500"
          >
            <option value="" className="bg-white dark:bg-slate-900">
              None (skip key check)
            </option>
            {headers.map((h) => (
              <option key={h} value={h} className="bg-white dark:bg-slate-900">
                {h}
              </option>
            ))}
          </select>
        </label>
      </section>

      {/* Safe Rules Grid */}
      <section className="grid md:grid-cols-2 lg:grid-cols-3 gap-4">
        {SAFE_RULES.map((item) => {
          const enabled = rules[item.key];
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => onUpdateRules({ [item.key]: !enabled })}
              aria-pressed={enabled}
              className={`glass-panel rounded-2xl p-5 text-left flex flex-col justify-between gap-4 transition-all duration-150 cursor-pointer ${
                enabled
                  ? 'ring-2 ring-teal-500/45 dark:ring-teal-400/50'
                  : 'opacity-80 hover:opacity-100'
              }`}
            >
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-xs font-semibold text-teal-700 dark:text-teal-300">
                    {item.tag}
                  </span>
                  <span
                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
                      enabled ? 'bg-teal-600 dark:bg-teal-400' : 'bg-slate-400/45 dark:bg-slate-600'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 rounded-full bg-white dark:bg-slate-950 transition-transform ${
                        enabled ? 'translate-x-6' : 'translate-x-1'
                      }`}
                    />
                  </span>
                </div>
                <h3 className="text-base font-bold text-slate-950 dark:text-white leading-snug">
                  {item.title}
                </h3>
                <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                  {item.description}
                </p>
              </div>
              <p className="text-xs font-mono font-semibold text-slate-500 dark:text-slate-400">
                {enabled ? 'Enabled' : 'Disabled'}
              </p>
            </button>
          );
        })}
      </section>

      {/* Ambiguity Policy Panel */}
      <section className="grid lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 glass-panel rounded-3xl p-6 sm:p-7 space-y-4">
          <div>
            <h2 className="font-display text-2xl font-bold text-slate-950 dark:text-white">
              Ambiguous date policy
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-300">
              How should CleanData handle dates where both numbers are 12 or below (such as{' '}
              <span className="font-mono font-medium">03/04/2026</span>)?
            </p>
          </div>
          <div className="space-y-2.5">
            {DATE_POLICIES.map((pol) => {
              const active = rules.dateDisambiguation === pol.value;
              return (
                <button
                  key={pol.value}
                  type="button"
                  onClick={() => onUpdateRules({ dateDisambiguation: pol.value })}
                  className={`w-full rounded-2xl p-4 text-left border transition-all cursor-pointer ${
                    active
                      ? 'bg-teal-500/12 border-teal-600/40 dark:bg-teal-400/14 dark:border-teal-300/40'
                      : 'bg-white/30 dark:bg-slate-950/20 border-slate-900/10 dark:border-white/10 hover:bg-white/55 dark:hover:bg-slate-900/40'
                  }`}
                >
                  <p className="text-sm font-bold text-slate-950 dark:text-white">
                    {pol.title}
                  </p>
                  <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-300">
                    {pol.detail}
                  </p>
                </button>
              );
            })}
          </div>
        </div>

        {/* Uncertain OCR Auto-Fix Switch (OFF by default) */}
        <div className="lg:col-span-5 glass-panel rounded-3xl p-6 sm:p-7 flex flex-col justify-between gap-5">
          <div className="space-y-3">
            <p className="text-xs font-semibold text-amber-700 dark:text-amber-300">
              Cautious rule · Off by default
            </p>
            <h2 className="font-display text-2xl font-bold text-slate-950 dark:text-white">
              OCR look-alike digit repair
            </h2>
            <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-300">
              Numeric values containing letters like <span className="font-mono font-medium">12O</span>{' '}
              (capital letter O instead of zero) are normally quarantined so humans confirm intent.
              Enable this only if your source is known to contain OCR typos.
            </p>
          </div>

          <button
            type="button"
            onClick={() => onUpdateRules({ autoFixOcrDigits: !rules.autoFixOcrDigits })}
            aria-pressed={rules.autoFixOcrDigits}
            className={`w-full rounded-2xl px-5 py-4 flex items-center justify-between gap-4 border transition-all cursor-pointer ${
              rules.autoFixOcrDigits
                ? 'bg-amber-500/15 border-amber-600/40 dark:bg-amber-400/18 dark:border-amber-300/40'
                : 'bg-white/35 dark:bg-slate-950/25 border-slate-900/12 dark:border-white/12'
            }`}
          >
            <span className="text-sm font-bold text-slate-950 dark:text-white">
              {rules.autoFixOcrDigits ? 'Auto-repair enabled (O→0, l→1)' : 'Quarantine for review (Safe)'}
            </span>
            <span
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
                rules.autoFixOcrDigits ? 'bg-amber-500' : 'bg-slate-400/45 dark:bg-slate-600'
              }`}
            >
              <span
                className={`inline-block h-4 w-4 rounded-full bg-white dark:bg-slate-950 transition-transform ${
                  rules.autoFixOcrDigits ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </span>
          </button>
        </div>
      </section>

      {/* Latest Snapshot Result Strip + Comparison Callout from Slide 6 */}
      {latestRun && (
        <section className="glass-panel rounded-3xl p-6 sm:p-7 flex flex-wrap items-center justify-between gap-6">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2 text-xs font-semibold text-teal-700 dark:text-teal-300">
              <GitCompareArrows className="h-4 w-4" aria-hidden="true" />
              <span>Latest output fingerprint · {latestRun.ruleVersion}</span>
            </div>
            <p className="font-mono text-sm text-slate-900 dark:text-white break-all">
              {latestRun.outputFingerprint.slice(0, 32)}…
            </p>
            <p className="text-xs text-slate-600 dark:text-slate-300 tabular-nums">
              {latestRun.cleanedCount + latestRun.overrideCount} cleaned · {latestRun.quarantinedCount}{' '}
              quarantined · {latestRun.deduplicatedCount} deduplicated · {latestRun.auditEventCount} audit events
            </p>
          </div>
          <button
            type="button"
            onClick={onProceedToData}
            className="inline-flex items-center gap-2 rounded-xl bg-slate-950 text-white dark:bg-white dark:text-slate-950 px-5 py-3 text-sm font-bold hover:opacity-90 transition-opacity cursor-pointer whitespace-nowrap"
          >
            <span>Inspect cleaned &amp; quarantine</span>
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </button>
        </section>
      )}
    </div>
  );
}
