import { useMemo } from 'react';
import {
  ArrowRight,
  BarChart3,
  RefreshCw,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type {
  ColumnDataType,
  ColumnSchemaRule,
  DatasetProfile,
  PreservedDataset,
  TextCasingMode,
} from '../types/pipeline';
import { ISSUE_CODE_LABEL } from '../utils/pipelineEngine';

interface ProfileAndSchemaViewProps {
  dataset: PreservedDataset;
  beforeProfile: DatasetProfile;
  afterProfile: DatasetProfile;
  schema: ColumnSchemaRule[];
  isDark: boolean;
  rowSplitCounts: { cleaned: number; override: number; quarantined: number; excluded: number };
  onUpdateSchema: (next: ColumnSchemaRule[]) => void;
  onResetSchema: () => void;
  onRerunPipeline: () => void;
  onProceedToRules: () => void;
}

const DATA_TYPES: ColumnDataType[] = ['string', 'integer', 'number', 'date', 'email', 'boolean'];
const CASING_MODES: Array<{ value: TextCasingMode; label: string }> = [
  { value: 'none', label: 'Preserve' },
  { value: 'title_case', label: 'Title Case' },
  { value: 'lower_case', label: 'lowercase' },
  { value: 'upper_case', label: 'UPPERCASE' },
];

export function ProfileAndSchemaView({
  dataset,
  beforeProfile,
  afterProfile,
  schema,
  isDark,
  rowSplitCounts,
  onUpdateSchema,
  onResetSchema,
  onRerunPipeline,
  onProceedToRules,
}: ProfileAndSchemaViewProps) {
  const issueChartData = useMemo(() => {
    return Object.entries(beforeProfile.issueCountsByCode)
      .map(([code, count]) => ({
        code,
        label: ISSUE_CODE_LABEL[code] || code,
        count,
        isInvalid: [
          'DUPLICATE_EXACT',
          'DUPLICATE_KEY',
          'INVALID_TYPE',
          'OCR_TYPO_SUSPECT',
          'OUT_OF_RANGE',
          'INVALID_DATE',
          'INVALID_EMAIL',
        ].includes(code),
      }))
      .sort((a, b) => b.count - a.count);
  }, [beforeProfile]);

  const completenessData = useMemo(() => {
    return beforeProfile.columns.map((beforeCol) => {
      const afterCol = afterProfile.columns.find((c) => c.column === beforeCol.column);
      return {
        column: beforeCol.column,
        before: Number((100 - beforeCol.missingPct).toFixed(1)),
        after: Number((100 - (afterCol?.missingPct ?? beforeCol.missingPct)).toFixed(1)),
      };
    });
  }, [beforeProfile, afterProfile]);

  const updateCol = (column: string, patch: Partial<ColumnSchemaRule>) => {
    onUpdateSchema(
      schema.map((s) => (s.column === column ? { ...s, ...patch } : s))
    );
  };

  const axisColor = isDark ? '#b6c9de' : '#3b4f66';
  const gridColor = isDark ? 'rgba(226, 240, 255, 0.12)' : 'rgba(13, 27, 42, 0.08)';
  const tooltipBg = isDark ? 'rgba(15, 29, 48, 0.94)' : 'rgba(255, 255, 255, 0.96)';
  const tooltipBorder = isDark ? 'rgba(226, 240, 255, 0.18)' : 'rgba(13, 27, 42, 0.12)';

  const splitData = useMemo(
    () =>
      [
        { name: 'Cleaned', value: rowSplitCounts.cleaned, color: '#34A853' },
        { name: 'Override', value: rowSplitCounts.override, color: '#4285F4' },
        { name: 'Quarantined', value: rowSplitCounts.quarantined, color: '#EA4335' },
        { name: 'Excluded', value: rowSplitCounts.excluded, color: isDark ? '#94a3b8' : '#64748b' },
      ].filter((d) => d.value > 0),
    [rowSplitCounts, isDark]
  );

  return (
    <div className="space-y-8 animate-glass-in">
      {/* Header Row */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1.5">
          <p className="text-sm sm:text-base font-bold text-teal-700 dark:text-teal-300">
            Stages 4, 5 &amp; 6 · Profile, schema validation &amp; issue detection
          </p>
          <h1 className="font-display text-4xl sm:text-5xl font-extrabold tracking-tight text-slate-950 dark:text-white">
            Dataset profile &amp; schema rules
          </h1>
          <p className="text-base text-slate-600 dark:text-slate-300">
            Measured before cleaning on <span className="font-mono font-semibold">{dataset.fileName}</span>.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={onRerunPipeline}
            className="g-hover-ring g-hover-ring-sm glass-subtle inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold text-slate-900 dark:text-white hover:bg-white/75 dark:hover:bg-slate-800/75 transition-colors cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            <span>Re-validate</span>
          </button>
          <button
            type="button"
            onClick={onProceedToRules}
            className="g-hover-ring inline-flex items-center gap-2 rounded-xl bg-slate-950 hover:bg-slate-900 dark:bg-white dark:hover:bg-slate-100 px-5 py-2.5 text-sm font-bold text-white dark:text-slate-950 transition-colors cursor-pointer whitespace-nowrap"
          >
            <span>Configure safe rules</span>
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Big Bold KPI Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="glass-panel rounded-2xl p-5 space-y-1">
          <p className="text-xs font-semibold text-slate-600 dark:text-slate-400">Source records</p>
          <p className="font-display text-4xl font-extrabold text-slate-950 dark:text-white tabular-nums">
            {beforeProfile.rowCount}
          </p>
          <p className="text-xs text-slate-600 dark:text-slate-400 tabular-nums">
            {beforeProfile.columnCount} columns · {beforeProfile.totalCells} cells
          </p>
        </div>

        <div className="glass-panel rounded-2xl p-5 space-y-1">
          <p className="text-xs font-semibold text-slate-600 dark:text-slate-400">Completeness</p>
          <p className="font-display text-4xl font-extrabold text-teal-700 dark:text-teal-300 tabular-nums">
            {beforeProfile.completenessPct.toFixed(1)}%
          </p>
          <p className="text-xs text-slate-600 dark:text-slate-400 tabular-nums">
            {afterProfile.completenessPct.toFixed(1)}% in cleaned output
          </p>
        </div>

        <div className="glass-panel rounded-2xl p-5 space-y-1">
          <p className="text-xs font-semibold text-rose-700 dark:text-rose-300">Invalid / duplicate</p>
          <p className="font-display text-4xl font-extrabold text-rose-700 dark:text-rose-300 tabular-nums">
            {beforeProfile.invalidIssueCount}
          </p>
          <p className="text-xs text-slate-600 dark:text-slate-400 tabular-nums">
            {beforeProfile.exactDuplicateRows} exact · {beforeProfile.duplicateKeyRows} duplicate IDs
          </p>
        </div>

        <div className="glass-panel rounded-2xl p-5 space-y-1">
          <p className="text-xs font-semibold text-amber-700 dark:text-amber-300">Missing / inconsistent</p>
          <p className="font-display text-4xl font-extrabold text-amber-700 dark:text-amber-300 tabular-nums">
            {beforeProfile.warningIssueCount}
          </p>
          <p className="text-xs text-slate-600 dark:text-slate-400 tabular-nums">
            {beforeProfile.missingCells} missing cells before cleaning
          </p>
        </div>
      </div>

      {/* Charts Row — 3 Balanced Visuals */}
      <div className="grid lg:grid-cols-12 gap-6">
        {/* Record Split Donut */}
        <div className="lg:col-span-4 glass-panel rounded-3xl p-6 space-y-4 flex flex-col justify-between">
          <div>
            <h2 className="font-display text-xl font-bold text-slate-950 dark:text-white">
              Row outcome split
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Live partition across Cleaned, Override, Quarantine &amp; Excluded.
            </p>
          </div>
          <div className="h-56 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={splitData}
                  dataKey="value"
                  nameKey="name"
                  innerRadius={52}
                  outerRadius={84}
                  paddingAngle={3}
                  stroke="none"
                >
                  {splitData.map((entry) => (
                    <Cell key={entry.name} fill={entry.color} />
                  ))}
                </Pie>
                <Tooltip
                  contentStyle={{
                    backgroundColor: tooltipBg,
                    border: `1px solid ${tooltipBorder}`,
                    borderRadius: '12px',
                    color: isDark ? '#f1f6fb' : '#0d1b2a',
                    fontSize: '12px',
                  }}
                />
              </PieChart>
            </ResponsiveContainer>
          </div>
          <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs tabular-nums">
            {splitData.map((d) => (
              <div key={d.name} className="flex items-center justify-between gap-2">
                <span className="font-semibold text-slate-700 dark:text-slate-300">{d.name}</span>
                <span className="font-mono font-bold text-slate-950 dark:text-white">{d.value}</span>
              </div>
            ))}
          </div>
        </div>

        {/* Detected Issue Breakdown */}
        <div className="lg:col-span-4 glass-panel rounded-3xl p-6 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="font-display text-xl font-bold text-slate-950 dark:text-white">
                Issues by category
              </h2>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                Red = invalid · Amber = missing / ambiguous
              </p>
            </div>
            <BarChart3 className="h-5 w-5 text-slate-500 dark:text-slate-400 shrink-0" aria-hidden="true" />
          </div>

          {issueChartData.length === 0 ? (
            <div className="h-64 flex items-center justify-center text-sm text-slate-600 dark:text-slate-400">
              No quality issues detected under current schema rules.
            </div>
          ) : (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={issueChartData}
                  layout="vertical"
                  margin={{ top: 4, right: 16, left: 6, bottom: 4 }}
                >
                  <CartesianGrid stroke={gridColor} horizontal={false} />
                  <XAxis type="number" allowDecimals={false} tick={{ fill: axisColor, fontSize: 11 }} />
                  <YAxis
                    type="category"
                    dataKey="label"
                    width={110}
                    tick={{ fill: axisColor, fontSize: 11 }}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: tooltipBg,
                      border: `1px solid ${tooltipBorder}`,
                      borderRadius: '12px',
                      color: isDark ? '#f1f6fb' : '#0d1b2a',
                      fontSize: '12px',
                    }}
                  />
                  <Bar dataKey="count" radius={[0, 8, 8, 0]} maxBarSize={22}>
                    {issueChartData.map((entry) => (
                      <Cell
                        key={entry.code}
                        fill={entry.isInvalid ? '#EA4335' : '#FBBC05'}
                      />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        {/* Column Completeness Before vs After */}
        <div className="lg:col-span-4 glass-panel rounded-3xl p-6 space-y-4">
          <div>
            <h2 className="font-display text-xl font-bold text-slate-950 dark:text-white">
              Completeness gain
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Populated cells before vs. after cleaning.
            </p>
          </div>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={completenessData} margin={{ top: 8, right: 10, left: -16, bottom: 10 }}>
                <CartesianGrid stroke={gridColor} vertical={false} />
                <XAxis dataKey="column" tick={{ fill: axisColor, fontSize: 11 }} />
                <YAxis domain={[0, 100]} tick={{ fill: axisColor, fontSize: 11 }} unit="%" />
                <Tooltip
                  formatter={(v) => [`${v}%`, '']}
                  contentStyle={{
                    backgroundColor: tooltipBg,
                    border: `1px solid ${tooltipBorder}`,
                    borderRadius: '12px',
                    color: isDark ? '#f1f6fb' : '#0d1b2a',
                    fontSize: '12px',
                  }}
                />
                <Legend wrapperStyle={{ fontSize: '11px' }} />
                <Bar
                  dataKey="before"
                  name="Before"
                  fill={isDark ? '#64748b' : '#94a3b8'}
                  radius={[6, 6, 0, 0]}
                  maxBarSize={22}
                />
                <Bar
                  dataKey="after"
                  name="Cleaned"
                  fill="#4285F4"
                  radius={[6, 6, 0, 0]}
                  maxBarSize={22}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Editable Schema Validation Matrix */}
      <section className="glass-panel rounded-3xl p-6 sm:p-7 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-2xl font-bold text-slate-950 dark:text-white">
              Schema validation editor
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-300">
              Adjust expected data types, required flags, uniqueness, numeric minimums, and casing rules.
            </p>
          </div>
          <button
            type="button"
            onClick={onResetSchema}
            className="text-sm font-semibold text-teal-700 dark:text-teal-300 hover:underline cursor-pointer"
          >
            Reset to auto-inferred
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-900/12 dark:border-white/14 text-xs font-semibold text-slate-600 dark:text-slate-300">
                <th className="py-3 pr-4">Column</th>
                <th className="py-3 px-2.5">Expected type</th>
                <th className="py-3 px-2.5">Required</th>
                <th className="py-3 px-2.5">Unique</th>
                <th className="py-3 px-2.5">Min bound</th>
                <th className="py-3 px-2.5">Casing</th>
                <th className="py-3 px-2.5">Allowed values</th>
                <th className="py-3 px-2.5">Regex pattern</th>
                <th className="py-3 pl-3 text-right">Stats</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-900/8 dark:divide-white/8">
              {schema.map((colRule) => {
                const profile = beforeProfile.columns.find((c) => c.column === colRule.column);
                const isNumeric = colRule.expectedType === 'integer' || colRule.expectedType === 'number';
                return (
                  <tr key={colRule.column} className="hover:bg-white/35 dark:hover:bg-white/5 transition-colors">
                    <td className="py-3 pr-4 font-mono font-semibold text-slate-950 dark:text-white whitespace-nowrap">
                      {colRule.column}
                    </td>
                    <td className="py-3 px-3">
                      <select
                        value={colRule.expectedType}
                        onChange={(e) => {
                          const nextType = e.target.value as ColumnDataType;
                          updateCol(colRule.column, {
                            expectedType: nextType,
                            min: nextType === 'integer' || nextType === 'number' ? colRule.min : undefined,
                          });
                        }}
                        className="glass-subtle rounded-lg px-2.5 py-1.5 text-xs font-semibold text-slate-900 dark:text-white"
                      >
                        {DATA_TYPES.map((t) => (
                          <option key={t} value={t} className="bg-white dark:bg-slate-900">
                            {t}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="py-3 px-3">
                      <input
                        type="checkbox"
                        checked={colRule.required}
                        onChange={(e) => updateCol(colRule.column, { required: e.target.checked })}
                        className="h-4 w-4 accent-teal-600 cursor-pointer"
                        aria-label={`${colRule.column} required`}
                      />
                    </td>
                    <td className="py-3 px-3">
                      <input
                        type="checkbox"
                        checked={colRule.unique}
                        onChange={(e) => updateCol(colRule.column, { unique: e.target.checked })}
                        className="h-4 w-4 accent-teal-600 cursor-pointer"
                        aria-label={`${colRule.column} unique`}
                      />
                    </td>
                    <td className="py-3 px-3">
                      {isNumeric ? (
                        <input
                          type="number"
                          placeholder="None"
                          value={colRule.min === undefined ? '' : String(colRule.min)}
                          onChange={(e) =>
                            updateCol(colRule.column, {
                              min: e.target.value === '' ? undefined : Number(e.target.value),
                            })
                          }
                          className="glass-subtle w-24 rounded-lg px-2.5 py-1.5 text-xs font-mono tabular-nums text-slate-900 dark:text-white"
                        />
                      ) : (
                        <span className="text-xs text-slate-400 dark:text-slate-500">—</span>
                      )}
                    </td>
                    <td className="py-3 px-3">
                      {colRule.expectedType === 'string' ? (
                        <select
                          value={colRule.casingMode}
                          onChange={(e) =>
                            updateCol(colRule.column, { casingMode: e.target.value as TextCasingMode })
                          }
                          className="glass-subtle rounded-lg px-2.5 py-1.5 text-xs font-semibold text-slate-900 dark:text-white"
                        >
                          {CASING_MODES.map((m) => (
                            <option key={m.value} value={m.value} className="bg-white dark:bg-slate-900">
                              {m.label}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span className="text-xs text-slate-400 dark:text-slate-500">—</span>
                      )}
                    </td>
                    <td className="py-3 px-2.5">
                      <input
                        type="text"
                        placeholder="e.g. Indore, Bhopal"
                        value={(colRule.allowedValues || []).join(', ')}
                        onChange={(e) => {
                          const raw = e.target.value;
                          const arr = raw
                            .split(',')
                            .map((s) => s.trim())
                            .filter(Boolean);
                          updateCol(colRule.column, {
                            allowedValues: arr.length > 0 ? arr : undefined,
                          });
                        }}
                        className="glass-subtle w-36 rounded-lg px-2.5 py-1.5 text-xs text-slate-900 dark:text-white placeholder:text-slate-400"
                      />
                    </td>
                    <td className="py-3 px-2.5">
                      <input
                        type="text"
                        placeholder="^[A-Z]+$"
                        value={colRule.pattern || ''}
                        onChange={(e) =>
                          updateCol(colRule.column, {
                            pattern: e.target.value || undefined,
                          })
                        }
                        className="glass-subtle w-28 rounded-lg px-2.5 py-1.5 text-xs font-mono text-slate-900 dark:text-white placeholder:text-slate-400"
                      />
                    </td>
                    <td className="py-3 pl-3 text-right font-mono text-xs tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                      {profile ? `${profile.missingCount} miss · ${profile.uniqueCount} uniq` : '—'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Column Distribution Summary Cards */}
      <section className="space-y-4">
        <h2 className="font-display text-2xl font-bold text-slate-950 dark:text-white">
          Column summaries
        </h2>
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-5">
          {beforeProfile.columns.map((col) => (
            <div key={col.column} className="glass-panel rounded-2xl p-5 space-y-3">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="font-mono text-base font-bold text-slate-950 dark:text-white truncate">
                  {col.column}
                </h3>
                <span className="text-xs font-semibold text-teal-700 dark:text-teal-300 shrink-0">
                  {col.inferredType}
                </span>
              </div>

              <div className="space-y-1.5">
                <div className="flex justify-between text-xs text-slate-600 dark:text-slate-300 tabular-nums">
                  <span>Populated</span>
                  <span>{(100 - col.missingPct).toFixed(1)}%</span>
                </div>
                <div className="h-2 w-full rounded-full bg-slate-900/10 dark:bg-white/10 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-teal-600 dark:bg-teal-400"
                    style={{ width: `${Math.max(0, Math.min(100, 100 - col.missingPct))}%` }}
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2 pt-1 text-xs tabular-nums">
                <div>
                  <p className="text-slate-500 dark:text-slate-400">Unique</p>
                  <p className="font-mono font-bold text-slate-900 dark:text-white">{col.uniqueCount}</p>
                </div>
                <div>
                  <p className="text-slate-500 dark:text-slate-400">Missing</p>
                  <p className="font-mono font-bold text-amber-700 dark:text-amber-300">{col.missingCount}</p>
                </div>
                <div>
                  <p className="text-slate-500 dark:text-slate-400">Invalid</p>
                  <p className="font-mono font-bold text-rose-700 dark:text-rose-300">{col.invalidTypeCount}</p>
                </div>
              </div>

              {col.numericStats && (
                <p className="pt-2 border-t border-slate-900/10 dark:border-white/10 text-xs font-mono tabular-nums text-slate-700 dark:text-slate-300">
                  min {col.numericStats.min} · med {col.numericStats.median.toFixed(1)} · avg{' '}
                  {col.numericStats.mean.toFixed(1)} · max {col.numericStats.max}
                </p>
              )}

              {col.topValues.length > 0 && (
                <div className="pt-2 border-t border-slate-900/10 dark:border-white/10 space-y-1">
                  <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                    Top values
                  </p>
                  <p className="text-xs font-mono text-slate-700 dark:text-slate-300 truncate">
                    {col.topValues.slice(0, 4).map((t) => `${t.value} (${t.count})`).join(' · ')}
                  </p>
                </div>
              )}
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
