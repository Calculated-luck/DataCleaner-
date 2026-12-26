import { useRef, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  FileSpreadsheet,
  Lock,
  Upload,
  XCircle,
} from 'lucide-react';
import { SAMPLE_DATASETS, type SampleDatasetDef } from '../data/samples';
import type { PreservedDataset } from '../types/pipeline';
import { formatBytes } from '../utils/fileParser';

interface UploadStageProps {
  dataset: PreservedDataset | null;
  availableSheets: string[];
  onUploadFile: (file: File) => void;
  onSelectSheet: (sheetName: string) => void;
  onLoadSample: (sample: SampleDatasetDef) => void;
  onProceedToProfile: () => void;
  isProcessing: boolean;
  uploadError: string | null;
}

const QUALITY_FAILURES = [
  { title: 'Missing values', detail: 'Blanks, NULL, N/A, and ?? tokens detected and standardized.' },
  { title: 'Duplicate records', detail: 'Exact duplicates deduplicated; conflicting duplicate IDs quarantined.' },
  { title: 'Inconsistent formats', detail: 'Mixed text casing, stray spaces, and non-ISO dates normalized safely.' },
  { title: 'Invalid data types', detail: 'Suspect OCR typos like 12O and malformed emails flagged for review.' },
  { title: 'Schema mismatches', detail: 'Editable column types, required rules, uniqueness, and numeric bounds.' },
  { title: 'Unreliable analysis', detail: 'Every transformation explained with a SHA-256 hash and row lineage.' },
];

const MESSY_TOKENS = ['12O', 'N/A', '??', '03/04', 'NULL', 'pune', '-4', 'dup'];

