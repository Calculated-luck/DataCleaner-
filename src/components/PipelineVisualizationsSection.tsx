import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Check,
  CheckCircle2,
  Copy,
  Layers,
  PieChart as PieChartIcon,
  ShieldCheck,
} from 'lucide-react';
import { shortHash } from '../utils/hash';
import type {
  BeforeAfterMetricKey,
  CompositionSegment,
  CompositionSegmentKey,
  PipelineVisualizationPayload,
} from '../utils/visualizationSelector';
import { EmptyState } from './ui';

interface PipelineVisualizationsSectionProps {
  payload: PipelineVisualizationPayload;
}

const SEGMENT_COLORS: Record<CompositionSegment['colorToken'], { fill: string; textClass: string; bgClass: string }> = {
  success: {
    fill: 'var(--color-success, #16a34a)',
    textClass: 'text-success',
    bgClass: 'bg-success',
  },
  primary: {
    fill: 'var(--color-primary, #1a73e8)',
    textClass: 'text-primary',
    bgClass: 'bg-primary',
  },
  danger: {
    fill: 'var(--color-danger, #dc2626)',
    textClass: 'text-danger',
    bgClass: 'bg-danger',
  },
  muted: {
    fill: 'var(--color-text-muted, #64748b)',
    textClass: 'text-text-muted',
    bgClass: 'bg-text-muted',
  },
};

function describeArcPath(
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
  startAngle: number,
  endAngle: number
): string {
  const toRad = (deg: number) => ((deg - 90) * Math.PI) / 180;
  const x1 = cx + outerR * Math.cos(toRad(startAngle));
  const y1 = cy + outerR * Math.sin(toRad(startAngle));
  const x2 = cx + outerR * Math.cos(toRad(endAngle));
  const y2 = cy + outerR * Math.sin(toRad(endAngle));
  const x3 = cx + innerR * Math.cos(toRad(endAngle));
  const y3 = cy + innerR * Math.sin(toRad(endAngle));
  const x4 = cx + innerR * Math.cos(toRad(startAngle));
  const y4 = cy + innerR * Math.sin(toRad(startAngle));
  const largeArc = endAngle - startAngle > 180 ? 1 : 0;

  return [
    `M ${x1.toFixed(3)} ${y1.toFixed(3)}`,
    `A ${outerR} ${outerR} 0 ${largeArc} 1 ${x2.toFixed(3)} ${y2.toFixed(3)}`,
    `L ${x3.toFixed(3)} ${y3.toFixed(3)}`,
    `A ${innerR} ${innerR} 0 ${largeArc} 0 ${x4.toFixed(3)} ${y4.toFixed(3)}`,
    'Z',
  ].join(' ');
}

async function copyHashText(value: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch {
      // Fallback below
    }
  }
  if (typeof document !== 'undefined') {
    const el = document.createElement('textarea');
    el.value = value;
    el.setAttribute('readonly', '');
    el.style.position = 'fixed';
    el.style.opacity = '0';
    document.body.appendChild(el);
    el.select();
    try {
      return document.execCommand('copy');
    } catch {
      return false;
    } finally {
      document.body.removeChild(el);
    }
  }
  return false;
}

