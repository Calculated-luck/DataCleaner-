import type {
  AuditEvent,
  PipelineRunSummary,
  PreservedDataset,
  ProcessedRow,
} from '../types/pipeline';
import { neutralizeFormulaInjection } from './cleaningRules';
import { formatBytes } from './fileValidation';
import { computeSha256FromText } from './hash';

export type ExportFormat = 'csv' | 'tsv' | 'json' | 'ndjson';
export type CsvDelimiter = ',' | ';' | '\t';
export type CsvQuoteMode = 'minimal' | 'all' | 'nonnumeric';

export interface FormulaSafeExportOptions {
  format: ExportFormat;
  delimiter?: CsvDelimiter;
  quoteMode?: CsvQuoteMode;
  includeBom?: boolean;
  formulaSafe?: boolean;
  /**
   * When true (default), plain negative numbers like "-42" or "-12.50" are preserved
   * while formula-like strings such as "-cmd|..." or "-1+1" are escaped.
   */
  preserveNegativeNumbers?: boolean;
  previewRowLimit?: number;
}

export interface FormulaSafeExportResult {
  format: ExportFormat;
  content: string;
  mimeType: string;
  extension: string;
  delimiter?: CsvDelimiter;
  quoteMode?: CsvQuoteMode;
  includeBom: boolean;
  formulaSafe: boolean;
  sanitizedCellCount: number;
  rowCount: number;
  byteSize: number;
  previewHeaders: string[];
  previewRows: string[][];
}

export interface NeutralizeResult {
  value: string;
  sanitized: boolean;
}

/**
 * Neutralizes spreadsheet formula injection for cells beginning with
 * `=`, `+`, `-`, `@`, `\t`, or `\r`. Reuses `neutralizeFormulaInjection`
 * from `cleaningRules.ts` for standard trigger characters and adds explicit
 * leading tab/carriage-return guards.
 */
export function neutralizeSpreadsheetCell(
  raw: string,
  preserveNegativeNumbers = true
): NeutralizeResult {
  const s = String(raw ?? '');
  if (!s) return { value: '', sanitized: false };

  const first = s[0];
  // Always guard raw leading tab or carriage return (Excel/Calc DDE trigger vectors)
  if (first === '\t' || first === '\r') {
    return { value: `'${s}`, sanitized: true };
  }

  // Optional strict mode escaping every leading '-' including plain numbers
  if (!preserveNegativeNumbers && s.trimStart().startsWith('-')) {
    return { value: `'${s}`, sanitized: true };
  }

  const afterBase = neutralizeFormulaInjection(s);
  return {
    value: afterBase,
    sanitized: afterBase !== s,
  };
}

function isPlainNumericString(s: string): boolean {
  return /^-?\d+(\.\d+)?$/.test(s.trim());
}