export function UploadStage({
  dataset,
  availableSheets,
  onUploadFile,
  onSelectSheet,
  onLoadSample,
  onProceedToProfile,
  isProcessing,
  uploadError,
}: UploadStageProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) onUploadFile(file);
  };

  return (
    <div className="space-y-8">
      {/* Hero Split — Bold, Big, Character-Rich Display Typography */}
      <div className="grid lg:grid-cols-12 gap-6 items-stretch">
        <div className="lg:col-span-7 glass-panel rounded-3xl p-7 sm:p-10 flex flex-col justify-between gap-8">
          <div className="space-y-5">
            <p className="text-sm font-semibold text-teal-700 dark:text-teal-300">
              HLT-AUT-32 · Public Dataset Cleaning &amp; Provenance Pipeline
            </p>
            <h1 className="font-display text-4xl sm:text-5xl xl:text-[3.5rem] font-extrabold leading-[1.04] tracking-tight text-slate-950 dark:text-white">
              Turn messy public datasets into trustworthy, explainable data.
            </h1>
            <p className="text-lg sm:text-xl leading-relaxed text-slate-700 dark:text-slate-300 max-w-2xl">
              CleanData doesn’t blindly delete bad data. It cleans what is safe,
              quarantines what is uncertain, and explains every transformation.
            </p>
          </div>

          {/* Slide 1 Transformation Visual Strip */}
          <div className="glass-subtle rounded-2xl px-5 py-4 flex flex-wrap items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 font-mono text-sm font-medium text-rose-700 dark:text-rose-300 tabular-nums">
              {MESSY_TOKENS.map((tok) => (
                <span key={tok}>{tok}</span>
              ))}
            </div>
            <div className="flex items-center gap-2.5 text-sm font-semibold text-teal-700 dark:text-teal-300 whitespace-nowrap">
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
              <span>Messy</span>
              <span aria-hidden="true">·</span>
              <span>Clean</span>
              <span aria-hidden="true">·</span>
              <span>Traceable</span>
            </div>
          </div>
        </div>

        {/* Upload Dropzone Card */}
        <div className="lg:col-span-5 glass-panel rounded-3xl p-7 sm:p-8 flex flex-col justify-between gap-6">
          <div>
            <h2 className="font-display text-2xl font-bold text-slate-950 dark:text-white">
              Upload CSV or Excel
            </h2>
            <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-300">
              Supports <span className="font-mono font-medium">.csv</span>,{' '}
              <span className="font-mono font-medium">.xlsx</span>, and{' '}
              <span className="font-mono font-medium">.xls</span> up to 25 MB.
              Runs completely in your browser.
            </p>
          </div>

          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
            onClick={() => inputRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                inputRef.current?.click();
              }
            }}
            aria-label="Drop CSV or Excel file here or press Enter to browse"
            className={`flex-1 min-h-[200px] rounded-2xl border-2 border-dashed p-6 flex flex-col items-center justify-center text-center gap-3 transition-all duration-150 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-500 ${
              isDragging
                ? 'border-teal-500 bg-teal-500/12 dark:bg-teal-400/12 scale-[1.01]'
                : 'border-slate-900/18 dark:border-white/20 bg-white/35 dark:bg-slate-950/25 hover:border-teal-500/70 hover:bg-white/55 dark:hover:bg-slate-900/45'
            }`}
          >
            <input
              ref={inputRef}
              type="file"
              accept=".csv,.xlsx,.xls,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) onUploadFile(file);
                e.target.value = '';
              }}
            />
            <div className="h-14 w-14 rounded-2xl bg-teal-600/12 dark:bg-teal-400/15 flex items-center justify-center">
              <Upload className="h-7 w-7 text-teal-700 dark:text-teal-300" aria-hidden="true" />
            </div>
            <div>
              <p className="text-base font-bold text-slate-950 dark:text-white">
                {isProcessing ? 'Validating and hashing file…' : 'Drop your dataset here'}
              </p>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
                or click to choose a file from your device
              </p>
            </div>
          </div>

          {uploadError && (
            <div
              role="alert"
              className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-3 text-sm font-medium text-rose-800 dark:text-rose-200"
            >
              {uploadError}
            </div>
          )}

          {dataset && availableSheets.length > 1 && (
            <div className="flex items-center justify-between gap-3">
              <label
                htmlFor="sheet-select"
                className="text-sm font-semibold text-slate-700 dark:text-slate-200 whitespace-nowrap"
              >
                Workbook sheet
              </label>
              <select
                id="sheet-select"
                value={dataset.sheetName}
                onChange={(e) => onSelectSheet(e.target.value)}
                className="glass-subtle rounded-xl px-3 py-2 text-sm font-medium text-slate-900 dark:text-white focus:outline-2 focus:outline-teal-500"
              >
                {availableSheets.map((s) => (
                  <option key={s} value={s} className="bg-white dark:bg-slate-900">
                    {s}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      </div>

      {/* Loaded File Validation & SHA-256 Preservation Panel (Stages 2 & 3) */}
      {dataset && (
        <section className="glass-panel rounded-3xl p-7 sm:p-8 space-y-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1.5">
              <p className="text-sm font-semibold text-teal-700 dark:text-teal-300">
                Stages 2 &amp; 3 complete · Original file preserved unaltered
              </p>
              <h2 className="font-display text-2xl sm:text-3xl font-bold text-slate-950 dark:text-white">
                {dataset.fileName}
              </h2>
              <p className="text-sm text-slate-600 dark:text-slate-300 tabular-nums">
                {formatBytes(dataset.fileSizeBytes)} · {dataset.rows.length} rows ·{' '}
                {dataset.headers.length} columns · Sheet {dataset.sheetName}
              </p>
            </div>
            <button
              type="button"
              onClick={onProceedToProfile}
              className="inline-flex items-center gap-2 rounded-xl bg-teal-600 hover:bg-teal-700 dark:bg-teal-400 dark:hover:bg-teal-300 px-5 py-3 text-sm font-bold text-white dark:text-slate-950 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <span>Inspect profile &amp; schema</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          <div className="grid md:grid-cols-12 gap-5">
            {/* SHA-256 Preservation Digest */}
            <div className="md:col-span-5 glass-subtle rounded-2xl p-5 flex flex-col justify-between gap-3">
              <div className="flex items-center gap-2.5 text-sm font-bold text-slate-900 dark:text-white">
                <Lock className="h-4 w-4 text-teal-700 dark:text-teal-300" aria-hidden="true" />
                <span>Original SHA-256 fingerprint</span>
              </div>
              <p className="font-mono text-xs leading-relaxed break-all text-slate-800 dark:text-slate-200 select-all">
                {dataset.sha256}
              </p>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                Computed in-browser with Web Crypto API before any cleaning step runs.
              </p>
            </div>

            {/* File Validation Checks */}
            <div className="md:col-span-7 grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {dataset.validation.checks.map((check) => (
                <div
                  key={check.name}
                  className="glass-subtle rounded-2xl p-4 flex flex-col gap-1.5"
                >
                  <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
                    {check.passed ? (
                      <CheckCircle2 className="h-4 w-4 text-teal-600 dark:text-teal-400 shrink-0" aria-hidden="true" />
                    ) : (
                      <XCircle className="h-4 w-4 text-rose-600 dark:text-rose-400 shrink-0" aria-hidden="true" />
                    )}
                    <span className="truncate">{check.name}</span>
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-300">
                    {check.detail}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      {/* Sample Messy Datasets (Slide 2 Demo + Larger Realistic Public Dataset) */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 className="font-display text-2xl sm:text-3xl font-bold text-slate-950 dark:text-white">
              Try a messy sample dataset
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-300">
              Load the exact Slide 2 pitch deck dataset or a larger 25-row municipal supply ledger.
            </p>
          </div>
        </div>
        <div className="grid md:grid-cols-2 gap-5">
          {SAMPLE_DATASETS.map((sample) => {
            const isLoaded = dataset?.fileName === sample.fileName;
            return (
              <div
                key={sample.id}
                className="glass-panel rounded-3xl p-6 sm:p-7 flex flex-col justify-between gap-5"
              >
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-3 text-xs font-semibold text-slate-600 dark:text-slate-300 tabular-nums">
                    <span className="inline-flex items-center gap-1.5">
                      <FileSpreadsheet className="h-4 w-4 text-teal-700 dark:text-teal-300" aria-hidden="true" />
                      {sample.fileName}
                    </span>
                    <span>{sample.expectedRows} rows</span>
                  </div>
                  <h3 className="font-display text-2xl font-bold text-slate-950 dark:text-white">
                    {sample.title}
                  </h3>
                  <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                    {sample.subtitle}
                  </p>
                  <p className="pt-1 text-xs font-mono text-slate-600 dark:text-slate-400">
                    {sample.highlights.join(' · ')}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => onLoadSample(sample)}
                    className={`inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-bold transition-colors cursor-pointer whitespace-nowrap ${
                      isLoaded
                        ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-950'
                        : 'bg-teal-600 hover:bg-teal-700 dark:bg-teal-400 dark:hover:bg-teal-300 text-white dark:text-slate-950'
                    }`}
                  >
                    <span>{isLoaded ? 'Reload sample' : 'Load dataset'}</span>
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </button>
                  {isLoaded && (
                    <button
                      type="button"
                      onClick={onProceedToProfile}
                      className="text-sm font-semibold text-teal-700 dark:text-teal-300 hover:underline cursor-pointer whitespace-nowrap"
                    >
                      Open profile
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Slide 2 Common Quality Failures Overview */}
      <section className="glass-panel rounded-3xl p-7 sm:p-8 space-y-5">
        <div>
          <h2 className="font-display text-2xl sm:text-3xl font-bold text-slate-950 dark:text-white">
            Six quality failures caught automatically
          </h2>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
            Manual cleaning is slow and hard to reproduce. Every failure below is detected, classified, and traced back to its source row.
          </p>
        </div>
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-x-8 gap-y-5 pt-2 border-t border-slate-900/10 dark:border-white/10">
          {QUALITY_FAILURES.map((item, idx) => (
            <div key={item.title} className="space-y-1">
              <p className="text-xs font-mono font-semibold text-teal-700 dark:text-teal-300 tabular-nums">
                0{idx + 1}.
              </p>
              <h3 className="text-base font-bold text-slate-950 dark:text-white">
                {item.title}
              </h3>
              <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                {item.detail}
              </p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
