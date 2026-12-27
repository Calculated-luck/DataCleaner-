import React, { useMemo, useState } from 'react';
import {
  BarChart3,
  Calendar,
  CheckCircle2,
  Filter,
  Flame,
  Info,
  PieChart,
  Sparkles,
  TrendingUp,
  X,
} from 'lucide-react';
import type {
  ChartBucket,
  ChartDrillDownToken,
  ChartSeriesPayload,
  ChartTypeId,
  CleanedStateComparisonReport,
  InteractiveChartsPayload,
} from '../../utils/dataWorkspace';
import { StatusBadge } from './WorkspacePrimitives';

export interface InteractiveChartsPanelProps {
  payload: InteractiveChartsPayload | null;
  comparison?: CleanedStateComparisonReport | null;
  activeDrillDownToken?: ChartDrillDownToken | null;
  onSelectDrillDown?: (token: ChartDrillDownToken) => void;
  onClearDrillDown?: () => void;
  className?: string;
}

export function InteractiveChartsPanel({
  payload,
  comparison,
  activeDrillDownToken,
  onSelectDrillDown,
  onClearDrillDown,
  className = '',
}: InteractiveChartsPanelProps) {
  const [activeTab, setActiveTab] = useState<ChartTypeId>('distribution');
  const [hoveredBucket, setHoveredBucket] = useState<{
    label: string;
    count: number;
    percentage: number;
    extra?: string;
  } | null>(null);

  // Active chart payload
  const currentChart = useMemo(() => {
    if (!payload?.charts) return null;
    return payload.charts[activeTab];
  }, [payload, activeTab]);

  const isEmpty = !currentChart || ('empty' in currentChart && currentChart.empty);

  return (
    <section
      aria-label="Interactive analytics charts"
      className={`glass-panel rounded-3xl p-5 sm:p-7 space-y-6 ${className}`}
    >
      {/* Header and Chart Type Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="font-display text-xl sm:text-2xl font-bold text-slate-900 dark:text-white">
              Interactive Analytics & Visual Drill-Down
            </h2>
            <span className="text-xs px-2 py-0.5 rounded-md bg-teal-50 dark:bg-teal-950/60 text-teal-700 dark:text-teal-300 font-semibold border border-teal-200 dark:border-teal-800">
              Zero-Dependency SVG
            </span>
          </div>
          <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 mt-1">
            Click any chart bar, bucket, or heatmap cell to filter the data table below with an active drill-down token.
          </p>
        </div>

        {/* Tab switcher */}
        <div className="flex items-center gap-1.5 p-1 rounded-xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 overflow-x-auto">
          <button
            type="button"
            onClick={() => setActiveTab('distribution')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer whitespace-nowrap ${
              activeTab === 'distribution'
                ? 'bg-white dark:bg-slate-900 text-teal-900 dark:text-teal-200 shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <PieChart className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Cleaning Progress</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('before_after_bars')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer whitespace-nowrap ${
              activeTab === 'before_after_bars'
                ? 'bg-white dark:bg-slate-900 text-teal-900 dark:text-teal-200 shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <BarChart3 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Before / After</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('histogram')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer whitespace-nowrap ${
              activeTab === 'histogram'
                ? 'bg-white dark:bg-slate-900 text-teal-900 dark:text-teal-200 shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Histogram</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('missingness_heatmap')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer whitespace-nowrap ${
              activeTab === 'missingness_heatmap'
                ? 'bg-white dark:bg-slate-900 text-teal-900 dark:text-teal-200 shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Flame className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Missingness Heatmap</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('run_trendline')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer whitespace-nowrap ${
              activeTab === 'run_trendline'
                ? 'bg-white dark:bg-slate-900 text-teal-900 dark:text-teal-200 shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <TrendingUp className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Run History Trend</span>
          </button>
        </div>
      </div>

      {/* Active Drill-Down Filter Chip Strip */}
      {activeDrillDownToken && (
        <div
          role="status"
          aria-live="polite"
          className="p-3 rounded-2xl bg-teal-50 dark:bg-teal-950/40 border border-teal-200 dark:border-teal-800/80 flex items-center justify-between gap-3 text-xs"
        >
          <div className="flex items-center gap-2 text-teal-900 dark:text-teal-200">
            <Filter className="h-4 w-4 shrink-0 text-teal-600 dark:text-teal-400" aria-hidden="true" />
            <span>
              Active Chart Drill-Down Filter: <strong className="font-bold">{activeDrillDownToken.bucketLabel}</strong> (Scope: {activeDrillDownToken.scopeView})
            </span>
          </div>
          {onClearDrillDown && (
            <button
              type="button"
              onClick={onClearDrillDown}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-teal-100 hover:bg-teal-200 dark:bg-teal-900 dark:hover:bg-teal-800 text-teal-900 dark:text-teal-200 font-semibold cursor-pointer transition-colors"
            >
              <X className="h-3 w-3" aria-hidden="true" />
              <span>Clear Filter</span>
            </button>
          )}
        </div>
      )}

      {/* Main Chart Canvas Container */}
      <div className="relative min-h-[300px] flex items-center justify-center rounded-2xl bg-slate-50 dark:bg-slate-950/40 border border-slate-200/80 dark:border-slate-800/80 p-4 sm:p-6">
        {isEmpty ? (
          <div className="text-center py-10 space-y-2">
            <Info className="h-8 w-8 text-slate-400 mx-auto" aria-hidden="true" />
            <p className="font-semibold text-sm text-slate-700 dark:text-slate-300">
              No chart data available
            </p>
            <p className="text-xs text-slate-500 max-w-sm mx-auto">
              {currentChart && 'reason' in currentChart
                ? currentChart.reason
                : 'Upload a dataset and run cleaning rules to populate this visualization.'}
            </p>
          </div>
        ) : (
          <div className="w-full space-y-4">
            {/* Chart Subtitle & Downsample Badge */}
            <div className="flex items-center justify-between text-xs text-slate-500">
              <span className="font-semibold text-slate-700 dark:text-slate-300">
                {'title' in currentChart ? currentChart.title : ''}
              </span>
              {'downsampled' in currentChart && currentChart.downsampled && (
                <span className="px-2 py-0.5 rounded bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300 font-medium">
                  Downsampled for performance
                </span>
              )}
            </div>

            {/* SVG Renderer per active tab */}
            {activeTab === 'distribution' && (
              <CleaningProgressDonut
                chart={'buckets' in currentChart ? (currentChart as ChartSeriesPayload) : null}
                comparison={comparison}
                onSelect={onSelectDrillDown}
                onHover={setHoveredBucket}
              />
            )}

            {activeTab === 'before_after_bars' && (
              <BeforeAfterBars
                chart={'buckets' in currentChart ? (currentChart as ChartSeriesPayload) : null}
                onSelect={onSelectDrillDown}
                onHover={setHoveredBucket}
              />
            )}

            {activeTab === 'histogram' && (
              <HistogramChart
                chart={'buckets' in currentChart ? (currentChart as ChartSeriesPayload) : null}
                onSelect={onSelectDrillDown}
                onHover={setHoveredBucket}
              />
            )}

            {activeTab === 'missingness_heatmap' && (
              <MissingnessHeatmap
                chart={'buckets' in currentChart ? (currentChart as ChartSeriesPayload) : null}
                onSelect={onSelectDrillDown}
                onHover={setHoveredBucket}
              />
            )}

            {activeTab === 'run_trendline' && (
              <RunTrendlineChart
                chart={'buckets' in currentChart ? (currentChart as ChartSeriesPayload) : null}
                onSelect={onSelectDrillDown}
                onHover={setHoveredBucket}
              />
            )}

            {/* Hover Tooltip / Status readout */}
            {hoveredBucket && (
              <div
                aria-live="polite"
                className="mt-3 p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs flex items-center justify-between gap-3 shadow-md tabular-nums"
              >
                <span className="font-bold text-slate-900 dark:text-white">
                  {hoveredBucket.label}
                </span>
                <span className="text-slate-600 dark:text-slate-400">
                  {hoveredBucket.count.toLocaleString()} rows ({hoveredBucket.percentage.toFixed(1)}%)
                  {hoveredBucket.extra ? ` · ${hoveredBucket.extra}` : ''}
                </span>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// 1. Cleaning Progress Donut Chart (Cleaned vs Quarantined vs Excluded)
// ---------------------------------------------------------------------------

function CleaningProgressDonut({
  chart,
  comparison,
  onSelect,
  onHover,
}: {
  chart: ChartSeriesPayload | null;
  comparison?: CleanedStateComparisonReport | null;
  onSelect?: (token: ChartDrillDownToken) => void;
  onHover: (info: { label: string; count: number; percentage: number; extra?: string } | null) => void;
}) {
  const buckets = chart?.buckets ?? [];
  const total = chart?.totalCount || buckets.reduce((acc, b) => acc + b.count, 0) || 1;

  // Donut geometry constants
  const size = 260;
  const radius = 95;
  const strokeWidth = 28;
  const center = size / 2;
  const circumference = 2 * Math.PI * radius;

  // Color mapping
  const getColor = (label: string) => {
    const l = label.toLowerCase();
    if (l.includes('cleaned')) return '#10b981'; // emerald
    if (l.includes('quarantined')) return '#f59e0b'; // amber
    if (l.includes('excluded')) return '#f43f5e'; // rose
    if (l.includes('override')) return '#06b6d4'; // cyan
    return '#64748b'; // slate
  };

  let accumulatedAngle = -90; // start at top

  const slices = buckets.map((bucket) => {
    const fraction = bucket.count / total;
    const strokeDasharray = `${fraction * circumference} ${circumference}`;
    const strokeDashoffset = (-accumulatedAngle / 360) * circumference;
    accumulatedAngle += fraction * 360;
    const color = getColor(bucket.label);
    const token = chart?.drillDownTokens ? chart.drillDownTokens[bucket.label] : null;

    return {
      bucket,
      strokeDasharray,
      strokeDashoffset,
      color,
      token,
    };
  });

  const cleanedPct = Math.round(
    ((buckets.find((b) => b.label.toLowerCase().includes('cleaned'))?.count ?? 0) / total) * 100
  );

  return (
    <div className="flex flex-col sm:flex-row items-center justify-around gap-6">
      <div className="relative">
        <svg
          role="graphics-document"
          viewBox={`0 0 ${size} ${size}`}
          className="w-48 h-48 sm:w-56 sm:h-56 transform rotate-0"
        >
          <title>Cleaning Progress Donut Chart</title>
          <desc>Visual breakdown of dataset row categories after cleaning rules</desc>
          <circle
            cx={center}
            cy={center}
            r={radius}
            fill="transparent"
            stroke="currentColor"
            strokeWidth={strokeWidth}
            className="text-slate-200 dark:text-slate-800"
          />
          {slices.map(({ bucket, strokeDasharray, strokeDashoffset, color, token }) => (
            <circle
              key={bucket.label}
              cx={center}
              cy={center}
              r={radius}
              fill="transparent"
              stroke={color}
              strokeWidth={strokeWidth}
              strokeDasharray={strokeDasharray}
              strokeDashoffset={strokeDashoffset}
              strokeLinecap="round"
              tabIndex={token ? 0 : -1}
              role={token ? 'button' : undefined}
              aria-label={`${bucket.label}: ${bucket.count} rows (${bucket.percentage.toFixed(1)}%)`}
              className={`transition-all duration-300 origin-center ${
                token ? 'cursor-pointer hover:stroke-[32px] focus-visible:outline-[3px] focus-visible:outline-offset-2 focus-visible:outline-[#1a73e8]' : ''
              }`}
              onClick={() => {
                if (token && onSelect) onSelect(token);
              }}
              onKeyDown={(e) => {
                if ((e.key === 'Enter' || e.key === ' ') && token && onSelect) {
                  e.preventDefault();
                  onSelect(token);
                }
              }}
              onMouseEnter={() =>
                onHover({
                  label: bucket.label,
                  count: bucket.count,
                  percentage: bucket.percentage,
                })
              }
              onMouseLeave={() => onHover(null)}
            />
          ))}
        </svg>

        {/* Center Readout */}
        <div className="absolute inset-0 flex flex-col items-center justify-center text-center pointer-events-none">
          <span className="font-display text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tabular-nums">
            {cleanedPct}%
          </span>
          <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">
            Cleaned
          </span>
        </div>
      </div>

      {/* Legend & Interactive Buttons */}
      <div className="space-y-2 w-full max-w-xs">
        {slices.map(({ bucket, color, token }) => (
          <button
            key={bucket.label}
            type="button"
            disabled={!token}
            onClick={() => {
              if (token && onSelect) onSelect(token);
            }}
            onMouseEnter={() =>
              onHover({
                label: bucket.label,
                count: bucket.count,
                percentage: bucket.percentage,
              })
            }
            onMouseLeave={() => onHover(null)}
            className={`w-full flex items-center justify-between p-2 rounded-xl text-xs font-semibold border transition-all ${
              token
                ? 'cursor-pointer hover:bg-slate-100 dark:hover:bg-slate-800 border-slate-200 dark:border-slate-800'
                : 'border-transparent text-slate-500'
            }`}
          >
            <div className="flex items-center gap-2">
              <span className="h-3 w-3 rounded-full shrink-0" style={{ backgroundColor: color }} />
              <span className="text-slate-800 dark:text-slate-200">{bucket.label}</span>
            </div>
            <span className="tabular-nums font-bold text-slate-900 dark:text-white">
              {bucket.count.toLocaleString()} ({bucket.percentage.toFixed(1)}%)
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 2. Before / After Grouped Bars Chart
// ---------------------------------------------------------------------------

function BeforeAfterBars({
  chart,
  onSelect,
  onHover,
}: {
  chart: ChartSeriesPayload | null;
  onSelect?: (token: ChartDrillDownToken) => void;
  onHover: (info: { label: string; count: number; percentage: number; extra?: string } | null) => void;
}) {
  const buckets = chart?.buckets ?? [];
  const maxCount = Math.max(1, ...buckets.map((b) => b.count));
  const height = 220;

  return (
    <div className="w-full space-y-3">
      <div className="flex items-center justify-between text-xs text-slate-500 mb-2">
        <span>Metric Dimensions</span>
        <span>Row Count / Percentage</span>
      </div>
      <div className="space-y-3">
        {buckets.map((bucket) => {
          const pctWidth = (bucket.count / maxCount) * 100;
          const token = chart?.drillDownTokens ? chart.drillDownTokens[bucket.label] : null;
          const isBefore = bucket.label.toLowerCase().includes('before') || bucket.label.toLowerCase().includes('original');

          return (
            <div
              key={bucket.label}
              tabIndex={token ? 0 : -1}
              role={token ? 'button' : undefined}
              onClick={() => {
                if (token && onSelect) onSelect(token);
              }}
              onKeyDown={(e) => {
                if ((e.key === 'Enter' || e.key === ' ') && token && onSelect) {
                  e.preventDefault();
                  onSelect(token);
                }
              }}
              onMouseEnter={() =>
                onHover({
                  label: bucket.label,
                  count: bucket.count,
                  percentage: bucket.percentage,
                })
              }
              onMouseLeave={() => onHover(null)}
              className={`p-2 rounded-xl transition-all ${
                token ? 'cursor-pointer hover:bg-slate-100 dark:hover:bg-slate-800/60' : ''
              }`}
            >
              <div className="flex items-center justify-between text-xs mb-1">
                <span className="font-semibold text-slate-800 dark:text-slate-200">
                  {bucket.label}
                </span>
                <span className="tabular-nums font-bold text-slate-900 dark:text-white">
                  {bucket.count.toLocaleString()} ({bucket.percentage.toFixed(1)}%)
                </span>
              </div>
              <div className="w-full bg-slate-200 dark:bg-slate-800 h-3 rounded-full overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${
                    isBefore ? 'bg-slate-400 dark:bg-slate-500' : 'bg-teal-500'
                  }`}
                  style={{ width: `${Math.max(2, pctWidth)}%` }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 3. Histogram Chart (Bin Bounds & Frequencies)
// ---------------------------------------------------------------------------

function HistogramChart({
  chart,
  onSelect,
  onHover,
}: {
  chart: ChartSeriesPayload | null;
  onSelect?: (token: ChartDrillDownToken) => void;
  onHover: (info: { label: string; count: number; percentage: number; extra?: string } | null) => void;
}) {
  const buckets = chart?.buckets ?? [];
  const maxCount = Math.max(1, ...buckets.map((b) => b.count));
  const svgHeight = 180;
  const svgWidth = 500;
  const barPadding = 6;
  const barWidth = Math.max(12, (svgWidth - barPadding * (buckets.length + 1)) / Math.max(1, buckets.length));

  return (
    <div className="w-full space-y-2">
      <svg
        role="graphics-document"
        viewBox={`0 0 ${svgWidth} ${svgHeight}`}
        className="w-full h-48 sm:h-56 overflow-visible"
      >
        <title>Distribution Histogram</title>
        <desc>Numeric and categorical distribution frequency bins</desc>
        {buckets.map((b, i) => {
          const barHeight = (b.count / maxCount) * (svgHeight - 35);
          const x = barPadding + i * (barWidth + barPadding);
          const y = svgHeight - 25 - barHeight;
          const token = chart?.drillDownTokens ? chart.drillDownTokens[b.label] : null;

          return (
            <g key={b.label}>
              <rect
                x={x}
                y={y}
                width={barWidth}
                height={Math.max(4, barHeight)}
                rx={4}
                className={`fill-teal-500 hover:fill-teal-400 dark:fill-teal-400 dark:hover:fill-teal-300 transition-colors ${
                  token ? 'cursor-pointer' : ''
                }`}
                tabIndex={token ? 0 : -1}
                role={token ? 'button' : undefined}
                aria-label={`Bin ${b.label}: ${b.count} rows`}
                onClick={() => {
                  if (token && onSelect) onSelect(token);
                }}
                onKeyDown={(e) => {
                  if ((e.key === 'Enter' || e.key === ' ') && token && onSelect) {
                    e.preventDefault();
                    onSelect(token);
                  }
                }}
                onMouseEnter={() =>
                  onHover({
                    label: `Bin: ${b.label}`,
                    count: b.count,
                    percentage: b.percentage,
                    extra:
                      typeof b.lowerBound === 'number' && typeof b.upperBound === 'number'
                        ? `Bounds: [${b.lowerBound}, ${b.upperBound}]`
                        : undefined,
                  })
                }
                onMouseLeave={() => onHover(null)}
              />
              <text
                x={x + barWidth / 2}
                y={svgHeight - 8}
                textAnchor="middle"
                fontSize={10}
                className="fill-slate-500 dark:fill-slate-400 font-sans"
              >
                {b.label.length > 8 ? `${b.label.slice(0, 7)}…` : b.label}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 4. Missingness Heatmap Matrix
// ---------------------------------------------------------------------------

function MissingnessHeatmap({
  chart,
  onSelect,
  onHover,
}: {
  chart: ChartSeriesPayload | null;
  onSelect?: (token: ChartDrillDownToken) => void;
  onHover: (info: { label: string; count: number; percentage: number; extra?: string } | null) => void;
}) {
  const buckets = chart?.buckets ?? [];

  return (
    <div className="w-full space-y-3">
      <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 gap-2">
        {buckets.map((b) => {
          const rate = b.percentage / 100;
          const token = chart?.drillDownTokens ? chart.drillDownTokens[b.label] : null;

          // Heatmap color intensity
          const bgClass =
            rate === 0
              ? 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
              : rate < 0.05
              ? 'bg-teal-100 dark:bg-teal-950 text-teal-800 dark:text-teal-300'
              : rate < 0.2
              ? 'bg-amber-100 dark:bg-amber-950 text-amber-900 dark:text-amber-200'
              : 'bg-rose-100 dark:bg-rose-950 text-rose-900 dark:text-rose-200';

          return (
            <button
              key={b.label}
              type="button"
              disabled={!token}
              onClick={() => {
                if (token && onSelect) onSelect(token);
              }}
              onMouseEnter={() =>
                onHover({
                  label: `Column: ${b.label}`,
                  count: b.count,
                  percentage: b.percentage,
                  extra: `Missingness Rate: ${b.percentage.toFixed(1)}%`,
                })
              }
              onMouseLeave={() => onHover(null)}
              className={`p-3 rounded-xl border border-slate-200 dark:border-slate-800 text-left transition-all ${bgClass} ${
                token ? 'cursor-pointer hover:ring-2 hover:ring-teal-500' : ''
              }`}
            >
              <div className="text-xs font-semibold truncate">{b.label}</div>
              <div className="text-lg font-bold tabular-nums mt-1">
                {b.percentage.toFixed(1)}%
              </div>
              <div className="text-[10px] text-slate-500 dark:text-slate-400 tabular-nums">
                {b.count} missing
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 5. Run History Trendline Chart
// ---------------------------------------------------------------------------

function RunTrendlineChart({
  chart,
  onSelect,
  onHover,
}: {
  chart: ChartSeriesPayload | null;
  onSelect?: (token: ChartDrillDownToken) => void;
  onHover: (info: { label: string; count: number; percentage: number; extra?: string } | null) => void;
}) {
  const buckets = chart?.buckets ?? [];
  const svgWidth = 500;
  const svgHeight = 160;

  if (buckets.length === 0) {
    return (
      <div className="text-center py-6 text-xs text-slate-500">
        Run pipeline snapshots to build trend history.
      </div>
    );
  }

  const points = buckets.map((b, i) => {
    const x = 30 + (i / Math.max(1, buckets.length - 1)) * (svgWidth - 60);
    // Score between 0 and 100 mapped to height
    const score = b.percentage || b.count || 50;
    const y = svgHeight - 25 - (score / 100) * (svgHeight - 50);
    return { x, y, bucket: b };
  });

  const pathD = points.reduce((acc, p, i) => `${acc} ${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`, '');

  return (
    <div className="w-full space-y-2">
      <svg
        role="graphics-document"
        viewBox={`0 0 ${svgWidth} ${svgHeight}`}
        className="w-full h-44 sm:h-52 overflow-visible"
      >
        <title>Run Quality History Trendline</title>
        <desc>Historical quality scores across successive rule runs</desc>

        {/* Baseline line at 80% (High quality threshold) */}
        <line
          x1={20}
          y1={svgHeight - 25 - 0.8 * (svgHeight - 50)}
          x2={svgWidth - 20}
          y2={svgHeight - 25 - 0.8 * (svgHeight - 50)}
          stroke="currentColor"
          strokeDasharray="4 4"
          className="text-emerald-500/40"
        />

        {/* Trendline */}
        <path
          d={pathD}
          fill="none"
          stroke="currentColor"
          strokeWidth={3}
          strokeLinecap="round"
          strokeLinejoin="round"
          className="text-teal-600 dark:text-teal-400"
        />

        {/* Data points */}
        {points.map(({ x, y, bucket }) => {
          const token = chart?.drillDownTokens ? chart.drillDownTokens[bucket.label] : null;

          return (
            <circle
              key={bucket.label}
              cx={x}
              cy={y}
              r={6}
              className={`fill-white dark:fill-slate-900 stroke-teal-600 dark:stroke-teal-400 stroke-2 transition-transform hover:scale-125 ${
                token ? 'cursor-pointer' : ''
              }`}
              tabIndex={token ? 0 : -1}
              role={token ? 'button' : undefined}
              aria-label={`Run ${bucket.label}: score ${bucket.percentage.toFixed(1)}`}
              onClick={() => {
                if (token && onSelect) onSelect(token);
              }}
              onKeyDown={(e) => {
                if ((e.key === 'Enter' || e.key === ' ') && token && onSelect) {
                  e.preventDefault();
                  onSelect(token);
                }
              }}
              onMouseEnter={() =>
                onHover({
                  label: bucket.label,
                  count: bucket.count,
                  percentage: bucket.percentage,
                })
              }
              onMouseLeave={() => onHover(null)}
            />
          );
        })}
      </svg>
    </div>
  );
}