function formatDelimitedCell(
  value: string,
  delimiter: CsvDelimiter,
  quoteMode: CsvQuoteMode
): string {
  const s = String(value ?? '');
  if (quoteMode === 'all') {
    return `"${s.replace(/"/g, '""')}"`;
  }
  if (quoteMode === 'nonnumeric') {
    if (s === '' || isPlainNumericString(s)) return s;
    return `"${s.replace(/"/g, '""')}"`;
  }
  // minimal quoting
  if (
    s.includes(delimiter) ||
    s.includes('"') ||
    s.includes('\n') ||
    s.includes('\r')
  ) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/**
 * Exports tabular records to CSV, TSV, JSON, or NDJSON with configurable delimiter,
 * quoting mode, optional UTF-8 BOM for Excel, and toggleable formula-injection neutralization.
 * Returns the exact count of sanitized cells alongside a compact row preview.
 */
export function exportDatasetWithOptions(
  headers: readonly string[],
  records: readonly Record<string, string>[],
  options: FormulaSafeExportOptions
): FormulaSafeExportResult {
  const format = options.format;
  const formulaSafe = options.formulaSafe ?? true;
  const preserveNegativeNumbers = options.preserveNegativeNumbers ?? true;
  const delimiter: CsvDelimiter = format === 'tsv' ? '\t' : (options.delimiter ?? ',');
  const quoteMode: CsvQuoteMode = options.quoteMode ?? 'minimal';
  const includeBom = (format === 'csv' || format === 'tsv') ? Boolean(options.includeBom) : false;
  const previewLimit = Math.max(1, options.previewRowLimit ?? 5);

  let sanitizedCellCount = 0;

  const processCell = (val: string): string => {
    if (!formulaSafe) return String(val ?? '');
    const res = neutralizeSpreadsheetCell(val, preserveNegativeNumbers);
    if (res.sanitized) sanitizedCellCount++;
    return res.value;
  };

  const processedHeaders = headers.map((h) => processCell(h));
  const processedRows: string[][] = records.map((rec) =>
    headers.map((h) => processCell(rec[h] ?? ''))
  );

  let body = '';
  let mimeType = 'text/csv;charset=utf-8';
  let extension = 'csv';

  if (format === 'csv' || format === 'tsv') {
    const headerLine = processedHeaders
      .map((h) => formatDelimitedCell(h, delimiter, quoteMode))
      .join(delimiter);
    const dataLines = processedRows.map((row) =>
      row.map((cell) => formatDelimitedCell(cell, delimiter, quoteMode)).join(delimiter)
    );
    body = [headerLine, ...dataLines].join('\n');
    if (includeBom) {
      body = `\uFEFF${body}`;
    }
    if (format === 'tsv') {
      mimeType = 'text/tab-separated-values;charset=utf-8';
      extension = 'tsv';
    } else {
      mimeType = 'text/csv;charset=utf-8';
      extension = 'csv';
    }
  } else if (format === 'json') {
    const objects = processedRows.map((row) => {
      const obj: Record<string, string> = {};
      headers.forEach((origHeader, idx) => {
        obj[processedHeaders[idx] ?? origHeader] = row[idx] ?? '';
      });
      return obj;
    });
    body = JSON.stringify(objects, null, 2);
    mimeType = 'application/json;charset=utf-8';
    extension = 'json';
  } else {
    // ndjson
    const lines = processedRows.map((row) => {
      const obj: Record<string, string> = {};
      headers.forEach((origHeader, idx) => {
        obj[processedHeaders[idx] ?? origHeader] = row[idx] ?? '';
      });
      return JSON.stringify(obj);
    });
    body = lines.join('\n');
    mimeType = 'application/x-ndjson;charset=utf-8';
    extension = 'ndjson';
  }

  const byteSize = new TextEncoder().encode(body).byteLength;

  return {
    format,
    content: body,
    mimeType,
    extension,
    delimiter: format === 'csv' || format === 'tsv' ? delimiter : undefined,
    quoteMode: format === 'csv' || format === 'tsv' ? quoteMode : undefined,
    includeBom,
    formulaSafe,
    sanitizedCellCount,
    rowCount: records.length,
    byteSize,
    previewHeaders: processedHeaders,
    previewRows: processedRows.slice(0, previewLimit),
  };
}

export const VERIFICATION_MANIFEST_VERSION = '1.0.0' as const;

export interface VerificationManifest {
  manifestVersion: typeof VERIFICATION_MANIFEST_VERSION;
  generatedBy: 'CleanData';
  generatedAt: string;
  input: {
    fileName: string;
    sizeBytes: number;
    sheetName: string;
    checksumSha256: string;
  };
  output: {
    fileName: string;
    format: ExportFormat;
    delimiter?: CsvDelimiter;
    quoteMode?: CsvQuoteMode;
    includeBom: boolean;
    formulaSafe: boolean;
    sanitizedCellCount: number;
    byteSize: number;
    checksumSha256: string;
  };
  rowCounts: {
    original: number;
    cleaned: number;
    quarantined: number;
    excluded: number;
    deduplicated: number;
  };
  ruleSet: {
    version: string;
    label: string;
    outputFingerprint: string;
  };
  manifestChecksumSha256: string;
}

export interface GenerateManifestParams {
  dataset: PreservedDataset;
  run: PipelineRunSummary;
  exportResult: FormulaSafeExportResult;
  outputFileName: string;
  generatedAt?: string;
}

function stableManifestJson(obj: unknown): string {
  const sort = (val: unknown): unknown => {
    if (Array.isArray(val)) return val.map(sort);
    if (val && typeof val === 'object') {
      const rec = val as Record<string, unknown>;
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(rec).sort()) {
        if (rec[k] !== undefined) out[k] = sort(rec[k]);
      }
      return out;
    }
    return val;
  };
  return JSON.stringify(sort(obj));
}

