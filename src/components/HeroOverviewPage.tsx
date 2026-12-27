import { useMemo } from 'react';
import { AlertTriangle, ArrowRight, CheckCircle2, Compass, FlaskConical } from 'lucide-react';
import { useI18n } from '../i18n/I18nContext';
import type { DatasetProfile, ProcessedRow, WorkspaceTab } from '../types/pipeline';
import { DEMO_DATASETS, type DemoDatasetId } from '../utils/demoDatasets';
import { ISSUE_CODE_LABEL } from '../utils/pipelineEngine';
import { Button } from './ui';

interface HeroOverviewPageProps {
  beforeProfile: DatasetProfile | null;
  afterProfile: DatasetProfile | null;
  rowSplitCounts: { cleaned: number; override: number; quarantined: number; excluded: number };
  processedRows?: ProcessedRow[];
  isLoading?: boolean;
  onNavigate: (tab: WorkspaceTab) => void;
  onLoadDemoDataset?: (id: DemoDatasetId) => void;
  onStartTour?: () => void;
}

interface PreviewExample {
  id: string;
  column: string;
  sourceRow?: number;
  before: string;
  after: string;
  outcome: 'cleaned' | 'quarantined';
  note: string;
}

const PRODUCT_PILLARS = [
  {
    index: '01.',
    colorClass: 'text-primary',
    title: 'Quarantine first',
    detail: 'Ambiguous records are isolated with reason codes, never silently dropped.',
  },
  {
    index: '02.',
    colorClass: 'text-success',
    title: 'Row-level provenance',
    detail: 'Every edit traces back to its unaltered source row with SHA-256 proof.',
  },
  {
    index: '03.',
    colorClass: 'text-attention',
    title: 'Repeatable runs',
    detail: 'Same input and rule version always produce identical, comparable outputs.',
  },
];

function buildPreviewExamples(
  processedRows: ProcessedRow[] | undefined,
  beforeProfile: DatasetProfile
): PreviewExample[] {
  const examples: PreviewExample[] = [];

  if (processedRows && processedRows.length > 0) {
    // 1. Collect real cleaned cell transformations
    const cleanedTransformations: PreviewExample[] = [];
    for (const row of processedRows) {
      if (row.status !== 'cleaned' && row.status !== 'approved_override') continue;
      for (const col of Object.keys(row.originalValues)) {
        const before = row.originalValues[col] ?? '';
        const after = row.cleanedValues[col] ?? '';
        if (before !== after) {
          cleanedTransformations.push({
            id: `c-${row.sourceRow}-${col}`,
            column: col,
            sourceRow: row.sourceRow,
            before: before === '' ? '(missing)' : before,
            after: after === '' ? '(empty)' : after,
            outcome: 'cleaned',
            note: 'Normalized',
          });
        }
      }
    }

    // 2. Collect real quarantined issues (prefer cell-specific values)
    const quarantinedItems: PreviewExample[] = [];
    for (const row of processedRows) {
      if (row.status !== 'quarantined') continue;
      for (const issue of row.issues) {
        if (issue.column === '*') continue;
        const raw = row.originalValues[issue.column] ?? issue.rawValue;
        quarantinedItems.push({
          id: `q-${row.sourceRow}-${issue.column}-${issue.code}`,
          column: issue.column,
          sourceRow: row.sourceRow,
          before: raw.trim() === '' ? '(missing)' : raw,
          after: 'Quarantined',
          outcome: 'quarantined',
          note: ISSUE_CODE_LABEL[issue.code] || issue.code,
        });
      }
    }

    // Also include auto-cleaned cells from quarantined rows if no fully-cleaned row was transformed
    if (cleanedTransformations.length === 0) {
      for (const row of processedRows) {
        for (const col of Object.keys(row.originalValues)) {
          const before = row.originalValues[col] ?? '';
          const after = row.cleanedValues[col] ?? '';
          if (before !== after && !row.issues.some((i) => i.column === col)) {
            cleanedTransformations.push({
              id: `qc-${row.sourceRow}-${col}`,
              column: col,
              sourceRow: row.sourceRow,
              before: before === '' ? '(missing)' : before,
              after: after === '' ? '(empty)' : after,
              outcome: 'cleaned',
              note: 'Normalized',
            });
          }
        }
      }
    }

    // Mix up to 3: prefer 2 cleaned + 1 quarantined or 1 cleaned + 2 quarantined so both outcomes show
    const taken = new Set<string>();
    const pick = (item: PreviewExample) => {
      if (examples.length >= 3 || taken.has(`${item.column}:${item.before}`)) return;
      taken.add(`${item.column}:${item.before}`);
      examples.push(item);
    };

    if (cleanedTransformations.length > 0) pick(cleanedTransformations[0]);
    if (quarantinedItems.length > 0) pick(quarantinedItems[0]);
    if (cleanedTransformations.length > 1) pick(cleanedTransformations[1]);
    if (quarantinedItems.length > 1) pick(quarantinedItems[1]);
    cleanedTransformations.forEach(pick);
    quarantinedItems.forEach(pick);
  }

  // Fill remaining slots from live profile sample values if dataset has fewer than 3 changes/flags
  if (examples.length < 3) {
    for (const col of beforeProfile.columns) {
      if (examples.length >= 3) break;
      const sample = col.sampleValues[0];
      if (!sample) continue;
      const hasIssues = col.invalidTypeCount > 0 || col.missingCount > 0;
      examples.push({
        id: `p-${col.column}`,
        column: col.column,
        before: sample,
        after: hasIssues ? 'Needs review' : sample,
        outcome: hasIssues ? 'quarantined' : 'cleaned',
        note: hasIssues
          ? `${col.missingCount + col.invalidTypeCount} flagged`
          : 'Verified clean',
      });
    }
  }

  return examples.slice(0, 3);
}

