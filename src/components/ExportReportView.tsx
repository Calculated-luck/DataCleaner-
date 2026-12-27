import { useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  FileJson,
  FileSpreadsheet,
  FileText,
  Lock,
  Printer,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { useI18n } from '../i18n/I18nContext';
import type {
  AuditEvent,
  PipelineRunSummary,
  PreservedDataset,
  ProcessedRow,
} from '../types/pipeline';
import {
  buildMarkdownQualityReport,
  exportAuditEventsToCsv,
  exportRowsToXlsx,
  formatBytes,
  triggerDownload,
} from '../utils/fileParser';
import { sanitizeDownloadBaseName } from '../utils/fileValidation';
import {
  buildSafePrintableHtmlReport,
  type CsvDelimiter,
  type CsvQuoteMode,
  exportDatasetWithOptions,
  type ExportFormat,
  generateVerificationManifest,
} from '../utils/formulaSafeExporter';
import { computeSha256FromText, shortHash } from '../utils/hash';
import { PreservedOriginalsList } from './PreservedOriginalsList';
import { ReceiptVerifierPanel } from './ReceiptVerifierPanel';
import { Button, PageHeader } from './ui';

interface ExportReportViewProps {
  dataset: PreservedDataset;
  run: PipelineRunSummary;
  processedRows: ProcessedRow[];
  auditEvents: AuditEvent[];
  preservedListVersion?: number;
  preservationWarning?: string | null;
  onNotify: (msg: string) => void;
}

export function ExportReportView({
  dataset,
  run,
  processedRows,
  auditEvents,
  preservedListVersion = 0,
  preservationWarning = null,
  onNotify,
}: ExportReportViewProps) {
  const { t, formatNumber, formatBytes: fmtBytes } = useI18n();
  const baseName = sanitizeDownloadBaseName(dataset.fileName);
  const [copiedId, setCopiedId] = useState<'csv' | 'md' | null>(null);

  // Formula-safe multi-format export controls
  const [exportFormat, setExportFormat] = useState<ExportFormat>('csv');
  const [delimiter, setDelimiter] = useState<CsvDelimiter>(',');
  const [quoteMode, setQuoteMode] = useState<CsvQuoteMode>('minimal');
  const [includeBom, setIncludeBom] = useState<boolean>(true);
  const [formulaSafe, setFormulaSafe] = useState<boolean>(true);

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

  // Live computed export payload, sanitized count & 5-row preview
  const cleanedExport = useMemo(
    () =>
      exportDatasetWithOptions(cleanedHeaders, cleanedRecords, {
        format: exportFormat,
        delimiter,
        quoteMode,
        includeBom,
        formulaSafe,
        previewRowLimit: 5,
      }),
    [cleanedHeaders, cleanedRecords, exportFormat, delimiter, quoteMode, includeBom, formulaSafe]
  );

  const markdownPreview = useMemo(
    () => buildMarkdownQualityReport(dataset, run, processedRows, auditEvents),
    [dataset, run, processedRows, auditEvents]
  );

  const cleanedOutputFileName = `${baseName}_cleaned.${cleanedExport.extension}`;

  const handleDownloadConfiguredCleaned = () => {
    triggerDownload(cleanedExport.content, cleanedOutputFileName, cleanedExport.mimeType);
    onNotify(
      `Downloaded ${cleanedOutputFileName} (${cleanedRows.length} rows, ${cleanedExport.sanitizedCellCount} formula cell${cleanedExport.sanitizedCellCount === 1 ? '' : 's'} sanitized).`
    );
  };

  const handleDownloadCleanedXlsx = () => {
    exportRowsToXlsx(cleanedHeaders, cleanedRecords, 'Cleaned', `${baseName}_cleaned.xlsx`);
    onNotify(`Downloaded ${baseName}_cleaned.xlsx (${cleanedRows.length} rows).`);
  };

  const handleDownloadQuarantineExport = () => {
    const qExp = exportDatasetWithOptions(quarantineHeaders, quarantineRecords, {
      format: exportFormat,
      delimiter,
      quoteMode,
      includeBom,
      formulaSafe,
    });
    const fileName = `${baseName}_quarantine.${qExp.extension}`;
    triggerDownload(qExp.content, fileName, qExp.mimeType);
    onNotify(`Downloaded ${fileName} (${quarantinedRows.length} rows).`);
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

  const handleDownloadVerificationManifest = async () => {
    const manifest = await generateVerificationManifest({
      dataset,
      run,
      exportResult: cleanedExport,
      outputFileName: cleanedOutputFileName,
    });
    triggerDownload(
      JSON.stringify(manifest, null, 2),
      `verification-manifest.json`,
      'application/json;charset=utf-8'
    );
    onNotify(
      `Downloaded verification-manifest.json (Output SHA-256: ${shortHash(manifest.output.checksumSha256, 8, 6)}).`
    );
  };

  const handleDownloadMarkdown = () => {
    triggerDownload(markdownPreview, `${baseName}_quality_report.md`, 'text/markdown;charset=utf-8');
    onNotify(`Downloaded Markdown quality report.`);
  };

  const handleDownloadHtmlReport = async () => {
    const outputSha256 = await computeSha256FromText(cleanedExport.content);
    const html = buildSafePrintableHtmlReport(dataset, run, processedRows, auditEvents, {
      sanitizedCellCount: cleanedExport.sanitizedCellCount,
      formulaSafeEnabled: formulaSafe,
      outputSha256,
      exportFormat,
    });
    triggerDownload(html, `${baseName}_audit_report.html`, 'text/html;charset=utf-8');
    onNotify(`Downloaded XSS-safe printable HTML audit report.`);
  };

  return (
    <div className="space-y-8 animate-glass-in">
      <PageHeader
        className="no-print"
        title={t('export.title')}
        description={t('export.description')}
        actions={
          <Button variant="secondary" onClick={() => window.print()}>
            <Printer className="h-4 w-4" aria-hidden="true" />
            <span>Print report</span>
          </Button>
        }
      />

      {/* Formula-Safe Multi-Format Export Controls + 5-Row Preview */}
      <section className="glass-panel rounded-3xl p-6 sm:p-8 space-y-5 no-print">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <h2 className="font-display text-2xl font-bold text-slate-950 dark:text-white">
              {t('export.settingsTitle')}
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-300">
              Applies to cleaned and quarantine downloads. Neutralizes leading <span className="font-mono">= + - @ \t \r</span> spreadsheet formula vectors.
            </p>
          </div>
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-bold tabular-nums ${
              formulaSafe
                ? 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-200'
                : 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950/60 dark:text-amber-200'
            }`}
          >
            {formulaSafe ? (
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>
              {formulaSafe
                ? t(
                    cleanedExport.sanitizedCellCount === 1
                      ? 'export.sanitizedCountOne'
                      : 'export.sanitizedCount',
                    { count: formatNumber(cleanedExport.sanitizedCellCount) }
                  )
                : 'Formula escaping OFF'}
            </span>
          </span>
        </div>

        <div className="grid sm:grid-cols-2 lg:grid-cols-5 gap-3.5">
          {/* Format */}
          <label className="space-y-1">
            <span className="text-xs font-bold text-slate-700 dark:text-slate-200">Format</span>
            <select
              value={exportFormat}
              onChange={(e) => setExportFormat(e.target.value as ExportFormat)}
              className="glass-subtle w-full rounded-xl px-3 py-2 text-sm font-semibold text-slate-950 dark:text-white focus:outline-2 focus:outline-teal-500"
            >
              <option value="csv" className="bg-white dark:bg-slate-900">CSV (.csv)</option>
              <option value="tsv" className="bg-white dark:bg-slate-900">TSV (.tsv)</option>
              <option value="json" className="bg-white dark:bg-slate-900">JSON array (.json)</option>
              <option value="ndjson" className="bg-white dark:bg-slate-900">NDJSON (.ndjson)</option>
            </select>
          </label>

          {/* Delimiter (CSV only) */}
          <label className="space-y-1">
            <span className="text-xs font-bold text-slate-700 dark:text-slate-200">Delimiter</span>
            <select
              value={exportFormat === 'tsv' ? '\t' : delimiter}
              disabled={exportFormat !== 'csv'}
              onChange={(e) => setDelimiter(e.target.value as CsvDelimiter)}
              className="glass-subtle w-full rounded-xl px-3 py-2 text-sm font-semibold text-slate-950 dark:text-white disabled:opacity-50 focus:outline-2 focus:outline-teal-500"
            >
              <option value="," className="bg-white dark:bg-slate-900">Comma (,)</option>
              <option value=";" className="bg-white dark:bg-slate-900">Semicolon (;)</option>
              <option value={'\t'} className="bg-white dark:bg-slate-900">Tab (\t)</option>
            </select>
          </label>

          {/* Quote Mode */}
          <label className="space-y-1">
            <span className="text-xs font-bold text-slate-700 dark:text-slate-200">Quote mode</span>
            <select
              value={quoteMode}
              disabled={exportFormat !== 'csv' && exportFormat !== 'tsv'}
              onChange={(e) => setQuoteMode(e.target.value as CsvQuoteMode)}
              className="glass-subtle w-full rounded-xl px-3 py-2 text-sm font-semibold text-slate-950 dark:text-white disabled:opacity-50 focus:outline-2 focus:outline-teal-500"
            >
              <option value="minimal" className="bg-white dark:bg-slate-900">Minimal</option>
              <option value="all" className="bg-white dark:bg-slate-900">Quote all</option>
              <option value="nonnumeric" className="bg-white dark:bg-slate-900">Non-numeric</option>
            </select>
          </label>

          {/* UTF-8 BOM */}
          <label className="glass-subtle rounded-xl px-3.5 py-2 flex items-center gap-2.5 cursor-pointer self-end h-[38px]">
            <input
              type="checkbox"
              checked={includeBom}
              disabled={exportFormat !== 'csv' && exportFormat !== 'tsv'}
              onChange={(e) => setIncludeBom(e.target.checked)}
              className="h-4 w-4 accent-teal-600 cursor-pointer"
            />
            <span className="text-xs font-bold text-slate-800 dark:text-slate-200">
              Excel UTF-8 BOM
            </span>
          </label>

          {/* Formula-Safe Toggle */}
          <label className="glass-subtle rounded-xl px-3.5 py-2 flex items-center gap-2.5 cursor-pointer self-end h-[38px]">
            <input
              type="checkbox"
              checked={formulaSafe}
              onChange={(e) => setFormulaSafe(e.target.checked)}
              className="h-4 w-4 accent-teal-600 cursor-pointer"
            />
            <span className="text-xs font-bold text-slate-800 dark:text-slate-200">
              Formula-safe escape
            </span>
          </label>
        </div>

        {/* 5-Row Output Preview */}
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-400">
            <span className="font-bold uppercase tracking-wider">
              5-row output preview ({exportFormat.toUpperCase()})
            </span>
            <span className="font-mono tabular-nums">
              {formatBytes(cleanedExport.byteSize)} · {cleanedExport.rowCount} rows total
            </span>
          </div>
          <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-slate-700 bg-white/60 dark:bg-slate-900/60">
            <table className="w-full text-left border-collapse text-xs font-mono">
              <thead className="bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200">
                <tr>
                  {cleanedExport.previewHeaders.map((h, i) => (
                    <th key={i} className="py-2 px-3 font-bold whitespace-nowrap border-b border-slate-200 dark:border-slate-700">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {cleanedExport.previewRows.length === 0 ? (
                  <tr>
                    <td colSpan={Math.max(1, cleanedExport.previewHeaders.length)} className="py-4 text-center text-slate-500 font-sans">
                      No cleaned rows available for preview.
                    </td>
                  </tr>
                ) : (
                  cleanedExport.previewRows.map((row, rIdx) => (
                    <tr key={rIdx}>
                      {row.map((cell, cIdx) => (
                        <td key={cIdx} className="py-1.5 px-3 whitespace-nowrap max-w-[200px] truncate text-slate-800 dark:text-slate-200">
                          {cell}
                        </td>
                      ))}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* Primary Download Cards */}
      <section className="grid md:grid-cols-2 lg:grid-cols-3 gap-5 no-print">
        {/* Cleaned Output */}
        <div className="glass-panel rounded-3xl p-6 flex flex-col justify-between gap-5">
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-teal-700 dark:text-teal-300">
              <FileSpreadsheet className="h-4 w-4" aria-hidden="true" />
              <span>{t('export.cleanedBadge')}</span>
            </div>
            <h2 className="font-display text-2xl font-bold text-slate-950 dark:text-white">
              {t('export.cleanedTitle')}
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-300 tabular-nums">
              {t('export.cleanedDesc', { count: formatNumber(cleanedRows.length) })}
            </p>
          </div>
          <div className="flex flex-wrap gap-2.5">
            <button
              type="button"
              onClick={handleDownloadConfiguredCleaned}
              className="g-hover-ring g-hover-ring-sm inline-flex items-center gap-2 rounded-xl bg-[#34A853] hover:bg-[#2d9249] px-4 py-2.5 text-sm font-bold text-white cursor-pointer whitespace-nowrap"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              {exportFormat.toUpperCase()}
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
                void copyText(cleanedExport.content, 'csv', `cleaned ${exportFormat.toUpperCase()}`)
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
              <span>{t('export.quarantineBadge')}</span>
            </div>
            <h2 className="font-display text-2xl font-bold text-slate-950 dark:text-white">
              {t('export.quarantineTitle')}
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-300 tabular-nums">
              {t('export.quarantineDesc', { count: formatNumber(quarantinedRows.length) })}
            </p>
          </div>
          <div className="flex flex-wrap gap-2.5">
            <button
              type="button"
              onClick={handleDownloadQuarantineExport}
              className="g-hover-ring g-hover-ring-sm inline-flex items-center gap-2 rounded-xl bg-[#EA4335] hover:bg-[#d33426] px-4 py-2.5 text-sm font-bold text-white cursor-pointer whitespace-nowrap"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              {exportFormat.toUpperCase()}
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
              <span>{t('export.auditBadge')}</span>
            </div>
            <h2 className="font-display text-2xl font-bold text-slate-950 dark:text-white">
              {t('export.auditTitle')}
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-300 tabular-nums">
              {t('export.auditDesc', { count: formatNumber(auditEvents.length) })}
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

        {/* Quality Report & Verification Manifest */}
        <div className="glass-panel rounded-3xl p-6 flex flex-col justify-between gap-5 md:col-span-2">
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-teal-700 dark:text-teal-300">
              <FileText className="h-4 w-4" aria-hidden="true" />
              <span>{t('export.reportBadge')}</span>
            </div>
            <h2 className="font-display text-2xl font-bold text-slate-950 dark:text-white">
              {t('export.reportTitle')}
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-300">
              {fmtBytes(cleanedExport.byteSize)} · {t('export.previewMeta', { size: fmtBytes(cleanedExport.byteSize), rows: formatNumber(cleanedExport.rowCount) })} · {run.ruleVersion}
            </p>
          </div>
          <div className="flex flex-wrap gap-2.5">
            <button
              type="button"
              onClick={() => void handleDownloadHtmlReport()}
              className="g-hover-ring inline-flex items-center gap-2 rounded-xl bg-slate-950 text-white dark:bg-white dark:text-slate-950 px-4 py-2.5 text-sm font-bold hover:opacity-95 cursor-pointer whitespace-nowrap"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              {t('export.downloadHtml')}
            </button>
            <button
              type="button"
              onClick={() => void handleDownloadVerificationManifest()}
              className="g-hover-ring g-hover-ring-sm glass-subtle inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold text-teal-800 dark:text-teal-200 hover:bg-white/80 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
            >
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              {t('export.downloadManifest')}
            </button>
            <button
              type="button"
              onClick={handleDownloadMarkdown}
              className="g-hover-ring g-hover-ring-sm glass-subtle inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold text-slate-900 dark:text-white hover:bg-white/80 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              {t('export.downloadMarkdown')}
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

      {/* Client-Side SHA-256 Receipt Verifier */}
      <ReceiptVerifierPanel onNotify={onNotify} />

      {/* Browser-Stored Preserved Original Files (IndexedDB, max 5) */}
      <PreservedOriginalsList
        refreshVersion={preservedListVersion}
        preservationWarning={preservationWarning}
        onNotify={onNotify}
      />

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
