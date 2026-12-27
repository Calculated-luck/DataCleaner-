import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FileCheck2,
  FileJson,
  FileSpreadsheet,
  Lock,
  RotateCcw,
  ShieldCheck,
  ShieldX,
  Upload,
  XCircle,
} from 'lucide-react';
import { shortHash } from '../utils/hash';
import {
  type HashCheckDetail,
  type ReceiptVerificationResult,
  verifyReceiptBundle,
} from '../utils/receiptVerifier';

interface ReceiptVerifierPanelProps {
  onNotify?: (msg: string) => void;
}

function renderCheckBadge(check: HashCheckDetail) {
  switch (check.status) {
    case 'match':
      return (
        <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-300 bg-emerald-50 px-2.5 py-0.5 text-xs font-bold text-emerald-900 dark:border-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-200">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>Match</span>
        </span>
      );
    case 'mismatch':
    case 'invalid':
      return (
        <span className="inline-flex items-center gap-1.5 rounded-full border border-rose-300 bg-rose-50 px-2.5 py-0.5 text-xs font-bold text-rose-900 dark:border-rose-700 dark:bg-rose-950/60 dark:text-rose-200">
          <XCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{check.status === 'mismatch' ? 'Mismatch' : 'Invalid'}</span>
        </span>
      );
    case 'missing_file':
      return (
        <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-xs font-bold text-amber-900 dark:border-amber-700 dark:bg-amber-950/60 dark:text-amber-200">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>File Needed</span>
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-300 bg-slate-100 px-2.5 py-0.5 text-xs font-bold text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">
          <FileCheck2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{check.status === 'not_provided' ? 'Optional' : 'Not Declared'}</span>
        </span>
      );
  }
}

