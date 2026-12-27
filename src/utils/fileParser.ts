import * as XLSX from 'xlsx';
import type {
  AuditEvent,
  FileValidationResult,
  PipelineRunSummary,
  PreservedDataset,
  ProcessedRow,
  RawRow,
} from '../types/pipeline';
import { neutralizeFormulaInjection } from './cleaningRules';
import {
  buildFileValidationResult,
  decodeCsvBytes,
  formatBytes,
  sanitizeFileName,
  validateFileExtension,
  validateFileName,
  validateFileSignature,
  validateFileSize,
  validateUploadedFile,
  validateUploadedFileBytes,
} from './fileValidation';
import { computeSha256FromBuffer, computeSha256FromText } from './hash';
import {
  isMultiFormatExtension,
  type LineSyntaxError,
  normalizeDatasetHeaders,
  parseMultiFormatText,
} from './multiFormatParser';

export { formatBytes };
export type { LineSyntaxError };

export interface ParsedWorkbookInfo {
  fileName: string;
  extension: string;
  sizeBytes: number;
  sha256: string;
  sheetNames: string[];
  selectedSheet: string;
  headers: string[];
  rows: RawRow[];
  rawCsvText: string;
  workbookBuffer?: ArrayBuffer;
  validation: FileValidationResult;
  lineErrors?: LineSyntaxError[];
  parseWarnings?: string[];
}

function normalizeHeaders(rawHeaders: string[]): string[] {
  return normalizeDatasetHeaders(rawHeaders);
}

function matrixToDataset(matrix: unknown[][]): { headers: string[]; rows: RawRow[]; rawCsvText: string } {
  const nonEmptyRows = matrix.filter(
    (row) => Array.isArray(row) && row.some((cell) => String(cell ?? '').trim() !== '')
  );

  if (nonEmptyRows.length === 0) {
    return { headers: [], rows: [], rawCsvText: '' };
  }

  const rawHeaderRow = (nonEmptyRows[0] as unknown[]).map((c) => String(c ?? ''));
  const headers = normalizeHeaders(rawHeaderRow);

  const rows: RawRow[] = [];
  for (let r = 1; r < nonEmptyRows.length; r++) {
    const arr = nonEmptyRows[r] as unknown[];
    const values: Record<string, string> = {};
    headers.forEach((header, colIdx) => {
      const cell = arr[colIdx];
      values[header] = cell === undefined || cell === null ? '' : String(cell);
    });
    rows.push({
      sourceRow: r, // 1-based data row index
      values,
    });
  }

  const csvLines = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map((row) => headers.map((h) => escapeCsvCell(row.values[h] ?? '')).join(',')),
  ];

  return {
    headers,
    rows,
    rawCsvText: csvLines.join('\n'),
  };
}

