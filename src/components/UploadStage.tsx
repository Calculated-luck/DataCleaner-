import { useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  ClipboardPaste,
  Copy,
  FileSpreadsheet,
  FlaskConical,
  HardDrive,
  Lock,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import { SAMPLE_DATASETS, type SampleDatasetDef } from '../data/samples';
import type { PreservedDataset } from '../types/pipeline';
import {
  DEMO_DATASETS,
  type DemoDatasetId,
  isDemoDatasetFileName,
} from '../utils/demoDatasets';
import { formatBytes } from '../utils/fileParser';
import {
  FILE_ACCEPT_ATTRIBUTE,
  LARGE_FILE_GUIDANCE_BYTES,
  sanitizeFileName,
  validateFileName,
  validateFileSelectionCount,
} from '../utils/fileValidation';
import type { PipelineProgressEvent } from '../utils/pipelineWorkerClient';

interface UploadStageProps {
  dataset: PreservedDataset | null;
  availableSheets: string[];
  onUploadFile: (file: File) => void;
  onPasteCsv: (csvText: string, fileName: string) => void;
  onSelectSheet: (sheetName: string) => void;
  onLoadSample: (sample: SampleDatasetDef) => void;
  onLoadDemoDataset?: (id: DemoDatasetId) => void;
  onProceedToProfile: () => void;
  isProcessing: boolean;
  progressEvent?: PipelineProgressEvent | null;
  workerMode?: 'worker' | 'main-thread-fallback';
  activeUploadSizeBytes?: number | null;
  onCancelProcessing?: () => void;
  uploadError: string | null;
  onUploadError?: (msg: string | null) => void;
  preservationWarning?: string | null;
}

const STAGE_LABEL: Record<PipelineProgressEvent['stage'], string> = {
  validating: 'Validating file',
  parsing: 'Parsing records',
  preserving: 'Preserving original',
  profiling: 'Profiling columns',
  cleaning: 'Applying cleaning rules',
  done: 'Complete',
  cancelled: 'Cancelled',
  error: 'Error',
};

function formatElapsed(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

const QUALITY_FAILURES = [
  { title: 'Missing values', detail: 'Blanks, NULL, N/A, and ?? tokens detected and standardized.' },
  { title: 'Duplicate records', detail: 'Exact duplicates deduplicated; conflicting duplicate IDs quarantined.' },
  { title: 'Inconsistent formats', detail: 'Mixed text casing, stray spaces, and non-ISO dates normalized safely.' },
  { title: 'Invalid data types', detail: 'Suspect OCR typos like 12O and malformed emails flagged for review.' },
  { title: 'Schema mismatches', detail: 'Editable types, required rules, allowed lists, regex, and numeric bounds.' },
  { title: 'Unreliable analysis', detail: 'Every transformation explained with a SHA-256 hash and row lineage.' },
];

const MESSY_TOKENS = ['12O', 'N/A', '??', '03/04', 'NULL', 'pune', '-4', 'dup'];

export function UploadStage({
  dataset,
  availableSheets,
  onUploadFile,
  onPasteCsv,
  onSelectSheet,
  onLoadSample,
  onLoadDemoDataset,
  onProceedToProfile,
  isProcessing,
  progressEvent = null,
  workerMode = 'worker',
  activeUploadSizeBytes = null,
  onCancelProcessing,
  uploadError,
  onUploadError,
  preservationWarning,
}: UploadStageProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [uploadMode, setUploadMode] = useState<'file' | 'paste'>('file');
  const [pasteText, setPasteText] = useState('');
  const [pasteName, setPasteName] = useState('pasted_dataset.csv');
  const [copiedHash, setCopiedHash] = useState(false);

  const guidanceSizeBytes =
    activeUploadSizeBytes && activeUploadSizeBytes > LARGE_FILE_GUIDANCE_BYTES
      ? activeUploadSizeBytes
      : dataset && dataset.fileSizeBytes > LARGE_FILE_GUIDANCE_BYTES
        ? dataset.fileSizeBytes
        : null;

  const resetFileInput = () => {
    if (inputRef.current) {
      inputRef.current.value = '';
    }
  };

  const processSelectedFiles = (files: FileList | null) => {
    const count = files?.length ?? 0;
    const countCheck = validateFileSelectionCount(count);
    if (!countCheck.valid) {
      onUploadError?.(countCheck.error);
      resetFileInput();
      return;
    }
    const file = files?.[0];
    if (file) {
      onUploadError?.(null);
      onUploadFile(file);
    }
    resetFileInput();
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    processSelectedFiles(e.dataTransfer.files);
  };

  const handleCopyHash = async () => {
    if (!dataset?.sha256) return;
    try {
      await navigator.clipboard.writeText(dataset.sha256);
      setCopiedHash(true);
      window.setTimeout(() => setCopiedHash(false), 1800);
    } catch {
      // clipboard blocked
    }
  };

  const handlePasteSubmit = () => {
    const trimmed = pasteText.trim();
    if (!trimmed) return;
    onUploadError?.(null);
    const rawName = pasteName.trim() || 'pasted_dataset.csv';
    const candidate = rawName.toLowerCase().endsWith('.csv') ? rawName : `${rawName}.csv`;
    const nameCheck = validateFileName(candidate);
    if (!nameCheck.valid) {
      onUploadError?.(`${nameCheck.check.name}: ${nameCheck.check.detail}`);
      return;
    }
    onPasteCsv(trimmed, sanitizeFileName(nameCheck.sanitizedName));
  };

  return (
    <div className="space-y-8 animate-glass-in">
      {/* Hero Split — Bold, Big, Character-Rich Display Typography */}
      <div className="grid lg:grid-cols-12 gap-6 items-stretch">
        <div className="lg:col-span-7 glass-panel rounded-3xl p-8 sm:p-11 flex flex-col justify-between gap-9">
          <div className="space-y-6">
            <p className="text-sm sm:text-base font-bold text-[#1a73e8] dark:text-[#8ab4f8] tracking-wide">
              HLT-AUT-32 · Public Dataset Cleaning &amp; Provenance Pipeline
            </p>
            <h1 className="font-display text-4xl sm:text-5xl xl:text-[4rem] font-extrabold leading-[1.02] tracking-tight text-slate-950 dark:text-white">
              Turn messy public datasets into <span className="prism-text">trustworthy, explainable</span> data.
            </h1>
            <p className="text-lg sm:text-[1.35rem] leading-relaxed text-slate-700 dark:text-slate-200 max-w-2xl font-medium">
              CleanData doesn’t blindly delete bad data. It cleans what is safe,
              quarantines what is uncertain, and explains every transformation.
            </p>
          </div>

          {/* Slide 1 Transformation Visual Strip */}
          <div className="glass-subtle rounded-2xl px-6 py-4.5 flex flex-wrap items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5 font-mono text-sm sm:text-base font-semibold text-[#d93025] dark:text-[#f28b82] tabular-nums">
              {MESSY_TOKENS.map((tok) => (
                <span key={tok}>{tok}</span>
              ))}
            </div>
            <div className="flex items-center gap-2.5 text-sm sm:text-base font-bold text-[#188038] dark:text-[#81c995] whitespace-nowrap">
              <ArrowRight className="h-4 w-4 stroke-[2.5]" aria-hidden="true" />
              <span>Messy</span>
              <span aria-hidden="true">·</span>
              <span>Clean</span>
              <span aria-hidden="true">·</span>
              <span>Traceable</span>
            </div>
          </div>
        </div>

        {/* Upload / Paste Card */}
        <div className="lg:col-span-5 glass-panel rounded-3xl p-7 sm:p-9 flex flex-col justify-between gap-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="font-display text-2xl sm:text-3xl font-extrabold text-slate-950 dark:text-white tracking-tight">
                {uploadMode === 'file' ? 'Upload dataset file' : 'Paste raw CSV'}
              </h2>
              <p className="mt-1 text-sm sm:text-[15px] text-slate-600 dark:text-slate-300">
                {uploadMode === 'file' ? (
                  <>
                    Supports <span className="font-mono font-semibold">.csv</span>,{' '}
                    <span className="font-mono font-semibold">.xlsx</span>,{' '}
                    <span className="font-mono font-semibold">.xls</span>,{' '}
                    <span className="font-mono font-semibold">.tsv</span>,{' '}
                    <span className="font-mono font-semibold">.json</span>, and{' '}
                    <span className="font-mono font-semibold">.ndjson</span> up to 25 MB.
                  </>
                ) : (
                  'Paste comma-separated rows copied from spreadsheets or portals.'
                )}
              </p>
            </div>
            <div className="glass-subtle rounded-xl p-1 flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => setUploadMode('file')}
                className={`g-hover-ring g-hover-ring-sm inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-bold transition-colors cursor-pointer ${
                  uploadMode === 'file'
                    ? 'bg-[#1a73e8] text-white dark:bg-[#4285F4]'
                    : 'text-slate-700 dark:text-slate-300'
                }`}
              >
                <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                File
              </button>
              <button
                type="button"
                onClick={() => setUploadMode('paste')}
                className={`g-hover-ring g-hover-ring-sm inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-bold transition-colors cursor-pointer ${
                  uploadMode === 'paste'
                    ? 'bg-[#1a73e8] text-white dark:bg-[#4285F4]'
                    : 'text-slate-700 dark:text-slate-300'
                }`}
              >
                <ClipboardPaste className="h-3.5 w-3.5" aria-hidden="true" />
                Paste
              </button>
            </div>
          </div>

          {uploadMode === 'file' ? (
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
              aria-label="Drop CSV, Excel, TSV, JSON, or NDJSON file here or press Enter to browse"
              className={`g-hover-ring flex-1 min-h-[210px] rounded-2xl border-2 border-dashed p-6 flex flex-col items-center justify-center text-center gap-3.5 transition-all duration-150 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#4285F4] ${
                isDragging
                  ? 'border-[#4285F4] bg-[#4285F4]/12 scale-[1.01]'
                  : 'border-slate-900/20 dark:border-white/22 bg-white/40 dark:bg-slate-950/30 hover:border-transparent hover:bg-white/65 dark:hover:bg-slate-900/55'
              }`}
            >
              <input
                ref={inputRef}
                type="file"
                accept={FILE_ACCEPT_ATTRIBUTE}
                className="hidden"
                onChange={(e) => {
                  processSelectedFiles(e.target.files);
                }}
              />
              <div className="h-16 w-16 rounded-2xl bg-[#4285F4]/14 dark:bg-[#4285F4]/20 flex items-center justify-center">
                <Upload className="h-8 w-8 text-[#1a73e8] dark:text-[#8ab4f8]" aria-hidden="true" />
              </div>
              <div>
                <p className="text-lg font-extrabold text-slate-950 dark:text-white">
                  {isProcessing ? 'Processing in background…' : 'Drop your dataset here'}
                </p>
                <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
                  CSV, XLSX, XLS, TSV, JSON, or NDJSON · up to 25 MB
                </p>
              </div>
            </div>
          ) : (
            <div className="flex-1 flex flex-col gap-3">
              <input
                type="text"
                value={pasteName}
                onChange={(e) => setPasteName(e.target.value)}
                placeholder="Dataset filename (e.g., survey_2026.csv)"
                className="glass-subtle rounded-xl px-3.5 py-2 text-sm font-mono font-semibold text-slate-950 dark:text-white focus:outline-2 focus:outline-teal-500"
              />
              <textarea
                value={pasteText}
                onChange={(e) => setPasteText(e.target.value)}
                placeholder={`record_id,city,date,quantity\n101,Indore,2026-01-12,12\n102,pune,03/04/2026,12O`}
                className="glass-subtle flex-1 min-h-[140px] rounded-xl p-3.5 font-mono text-xs leading-relaxed text-slate-950 dark:text-white placeholder:text-slate-500 focus:outline-2 focus:outline-teal-500 resize-none"
              />
              <button
                type="button"
                disabled={!pasteText.trim() || isProcessing}
                onClick={handlePasteSubmit}
                className="g-hover-ring inline-flex items-center justify-center gap-2 rounded-xl bg-[#1a73e8] hover:bg-[#1765cc] disabled:opacity-45 dark:bg-[#4285F4] dark:hover:bg-[#5c98f6] px-5 py-2.5 text-sm font-bold text-white transition-colors cursor-pointer"
              >
                <ClipboardPaste className="h-4 w-4" aria-hidden="true" />
                <span>Load pasted dataset</span>
              </button>
            </div>
          )}

          {/* Accessible Live Progress Bar while Web Worker / Fallback is running */}
          {(isProcessing || progressEvent?.stage === 'cancelled') && progressEvent && (
            <div
              aria-live="polite"
              aria-atomic="false"
              className="rounded-xl border border-teal-500/35 bg-teal-500/8 dark:bg-teal-400/10 p-4 space-y-2.5"
            >
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-bold text-slate-950 dark:text-white truncate">
                    {STAGE_LABEL[progressEvent.stage]}
                  </p>
                  <p className="text-xs text-slate-600 dark:text-slate-300 tabular-nums">
                    {progressEvent.totalRows > 0
                      ? `${progressEvent.processedRows.toLocaleString()} / ${progressEvent.totalRows.toLocaleString()} rows`
                      : progressEvent.processedRows > 0
                        ? `${progressEvent.processedRows.toLocaleString()} rows`
                        : progressEvent.message || 'Preparing…'}
                    {' · '}
                    {formatElapsed(progressEvent.elapsedMs)}
                    {' · '}
                    {workerMode === 'worker' ? 'Background worker' : 'Main thread'}
                  </p>
                </div>
                {isProcessing && onCancelProcessing && (
                  <button
                    type="button"
                    onClick={onCancelProcessing}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-900/15 dark:border-white/20 bg-white/80 dark:bg-slate-900/70 hover:bg-rose-50 dark:hover:bg-rose-950/60 hover:text-rose-700 dark:hover:text-rose-300 px-3 py-1.5 text-xs font-bold text-slate-800 dark:text-slate-200 transition-colors cursor-pointer shrink-0"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Cancel</span>
                  </button>
                )}
              </div>
              <div
                role="progressbar"
                aria-label={`${STAGE_LABEL[progressEvent.stage]} progress`}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={progressEvent.percent}
                className="h-2 w-full rounded-full bg-slate-900/10 dark:bg-white/15 overflow-hidden"
              >
                <div
                  className={`h-full rounded-full transition-all duration-200 ${
                    progressEvent.stage === 'cancelled'
                      ? 'bg-amber-500'
                      : 'bg-[#1a73e8] dark:bg-[#8ab4f8]'
                  }`}
                  style={{ width: `${Math.max(4, Math.min(100, progressEvent.percent))}%` }}
                />
              </div>
            </div>
          )}

          {/* Non-blocking Large-File Guidance Banner (> 10 MB) */}
          {guidanceSizeBytes !== null && (
            <div
              role="note"
              className="rounded-xl border border-[#1a73e8]/30 bg-[#1a73e8]/8 dark:bg-[#4285F4]/12 px-4 py-3 flex items-start gap-2.5 text-xs sm:text-sm text-slate-800 dark:text-slate-200"
            >
              <HardDrive className="h-4 w-4 shrink-0 mt-0.5 text-[#1a73e8] dark:text-[#8ab4f8]" aria-hidden="true" />
              <div className="space-y-1">
                <p className="font-bold text-slate-950 dark:text-white">
                  Large file detected ({formatBytes(guidanceSizeBytes)}) ·{' '}
                  {workerMode === 'worker' ? 'Web Worker offload active' : 'Main-thread fallback active'}
                </p>
                <p className="text-xs leading-relaxed text-slate-700 dark:text-slate-300">
                  Parsing and cleaning run locally so your tab stays responsive. Keep only this tab focused, prefer CSV/TSV/NDJSON over multi-sheet Excel for fastest throughput, and use Cancel if you need to switch files.
                </p>
              </div>
            </div>
          )}

          {uploadError && (
            <div
              role="status"
              aria-live="polite"
              aria-atomic="true"
              className="rounded-xl border border-danger/40 bg-danger/10 px-4 py-3 text-sm font-semibold text-danger"
            >
              {uploadError}
            </div>
          )}

          {preservationWarning && (
            <div
              role="status"
              aria-live="polite"
              aria-atomic="true"
              className="rounded-xl border border-attention/40 bg-attention/10 px-4 py-3 flex items-start gap-2 text-sm font-semibold text-attention"
            >
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{preservationWarning}</span>
            </div>
          )}

          {dataset && availableSheets.length > 1 && (
            <div className="flex items-center justify-between gap-3">
              <label
                htmlFor="sheet-select"
                className="text-sm font-bold text-slate-700 dark:text-slate-200 whitespace-nowrap"
              >
                Workbook sheet
              </label>
              <select
                id="sheet-select"
                value={dataset.sheetName}
                onChange={(e) => onSelectSheet(e.target.value)}
                className="glass-subtle rounded-xl px-3.5 py-2 text-sm font-semibold text-slate-900 dark:text-white focus:outline-2 focus:outline-teal-500"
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
        <section className="glass-panel rounded-3xl p-7 sm:p-9 space-y-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1.5">
              <p className="text-sm font-bold text-teal-700 dark:text-teal-300">
                Stages 2 &amp; 3 complete · Original file preserved unaltered
              </p>
              <div className="flex flex-wrap items-center gap-2.5">
                <h2 className="font-display text-3xl sm:text-4xl font-extrabold tracking-tight text-slate-950 dark:text-white">
                  {dataset.fileName}
                </h2>
                {isDemoDatasetFileName(dataset.fileName) && (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/50 bg-amber-100/80 dark:bg-amber-950/50 dark:border-amber-500/40 px-3 py-1 text-xs font-bold text-amber-900 dark:text-amber-200">
                    <FlaskConical className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>Synthetic Demo Data</span>
                  </span>
                )}
              </div>
              <p className="text-sm sm:text-base text-slate-600 dark:text-slate-300 tabular-nums font-medium">
                {formatBytes(dataset.fileSizeBytes)} · {dataset.rows.length} rows ·{' '}
                {dataset.headers.length} columns · Sheet {dataset.sheetName}
              </p>
            </div>
            <button
              type="button"
              onClick={onProceedToProfile}
              className="g-hover-ring inline-flex items-center gap-2 rounded-xl bg-slate-950 hover:bg-slate-900 dark:bg-white dark:hover:bg-slate-100 px-6 py-3.5 text-sm sm:text-base font-bold text-white dark:text-slate-950 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <span>Inspect profile &amp; schema</span>
              <ArrowRight className="h-4 w-4 stroke-[2.5]" aria-hidden="true" />
            </button>
          </div>

          <div className="grid md:grid-cols-12 gap-5">
            {/* SHA-256 Preservation Digest */}
            <div className="md:col-span-5 glass-subtle rounded-2xl p-5 flex flex-col justify-between gap-3">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
                  <Lock className="h-4 w-4 text-teal-700 dark:text-teal-300" aria-hidden="true" />
                  <span>Original SHA-256</span>
                </div>
                <button
                  type="button"
                  onClick={handleCopyHash}
                  className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-bold text-teal-700 dark:text-teal-300 hover:bg-teal-500/12 transition-colors cursor-pointer"
                >
                  {copiedHash ? (
                    <>
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                      Copy
                    </>
                  )}
                </button>
              </div>
              <p className="font-mono text-xs sm:text-[13px] leading-relaxed break-all text-slate-900 dark:text-slate-100 select-all">
                {dataset.sha256}
              </p>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                Computed locally via Web Crypto API before any cleaning rule executes.
              </p>
            </div>

            {/* File Validation Checks */}
            <div className="md:col-span-7 grid sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
              {dataset.validation.checks.map((check) => (
                <div
                  key={check.name}
                  className="glass-subtle rounded-2xl p-4 flex flex-col gap-1.5"
                >
                  <div className="flex items-center gap-2 text-sm font-bold text-slate-950 dark:text-white">
                    {check.passed ? (
                      <CheckCircle2 className="h-4 w-4 text-teal-600 dark:text-teal-400 shrink-0" aria-hidden="true" />
                    ) : (
                      <XCircle className="h-4 w-4 text-rose-600 dark:text-rose-400 shrink-0" aria-hidden="true" />
                    )}
                    <span className="truncate">{check.name}</span>
                  </div>
                  <p className="text-xs sm:text-[13px] text-slate-600 dark:text-slate-300">
                    {check.detail}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      {/* Realistic Synthetic Demo Datasets (Full Upload & Preservation Pipeline) */}
      {onLoadDemoDataset && (
        <section className="space-y-4" aria-label="Try Demo Dataset">
          <div>
            <h2 className="font-display text-3xl font-extrabold tracking-tight text-slate-950 dark:text-white">
              Try Demo Dataset
            </h2>
            <p className="mt-1 text-base text-slate-600 dark:text-slate-300">
              Load deterministic, 100% synthetic datasets through the full validation, SHA-256 preservation, and cleaning pipeline—zero network calls.
            </p>
          </div>
          <div className="grid md:grid-cols-2 gap-5">
            {DEMO_DATASETS.map((demo) => {
              const isLoaded = dataset?.fileName === demo.fileName;
              return (
                <div
                  key={demo.id}
                  className="glass-panel rounded-3xl p-7 sm:p-8 flex flex-col justify-between gap-6"
                >
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-slate-600 dark:text-slate-300 tabular-nums">
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/50 bg-amber-100/80 dark:bg-amber-950/50 dark:border-amber-500/40 px-2.5 py-0.5 text-[11px] font-bold text-amber-900 dark:text-amber-200">
                        <FlaskConical className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>{demo.badgeText}</span>
                      </span>
                      <span>{demo.expectedRows} rows</span>
                    </div>
                    <h3 className="font-display text-2xl font-extrabold text-slate-950 dark:text-white tracking-tight">
                      {demo.title}
                    </h3>
                    <p className="text-sm sm:text-base leading-relaxed text-slate-600 dark:text-slate-300">
                      {demo.subtitle}
                    </p>
                    <p className="pt-1 text-xs font-mono font-medium text-slate-600 dark:text-slate-400">
                      {demo.highlights.join(' · ')}
                    </p>
                  </div>
                  <div className="flex items-center gap-4">
                    <button
                      type="button"
                      disabled={isProcessing}
                      onClick={() => onLoadDemoDataset(demo.id)}
                      className={`g-hover-ring inline-flex items-center gap-2 rounded-xl px-5 py-3 text-sm font-bold transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap ${
                        isLoaded
                          ? 'bg-slate-950 text-white dark:bg-white dark:text-slate-950'
                          : 'bg-[#1a73e8] hover:bg-[#1765cc] dark:bg-[#4285F4] dark:hover:bg-[#5c98f6] text-white'
                      }`}
                    >
                      <span>{isLoaded ? 'Reload demo dataset' : 'Try Demo Dataset'}</span>
                      <ArrowRight className="h-4 w-4 stroke-[2.5]" aria-hidden="true" />
                    </button>
                    {isLoaded && (
                      <button
                        type="button"
                        onClick={onProceedToProfile}
                        className="text-sm font-bold text-[#1a73e8] dark:text-[#8ab4f8] hover:underline cursor-pointer whitespace-nowrap"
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
      )}

      {/* Sample Messy Datasets */}
      <section className="space-y-4">
        <div>
          <h2 className="font-display text-3xl font-extrabold tracking-tight text-slate-950 dark:text-white">
            Try a messy sample dataset
          </h2>
          <p className="mt-1 text-base text-slate-600 dark:text-slate-300">
            Load the exact Slide 2 pitch deck dataset or a larger 25-row municipal supply ledger.
          </p>
        </div>
        <div className="grid md:grid-cols-2 gap-5">
          {SAMPLE_DATASETS.map((sample) => {
            const isLoaded = dataset?.fileName === sample.fileName;
            return (
              <div
                key={sample.id}
                className="glass-panel rounded-3xl p-7 sm:p-8 flex flex-col justify-between gap-6"
              >
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-3 text-xs sm:text-sm font-semibold text-slate-600 dark:text-slate-300 tabular-nums">
                    <span className="inline-flex items-center gap-1.5 font-mono">
                      <FileSpreadsheet className="h-4 w-4 text-teal-700 dark:text-teal-300" aria-hidden="true" />
                      {sample.fileName}
                    </span>
                    <span>{sample.expectedRows} rows</span>
                  </div>
                  <h3 className="font-display text-2xl sm:text-3xl font-extrabold text-slate-950 dark:text-white tracking-tight">
                    {sample.title}
                  </h3>
                  <p className="text-base leading-relaxed text-slate-600 dark:text-slate-300">
                    {sample.subtitle}
                  </p>
                  <p className="pt-1 text-xs font-mono font-medium text-slate-600 dark:text-slate-400">
                    {sample.highlights.join(' · ')}
                  </p>
                </div>
                <div className="flex items-center gap-4">
                  <button
                    type="button"
                    onClick={() => onLoadSample(sample)}
                    className={`g-hover-ring inline-flex items-center gap-2 rounded-xl px-5 py-3 text-sm font-bold transition-colors cursor-pointer whitespace-nowrap ${
                      isLoaded
                        ? 'bg-slate-950 text-white dark:bg-white dark:text-slate-950'
                        : 'bg-[#1a73e8] hover:bg-[#1765cc] dark:bg-[#4285F4] dark:hover:bg-[#5c98f6] text-white'
                    }`}
                  >
                    <span>{isLoaded ? 'Reload sample' : 'Load dataset'}</span>
                    <ArrowRight className="h-4 w-4 stroke-[2.5]" aria-hidden="true" />
                  </button>
                  {isLoaded && (
                    <button
                      type="button"
                      onClick={onProceedToProfile}
                      className="text-sm font-bold text-[#1a73e8] dark:text-[#8ab4f8] hover:underline cursor-pointer whitespace-nowrap"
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
      <section className="glass-panel rounded-3xl p-7 sm:p-9 space-y-6">
        <div>
          <h2 className="font-display text-3xl font-extrabold tracking-tight text-slate-950 dark:text-white">
            Six quality failures caught automatically
          </h2>
          <p className="mt-1.5 text-base text-slate-600 dark:text-slate-300">
            Manual cleaning is slow and hard to reproduce. Every failure below is detected, classified, and traced back to its source row.
          </p>
        </div>
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-x-8 gap-y-6 pt-4 border-t border-slate-900/12 dark:border-white/12">
          {QUALITY_FAILURES.map((item, idx) => (
            <div key={item.title} className="space-y-1.5">
              <p className="text-sm font-mono font-bold text-teal-700 dark:text-teal-300 tabular-nums">
                0{idx + 1}.
              </p>
              <h3 className="font-display text-xl font-bold text-slate-950 dark:text-white">
                {item.title}
              </h3>
              <p className="text-sm sm:text-[15px] leading-relaxed text-slate-600 dark:text-slate-300">
                {item.detail}
              </p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