export function ReceiptVerifierPanel({ onNotify }: ReceiptVerifierPanelProps) {
  const [manifestText, setManifestText] = useState('');
  const [manifestName, setManifestName] = useState('');
  const [cleanedBuffer, setCleanedBuffer] = useState<ArrayBuffer | null>(null);
  const [cleanedName, setCleanedName] = useState('');
  const [originalBuffer, setOriginalBuffer] = useState<ArrayBuffer | null>(null);
  const [originalName, setOriginalName] = useState('');
  const [result, setResult] = useState<ReceiptVerificationResult | null>(null);
  const [isVerifying, setIsVerifying] = useState(false);

  const manifestInputRef = useRef<HTMLInputElement | null>(null);
  const cleanedInputRef = useRef<HTMLInputElement | null>(null);
  const originalInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!manifestText) {
      setResult(null);
      return;
    }
    let cancelled = false;
    setIsVerifying(true);
    void verifyReceiptBundle({
      manifestText,
      cleanedFileBuffer: cleanedBuffer,
      cleanedFileName: cleanedName,
      originalFileBuffer: originalBuffer,
      originalFileName: originalName,
    })
      .then((res) => {
        if (!cancelled) {
          setResult(res);
          setIsVerifying(false);
        }
      })
      .catch(() => {
        if (!cancelled) setIsVerifying(false);
      });
    return () => {
      cancelled = true;
    };
  }, [manifestText, cleanedBuffer, cleanedName, originalBuffer, originalName]);

  const handleManifestFile = async (file: File) => {
    const text = await file.text();
    setManifestText(text);
    setManifestName(file.name);
    onNotify?.(`Loaded manifest "${file.name}" for verification.`);
  };

  const handleCleanedFile = async (file: File) => {
    const buffer = await file.arrayBuffer();
    setCleanedBuffer(buffer);
    setCleanedName(file.name);
    onNotify?.(`Recomputing SHA-256 for "${file.name}".`);
  };

  const handleOriginalFile = async (file: File) => {
    const buffer = await file.arrayBuffer();
    setOriginalBuffer(buffer);
    setOriginalName(file.name);
    onNotify?.(`Recomputing SHA-256 for original "${file.name}".`);
  };

  const handleReset = () => {
    setManifestText('');
    setManifestName('');
    setCleanedBuffer(null);
    setCleanedName('');
    setOriginalBuffer(null);
    setOriginalName('');
    setResult(null);
  };

  const handleZoneDrop = (
    e: React.DragEvent<HTMLDivElement>,
    handler: (file: File) => Promise<void>
  ) => {
    e.preventDefault();
    const file = e.dataTransfer.files?.[0];
    if (file) void handler(file);
  };

  const verdictStyle =
    result?.overallStatus === 'verified'
      ? 'border-emerald-400 bg-emerald-50 text-emerald-950 dark:border-emerald-600 dark:bg-emerald-950/50 dark:text-emerald-100'
      : result?.overallStatus === 'tampered' || result?.overallStatus === 'invalid_manifest'
      ? 'border-rose-400 bg-rose-50 text-rose-950 dark:border-rose-600 dark:bg-rose-950/50 dark:text-rose-100'
      : 'border-amber-400 bg-amber-50 text-amber-950 dark:border-amber-600 dark:bg-amber-950/50 dark:text-amber-100';

  return (
    <section
      aria-label="Client-Side SHA-256 Receipt Verifier"
      className="glass-panel rounded-3xl p-6 sm:p-8 space-y-6 no-print"
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs font-bold text-teal-700 dark:text-teal-300">
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            <span>Zero-upload cryptographic check · Runs locally in browser</span>
          </div>
          <h2 className="font-display text-2xl font-bold text-slate-950 dark:text-white">
            SHA-256 Receipt Verifier
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            Drop a <span className="font-mono">verification-manifest.json</span> with your cleaned export (and optional original source file) to verify integrity independently.
          </p>
        </div>

        {(manifestName || cleanedName || originalName) && (
          <button
            type="button"
            onClick={handleReset}
            className="glass-subtle inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold text-slate-800 dark:text-slate-200 hover:bg-white/80 dark:hover:bg-slate-800 cursor-pointer"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            Clear files
          </button>
        )}
      </div>

      {/* Three Compact Drop/Select Zones */}
      <div className="grid md:grid-cols-3 gap-4">
        {/* 1. Manifest */}
        <div
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => handleZoneDrop(e, handleManifestFile)}
          className={`glass-subtle rounded-2xl p-4 border-2 border-dashed flex flex-col justify-between gap-3 transition-colors ${
            manifestName ? 'border-teal-500/70' : 'border-slate-300 dark:border-slate-700'
          }`}
        >
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs font-bold text-slate-800 dark:text-slate-100">
              <FileJson className="h-4 w-4 text-teal-600 dark:text-teal-400" aria-hidden="true" />
              <span>1. Manifest JSON (Required)</span>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400 truncate font-mono">
              {manifestName || 'verification-manifest.json'}
            </p>
          </div>
          <input
            ref={manifestInputRef}
            type="file"
            accept=".json,application/json"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleManifestFile(f);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            onClick={() => manifestInputRef.current?.click()}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-3 py-2 text-xs font-bold text-white hover:bg-slate-800 dark:bg-white dark:text-slate-950 dark:hover:bg-slate-100 cursor-pointer"
          >
            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{manifestName ? 'Replace manifest' : 'Select manifest'}</span>
          </button>
        </div>

        {/* 2. Cleaned Output */}
        <div
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => handleZoneDrop(e, handleCleanedFile)}
          className={`glass-subtle rounded-2xl p-4 border-2 border-dashed flex flex-col justify-between gap-3 transition-colors ${
            cleanedName ? 'border-teal-500/70' : 'border-slate-300 dark:border-slate-700'
          }`}
        >
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs font-bold text-slate-800 dark:text-slate-100">
              <FileSpreadsheet className="h-4 w-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
              <span>2. Cleaned Export File</span>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400 truncate font-mono">
              {cleanedName || 'CSV, TSV, JSON, or NDJSON'}
            </p>
          </div>
          <input
            ref={cleanedInputRef}
            type="file"
            accept=".csv,.tsv,.json,.ndjson,text/csv,text/tab-separated-values,application/json"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleCleanedFile(f);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            onClick={() => cleanedInputRef.current?.click()}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-white px-3 py-2 text-xs font-bold text-slate-900 border border-slate-300 hover:bg-slate-50 dark:bg-slate-800 dark:text-white dark:border-slate-600 dark:hover:bg-slate-700 cursor-pointer"
          >
            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{cleanedName ? 'Replace cleaned file' : 'Select cleaned file'}</span>
          </button>
        </div>

        {/* 3. Original Input (Optional) */}
        <div
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => handleZoneDrop(e, handleOriginalFile)}
          className={`glass-subtle rounded-2xl p-4 border-2 border-dashed flex flex-col justify-between gap-3 transition-colors ${
            originalName ? 'border-teal-500/70' : 'border-slate-300 dark:border-slate-700'
          }`}
        >
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs font-bold text-slate-800 dark:text-slate-100">
              <Lock className="h-4 w-4 text-slate-600 dark:text-slate-300" aria-hidden="true" />
              <span>3. Original File (Optional)</span>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400 truncate font-mono">
              {originalName || 'Verify source provenance'}
            </p>
          </div>
          <input
            ref={originalInputRef}
            type="file"
            accept=".csv,.xlsx,.xls,.tsv,.json,.ndjson"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleOriginalFile(f);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            onClick={() => originalInputRef.current?.click()}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-white px-3 py-2 text-xs font-bold text-slate-900 border border-slate-300 hover:bg-slate-50 dark:bg-slate-800 dark:text-white dark:border-slate-600 dark:hover:bg-slate-700 cursor-pointer"
          >
            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{originalName ? 'Replace original' : 'Select original file'}</span>
          </button>
        </div>
      </div>

      {/* Live Verification Result */}
      {result && (
        <div className="space-y-4" role="status" aria-live="polite">
          <div className={`rounded-2xl border-2 p-4 flex flex-wrap items-center justify-between gap-3 ${verdictStyle}`}>
            <div className="flex items-center gap-3">
              {result.overallStatus === 'verified' ? (
                <ShieldCheck className="h-6 w-6 shrink-0" aria-hidden="true" />
              ) : result.overallStatus === 'tampered' || result.overallStatus === 'invalid_manifest' ? (
                <ShieldX className="h-6 w-6 shrink-0" aria-hidden="true" />
              ) : (
                <AlertTriangle className="h-6 w-6 shrink-0" aria-hidden="true" />
              )}
              <div>
                <p className="font-display text-base font-extrabold uppercase tracking-wide">
                  {result.overallStatus === 'verified'
                    ? 'Verified — Authentic Output'
                    : result.overallStatus === 'tampered'
                    ? 'Tamper Detected — Hash Mismatch'
                    : result.overallStatus === 'invalid_manifest'
                    ? 'Invalid Manifest'
                    : 'Waiting for File'}
                </p>
                <p className="text-xs sm:text-sm font-medium opacity-90">{result.summary}</p>
              </div>
            </div>
            {isVerifying && (
              <span className="text-xs font-mono font-bold">Computing SHA-256…</span>
            )}
          </div>

          <div className="grid md:grid-cols-3 gap-3">
            {[result.manifestIntegrity, result.outputHash, result.inputHash].map((check) => (
              <div
                key={check.label}
                className="glass-subtle rounded-2xl p-4 space-y-2 border border-slate-200 dark:border-slate-700"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-slate-900 dark:text-white">
                    {check.label}
                  </span>
                  {renderCheckBadge(check)}
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                  {check.detail}
                </p>
                {check.expectedHash && (
                  <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 break-all">
                    Expected: {shortHash(check.expectedHash, 10, 8)}
                  </p>
                )}
                {check.computedHash && (
                  <p className="text-[11px] font-mono text-slate-700 dark:text-slate-200 break-all">
                    Computed: {shortHash(check.computedHash, 10, 8)}
                  </p>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
