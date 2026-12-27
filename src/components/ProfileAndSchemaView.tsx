import {
  ArrowRight,
  RefreshCw,
} from 'lucide-react';
import type {
  ColumnDataType,
  ColumnSchemaRule,
  DatasetProfile,
  PreservedDataset,
  TextCasingMode,
} from '../types/pipeline';
import type { UseDataWorkspaceReturn } from '../hooks/useDataWorkspace';
import type { PipelineVisualizationPayload } from '../utils/visualizationSelector';
import { ColumnProfilingPanel } from './workspace/ColumnProfilingPanel';
import { DataDashboardHeader } from './workspace/DataDashboardHeader';
import { InteractiveChartsPanel } from './workspace/InteractiveChartsPanel';
import { PipelineVisualizationsSection } from './PipelineVisualizationsSection';
import { Button, PageHeader } from './ui';

interface ProfileAndSchemaViewProps {
  dataset: PreservedDataset;
  beforeProfile: DatasetProfile;
  schema: ColumnSchemaRule[];
  visualizationPayload: PipelineVisualizationPayload;
  onUpdateSchema: (next: ColumnSchemaRule[]) => void;
  onResetSchema: () => void;
  onRerunPipeline: () => void;
  onProceedToRules: () => void;
  workspace?: UseDataWorkspaceReturn;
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
  schema,
  visualizationPayload,
  onUpdateSchema,
  onResetSchema,
  onRerunPipeline,
  onProceedToRules,
  workspace,
}: ProfileAndSchemaViewProps) {
  const updateCol = (column: string, patch: Partial<ColumnSchemaRule>) => {
    onUpdateSchema(
      schema.map((s) => (s.column === column ? { ...s, ...patch } : s))
    );
  };

  return (
    <div className="space-y-8 animate-glass-in">
      {/* Header Row */}
      <PageHeader
        title="Dataset profile & schema rules"
        description={
          <>
            Measured before cleaning on{' '}
            <span className="font-mono font-semibold text-text">{dataset.fileName}</span>.
          </>
        }
        actions={
          <>
            <Button variant="secondary" onClick={onRerunPipeline}>
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              <span>Re-validate</span>
            </Button>
            <Button variant="primary" onClick={onProceedToRules}>
              <span>Configure safe rules</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Button>
          </>
        }
      />

      {/* Enhanced Workspace Header & Quality Score */}
      {workspace && (
        <DataDashboardHeader
          dataset={dataset}
          dashboardSummary={workspace.dashboardSummary}
          qualityScore={workspace.qualityScore}
          cleanedComparison={workspace.cleanedComparison}
          crossDatasetReport={workspace.crossDatasetReport}
          scopeView={workspace.scopeView}
          onScopeViewChange={workspace.setScopeView}
        />
      )}

      {/* Interactive Charts Panel with SVG Visualizations & Drill-Down Filtering */}
      {workspace && (
        <InteractiveChartsPanel
          payload={workspace.chartsPayload}
          comparison={workspace.cleanedComparison}
          activeDrillDownToken={workspace.activeDrillDownToken}
          onSelectDrillDown={workspace.applyDrillDownFilter}
          onClearDrillDown={workspace.clearDrillDownFilter}
        />
      )}

      {/* Deep Column Profiling & Semantic Types */}
      {workspace && (
        <ColumnProfilingPanel profile={workspace.columnProfile} />
      )}

      {/* Lightweight Inline SVG Pipeline Visualizations */}
      <PipelineVisualizationsSection payload={visualizationPayload} />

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
