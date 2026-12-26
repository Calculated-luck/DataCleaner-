import { useMemo, useState } from 'react';
import { Check, Copy, Download, FileJson, FileSpreadsheet, FileText, Lock, Printer } from 'lucide-react';
import type {
  AuditEvent,
  PipelineRunSummary,
  PreservedDataset,
  ProcessedRow,
} from '../types/pipeline';
import {
  buildMarkdownQualityReport,
  buildPrintableHtmlReport,
  exportAuditEventsToCsv,
  exportRowsToCsv,
  exportRowsToXlsx,
  formatBytes,
  triggerDownload,
} from '../utils/fileParser';
import { shortHash } from '../utils/hash';

interface ExportReportViewProps {
  dataset: PreservedDataset;
  run: PipelineRunSummary;
  processedRows: ProcessedRow[];
  auditEvents: AuditEvent[];
  onNotify: (msg: string) => void;
}

export function ExportReportView({
  dataset,
  run,
  processedRows,
  auditEvents,
  onNotify,
}: ExportReportViewProps) {
  const baseName = dataset.fileName.replace(/\.(csv|xlsx|xls)$/i, '');
  const [copiedId, setCopiedId] = useState<'csv' | 'md' | null>(null);

  const copyText = async (text: string, id: 'csv' | 'md', label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      onNotify(`Copied ${label} to clipboard.`);
      window.setTimeout(() => setCopiedId(null), 1800);
    } catch {
      onNotify('Clipboard access blocked by browser.');
    }
  };

  const cleanedRows = useMemo(
    () => processedRows.filter((r) => r.status === 'cleaned' || r.status === 'approved_override'),
    [processedRows]
  );
  const quarantinedRows = useMemo(
    () => processedRows.filter((r) => r.status === 'quarantined'),
    [processedRows]
  );

  const cleanedHeaders = useMemo(() => ['source_row', ...dataset.headers, 'review_status'], [dataset.headers]);
  const cleanedRecords = useMemo(
    () =>
      cleanedRows.map((r) => ({
        source_row: String(r.sourceRow),
        ...r.cleanedValues,
        review_status: r.status,
      })),
    [cleanedRows]
  );

  const quarantineHeaders = useMemo(
    () => ['source_row', 'reason_codes', 'details', ...dataset.headers],
    [dataset.headers]
  );
  const quarantineRecords = useMemo(
    () =>
      quarantinedRows.map((r) => ({
        source_row: String(r.sourceRow),
        reason_codes: r.reasonCodes.join('; '),
        details: r.issues.map((i) => i.message).join(' | '),
        ...r.originalValues,
      })),
    [quarantinedRows]
  );

  const markdownPreview = useMemo(
    () => buildMarkdownQualityReport(dataset, run, processedRows, auditEvents),
    [dataset, run, processedRows, auditEvents]
  );

  const handleDownloadCleanedCsv = () => {
    const csv = exportRowsToCsv(cleanedHeaders, cleanedRecords);
    triggerDownload(csv, `${baseName}_cleaned.csv`, 'text/csv;charset=utf-8');
    onNotify(`Downloaded ${baseName}_cleaned.csv (${cleanedRows.length} rows).`);
  };

  const handleDownloadCleanedXlsx = () => {
    exportRowsToXlsx(cleanedHeaders, cleanedRecords, 'Cleaned', `${baseName}_cleaned.xlsx`);
    onNotify(`Downloaded ${baseName}_cleaned.xlsx (${cleanedRows.length} rows).`);
  };

  const handleDownloadQuarantineCsv = () => {
    const csv = exportRowsToCsv(quarantineHeaders, quarantineRecords);
    triggerDownload(csv, `${baseName}_quarantine.csv`, 'text/csv;charset=utf-8');
    onNotify(`Downloaded ${baseName}_quarantine.csv (${quarantinedRows.length} rows).`);
  };

  const handleDownloadQuarantineXlsx = () => {
    exportRowsToXlsx(quarantineHeaders, quarantineRecords, 'Quarantine', `${baseName}_quarantine.xlsx`);
    onNotify(`Downloaded ${baseName}_quarantine.xlsx (${quarantinedRows.length} rows).`);
  };

  const handleDownloadAuditCsv = () => {
    triggerDownload(exportAuditEventsToCsv(auditEvents), `${baseName}_audit_log.csv`, 'text/csv;charset=utf-8');
    onNotify(`Downloaded ${baseName}_audit_log.csv (${auditEvents.length} events).`);
  };

  const handleDownloadAuditJson = () => {
    triggerDownload(
      JSON.stringify(auditEvents, null, 2),
      `${baseName}_audit_log.json`,
      'application/json;charset=utf-8'
    );
    onNotify(`Downloaded ${baseName}_audit_log.json.`);
  };

  const handleDownloadOriginal = () => {
    triggerDownload(dataset.rawCsvText, `${baseName}_ORIGINAL_preserved.csv`, 'text/csv;charset=utf-8');
    onNotify(`Downloaded preserved original copy (${shortHash(dataset.sha256, 8, 6)}).`);
  };

  const handleDownloadManifestJson = () => {
    const manifest = {
      generatedBy: 'CleanData',
      source: {
        fileName: dataset.fileName,
        sizeBytes: dataset.fileSizeBytes,
        sheetName: dataset.sheetName,
        sha256: dataset.sha256,
        uploadedAt: dataset.uploadedAt,
      },
      runSummary: run,
      auditEvents,
    };
    triggerDownload(
      JSON.stringify(manifest, null, 2),
      `${baseName}_provenance_manifest.json`,
      'application/json;charset=utf-8'
    );
    onNotify(`Downloaded provenance manifest JSON.`);
  };

  const handleDownloadMarkdown = () => {
    triggerDownload(markdownPreview, `${baseName}_quality_report.md`, 'text/markdown;charset=utf-8');
    onNotify(`Downloaded Markdown quality report.`);
  };

  const handleDownloadHtmlReport = () => {
    const html = buildPrintableHtmlReport(dataset, run, processedRows, auditEvents);
    triggerDownload(html, `${baseName}_quality_report.html`, 'text/html;charset=utf-8');
    onNotify(`Downloaded standalone HTML quality report.`);
  };

  return (
    <div className="space-y-8 animate-glass-in">
      <div className="flex flex-wrap items-end justify-between gap-4 no-print">
        <div className="space-y-1.5">
          <p className="text-sm sm:text-base font-bold text-teal-700 dark:text-teal-300">
            Stage 10 · Download results &amp; quality report
          </p>
          <h1 className="font-display text-4xl sm:text-5xl font-extrabold tracking-tight text-slate-950 dark:text-white">
            Export trustworthy outputs
          </h1>
          <p className="text-base text-slate-600 dark:text-slate-300">
            Export cleaned data, quarantined rows with reason codes, audit logs, and verifiable quality reports.
          </p>
        </div>
        <button
          type="button"
          onClick={() => window.print()}
          className="g-hover-ring g-hover-ring-sm glass-subtle inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold text-slate-900 dark:text-white hover:bg-white/80 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
        >
          <Printer className="h-4 w-4" aria-hidden="true" />
          <span>Print report</span>
        </button>
      </div>

      {/* Primary Download Cards */}
      <section className="grid md:grid-cols-2 lg:grid-cols-3 gap-5 no-print">
        {/* Cleaned Output */}
        <div className="glass-panel rounded-3xl p-6 flex flex-col justify-between gap-5">
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-teal-700 dark:text-teal-300">
              <FileSpreadsheet className="h-4 w-4" aria-hidden="true" />
              <span>Ready for analysis</span>
            </div>
            <h2 className="font-display text-2xl font-bold text-slate-950 dark:text-white">
              Cleaned dataset
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-300 tabular-nums">
              {cleanedRows.length} validated rows with original <span className="font-mono">source_row</span> trace IDs.
            </p>
          </div>
          <div className="flex flex-wrap gap-2.5">
            <button
              type="button"
              onClick={handleDownloadCleanedCsv}
              className="g-hover-ring g-hover-ring-sm inline-flex items-center gap-2 rounded-xl bg-[#34A853] hover:bg-[#2d9249] px-4 py-2.5 text-sm font-bold text-white cursor-pointer whitespace-nowrap"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              CSV
            </button>
            <button
              type="button"
              onClick={handleDownloadCleanedXlsx}
              className="g-hover-ring g-hover-ring-sm glass-subtle inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold text-slate-900 dark:text-white hover:bg-white/80 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              Excel (.xlsx)
            </button>
            <button
              type="button"
              onClick={() =>
                void copyText(
                  exportRowsToCsv(cleanedHeaders, cleanedRecords),
                  'csv',
                  'cleaned CSV'
                )
              }
              className="g-hover-ring g-hover-ring-sm glass-subtle inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2.5 text-sm font-bold text-slate-900 dark:text-white hover:bg-white/80 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
            >
              {copiedId === 'csv' ? (
                <Check className="h-4 w-4 text-teal-600 dark:text-teal-400" aria-hidden="true" />
              ) : (
                <Copy className="h-4 w-4" aria-hidden="true" />
              )}
              {copiedId === 'csv' ? 'Copied' : 'Copy'}
            </button>
          </div>
        </div>

        {/* Quarantine Output */}
        <div className="glass-panel rounded-3xl p-6 flex flex-col justify-between gap-5">
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-rose-700 dark:text-rose-300">
              <FileSpreadsheet className="h-4 w-4" aria-hidden="true" />
              <span>Flagged for review</span>
            </div>
            <h2 className="font-display text-2xl font-bold text-slate-950 dark:text-white">
              Quarantine file
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-300 tabular-nums">
              {quarantinedRows.length} uncertain or invalid rows with reason codes and explanations.
            </p>
          </div>
          <div className="flex flex-wrap gap-2.5">
            <button
              type="button"
              onClick={handleDownloadQuarantineCsv}
              className="g-hover-ring g-hover-ring-sm inline-flex items-center gap-2 rounded-xl bg-[#EA4335] hover:bg-[#d33426] px-4 py-2.5 text-sm font-bold text-white cursor-pointer whitespace-nowrap"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              CSV
            </button>
            <button
              type="button"
              onClick={handleDownloadQuarantineXlsx}
              className="g-hover-ring g-hover-ring-sm glass-subtle inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold text-slate-900 dark:text-white hover:bg-white/80 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              Excel (.xlsx)
            </button>
          </div>
        </div>

        {/* Audit Trail */}
        <div className="glass-panel rounded-3xl p-6 flex flex-col justify-between gap-5">
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-sky-700 dark:text-sky-300">
              <FileJson className="h-4 w-4" aria-hidden="true" />
              <span>Row-level provenance</span>
            </div>
            <h2 className="font-display text-2xl font-bold text-slate-950 dark:text-white">
              Audit trail
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-300 tabular-nums">
              {auditEvents.length} logged rule transformations and human review actions.
            </p>
          </div>
          <div className="flex flex-wrap gap-2.5">
            <button
              type="button"
              onClick={handleDownloadAuditCsv}
              className="g-hover-ring g-hover-ring-sm glass-subtle inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold text-slate-900 dark:text-white hover:bg-white/80 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              CSV
            </button>
            <button
              type="button"
              onClick={handleDownloadAuditJson}
              className="g-hover-ring g-hover-ring-sm glass-subtle inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold text-slate-900 dark:text-white hover:bg-white/80 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              JSON
            </button>
          </div>
        </div>

        {/* Quality Report */}
        <div className="glass-panel rounded-3xl p-6 flex flex-col justify-between gap-5 md:col-span-2">
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-teal-700 dark:text-teal-300">
              <FileText className="h-4 w-4" aria-hidden="true" />
              <span>Reproducible evidence report</span>
            </div>
            <h2 className="font-display text-2xl font-bold text-slate-950 dark:text-white">
              Quality &amp; provenance report
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-300">
              Includes before/after metrics, issue breakdown, rule version {run.ruleVersion}, SHA-256 hash, quarantine summary, and audit events.
            </p>
          </div>
          <div className="flex flex-wrap gap-2.5">
            <button
              type="button"
              onClick={handleDownloadHtmlReport}
              className="g-hover-ring inline-flex items-center gap-2 rounded-xl bg-slate-950 text-white dark:bg-white dark:text-slate-950 px-4 py-2.5 text-sm font-bold hover:opacity-95 cursor-pointer whitespace-nowrap"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              HTML report
            </button>
            <button
              type="button"
              onClick={handleDownloadMarkdown}
              className="g-hover-ring g-hover-ring-sm glass-subtle inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold text-slate-900 dark:text-white hover:bg-white/80 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              Markdown (.md)
            </button>
            <button
              type="button"
              onClick={handleDownloadManifestJson}
              className="g-hover-ring g-hover-ring-sm glass-subtle inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold text-slate-900 dark:text-white hover:bg-white/80 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              Full manifest (.json)
            </button>
            <button
              type="button"
              onClick={() => void copyText(markdownPreview, 'md', 'Markdown report')}
              className="glass-subtle inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2.5 text-sm font-bold text-slate-900 dark:text-white hover:bg-white/80 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
            >
              {copiedId === 'md' ? (
                <Check className="h-4 w-4 text-teal-600 dark:text-teal-400" aria-hidden="true" />
              ) : (
                <Copy className="h-4 w-4" aria-hidden="true" />
              )}
              {copiedId === 'md' ? 'Copied' : 'Copy MD'}
            </button>
          </div>
        </div>

        {/* Original File Preserved */}
        <div className="glass-panel rounded-3xl p-6 flex flex-col justify-between gap-5">
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-300">
              <Lock className="h-4 w-4" aria-hidden="true" />
              <span>Unaltered source</span>
            </div>
            <h2 className="font-display text-2xl font-bold text-slate-950 dark:text-white">
              Original backup
            </h2>
            <p className="text-xs font-mono text-slate-600 dark:text-slate-400 break-all">
              {formatBytes(dataset.fileSizeBytes)} · {shortHash(dataset.sha256, 12, 8)}
            </p>
          </div>
          <button
            type="button"
            onClick={handleDownloadOriginal}
            className="g-hover-ring g-hover-ring-sm glass-subtle inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold text-slate-900 dark:text-white hover:bg-white/80 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
          >
            <Download className="h-4 w-4" aria-hidden="true" />
            Download original CSV
          </button>
        </div>
      </section>

      {/* Live Printable Report Preview */}
      <section className="glass-panel rounded-3xl p-6 sm:p-8 space-y-5">
        <div className="flex flex-wrap items-baseline justify-between gap-3 border-b border-slate-900/10 dark:border-white/10 pb-4">
          <div>
            <h2 className="font-display text-2xl font-bold text-slate-950 dark:text-white">
              Report preview
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400 font-mono">
              {dataset.fileName} · {run.ruleVersion} · {new Date(run.timestamp).toLocaleString()}
            </p>
          </div>
          <span className="text-xs font-mono text-teal-700 dark:text-teal-300">
            Output {shortHash(run.outputFingerprint, 10, 8)}
          </span>
        </div>

        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4 tabular-nums">
          <div className="glass-subtle rounded-2xl p-4">
            <p className="text-xs text-slate-600 dark:text-slate-400">Source rows</p>
            <p className="font-display text-3xl font-extrabold text-slate-950 dark:text-white">
              {run.totalRows}
            </p>
          </div>
          <div className="glass-subtle rounded-2xl p-4">
            <p className="text-xs text-slate-600 dark:text-slate-400">Cleaned output</p>
            <p className="font-display text-3xl font-extrabold text-teal-700 dark:text-teal-300">
              {cleanedRows.length}
            </p>
          </div>
          <div className="glass-subtle rounded-2xl p-4">
            <p className="text-xs text-slate-600 dark:text-slate-400">Quarantined</p>
            <p className="font-display text-3xl font-extrabold text-rose-700 dark:text-rose-300">
              {quarantinedRows.length}
            </p>
          </div>
          <div className="glass-subtle rounded-2xl p-4">
            <p className="text-xs text-slate-600 dark:text-slate-400">Completeness gain</p>
            <p className="font-display text-3xl font-extrabold text-slate-950 dark:text-white">
              {run.beforeCompletenessPct.toFixed(0)}% → {run.afterCompletenessPct.toFixed(0)}%
            </p>
          </div>
        </div>

        <div className="glass-subtle rounded-2xl p-4 space-y-1.5 text-xs">
          <p className="font-semibold text-slate-800 dark:text-slate-200">
            Cryptographic provenance chain
          </p>
          <p className="font-mono text-slate-700 dark:text-slate-300 break-all">
            Original SHA-256: {dataset.sha256}
          </p>
          <p className="font-mono text-slate-700 dark:text-slate-300 break-all">
            Output Fingerprint: {run.outputFingerprint}
          </p>
        </div>

        <pre className="glass-subtle rounded-2xl p-5 overflow-x-auto text-xs font-mono leading-relaxed text-slate-800 dark:text-slate-200 whitespace-pre-wrap">
          {markdownPreview}
        </pre>
      </section>
    </div>
  );
}