export async function generateVerificationManifest(
  params: GenerateManifestParams
): Promise<VerificationManifest> {
  const { dataset, run, exportResult, outputFileName } = params;
  const outputChecksumSha256 = await computeSha256FromText(exportResult.content);

  const body: Omit<VerificationManifest, 'manifestChecksumSha256'> = {
    manifestVersion: VERIFICATION_MANIFEST_VERSION,
    generatedBy: 'CleanData',
    generatedAt: params.generatedAt ?? new Date().toISOString(),
    input: {
      fileName: dataset.fileName,
      sizeBytes: dataset.fileSizeBytes,
      sheetName: dataset.sheetName,
      checksumSha256: dataset.sha256,
    },
    output: {
      fileName: outputFileName,
      format: exportResult.format,
      ...(exportResult.delimiter ? { delimiter: exportResult.delimiter } : {}),
      ...(exportResult.quoteMode ? { quoteMode: exportResult.quoteMode } : {}),
      includeBom: exportResult.includeBom,
      formulaSafe: exportResult.formulaSafe,
      sanitizedCellCount: exportResult.sanitizedCellCount,
      byteSize: exportResult.byteSize,
      checksumSha256: outputChecksumSha256,
    },
    rowCounts: {
      original: run.totalRows,
      cleaned: run.cleanedCount + run.overrideCount,
      quarantined: run.quarantinedCount,
      excluded: run.excludedCount,
      deduplicated: run.deduplicatedCount,
    },
    ruleSet: {
      version: run.ruleVersion,
      label: run.ruleConfig.label,
      outputFingerprint: run.outputFingerprint,
    },
  };

  const manifestChecksumSha256 = await computeSha256FromText(stableManifestJson(body));
  return {
    ...body,
    manifestChecksumSha256,
  };
}

export function computeManifestBodyCanonical(
  manifest: Record<string, unknown>
): string {
  const { manifestChecksumSha256: _ignored, ...rest } = manifest;
  return stableManifestJson(rest);
}

/**
 * Strict HTML entity escaping covering `&`, `<`, `>`, `"`, `'`, `` ` ``, and `/`.
 * Prevents XSS when embedding untrusted cell contents, filenames, or audit messages
 * into standalone printable HTML reports.
 */