function LivePanelSkeleton() {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading live dataset preview"
      className="glass-panel rounded-3xl p-6 sm:p-8 flex flex-col justify-between gap-6 animate-pulse"
    >
      <div className="space-y-2">
        <div className="h-7 w-56 rounded-lg bg-border" />
        <div className="h-4 w-72 max-w-full rounded bg-border" />
      </div>

      <div className="space-y-2.5">
        {[0, 1, 2].map((i) => (
          <div
            key={i}
            className="rounded-2xl bg-surface border border-border p-3.5 flex items-center justify-between gap-3"
          >
            <div className="space-y-1.5 flex-1">
              <div className="h-3 w-20 rounded bg-border" />
              <div className="h-4 w-44 max-w-full rounded bg-border" />
            </div>
            <div className="h-6 w-20 rounded-md bg-border shrink-0" />
          </div>
        ))}
      </div>

      <div className="space-y-4 pt-4 border-t border-border">
        <div className="space-y-2">
          <div className="h-3.5 w-40 rounded bg-border" />
          <div className="h-2.5 w-full rounded-full bg-border" />
        </div>
        <div className="space-y-2">
          <div className="h-3.5 w-48 rounded bg-border" />
          <div className="h-3 w-full rounded-full bg-border" />
        </div>
      </div>
      <span className="sr-only">Loading dataset summary…</span>
    </div>
  );
}

