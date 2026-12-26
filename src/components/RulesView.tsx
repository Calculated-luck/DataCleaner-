import { useRef, useState } from 'react';
import {
  ArrowRight,
  BookmarkPlus,
  Download,
  GitCompareArrows,
  Play,
  RotateCcw,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  CleaningRuleConfig,
  ColumnSchemaRule,
  DateDisambiguation,
  PipelineRunSummary,
  RuleRecipePreset,
} from '../types/pipeline';
import { triggerDownload } from '../utils/fileParser';

interface RulesViewProps {
  headers: string[];
  rules: CleaningRuleConfig;
  schema: ColumnSchemaRule[];
  latestRun: PipelineRunSummary | null;
  presets: RuleRecipePreset[];
  onUpdateRules: (patch: Partial<CleaningRuleConfig>) => void;
  onResetSafeDefaults: () => void;
  onRunPipeline: () => void;
  onProceedToData: () => void;
  onSavePreset: (name: string) => void;
  onLoadPreset: (preset: RuleRecipePreset) => void;
  onDeletePreset: (id: string) => void;
  onImportRecipeJson: (preset: RuleRecipePreset) => void;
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
    | 'detectOutliersIqr'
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
    key: 'detectOutliersIqr',
    title: 'Flag statistical outliers (1.5× IQR)',
    description: 'Warns about extreme numeric values outside the interquartile fence for manual inspection.',
    tag: 'Recommended',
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
  schema,
  latestRun,
  presets,
  onUpdateRules,
  onResetSafeDefaults,
  onRunPipeline,
  onProceedToData,
  onSavePreset,
  onLoadPreset,
  onDeletePreset,
  onImportRecipeJson,
}: RulesViewProps) {
  const [presetName, setPresetName] = useState('');
  const importRef = useRef<HTMLInputElement | null>(null);

  const handleExportRecipe = () => {
    const recipe: RuleRecipePreset = {
      id: `recipe-${Date.now()}`,
      name: rules.label || rules.version,
      savedAt: new Date().toISOString(),
      rules,
      schema,
    };
    triggerDownload(
      JSON.stringify(recipe, null, 2),
      `cleandata_recipe_${rules.version.replace(/[^a-zA-Z0-9._-]/g, '_')}.json`,
      'application/json;charset=utf-8'
    );
  };

  const handleImportFile = async (file: File) => {
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as RuleRecipePreset;
      if (parsed && parsed.rules && typeof parsed.rules.version === 'string') {
        onImportRecipeJson(parsed);
      }
    } catch {
      // ignore invalid JSON silently
    }
  };

  return (
    <div className="space-y-8 animate-glass-in">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1.5">
          <p className="text-sm sm:text-base font-bold text-teal-700 dark:text-teal-300">
            Stage 7 · Explicit, versioned rule engine
          </p>
          <h1 className="font-display text-4xl sm:text-5xl font-extrabold tracking-tight text-slate-950 dark:text-white">
            Safe cleaning rules
          </h1>
          <p className="text-base text-slate-600 dark:text-slate-300">
            Same input + same rule version produces identical outputs, verified by fingerprint.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={onResetSafeDefaults}
            className="g-hover-ring g-hover-ring-sm glass-subtle inline-flex items-center gap-2 rounded-xl px-4 py-3 text-sm font-bold text-slate-900 dark:text-white hover:bg-white/75 dark:hover:bg-slate-800/75 transition-colors cursor-pointer whitespace-nowrap"
          >
            <RotateCcw className="h-4 w-4" aria-hidden="true" />
            <span>Safe defaults</span>
          </button>
          <button
            type="button"
            onClick={onRunPipeline}
            className="g-hover-ring inline-flex items-center gap-2 rounded-xl bg-[#1a73e8] hover:bg-[#1765cc] dark:bg-[#4285F4] dark:hover:bg-[#5c98f6] px-5 py-3 text-sm font-bold text-white transition-colors cursor-pointer whitespace-nowrap"
          >
            <Play className="h-4 w-4" aria-hidden="true" />
            <span>Run &amp; record snapshot</span>
          </button>
        </div>
      </div>

      {/* Rule Version & Primary Key Config */}
      <section className="glass-panel rounded-3xl p-6 sm:p-8 grid md:grid-cols-3 gap-5">
        <label className="space-y-1.5">
          <span className="text-xs sm:text-sm font-bold text-slate-700 dark:text-slate-200">
            Rule version ID
          </span>
          <input
            type="text"
            value={rules.version}
            onChange={(e) => onUpdateRules({ version: e.target.value })}
            className="glass-subtle w-full rounded-xl px-4 py-3 font-mono text-sm font-bold text-slate-950 dark:text-white focus:outline-2 focus:outline-teal-500"
          />
        </label>
        <label className="space-y-1.5">
          <span className="text-xs sm:text-sm font-bold text-slate-700 dark:text-slate-200">
            Policy label
          </span>
          <input
            type="text"
            value={rules.label}
            onChange={(e) => onUpdateRules({ label: e.target.value })}
            className="glass-subtle w-full rounded-xl px-4 py-3 text-sm font-bold text-slate-950 dark:text-white focus:outline-2 focus:outline-teal-500"
          />
        </label>
        <label className="space-y-1.5">
          <span className="text-xs sm:text-sm font-bold text-slate-700 dark:text-slate-200">
            Primary key column
          </span>
          <select
            value={rules.primaryKeyColumn}
            onChange={(e) => onUpdateRules({ primaryKeyColumn: e.target.value })}
            className="glass-subtle w-full rounded-xl px-4 py-3 font-mono text-sm font-bold text-slate-950 dark:text-white focus:outline-2 focus:outline-teal-500"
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
              className={`glass-panel rounded-2xl p-6 text-left flex flex-col justify-between gap-4 transition-all duration-150 cursor-pointer ${
                enabled
                  ? 'ring-2 ring-teal-500/50 dark:ring-teal-400/55'
                  : 'opacity-80 hover:opacity-100'
              }`}
            >
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-xs font-bold text-teal-700 dark:text-teal-300">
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
                <h3 className="font-display text-lg font-bold text-slate-950 dark:text-white leading-snug">
                  {item.title}
                </h3>
                <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                  {item.description}
                </p>
              </div>
              <p className="text-xs font-mono font-bold text-slate-500 dark:text-slate-400">
                {enabled ? 'Enabled' : 'Disabled'}
              </p>
            </button>
          );
        })}
      </section>

      {/* Ambiguity Policy Panel */}
      <section className="grid lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 glass-panel rounded-3xl p-7 sm:p-8 space-y-4">
          <div>
            <h2 className="font-display text-2xl sm:text-3xl font-extrabold text-slate-950 dark:text-white">
              Ambiguous date policy
            </h2>
            <p className="text-sm sm:text-base text-slate-600 dark:text-slate-300">
              How should CleanData handle dates where both numbers are 12 or below (such as{' '}
              <span className="font-mono font-semibold">03/04/2026</span>)?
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
                  className={`w-full rounded-2xl p-4.5 text-left border transition-all cursor-pointer ${
                    active
                      ? 'bg-teal-500/14 border-teal-600/45 dark:bg-teal-400/16 dark:border-teal-300/45'
                      : 'bg-white/32 dark:bg-slate-950/20 border-slate-900/10 dark:border-white/12 hover:bg-white/58 dark:hover:bg-slate-900/40'
                  }`}
                >
                  <p className="text-sm sm:text-base font-bold text-slate-950 dark:text-white">
                    {pol.title}
                  </p>
                  <p className="mt-0.5 text-xs sm:text-sm text-slate-600 dark:text-slate-300">
                    {pol.detail}
                  </p>
                </button>
              );
            })}
          </div>
        </div>

        {/* Uncertain OCR Auto-Fix Switch (OFF by default) */}
        <div className="lg:col-span-5 glass-panel rounded-3xl p-7 sm:p-8 flex flex-col justify-between gap-5">
          <div className="space-y-3">
            <p className="text-xs sm:text-sm font-bold text-amber-700 dark:text-amber-300">
              Cautious rule · Off by default
            </p>
            <h2 className="font-display text-2xl sm:text-3xl font-extrabold text-slate-950 dark:text-white">
              OCR look-alike digit repair
            </h2>
            <p className="text-sm sm:text-base leading-relaxed text-slate-600 dark:text-slate-300">
              Numeric values containing letters like <span className="font-mono font-semibold">12O</span>{' '}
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
                ? 'bg-amber-500/18 border-amber-600/45 dark:bg-amber-400/20 dark:border-amber-300/45'
                : 'bg-white/38 dark:bg-slate-950/25 border-slate-900/12 dark:border-white/12'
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

      {/* Reusable Rule & Schema Recipes (Save/Load/Export/Import JSON) */}
      <section className="glass-panel rounded-3xl p-7 sm:p-8 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="font-display text-2xl font-extrabold text-slate-950 dark:text-white">
              Reusable rule recipes
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-300">
              Save your current rule and schema settings to reuse locally or share as a JSON recipe.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <input
              ref={importRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleImportFile(file);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => importRef.current?.click()}
              className="g-hover-ring g-hover-ring-sm glass-subtle inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs sm:text-sm font-bold text-slate-900 dark:text-white hover:bg-white/80 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
            >
              <Upload className="h-4 w-4" aria-hidden="true" />
              Import JSON
            </button>
            <button
              type="button"
              onClick={handleExportRecipe}
              className="g-hover-ring g-hover-ring-sm glass-subtle inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs sm:text-sm font-bold text-slate-900 dark:text-white hover:bg-white/80 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              Export JSON
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <input
            type="text"
            value={presetName}
            onChange={(e) => setPresetName(e.target.value)}
            placeholder="Name this recipe (e.g., Strict Gov Audit)…"
            className="glass-subtle flex-1 min-w-[220px] rounded-xl px-4 py-2.5 text-sm font-semibold text-slate-950 dark:text-white placeholder:text-slate-500 focus:outline-2 focus:outline-teal-500"
          />
          <button
            type="button"
            onClick={() => {
              onSavePreset(presetName.trim() || `${rules.label} (${rules.version})`);
              setPresetName('');
            }}
            className="g-hover-ring inline-flex items-center gap-2 rounded-xl bg-slate-950 text-white dark:bg-white dark:text-slate-950 px-5 py-2.5 text-sm font-bold hover:opacity-95 cursor-pointer whitespace-nowrap"
          >
            <BookmarkPlus className="h-4 w-4" aria-hidden="true" />
            Save preset
          </button>
        </div>

        {presets.length > 0 && (
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {presets.map((p) => (
              <div
                key={p.id}
                className="glass-subtle rounded-2xl p-4 flex items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <p className="text-sm font-bold text-slate-950 dark:text-white truncate">
                    {p.name}
                  </p>
                  <p className="text-xs font-mono text-slate-500 dark:text-slate-400">
                    {p.rules.version} · {new Date(p.savedAt).toLocaleDateString()}
                  </p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => onLoadPreset(p)}
                    className="rounded-lg bg-teal-600/15 dark:bg-teal-400/20 px-2.5 py-1.5 text-xs font-bold text-teal-800 dark:text-teal-200 hover:bg-teal-600/25 cursor-pointer"
                  >
                    Apply
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeletePreset(p.id)}
                    aria-label={`Delete preset ${p.name}`}
                    className="rounded-lg p-1.5 text-slate-500 hover:text-rose-600 dark:hover:text-rose-300 cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Latest Snapshot Strip */}
      {latestRun && (
        <section className="glass-panel rounded-3xl p-6 sm:p-7 flex flex-wrap items-center justify-between gap-6">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2 text-xs sm:text-sm font-bold text-teal-700 dark:text-teal-300">
              <GitCompareArrows className="h-4 w-4" aria-hidden="true" />
              <span>Latest output fingerprint · {latestRun.ruleVersion}</span>
            </div>
            <p className="font-mono text-sm text-slate-950 dark:text-white break-all">
              {latestRun.outputFingerprint.slice(0, 36)}…
            </p>
            <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 tabular-nums">
              {latestRun.cleanedCount + latestRun.overrideCount} cleaned · {latestRun.quarantinedCount}{' '}
              quarantined · {latestRun.deduplicatedCount} deduplicated · {latestRun.auditEventCount} audit events
            </p>
          </div>
          <button
            type="button"
            onClick={onProceedToData}
            className="g-hover-ring inline-flex items-center gap-2 rounded-xl bg-slate-950 hover:bg-slate-900 dark:bg-white dark:hover:bg-slate-100 px-5 py-3 text-sm font-bold text-white dark:text-slate-950 transition-colors cursor-pointer whitespace-nowrap"
          >
            <span>Inspect cleaned &amp; quarantine</span>
            <ArrowRight className="h-4 w-4 stroke-[2.5]" aria-hidden="true" />
          </button>
        </section>
      )}
    </div>
  );
}