export function escapeHtmlStrict(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/`/g, '&#96;')
    .replace(/\//g, '&#x2F;');
}

export interface PrintableAuditReportOptions {
  sanitizedCellCount?: number;
  formulaSafeEnabled?: boolean;
  outputSha256?: string;
  exportFormat?: ExportFormat;
}

/**
 * Generates a self-contained, printable HTML Audit Report with strict HTML-entity
 * escaping on every dynamic value (zero XSS risk from malicious cell contents).
 */
export function buildSafePrintableHtmlReport(
  dataset: PreservedDataset,
  run: PipelineRunSummary,
  processedRows: readonly ProcessedRow[],
  auditEvents: readonly AuditEvent[],
  options: PrintableAuditReportOptions = {}
): string {
  const sanitizedCount = options.sanitizedCellCount ?? 0;
  const formulaSafe = options.formulaSafeEnabled ?? true;

  const issueRows = Object.entries(run.issueCountsBefore)
    .sort((a, b) => b[1] - a[1])
    .map(
      ([code, count]) =>
        `<tr><td><code>${escapeHtmlStrict(code)}</code></td><td class="num">${Number(count) || 0}</td></tr>`
    )
    .join('');

  const qRows = processedRows
    .filter((r) => r.status === 'quarantined')
    .slice(0, 50)
    .map(
      (r) =>
        `<tr><td class="num">${Number(r.sourceRow) || 0}</td><td>${escapeHtmlStrict(
          r.reasonCodes.join(', ')
        )}</td><td><code>${escapeHtmlStrict(JSON.stringify(r.originalValues))}</code></td></tr>`
    )
    .join('');

  const auditRows = auditEvents
    .slice(0, 120)
    .map(
      (ev) =>
        `<tr><td class="num">${Number(ev.sourceRow) || 0}</td><td>${escapeHtmlStrict(
          ev.column
        )}</td><td>${escapeHtmlStrict(ev.action)}</td><td>${escapeHtmlStrict(
          ev.beforeValue || '∅'
        )}</td><td>${escapeHtmlStrict(ev.afterValue || '∅')}</td><td>${escapeHtmlStrict(
          ev.reason
        )}</td></tr>`
    )
    .join('');

  const outputHashLine = options.outputSha256
    ? `<br/><strong>Export Output SHA-256:</strong> <code>${escapeHtmlStrict(options.outputSha256)}</code>`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';" />
<title>CleanData Audit Report — ${escapeHtmlStrict(dataset.fileName)}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #0f172a; max-width: 1020px; margin: 36px auto; padding: 0 24px; line-height: 1.5; }
  h1 { font-size: 26px; margin-bottom: 4px; }
  h2 { font-size: 17px; margin-top: 28px; border-bottom: 2px solid #0d9488; padding-bottom: 6px; }
  .subtitle { color: #475569; margin-top: 0; font-size: 13px; }
  .meta { background: #f1f5f9; border: 1px solid #cbd5e1; border-radius: 10px; padding: 14px 18px; font-size: 13px; margin: 16px 0; }
  .kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin: 18px 0; }
  .kpi { border: 1px solid #cbd5e1; border-radius: 10px; padding: 12px 14px; }
  .kpi .label { font-size: 12px; color: #475569; }
  .kpi .val { font-size: 22px; font-weight: 700; font-variant-numeric: tabular-nums; }
  .badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 700; background: #ccfbf1; color: #115e59; }
  table { width: 100%; border-collapse: collapse; font-size: 12.5px; margin-top: 10px; }
  th, td { border: 1px solid #cbd5e1; padding: 7px 9px; text-align: left; vertical-align: top; word-break: break-word; }
  th { background: #0f172a; color: #ffffff; font-weight: 600; }
  td.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11.5px; word-break: break-all; }
  @media print {
    body { margin: 12px auto; max-width: none; }
    h2 { page-break-after: avoid; }
    tr { page-break-inside: avoid; }
  }
</style>
</head>
<body>
  <h1>CleanData Audit &amp; Provenance Report</h1>
  <p class="subtitle">Generated ${escapeHtmlStrict(new Date(run.timestamp).toLocaleString())} · <span class="badge">${formulaSafe ? 'Formula-Safe Export' : 'Raw Export'}</span></p>
  <div class="meta">
    <strong>Source File:</strong> ${escapeHtmlStrict(dataset.fileName)} (${escapeHtmlStrict(formatBytes(dataset.fileSizeBytes))}) · Sheet: ${escapeHtmlStrict(dataset.sheetName)}<br/>
    <strong>Original SHA-256:</strong> <code>${escapeHtmlStrict(dataset.sha256)}</code><br/>
    <strong>Output Fingerprint:</strong> <code>${escapeHtmlStrict(run.outputFingerprint)}</code>${outputHashLine}<br/>
    <strong>Rule Version:</strong> ${escapeHtmlStrict(run.ruleVersion)} (${escapeHtmlStrict(run.ruleConfig.label)}) · <strong>Sanitized Formula Cells:</strong> ${Number(sanitizedCount) || 0}
  </div>
  <div class="kpis">
    <div class="kpi"><div class="label">Total Rows</div><div class="val">${Number(run.totalRows) || 0}</div></div>
    <div class="kpi"><div class="label">Cleaned &amp; Valid</div><div class="val" style="color:#0d9488">${(Number(run.cleanedCount) || 0) + (Number(run.overrideCount) || 0)}</div></div>
    <div class="kpi"><div class="label">Quarantined</div><div class="val" style="color:#dc2626">${Number(run.quarantinedCount) || 0}</div></div>
    <div class="kpi"><div class="label">Completeness</div><div class="val">${run.beforeCompletenessPct.toFixed(0)}% &rarr; ${run.afterCompletenessPct.toFixed(0)}%</div></div>
  </div>
  <h2>Issue Breakdown (Before Cleaning)</h2>
  <table><thead><tr><th>Reason Code</th><th style="text-align:right">Count</th></tr></thead><tbody>${issueRows || '<tr><td colspan="2">No issues detected</td></tr>'}</tbody></table>
  <h2>Quarantined Rows (First 50)</h2>
  <table><thead><tr><th style="text-align:right">Row</th><th>Reason Codes</th><th>Original Values</th></tr></thead><tbody>${qRows || '<tr><td colspan="3">No quarantined rows</td></tr>'}</tbody></table>
  <h2>Audit Trail (First 120 Events)</h2>
  <table><thead><tr><th style="text-align:right">Row</th><th>Column</th><th>Action</th><th>Before</th><th>After</th><th>Reason</th></tr></thead><tbody>${auditRows || '<tr><td colspan="6">No events logged</td></tr>'}</tbody></table>
</body>
</html>`;
}