export function HeroOverviewPage({
  beforeProfile,
  afterProfile,
  rowSplitCounts,
  processedRows,
  isLoading = false,
  onNavigate,
  onLoadDemoDataset,
  onStartTour,
}: HeroOverviewPageProps) {
  const { t, formatNumber, formatPercent } = useI18n();
  const showSkeleton = isLoading || !beforeProfile || !afterProfile;

  const cleanCount = rowSplitCounts.cleaned + rowSplitCounts.override;
  const quarantinedCount = rowSplitCounts.quarantined;
  const excludedCount = rowSplitCounts.excluded;
  const totalRows = cleanCount + quarantinedCount + excludedCount;

  const cleanPct = totalRows > 0 ? (cleanCount / totalRows) * 100 : 0;
  const quarantinedPct = totalRows > 0 ? (quarantinedCount / totalRows) * 100 : 0;
  const excludedPct = totalRows > 0 ? (excludedCount / totalRows) * 100 : 0;

  const examples = useMemo(
    () => (beforeProfile ? buildPreviewExamples(processedRows, beforeProfile) : []),
    [processedRows, beforeProfile]
  );

  const beforePct = beforeProfile?.completenessPct ?? 0;
  const afterPct = afterProfile?.completenessPct ?? 0;
  const deltaPct = afterPct - beforePct;

  return (
    <div className="space-y-10 sm:space-y-14 py-4 sm:py-8 animate-glass-in">
      {/* Bold Minimal Hero Split */}
      <section className="grid lg:grid-cols-12 gap-8 lg:gap-10 items-stretch">
        {/* Left Copy Column */}
        <div className="lg:col-span-6 flex flex-col justify-center gap-7 sm:gap-8">
          <p className="text-sm sm:text-base font-bold text-primary tracking-wide">
            {t('hero.eyebrow')}
          </p>

          <h1 className="font-display text-5xl sm:text-6xl xl:text-[4.9rem] font-extrabold leading-[0.98] tracking-tight text-text">
            {t('hero.headlinePart1')}{' '}
            <span className="prism-text">{t('hero.headlinePart2')}</span>{' '}
            <span className="block sm:inline">{t('hero.headlinePart3')}</span>
          </h1>

          <p className="text-lg sm:text-2xl leading-relaxed text-text-muted max-w-xl font-medium">
            {t('hero.subtitle')}
          </p>

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <Button
              variant="primary"
              onClick={() => onNavigate('upload')}
              className="px-7 py-4 text-base rounded-2xl"
            >
              <span>{t('hero.openWorkspace')}</span>
              <ArrowRight className="h-5 w-5 stroke-[2.5]" aria-hidden="true" />
            </Button>
            <Button
              variant="secondary"
              onClick={() => onNavigate('profile')}
              className="px-6 py-4 text-base rounded-2xl"
            >
              <span>{t('hero.viewProfile')}</span>
            </Button>
            {onStartTour && (
              <Button
                variant="secondary"
                onClick={onStartTour}
                className="px-5 py-4 text-base rounded-2xl"
              >
                <Compass className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{t('hero.startTour')}</span>
              </Button>
            )}
          </div>

          {onLoadDemoDataset && (
            <div className="pt-2 space-y-2" aria-label={t('status.syntheticDemo')}>
              <p className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-text-muted">
                <FlaskConical className="h-3.5 w-3.5 text-attention" aria-hidden="true" />
                <span>{t('hero.tryDemoHeading')}</span>
              </p>
              <div className="flex flex-wrap items-center gap-2.5">
                {DEMO_DATASETS.map((demo) => (
                  <button
                    key={demo.id}
                    type="button"
                    onClick={() => onLoadDemoDataset(demo.id)}
                    className="inline-flex items-center gap-2 rounded-xl border border-border bg-surface hover:border-primary/60 hover:bg-primary/8 px-3.5 py-2 text-xs sm:text-sm font-bold text-text transition-colors cursor-pointer"
                  >
                    <FlaskConical className="h-3.5 w-3.5 text-attention shrink-0" aria-hidden="true" />
                    <span>{demo.title}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="pt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm font-semibold text-text-muted">
            <span>{t('hero.metaStages')}</span>
            <span aria-hidden="true">·</span>
            <span>{t('hero.metaVerified')}</span>
            <span aria-hidden="true">·</span>
            <span>{t('hero.metaNoDeletes')}</span>
          </div>
        </div>

        {/* Right Live Before-and-After Panel (or Skeleton while loading) */}
        <div className="lg:col-span-6">
          {showSkeleton ? (
            <LivePanelSkeleton />
          ) : (
            <div className="glass-panel rounded-3xl p-6 sm:p-8 h-full flex flex-col justify-between gap-6">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div>
                  <h2 className="font-display text-2xl sm:text-3xl font-extrabold text-text tracking-tight">
                    {t('hero.liveTitle')}
                  </h2>
                  <p className="text-sm text-text-muted">
                    {t('hero.liveSubtitle', { count: formatNumber(totalRows) })}
                  </p>
                </div>
                <span className="font-mono text-xs font-bold tabular-nums text-text-muted">
                  {t('hero.colsCount', { count: formatNumber(beforeProfile.columnCount) })}
                </span>
              </div>

              {/* 1. Three live cell examples becoming clean or quarantined */}
              <div className="space-y-2.5" aria-label={t('hero.sampleValues', { count: examples.length })}>
                <p className="text-xs font-bold text-text-muted">
                  {t('hero.sampleValues', { count: formatNumber(examples.length) })}
                </p>
                {examples.length === 0 ? (
                  <p className="text-sm text-text-muted rounded-2xl bg-surface border border-border p-4">
                    {t('hero.emptySamples')}
                  </p>
                ) : (
                  <ul className="space-y-2">
                    {examples.map((ex) => {
                      const isClean = ex.outcome === 'cleaned';
                      return (
                        <li
                          key={ex.id}
                          className="rounded-2xl bg-surface border border-border px-4 py-3 flex items-center justify-between gap-3"
                        >
                          <div className="min-w-0 space-y-1">
                            <p className="text-[11px] font-mono font-semibold text-text-muted">
                              {ex.sourceRow ? `Row #${ex.sourceRow} · ` : ''}
                              {ex.column}
                            </p>
                            <div className="flex flex-wrap items-center gap-2 font-mono text-xs sm:text-sm min-w-0">
                              <span className="text-text-muted line-through decoration-danger/60 break-all">
                                {ex.before}
                              </span>
                              <ArrowRight
                                className="h-3.5 w-3.5 text-text-muted shrink-0"
                                aria-hidden="true"
                              />
                              <span
                                className={`font-bold break-all ${
                                  isClean ? 'text-success' : 'text-attention'
                                }`}
                              >
                                {ex.after}
                              </span>
                            </div>
                          </div>
                          <span
                            className={`inline-flex items-center gap-1 text-xs font-bold shrink-0 whitespace-nowrap ${
                              isClean ? 'text-success' : 'text-attention'
                            }`}
                          >
                            {isClean ? (
                              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            ) : (
                              <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            )}
                            <span>{ex.note}</span>
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>

              {/* 2. Completeness before and after */}
              <div className="space-y-3 pt-4 border-t border-border">
                <div className="flex items-baseline justify-between gap-2">
                  <p className="text-xs font-bold text-text-muted">
                    {t('hero.completenessTitle')}
                  </p>
                  {Math.abs(deltaPct) >= 0.05 && (
                    <span
                      className={`font-mono text-xs font-bold tabular-nums ${
                        deltaPct > 0 ? 'text-success' : 'text-danger'
                      }`}
                    >
                      {deltaPct > 0 ? '+' : ''}
                      {formatPercent(deltaPct, 1)}
                    </span>
                  )}
                </div>

                <div className="space-y-2 tabular-nums">
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-xs font-semibold">
                      <span className="text-text-muted">{t('hero.beforeRaw')}</span>
                      <span className="font-mono text-text">{formatPercent(beforePct, 1)}</span>
                    </div>
                    <div
                      role="progressbar"
                      aria-label={t('hero.beforeRaw')}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={Math.round(beforePct)}
                      className="h-2 w-full rounded-full bg-surface border border-border overflow-hidden"
                    >
                      <div
                        className="h-full bg-text-muted/60 transition-[width] duration-300"
                        style={{ width: `${Math.max(0, Math.min(100, beforePct))}%` }}
                      />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-xs font-semibold">
                      <span className="text-text-muted">{t('hero.afterCleaned')}</span>
                      <span className="font-mono text-success">{formatPercent(afterPct, 1)}</span>
                    </div>
                    <div
                      role="progressbar"
                      aria-label={t('hero.afterCleaned')}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={Math.round(afterPct)}
                      className="h-2 w-full rounded-full bg-surface border border-border overflow-hidden"
                    >
                      <div
                        className="h-full bg-success transition-[width] duration-300"
                        style={{ width: `${Math.max(0, Math.min(100, afterPct))}%` }}
                      />
                    </div>
                  </div>
                </div>
              </div>

              {/* 3. Cleaned / Quarantined / Excluded stacked bar */}
              <div className="space-y-2.5 pt-4 border-t border-border">
                <div className="flex items-baseline justify-between gap-2">
                  <p className="text-xs font-bold text-text-muted">{t('hero.rowOutcomes')}</p>
                  <span className="font-mono text-xs font-semibold text-text-muted tabular-nums">
                    {t('hero.totalRows', { count: formatNumber(totalRows) })}
                  </span>
                </div>

                <div
                  role="img"
                  aria-label={`${t('status.cleaned')} ${formatNumber(cleanCount)} (${formatPercent(cleanPct, 0)}), ${t('status.quarantined')} ${formatNumber(quarantinedCount)} (${formatPercent(quarantinedPct, 0)}), ${t('status.excluded')} ${formatNumber(excludedCount)} (${formatPercent(excludedPct, 0)})`}
                  className="flex h-3.5 w-full rounded-full overflow-hidden bg-surface border border-border"
                >
                  {cleanCount > 0 && (
                    <div
                      className="h-full bg-success transition-[width] duration-300"
                      style={{ width: `${cleanPct}%` }}
                    />
                  )}
                  {quarantinedCount > 0 && (
                    <div
                      className="h-full bg-attention transition-[width] duration-300"
                      style={{ width: `${quarantinedPct}%` }}
                    />
                  )}
                  {excludedCount > 0 && (
                    <div
                      className="h-full bg-text-muted/50 transition-[width] duration-300"
                      style={{ width: `${excludedPct}%` }}
                    />
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs font-semibold tabular-nums">
                  <span className="inline-flex items-center gap-1.5 text-text">
                    <span className="h-2.5 w-2.5 rounded-full bg-success shrink-0" aria-hidden="true" />
                    {t('status.cleaned')} <strong className="font-mono">{formatNumber(cleanCount)}</strong>
                  </span>
                  <span className="inline-flex items-center gap-1.5 text-text">
                    <span className="h-2.5 w-2.5 rounded-full bg-attention shrink-0" aria-hidden="true" />
                    {t('status.quarantined')} <strong className="font-mono">{formatNumber(quarantinedCount)}</strong>
                  </span>
                  <span className="inline-flex items-center gap-1.5 text-text-muted">
                    <span className="h-2.5 w-2.5 rounded-full bg-text-muted/50 shrink-0" aria-hidden="true" />
                    {t('status.excluded')} <strong className="font-mono">{formatNumber(excludedCount)}</strong>
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Minimal 3-Pillar Product Review Strip */}
      <section className="grid md:grid-cols-3 gap-5">
        {[
          {
            index: '01.',
            colorClass: 'text-primary',
            title: t('hero.pillar1Title'),
            detail: t('hero.pillar1Detail'),
          },
          {
            index: '02.',
            colorClass: 'text-success',
            title: t('hero.pillar2Title'),
            detail: t('hero.pillar2Detail'),
          },
          {
            index: '03.',
            colorClass: 'text-attention',
            title: t('hero.pillar3Title'),
            detail: t('hero.pillar3Detail'),
          },
        ].map((pillar) => (
          <div
            key={pillar.index}
            className="glass-panel rounded-3xl p-7 sm:p-8 space-y-2.5"
          >
            <p className={`font-mono text-sm font-bold ${pillar.colorClass}`}>
              {pillar.index}
            </p>
            <h3 className="font-display text-2xl font-extrabold text-text tracking-tight">
              {pillar.title}
            </h3>
            <p className="text-base leading-relaxed text-text-muted">
              {pillar.detail}
            </p>
          </div>
        ))}
      </section>
    </div>
  );
}