function escapeCsvCell(value: string): string {
  const s = String(value ?? '');
  if (s.includes(',') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export interface ParseBufferOptions {
  requestedSheet?: string;
  onProgress?: (processedRows: number, totalRows: number) => void;
}

/**
 * Pure buffer-based parser shared by the main thread and the Web Worker.
 * Reuses exact `fileValidation` checks and supports CSV, XLSX, XLS, TSV, JSON, and NDJSON.
 */
export async function parseUploadedFileBuffer(
  buffer: ArrayBuffer,
  meta: { name: string; size: number; type: string },
  options: ParseBufferOptions = {}
): Promise<ParsedWorkbookInfo> {
  const bytes = new Uint8Array(buffer);
  const outcome = validateUploadedFileBytes(meta, bytes);

  if (!outcome.valid) {
    return {
      fileName: outcome.sanitizedName,
      extension: outcome.extension,
      sizeBytes: meta.size,
      sha256: '',
      sheetNames: [],
      selectedSheet: '',
      headers: [],
      rows: [],
      rawCsvText: '',
      validation: {
        valid: false,
        fileName: outcome.sanitizedName,
        fileExtension: outcome.extension,
        fileSizeBytes: meta.size,
        sheetName: '',
        availableSheets: [],
        encodingNote: outcome.encodingNote,
        checks: outcome.checks,
      },
    };
  }

  const sha256 = await computeSha256FromBuffer(buffer);
  const ext = outcome.extension.toLowerCase();

  // Multi-format text parsers: TSV, JSON array, NDJSON
  if (isMultiFormatExtension(ext)) {
    const decoded = decodeCsvBytes(bytes);
    const parsed = parseMultiFormatText(ext, decoded.text, {
      onProgress: options.onProgress,
    });

    const parseWarnings: string[] = [];
    if (parsed.truncatedNesting) {
      parseWarnings.push('Deeply nested JSON objects were safely serialized at the depth/column cap.');
    }
    if (parsed.lineErrors.length > 0 && !parsed.error) {
      const sample = parsed.lineErrors
        .slice(0, 3)
        .map((e) => e.message)
        .join(' · ');
      parseWarnings.push(
        `Skipped ${parsed.lineErrors.length} malformed line${parsed.lineErrors.length === 1 ? '' : 's'}: ${sample}`
      );
    }

    const sheetLabel = ext.toUpperCase();
    const baseChecks = parsed.error
      ? [
          ...outcome.checks,
          {
            name: `${sheetLabel} structure`,
            passed: false,
            detail: parsed.error,
          },
        ]
      : parseWarnings.length > 0
        ? [
            ...outcome.checks,
            {
              name: `${sheetLabel} structure`,
              passed: true,
              detail: parseWarnings.join(' '),
            },
          ]
        : [
            ...outcome.checks,
            {
              name: `${sheetLabel} structure`,
              passed: true,
              detail: `Parsed ${parsed.rows.length} record${parsed.rows.length === 1 ? '' : 's'} cleanly`,
            },
          ];

    const validation = buildFileValidationResult({
      fileName: outcome.sanitizedName,
      extension: outcome.extension,
      sizeBytes: meta.size,
      sheetNames: [sheetLabel],
      selectedSheet: sheetLabel,
      headers: parsed.headers,
      rowCount: parsed.rows.length,
      rawCsvText: parsed.rawCsvText,
      baseChecks,
      encodingNote: outcome.encodingNote,
    });

    if (parsed.error) {
      validation.valid = false;
    }

    return {
      fileName: outcome.sanitizedName,
      extension: outcome.extension,
      sizeBytes: meta.size,
      sha256,
      sheetNames: [sheetLabel],
      selectedSheet: sheetLabel,
      headers: parsed.headers,
      rows: parsed.rows,
      rawCsvText: parsed.rawCsvText,
      workbookBuffer: buffer,
      validation,
      lineErrors: parsed.lineErrors.length > 0 ? parsed.lineErrors : undefined,
      parseWarnings: parseWarnings.length > 0 ? parseWarnings : undefined,
    };
  }

  // Existing CSV / XLSX / XLS handling via SheetJS
  const workbook =
    ext === 'csv'
      ? XLSX.read(decodeCsvBytes(bytes).text, { type: 'string', raw: true })
      : XLSX.read(buffer, {
          type: 'array',
          raw: true,
          cellDates: false,
          cellText: false,
        });

  const sheetNames = workbook.SheetNames.length > 0 ? workbook.SheetNames : ['Sheet1'];
  const selectedSheet =
    options.requestedSheet && sheetNames.includes(options.requestedSheet)
      ? options.requestedSheet
      : sheetNames[0];
  const worksheet = workbook.Sheets[selectedSheet];

  let matrix: unknown[][] = [];
  if (worksheet) {
    matrix = XLSX.utils.sheet_to_json(worksheet, {
      header: 1,
      defval: '',
      raw: false,
      blankrows: false,
    }) as unknown[][];
  }

  const { headers, rows, rawCsvText } = matrixToDataset(matrix);
  options.onProgress?.(rows.length, rows.length);

  const validation = buildFileValidationResult({
    fileName: outcome.sanitizedName,
    extension: outcome.extension,
    sizeBytes: meta.size,
    sheetNames,
    selectedSheet,
    headers,
    rowCount: rows.length,
    rawCsvText,
    baseChecks: outcome.checks,
    encodingNote: outcome.encodingNote,
  });

  return {
    fileName: outcome.sanitizedName,
    extension: outcome.extension,
    sizeBytes: meta.size,
    sha256,
    sheetNames,
    selectedSheet,
    headers,
    rows,
    rawCsvText,
    workbookBuffer: buffer,
    validation,
  };
}

export async function parseUploadedFile(file: File, requestedSheet?: string): Promise<ParsedWorkbookInfo> {
  const { outcome, buffer } = await validateUploadedFile(file);

  if (!outcome.valid || !buffer) {
    return {
      fileName: outcome.sanitizedName,
      extension: outcome.extension,
      sizeBytes: file.size,
      sha256: '',
      sheetNames: [],
      selectedSheet: '',
      headers: [],
      rows: [],
      rawCsvText: '',
      validation: {
        valid: false,
        fileName: outcome.sanitizedName,
        fileExtension: outcome.extension,
        fileSizeBytes: file.size,
        sheetName: '',
        availableSheets: [],
        encodingNote: outcome.encodingNote,
        checks: outcome.checks,
      },
    };
  }

  return parseUploadedFileBuffer(
    buffer,
    { name: file.name, size: file.size, type: file.type },
    { requestedSheet }
  );
}

export async function parseBufferSheet(
  buffer: ArrayBuffer,
  fileName: string,
  extension: string,
  sizeBytes: number,
  sha256: string,
  sheetName: string
): Promise<ParsedWorkbookInfo> {
  const nameRes = validateFileName(fileName);
  const extRes = validateFileExtension(extension);
  const sizeRes = validateFileSize(sizeBytes);
  const sigRes = validateFileSignature(extension, new Uint8Array(buffer));

  const workbook =
    extension === 'csv'
      ? XLSX.read(decodeCsvBytes(new Uint8Array(buffer)).text, { type: 'string', raw: true })
      : XLSX.read(buffer, { type: 'array', raw: true, cellDates: false });
  const sheetNames = workbook.SheetNames;
  const selectedSheet = sheetNames.includes(sheetName) ? sheetName : sheetNames[0];
  const worksheet = workbook.Sheets[selectedSheet];
  const matrix = worksheet
    ? (XLSX.utils.sheet_to_json(worksheet, { header: 1, defval: '', raw: false, blankrows: false }) as unknown[][])
    : [];
  const { headers, rows, rawCsvText } = matrixToDataset(matrix);
  const validation = buildFileValidationResult({
    fileName: nameRes.sanitizedName || sanitizeFileName(fileName),
    extension,
    sizeBytes,
    sheetNames,
    selectedSheet,
    headers,
    rowCount: rows.length,
    rawCsvText,
    baseChecks: [nameRes.check, extRes.check, sizeRes.check, sigRes.check],
    encodingNote: sigRes.encodingNote,
  });

  return {
    fileName: nameRes.sanitizedName || sanitizeFileName(fileName),
    extension,
    sizeBytes,
    sha256,
    sheetNames,
    selectedSheet,
    headers,
    rows,
    rawCsvText,
    workbookBuffer: buffer,
    validation,
  };
}

export async function parseSampleCsv(
  csvText: string,
  fileName: string,
  sampleTitle: string
): Promise<PreservedDataset> {
  const byteSize = new TextEncoder().encode(csvText).length;
  const nameRes = validateFileName(fileName);
  const extRes = validateFileExtension(nameRes.extension);
  const sizeRes = validateFileSize(byteSize);
  const bytes = new TextEncoder().encode(csvText);
  const sigRes = validateFileSignature('csv', bytes);

  const workbook = XLSX.read(csvText, { type: 'string', raw: true });
  const sheetName = workbook.SheetNames[0] || 'Sheet1';
  const worksheet = workbook.Sheets[sheetName];
  const matrix = XLSX.utils.sheet_to_json(worksheet, {
    header: 1,
    defval: '',
    raw: false,
    blankrows: false,
  }) as unknown[][];

  const { headers, rows, rawCsvText } = matrixToDataset(matrix);
  const sha256 = await computeSha256FromText(csvText);
  const safeName = nameRes.sanitizedName || sanitizeFileName(fileName);
  const validation = buildFileValidationResult({
    fileName: safeName,
    extension: nameRes.extension || 'csv',
    sizeBytes: byteSize,
    sheetNames: [sheetName],
    selectedSheet: sheetName,
    headers,
    rowCount: rows.length,
    rawCsvText,
    baseChecks: [nameRes.check, extRes.check, sizeRes.check, sigRes.check],
    encodingNote: sigRes.encodingNote,
  });

  return {
    id: `ds-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    fileName: safeName,
    fileExtension: 'csv',
    fileSizeBytes: byteSize,
    sheetName,
    availableSheets: [sheetName],
    uploadedAt: new Date().toISOString(),
    sha256,
    rawCsvText: csvText,
    headers,
    rows,
    validation,
    sourceKind: 'sample',
    sampleTitle,
  };
}

export function triggerDownload(content: string | Blob, fileName: string, mimeType = 'text/plain;charset=utf-8') {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = sanitizeFileName(fileName, 'export.csv');
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportRowsToCsv(headers: string[], records: Record<string, string>[]): string {
  const lines = [
    headers.map((h) => escapeCsvCell(neutralizeFormulaInjection(h))).join(','),
    ...records.map((rec) =>
      headers.map((h) => escapeCsvCell(neutralizeFormulaInjection(rec[h] ?? ''))).join(',')
    ),
  ];
  return lines.join('\n');
}

export function exportRowsToXlsx(headers: string[], records: Record<string, string>[], sheetName: string, fileName: string) {
  const aoa: string[][] = [
    headers.map((h) => neutralizeFormulaInjection(h)),
    ...records.map((r) => headers.map((h) => neutralizeFormulaInjection(r[h] ?? ''))),
  ];
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  XLSX.utils.book_append_sheet(wb, ws, sheetName.slice(0, 31));
  const out = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  triggerDownload(
    new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
    fileName
  );
}

export function exportAuditEventsToCsv(events: AuditEvent[]): string {
  const headers = [
    'id',
    'timestamp',
    'source_row',
    'column',
    'rule_id',
    'rule_version',
    'actor',
    'action',
    'before_value',
    'after_value',
    'reason',
    'status_after',
  ];
  const records = events.map((ev) => ({
    id: ev.id,
    timestamp: ev.timestamp,
    source_row: String(ev.sourceRow),
    column: ev.column,
    rule_id: ev.ruleId,
    rule_version: ev.ruleVersion,
    actor: ev.actor,
    action: ev.action,
    before_value: ev.beforeValue,
    after_value: ev.afterValue,
    reason: ev.reason,
    status_after: ev.statusAfter,
  }));
  return exportRowsToCsv(headers, records);
}

export function buildMarkdownQualityReport(
  dataset: PreservedDataset,
  run: PipelineRunSummary,
  processedRows: ProcessedRow[],
  auditEvents: AuditEvent[]
): string {
  const quarantined = processedRows.filter((r) => r.status === 'quarantined');
  const issueLines = Object.entries(run.issueCountsBefore)
    .sort((a, b) => b[1] - a[1])
    .map(([code, count]) => `- **${code}**: ${count}`)
    .join('\n');

  const quarantinePreview = quarantined
    .slice(0, 20)
    .map((r) => `- Row ${r.sourceRow}: ${r.reasonCodes.join(', ') || 'FLAGGED'}`)
    .join('\n');

  return `# CleanData Quality & Provenance Report

- **Source File:** ${dataset.fileName} (${formatBytes(dataset.fileSizeBytes)})
- **Sheet:** ${dataset.sheetName}
- **Original SHA-256:** \`${dataset.sha256}\`
- **Output Fingerprint:** \`${run.outputFingerprint}\`
- **Rule Version:** ${run.ruleVersion} (${run.ruleConfig.label})
- **Generated:** ${new Date(run.timestamp).toLocaleString()}

## Summary Metrics

| Metric | Value |
| --- | --- |
| Total source rows | ${run.totalRows} |
| Cleaned (passed validation) | ${run.cleanedCount} |
| Approved override (human kept) | ${run.overrideCount} |
| Quarantined (pending review) | ${run.quarantinedCount} |
| Excluded (human decision) | ${run.excludedCount} |
| Exact duplicates removed | ${run.deduplicatedCount} |
| Completeness before cleaning | ${run.beforeCompletenessPct.toFixed(1)}% |
| Completeness after cleaning | ${run.afterCompletenessPct.toFixed(1)}% |
| Total audit events recorded | ${auditEvents.length} |

## Detected Issues (Before Cleaning)

${issueLines || '- No quality issues detected.'}

## Quarantined Rows Summary

${quarantinePreview || '- No rows currently in quarantine.'}

---
Generated by CleanData — Public Dataset Cleaning and Provenance Pipeline.
`;
}

export function buildPrintableHtmlReport(
  dataset: PreservedDataset,
  run: PipelineRunSummary,
  processedRows: ProcessedRow[],
  auditEvents: AuditEvent[]
): string {
  const issueRows = Object.entries(run.issueCountsBefore)
    .sort((a, b) => b[1] - a[1])
    .map(
      ([code, count]) =>
        `<tr><td><code>${escapeHtml(code)}</code></td><td style="text-align:right;font-variant-numeric:tabular-nums">${count}</td></tr>`
    )
    .join('');

  const qRows = processedRows
    .filter((r) => r.status === 'quarantined')
    .slice(0, 50)
    .map(
      (r) =>
        `<tr><td>${r.sourceRow}</td><td>${escapeHtml(r.reasonCodes.join(', '))}</td><td><code>${escapeHtml(
          JSON.stringify(r.originalValues)
        )}</code></td></tr>`
    )
    .join('');

  const auditRows = auditEvents
    .slice(0, 120)
    .map(
      (ev) =>
        `<tr><td>${ev.sourceRow}</td><td>${escapeHtml(ev.column)}</td><td>${escapeHtml(ev.action)}</td><td>${escapeHtml(
          ev.beforeValue || '∅'
        )}</td><td>${escapeHtml(ev.afterValue || '∅')}</td><td>${escapeHtml(ev.reason)}</td></tr>`
    )
    .join('');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>CleanData Quality Report — ${escapeHtml(dataset.fileName)}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #0f172a; max-width: 1020px; margin: 40px auto; padding: 0 24px; line-height: 1.5; }
  h1 { font-size: 28px; margin-bottom: 4px; }
  h2 { font-size: 18px; margin-top: 32px; border-bottom: 2px solid #0d9488; padding-bottom: 6px; }
  .meta { background: #f1f5f9; border: 1px solid #cbd5e1; border-radius: 10px; padding: 14px 18px; font-size: 13px; margin: 16px 0; }
  .kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin: 20px 0; }
  .kpi { border: 1px solid #cbd5e1; border-radius: 10px; padding: 12px 14px; }
  .kpi .label { font-size: 12px; color: #475569; }
  .kpi .val { font-size: 24px; font-weight: 700; font-variant-numeric: tabular-nums; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; margin-top: 10px; }
  th, td { border: 1px solid #cbd5e1; padding: 8px 10px; text-align: left; vertical-align: top; }
  th { background: #0f172a; color: #ffffff; font-weight: 600; }
  code { font-family: ui-monospace, SFMono-Regular, monospace; font-size: 12px; word-break: break-all; }
</style>
</head>
<body>
  <h1>CleanData Quality &amp; Provenance Report</h1>
  <p style="color:#475569;margin-top:0">Public Dataset Cleaning and Provenance Pipeline · Generated ${escapeHtml(new Date(run.timestamp).toLocaleString())}</p>
  <div class="meta">
    <strong>Source File:</strong> ${escapeHtml(dataset.fileName)} (${formatBytes(dataset.fileSizeBytes)}) · Sheet: ${escapeHtml(dataset.sheetName)}<br/>
    <strong>Original SHA-256:</strong> <code>${escapeHtml(dataset.sha256)}</code><br/>
    <strong>Output Fingerprint:</strong> <code>${escapeHtml(run.outputFingerprint)}</code><br/>
    <strong>Rule Version:</strong> ${escapeHtml(run.ruleVersion)} (${escapeHtml(run.ruleConfig.label)})
  </div>
  <div class="kpis">
    <div class="kpi"><div class="label">Total Rows</div><div class="val">${run.totalRows}</div></div>
    <div class="kpi"><div class="label">Cleaned &amp; Valid</div><div class="val" style="color:#0d9488">${run.cleanedCount + run.overrideCount}</div></div>
    <div class="kpi"><div class="label">Quarantined</div><div class="val" style="color:#dc2626">${run.quarantinedCount}</div></div>
    <div class="kpi"><div class="label">Completeness</div><div class="val">${run.beforeCompletenessPct.toFixed(0)}% → ${run.afterCompletenessPct.toFixed(0)}%</div></div>
  </div>
  <h2>Issue Breakdown (Before Cleaning)</h2>
  <table><thead><tr><th>Reason Code</th><th style="text-align:right">Count</th></tr></thead><tbody>${issueRows || '<tr><td colspan="2">No issues detected</td></tr>'}</tbody></table>
  <h2>Quarantined Rows</h2>
  <table><thead><tr><th>Source Row</th><th>Reason Codes</th><th>Original Values</th></tr></thead><tbody>${qRows || '<tr><td colspan="3">No quarantined rows</td></tr>'}</tbody></table>
  <h2>Audit Trail (First 120 Events)</h2>
  <table><thead><tr><th>Row</th><th>Column</th><th>Action</th><th>Before</th><th>After</th><th>Reason</th></tr></thead><tbody>${auditRows || '<tr><td colspan="6">No events logged</td></tr>'}</tbody></table>
</body>
</html>`;
}

function escapeHtml(str: string): string {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
