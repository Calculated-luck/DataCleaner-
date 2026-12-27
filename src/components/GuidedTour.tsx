import { useEffect, useRef } from 'react';
import { ArrowLeft, ArrowRight, Compass, X } from 'lucide-react';
import type { WorkspaceTab } from '../types/pipeline';

export const GUIDED_TOUR_STORAGE_KEY = 'cleandata_guided_tour_dismissed_v1';

export interface GuidedTourStep {
  id: string;
  title: string;
  description: string;
  targetTab: WorkspaceTab;
  highlightLabel: string;
}

export const GUIDED_TOUR_STEPS: readonly GuidedTourStep[] = [
  {
    id: 'upload-demo',
    title: 'Upload a File or Try a Demo',
    description:
      'Drop CSV, XLSX, TSV, JSON, or NDJSON files—or load a synthetic demo dataset. Your original file is preserved unaltered with a local SHA-256 checksum.',
    targetTab: 'upload',
    highlightLabel: 'Stage 1 · Upload & Preserve',
  },
  {
    id: 'profile-schema',
    title: 'Profile & Schema',
    description:
      'Inspect inferred column types, missingness, duplicates, and quality scores. Adjust required flags, bounds, or regex constraints before running rules.',
    targetTab: 'profile',
    highlightLabel: 'Stage 2 · Profile & Schema',
  },
  {
    id: 'rules-dry-run',
    title: 'Rules & Dry-Run Preview',
    description:
      'Tune safe cleaning rules, preview changes before applying, and export or import portable .cleandata.json recipe bundles with zero raw rows included.',
    targetTab: 'rules',
    highlightLabel: 'Stage 3 · Rules & Recipes',
  },
  {
    id: 'table-charts',
    title: 'Interactive Table & Charts',
    description:
      'Review Cleaned, Quarantined, Excluded, and Original rows side-by-side. Compare cell diffs, inspect row lineage, or undo review actions at any time.',
    targetTab: 'data',
    highlightLabel: 'Stage 4 · Inspect & Review',
  },
  {
    id: 'verify-export',
    title: 'Verify & Export',
    description:
      'Download formula-safe CSV, TSV, JSON, or NDJSON outputs, a printable audit report, and a SHA-256 receipt manifest you can verify right in the browser.',
    targetTab: 'export',
    highlightLabel: 'Stage 5 · Export & Verify',
  },
] as const;

export function clampTourStep(stepIndex: number): number {
  if (!Number.isFinite(stepIndex)) return 0;
  return Math.max(0, Math.min(GUIDED_TOUR_STEPS.length - 1, Math.trunc(stepIndex)));
}

export function isTourDismissed(storage?: Storage | null): boolean {
  const ls = storage !== undefined ? storage : typeof localStorage !== 'undefined' ? localStorage : null;
  if (!ls) return false;
  try {
    return ls.getItem(GUIDED_TOUR_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function setTourDismissed(dismissed: boolean, storage?: Storage | null): void {
  const ls = storage !== undefined ? storage : typeof localStorage !== 'undefined' ? localStorage : null;
  if (!ls) return;
  try {
    if (dismissed) {
      ls.setItem(GUIDED_TOUR_STORAGE_KEY, 'true');
    } else {
      ls.removeItem(GUIDED_TOUR_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

export interface GuidedTourProps {
  isOpen: boolean;
  stepIndex: number;
  onStepChange: (nextIndex: number, targetTab: WorkspaceTab) => void;
  onClose: (markDismissed: boolean) => void;
}

export function GuidedTour({
  isOpen,
  stepIndex,
  onStepChange,
  onClose,
}: GuidedTourProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const clamped = clampTourStep(stepIndex);
  const step = GUIDED_TOUR_STEPS[clamped];
  const isFirst = clamped === 0;
  const isLast = clamped === GUIDED_TOUR_STEPS.length - 1;
  const progressPct = ((clamped + 1) / GUIDED_TOUR_STEPS.length) * 100;

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  useEffect(() => {
    if (isOpen && containerRef.current) {
      const nextBtn = containerRef.current.querySelector<HTMLButtonElement>('[data-tour-primary="true"]');
      nextBtn?.focus();
    }
  }, [isOpen, clamped]);

  if (!isOpen) return null;

  const handleBack = () => {
    const prev = clampTourStep(clamped - 1);
    onStepChange(prev, GUIDED_TOUR_STEPS[prev].targetTab);
  };

  const handleNext = () => {
    if (isLast) {
      onClose(true);
      return;
    }
    const next = clampTourStep(clamped + 1);
    onStepChange(next, GUIDED_TOUR_STEPS[next].targetTab);
  };

  return (
    <aside
      ref={containerRef}
      role="dialog"
      aria-modal="false"
      aria-labelledby="guided-tour-title"
      className="fixed bottom-5 right-5 z-40 w-[calc(100vw-2.5rem)] max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-[#1a73e8]/35 dark:border-[#8ab4f8]/35 shadow-2xl p-5 space-y-4 animate-glass-in no-print"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs font-bold text-[#1a73e8] dark:text-[#8ab4f8]">
            <Compass className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{step.highlightLabel}</span>
          </div>
          <h2
            id="guided-tour-title"
            className="font-display text-lg font-extrabold text-slate-950 dark:text-white tracking-tight"
          >
            {step.title}
          </h2>
        </div>
        <button
          type="button"
          onClick={() => onClose(true)}
          aria-label="Close guided walkthrough"
          className="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-300">
        {step.description}
      </p>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-[11px] font-bold text-slate-500 dark:text-slate-400 tabular-nums">
          <span>
            Step {clamped + 1} of {GUIDED_TOUR_STEPS.length}
          </span>
          <span>{Math.round(progressPct)}%</span>
        </div>
        <div
          role="progressbar"
          aria-label="Walkthrough progress"
          aria-valuemin={1}
          aria-valuemax={GUIDED_TOUR_STEPS.length}
          aria-valuenow={clamped + 1}
          className="h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden"
        >
          <div
            className="h-full rounded-full bg-[#1a73e8] dark:bg-[#8ab4f8] transition-[width] duration-200"
            style={{ width: `${progressPct}%` }}
          />
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 pt-1">
        <button
          type="button"
          onClick={() => onClose(true)}
          className="text-xs font-bold text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-white px-2 py-1.5 rounded-lg cursor-pointer"
        >
          Skip tour
        </button>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={isFirst}
            onClick={handleBack}
            className="inline-flex items-center gap-1 rounded-xl border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Back</span>
          </button>
          <button
            type="button"
            data-tour-primary="true"
            onClick={handleNext}
            className="inline-flex items-center gap-1 rounded-xl bg-[#1a73e8] hover:bg-[#1765cc] dark:bg-[#4285F4] dark:hover:bg-[#5c98f6] px-3.5 py-2 text-xs font-bold text-white cursor-pointer"
          >
            <span>{isLast ? 'Finish' : 'Next'}</span>
            {!isLast && <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />}
          </button>
        </div>
      </div>
    </aside>
  );
}