export function PipelineVisualizationsSection({
  payload,
}: PipelineVisualizationsSectionProps) {
  const [hiddenSegments, setHiddenSegments] = useState<Set<CompositionSegmentKey>>(new Set());
  const [hoveredSegment, setHoveredSegment] = useState<CompositionSegmentKey | null>(null);
  const [barMode, setBarMode] = useState<'grouped' | 'stacked'>('grouped');
  const [enabledMetrics, setEnabledMetrics] = useState<Set<BeforeAfterMetricKey>>(
    () =>
      new Set([
        'validRows',
        'missingOrNull',
        'typeMismatches',
        'duplicates',
        'outlierOrConstraintViolations',
      ])
  );
  const [hoveredMetric, setHoveredMetric] = useState<BeforeAfterMetricKey | null>(null);
  const [workGroupBy, setWorkGroupBy] = useState<'column' | 'rule'>('column');
  const [workView, setWorkView] = useState<'bars' | 'table'>('bars');
  const [copiedHash, setCopiedHash] = useState(false);

  const visibleSegments = useMemo(
    () => payload.segments.filter((s) => !hiddenSegments.has(s.key) && s.count > 0),
    [payload.segments, hiddenSegments]
  );

  const visibleSegmentTotal = useMemo(
    () => visibleSegments.reduce((sum, s) => sum + s.count, 0),
    [visibleSegments]
  );

  const donutArcs = useMemo(() => {
    if (visibleSegmentTotal === 0) return [];
    let angle = 0;
    const gap = visibleSegments.length > 1 ? 1.5 : 0;
    return visibleSegments.map((seg) => {
      const span = (seg.count / visibleSegmentTotal) * 360;
      const startAngle = angle + gap / 2;
      const endAngle = angle + span - gap / 2;
      angle += span;
      return {
        seg,
        isFullCircle: visibleSegments.length === 1 || span >= 359.9,
        startAngle,
        endAngle: Math.max(startAngle + 0.4, endAngle),
      };
    });
  }, [visibleSegments, visibleSegmentTotal]);

  const activeDonutFocus = useMemo(() => {
    if (hoveredSegment) {
      return payload.segments.find((s) => s.key === hoveredSegment) ?? null;
    }
    return null;
  }, [hoveredSegment, payload.segments]);

  const visibleMetrics = useMemo(
    () => payload.beforeAfter.filter((m) => enabledMetrics.has(m.key)),
    [payload.beforeAfter, enabledMetrics]
  );

  const chartMax = useMemo(() => {
    if (visibleMetrics.length === 0) return 1;
    const maxVal = visibleMetrics.reduce((max, m) => {
      const candidate = barMode === 'stacked' ? m.before + m.after : Math.max(m.before, m.after);
      return Math.max(max, candidate);
    }, 0);
    return Math.max(1, maxVal);
  }, [visibleMetrics, barMode]);

  const workItems = workGroupBy === 'column' ? payload.remainingWork.byColumn : payload.remainingWork.byRule;
  const maxWorkCount = useMemo(
    () => workItems.reduce((max, item) => Math.max(max, item.count), 0),
    [workItems]
  );

  const toggleSegment = (key: CompositionSegmentKey) => {
    setHiddenSegments((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleMetric = (key: BeforeAfterMetricKey) => {
    setEnabledMetrics((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        if (next.size === 1) return prev;
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };

  const handleCopyChecksum = async () => {
    if (!payload.checksumSha256) return;
    const ok = await copyHashText(payload.checksumSha256);
    if (ok) {
      setCopiedHash(true);
      window.setTimeout(() => setCopiedHash(false), 2000);
    }
  };

  if (payload.state === 'loading') {
    return (
      <section aria-busy="true" aria-label="Loading pipeline analytics" className="space-y-4">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="glass-panel rounded-2xl p-5 h-24 animate-pulse bg-surface" />
          ))}
        </div>
        <div className="grid lg:grid-cols-12 gap-5">
          <div className="lg:col-span-4 glass-panel rounded-3xl h-72 animate-pulse bg-surface" />
          <div className="lg:col-span-8 glass-panel rounded-3xl h-72 animate-pulse bg-surface" />
        </div>
      </section>
    );
  }

  if (payload.state === 'empty') {
    return (
      <EmptyState
        title="No pipeline analytics yet"
        text="Upload a CSV or Excel dataset to inspect row outcomes, before-and-after metrics, and remaining cleanup items."
      />
    );
  }

  const comparison = payload.schemaComparison;
  const comparisonTone =
    comparison.status === 'match'
      ? 'text-success border-success/35 bg-success/10'
      : comparison.status === 'changed'
      ? 'text-attention border-attention/35 bg-attention/10'
      : 'text-text-muted border-border bg-surface';

  const svgWidth = 560;
  const svgHeight = 250;
  const pad = { top: 20, right: 16, bottom: 44, left: 44 };
  const plotW = svgWidth - pad.left - pad.right;
  const plotH = svgHeight - pad.top - pad.bottom;
  const yTicks = 4;

  return (
    <section
      aria-label="Pipeline cleaning visualizations"
      className="space-y-5"
    >
      <p className="sr-only">{payload.screenReaderSummary}</p>

      {/* Partial-run notice */}
      {payload.state === 'partial' && (
        <div
          role="status"
          className="rounded-2xl border border-primary/30 bg-primary/10 px-4 py-3 flex items-center gap-2.5 text-xs font-semibold text-text"
        >
          <AlertTriangle className="h-4 w-4 text-primary shrink-0" aria-hidden="true" />
          <span>
            Partial run detected: {payload.processedCount} of {payload.totalRows} rows processed ({payload.unprocessedCount} remaining to clean).
          </span>
        </div>
      )}

      {/* KPI Summary Bar + Checksum & Schema Comparison Status */}
      <div className="glass-panel rounded-3xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
          <div className="flex flex-wrap items-center gap-2.5">
            {payload.checksumSha256 ? (
              <button
                type="button"
                onClick={() => void handleCopyChecksum()}
                title={`SHA-256: ${payload.checksumSha256} (click to copy)`}
                aria-label={`Copy original file checksum ${payload.checksumSha256}`}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-2.5 py-1 font-mono text-[11px] font-semibold text-text hover:bg-surface-raised cursor-pointer"
              >
                <ShieldCheck className="h-3.5 w-3.5 text-success shrink-0" aria-hidden="true" />
                <span>SHA-256 {shortHash(payload.checksumSha256, 8, 6)}</span>
                {copiedHash ? (
                  <Check className="h-3 w-3 text-success" aria-hidden="true" />
                ) : (
                  <Copy className="h-3 w-3 text-text-muted" aria-hidden="true" />
                )}
              </button>
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-2.5 py-1 font-mono text-[11px] text-text-muted">
                No preserved checksum
              </span>
            )}

            <span
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-semibold ${comparisonTone}`}
              title={comparison.detail}
            >
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{comparison.label}</span>
              {comparison.latestRuleVersion && (
                <span className="font-mono opacity-80">· {comparison.latestRuleVersion}</span>
              )}
            </span>
          </div>

          <span className="text-[11px] font-mono tabular-nums text-text-muted">
            Reconciliation: {payload.reconciliation.segmentSum}/{payload.reconciliation.totalRows} rows (
            {payload.reconciliation.pctSum.toFixed(1)}%)
          </span>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {[
            { kpi: payload.kpis.total, accent: 'text-text', sub: 'Accounted source records' },
            { kpi: payload.kpis.cleaned, accent: 'text-success', sub: 'Ready for downstream use' },
            { kpi: payload.kpis.remaining, accent: 'text-primary', sub: 'Unprocessed rows pending' },
            { kpi: payload.kpis.quarantined, accent: 'text-danger', sub: 'Held for human review' },
          ].map(({ kpi, accent, sub }) => (
            <div key={kpi.key} className="space-y-0.5">
              <p className="text-xs font-semibold text-text-muted">{kpi.label}</p>
              <div className="flex items-baseline gap-2 tabular-nums">
                <p className={`font-display text-3xl sm:text-4xl font-extrabold ${accent}`}>
                  {kpi.count}
                </p>
                <span className="font-mono text-xs font-semibold text-text-muted">
                  {kpi.pct.toFixed(1)}%
                </span>
              </div>
              <p className="text-[11px] text-text-muted">{sub}</p>
            </div>
          ))}
        </div>
      </div>

      {/* Main Charts Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Interactive Inline SVG Donut Chart */}
        <article className="lg:col-span-5 glass-panel rounded-3xl p-5 sm:p-6 flex flex-col justify-between gap-4">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="font-display text-lg font-bold text-text flex items-center gap-2">
                <PieChartIcon className="h-4 w-4 text-primary" aria-hidden="true" />
                Row composition
              </h2>
              <p className="text-xs text-text-muted">
                Click legend items to filter segments.
              </p>
            </div>
            {hiddenSegments.size > 0 && (
              <button
                type="button"
                onClick={() => setHiddenSegments(new Set())}
                className="text-[11px] font-semibold text-primary hover:underline cursor-pointer"
              >
                Show all
              </button>
            )}
          </div>

          <div className="relative mx-auto flex items-center justify-center w-52 h-52 sm:w-56 sm:h-56">
            <svg
              viewBox="0 0 220 220"
              role="img"
              aria-label={`Donut chart showing row composition: ${payload.segments
                .map((s) => `${s.label} ${s.count} (${s.pct}%)`)
                .join(', ')}`}
              className="w-full h-full overflow-visible"
            >
              {donutArcs.length === 0 ? (
                <circle
                  cx={110}
                  cy={110}
                  r={76}
                  fill="none"
                  stroke="var(--color-border, #cbd5e1)"
                  strokeWidth={28}
                />
              ) : (
                donutArcs.map(({ seg, isFullCircle, startAngle, endAngle }) => {
                  const isHovered = hoveredSegment === seg.key;
                  const outerR = isHovered ? 98 : 92;
                  const innerR = 60;
                  const fill = SEGMENT_COLORS[seg.colorToken].fill;

                  return isFullCircle ? (
                    <circle
                      key={seg.key}
                      cx={110}
                      cy={110}
                      r={(outerR + innerR) / 2}
                      fill="none"
                      stroke={fill}
                      strokeWidth={outerR - innerR}
                      tabIndex={0}
                      role="button"
                      aria-label={`${seg.label}: ${seg.count} rows (${seg.pct}%)`}
                      onMouseEnter={() => setHoveredSegment(seg.key)}
                      onMouseLeave={() => setHoveredSegment(null)}
                      onFocus={() => setHoveredSegment(seg.key)}
                      onBlur={() => setHoveredSegment(null)}
                      onClick={() => toggleSegment(seg.key)}
                      className="cursor-pointer transition-all duration-150 focus:outline-none"
                    >
                      <title>{`${seg.label}: ${seg.count} (${seg.pct}%)`}</title>
                    </circle>
                  ) : (
                    <path
                      key={seg.key}
                      d={describeArcPath(110, 110, outerR, innerR, startAngle, endAngle)}
                      fill={fill}
                      opacity={hoveredSegment && !isHovered ? 0.55 : 1}
                      tabIndex={0}
                      role="button"
                      aria-label={`${seg.label}: ${seg.count} rows (${seg.pct}%)`}
                      onMouseEnter={() => setHoveredSegment(seg.key)}
                      onMouseLeave={() => setHoveredSegment(null)}
                      onFocus={() => setHoveredSegment(seg.key)}
                      onBlur={() => setHoveredSegment(null)}
                      onClick={() => toggleSegment(seg.key)}
                      className="cursor-pointer transition-all duration-150 focus:outline-none"
                    >
                      <title>{`${seg.label}: ${seg.count} (${seg.pct}%)`}</title>
                    </path>
                  );
                })
              )}
            </svg>

            {/* Center readout */}
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center px-8">
              <span className="font-display text-3xl font-extrabold text-text tabular-nums leading-none">
                {activeDonutFocus ? activeDonutFocus.count : visibleSegmentTotal}
              </span>
              <span className="mt-1 text-[11px] font-semibold text-text-muted leading-tight">
                {activeDonutFocus
                  ? `${activeDonutFocus.label} (${activeDonutFocus.pct.toFixed(1)}%)`
                  : hiddenSegments.size > 0
                  ? 'Visible rows'
                  : 'Total rows'}
              </span>
            </div>
          </div>

          {/* Clickable legend */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
            {payload.segments.map((seg) => {
              const hidden = hiddenSegments.has(seg.key);
              const style = SEGMENT_COLORS[seg.colorToken];
              return (
                <button
                  key={seg.key}
                  type="button"
                  onClick={() => toggleSegment(seg.key)}
                  onMouseEnter={() => setHoveredSegment(seg.key)}
                  onMouseLeave={() => setHoveredSegment(null)}
                  aria-pressed={!hidden}
                  className={`flex items-center justify-between gap-2 rounded-xl border px-2.5 py-1.5 text-left text-xs transition-colors cursor-pointer ${
                    hidden
                      ? 'border-border bg-surface opacity-50 line-through'
                      : 'border-border bg-surface hover:bg-surface-raised'
                  }`}
                >
                  <span className="inline-flex items-center gap-1.5 min-w-0">
                    <span className={`h-2.5 w-2.5 rounded-full shrink-0 ${style.bgClass}`} aria-hidden="true" />
                    <span className="font-medium text-text truncate">{seg.label}</span>
                  </span>
                  <span className="font-mono font-semibold text-text tabular-nums shrink-0">
                    {seg.count} <span className="text-text-muted text-[11px]">{seg.pct.toFixed(1)}%</span>
                  </span>
                </button>
              );
            })}
          </div>
        </article>

        {/* Grouped / Stacked Inline SVG Before vs After Bar Chart */}
        <article className="lg:col-span-7 glass-panel rounded-3xl p-5 sm:p-6 flex flex-col justify-between gap-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="font-display text-lg font-bold text-text flex items-center gap-2">
                <BarChart3 className="h-4 w-4 text-primary" aria-hidden="true" />
                Before vs. After quality metrics
              </h2>
              <p className="text-xs text-text-muted">
                Compare raw counts against post-cleaning output.
              </p>
            </div>

            <div
              role="group"
              aria-label="Bar chart layout mode"
              className="inline-flex items-center rounded-xl border border-border bg-surface p-0.5 text-[11px] font-semibold"
            >
              <button
                type="button"
                onClick={() => setBarMode('grouped')}
                aria-pressed={barMode === 'grouped'}
                className={`rounded-lg px-2.5 py-1 cursor-pointer ${
                  barMode === 'grouped' ? 'bg-primary text-on-primary' : 'text-text-muted hover:text-text'
                }`}
              >
                Grouped
              </button>
              <button
                type="button"
                onClick={() => setBarMode('stacked')}
                aria-pressed={barMode === 'stacked'}
                className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 cursor-pointer ${
                  barMode === 'stacked' ? 'bg-primary text-on-primary' : 'text-text-muted hover:text-text'
                }`}
              >
                <Layers className="h-3 w-3" aria-hidden="true" />
                Stacked
              </button>
            </div>
          </div>

          {/* Metric toggles */}
          <div className="flex flex-wrap items-center gap-1.5">
            {payload.beforeAfter.map((m) => {
              const active = enabledMetrics.has(m.key);
              return (
                <button
                  key={m.key}
                  type="button"
                  onClick={() => toggleMetric(m.key)}
                  aria-pressed={active}
                  className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition-colors cursor-pointer ${
                    active
                      ? 'border-primary/40 bg-primary/10 text-text'
                      : 'border-border bg-surface text-text-muted hover:text-text'
                  }`}
                >
                  {m.shortLabel}
                </button>
              );
            })}
          </div>

          <div className="relative w-full">
            <svg
              viewBox={`0 0 ${svgWidth} ${svgHeight}`}
              role="img"
              aria-label={`Before versus after ${barMode} bar chart for ${visibleMetrics
                .map((m) => `${m.label}: before ${m.before}, after ${m.after}`)
                .join('; ')}`}
              className="w-full h-auto"
            >
              {/* Horizontal gridlines & Y ticks */}
              {Array.from({ length: yTicks + 1 }).map((_, i) => {
                const ratio = i / yTicks;
                const y = pad.top + plotH - ratio * plotH;
                const val = Math.round(chartMax * ratio);
                return (
                  <g key={i}>
                    <line
                      x1={pad.left}
                      y1={y}
                      x2={svgWidth - pad.right}
                      y2={y}
                      stroke="var(--color-border, #cbd5e1)"
                      strokeDasharray={i === 0 ? undefined : '3 3'}
                    />
                    <text
                      x={pad.left - 8}
                      y={y + 4}
                      textAnchor="end"
                      fontSize="11"
                      fill="var(--color-text-muted, #64748b)"
                      fontFamily="monospace"
                    >
                      {val}
                    </text>
                  </g>
                );
              })}

              {/* Bars */}
              {visibleMetrics.map((m, idx) => {
                const bandW = plotW / visibleMetrics.length;
                const bandX = pad.left + idx * bandW;
                const centerX = bandX + bandW / 2;
                const isHovered = hoveredMetric === m.key;

                const beforeH = (m.before / chartMax) * plotH;
                const afterH = (m.after / chartMax) * plotH;
                const barW = Math.min(28, bandW * (barMode === 'grouped' ? 0.3 : 0.48));

                return (
                  <g
                    key={m.key}
                    tabIndex={0}
                    onMouseEnter={() => setHoveredMetric(m.key)}
                    onMouseLeave={() => setHoveredMetric(null)}
                    onFocus={() => setHoveredMetric(m.key)}
                    onBlur={() => setHoveredMetric(null)}
                    className="cursor-pointer focus:outline-none"
                  >
                    <title>{`${m.label} — Before: ${m.before}, After: ${m.after} (${m.delta > 0 ? '+' : ''}${m.delta})`}</title>
                    <rect
                      x={bandX + 2}
                      y={pad.top}
                      width={Math.max(4, bandW - 4)}
                      height={plotH}
                      rx={8}
                      fill={isHovered ? 'var(--color-primary, #1a73e8)' : 'transparent'}
                      opacity={0.06}
                    />
                    {barMode === 'grouped' ? (
                      <>
                        <rect
                          x={centerX - barW - 3}
                          y={pad.top + plotH - beforeH}
                          width={barW}
                          height={Math.max(0, beforeH)}
                          rx={5}
                          fill="var(--color-text-muted, #64748b)"
                          opacity={0.78}
                        />
                        <rect
                          x={centerX + 3}
                          y={pad.top + plotH - afterH}
                          width={barW}
                          height={Math.max(0, afterH)}
                          rx={5}
                          fill={m.improved ? 'var(--color-primary, #1a73e8)' : 'var(--color-attention, #d97706)'}
                        />
                      </>
                    ) : (
                      <>
                        <rect
                          x={centerX - barW / 2}
                          y={pad.top + plotH - beforeH}
                          width={barW}
                          height={Math.max(0, beforeH)}
                          rx={4}
                          fill="var(--color-text-muted, #64748b)"
                          opacity={0.78}
                        />
                        <rect
                          x={centerX - barW / 2}
                          y={pad.top + plotH - beforeH - afterH}
                          width={barW}
                          height={Math.max(0, afterH)}
                          rx={4}
                          fill={m.improved ? 'var(--color-primary, #1a73e8)' : 'var(--color-attention, #d97706)'}
                        />
                      </>
                    )}
                    <text
                      x={centerX}
                      y={svgHeight - 18}
                      textAnchor="middle"
                      fontSize="11"
                      fontWeight="600"
                      fill="var(--color-text, #0f172a)"
                    >
                      {m.shortLabel}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>

          {/* Series legend & live hover readout */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2.5 text-xs">
            <div className="flex items-center gap-4 text-text-muted font-medium">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-text-muted/80" aria-hidden="true" />
                Before
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-primary" aria-hidden="true" />
                After (improved)
              </span>
            </div>
            {hoveredMetric ? (
              (() => {
                const m = payload.beforeAfter.find((x) => x.key === hoveredMetric);
                if (!m) return null;
                return (
                  <span className="font-mono text-xs font-semibold text-text tabular-nums">
                    {m.label}: {m.before} → {m.after} ({m.delta > 0 ? `+${m.delta}` : m.delta})
                  </span>
                );
              })()
            ) : (
              <span className="text-[11px] text-text-muted">Hover or focus a bar for exact deltas</span>
            )}
          </div>
        </article>
      </div>

      {/* Compact Remaining-Work Breakdown */}
      <article className="glass-panel rounded-3xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-lg font-bold text-text">
              Remaining work breakdown
            </h2>
            <p className="text-xs text-text-muted">
              {payload.remainingWork.totalPendingIssues === 0
                ? 'All quality issues and unprocessed rows are resolved.'
                : `${payload.remainingWork.totalPendingIssues} pending issue${
                    payload.remainingWork.totalPendingIssues === 1 ? '' : 's'
                  } ranked by highest count first.`}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div
              role="group"
              aria-label="Group remaining work by"
              className="inline-flex items-center rounded-xl border border-border bg-surface p-0.5 text-[11px] font-semibold"
            >
              <button
                type="button"
                onClick={() => setWorkGroupBy('column')}
                aria-pressed={workGroupBy === 'column'}
                className={`rounded-lg px-2.5 py-1 cursor-pointer ${
                  workGroupBy === 'column' ? 'bg-primary text-on-primary' : 'text-text-muted hover:text-text'
                }`}
              >
                By column
              </button>
              <button
                type="button"
                onClick={() => setWorkGroupBy('rule')}
                aria-pressed={workGroupBy === 'rule'}
                className={`rounded-lg px-2.5 py-1 cursor-pointer ${
                  workGroupBy === 'rule' ? 'bg-primary text-on-primary' : 'text-text-muted hover:text-text'
                }`}
              >
                By rule
              </button>
            </div>

            <div
              role="group"
              aria-label="Remaining work display style"
              className="inline-flex items-center rounded-xl border border-border bg-surface p-0.5 text-[11px] font-semibold"
            >
              <button
                type="button"
                onClick={() => setWorkView('bars')}
                aria-pressed={workView === 'bars'}
                className={`rounded-lg px-2.5 py-1 cursor-pointer ${
                  workView === 'bars' ? 'bg-primary text-on-primary' : 'text-text-muted hover:text-text'
                }`}
              >
                Bars
              </button>
              <button
                type="button"
                onClick={() => setWorkView('table')}
                aria-pressed={workView === 'table'}
                className={`rounded-lg px-2.5 py-1 cursor-pointer ${
                  workView === 'table' ? 'bg-primary text-on-primary' : 'text-text-muted hover:text-text'
                }`}
              >
                Table
              </button>
            </div>
          </div>
        </div>

        {workItems.length === 0 ? (
          <div className="rounded-2xl border border-success/30 bg-success/10 px-4 py-4 flex items-center gap-2.5 text-sm font-semibold text-success">
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>No pending cleanup work remains.</span>
          </div>
        ) : workView === 'bars' ? (
          <div className="space-y-2.5">
            {workItems.map((item, idx) => {
              const isTop = idx === 0 && item.count === maxWorkCount;
              const widthPct = maxWorkCount > 0 ? Math.max(4, (item.count / maxWorkCount) * 100) : 0;
              return (
                <div
                  key={item.key}
                  className={`rounded-xl border px-3.5 py-2.5 space-y-1.5 ${
                    isTop
                      ? 'border-danger/35 bg-danger/5'
                      : 'border-border bg-surface'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-text inline-flex items-center gap-2">
                      <span className={workGroupBy === 'column' ? 'font-mono' : ''}>
                        {item.label}
                      </span>
                      {isTop && (
                        <span className="text-[10px] font-bold uppercase tracking-wide text-danger">
                          Highest
                        </span>
                      )}
                    </span>
                    <span className="font-mono tabular-nums text-text-muted">
                      <strong className="text-text">{item.count}</strong> ({item.pct.toFixed(1)}%)
                      {item.invalidCount > 0 ? ` · ${item.invalidCount} invalid` : ''}
                      {item.warningCount > 0 ? ` · ${item.warningCount} warning` : ''}
                    </span>
                  </div>
                  <div className="h-2 w-full rounded-full bg-border/60 overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all duration-200 ${
                        isTop ? 'bg-danger' : 'bg-primary'
                      }`}
                      style={{ width: `${widthPct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="overflow-x-auto rounded-2xl border border-border">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-border bg-surface text-text-muted font-semibold">
                  <th className="py-2.5 px-3">{workGroupBy === 'column' ? 'Column' : 'Rule'}</th>
                  <th className="py-2.5 px-3 text-right">Pending</th>
                  <th className="py-2.5 px-3 text-right">Share</th>
                  <th className="py-2.5 px-3 text-right">Invalid</th>
                  <th className="py-2.5 px-3 text-right">Warning</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border tabular-nums font-mono">
                {workItems.map((item, idx) => {
                  const isTop = idx === 0 && item.count === maxWorkCount;
                  return (
                    <tr key={item.key} className={isTop ? 'bg-danger/5 font-semibold' : ''}>
                      <td className={`py-2.5 px-3 text-text ${workGroupBy === 'column' ? 'font-mono' : 'font-sans'}`}>
                        {item.label}
                        {isTop && (
                          <span className="ml-2 font-sans text-[10px] font-bold uppercase text-danger">
                            Highest
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right text-text">{item.count}</td>
                      <td className="py-2.5 px-3 text-right text-text-muted">{item.pct.toFixed(1)}%</td>
                      <td className="py-2.5 px-3 text-right text-danger">{item.invalidCount}</td>
                      <td className="py-2.5 px-3 text-right text-attention">{item.warningCount}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </article>
    </section>
  );
}
