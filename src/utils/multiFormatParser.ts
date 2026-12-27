import type { RawRow } from '../types/pipeline';

export type MultiFormatExtension = 'tsv' | 'json' | 'ndjson';

export const DEFAULT_MAX_FLATTEN_DEPTH = 6;
export const MAX_FLATTEN_KEYS_PER_ROW = 250;
export const MAX_NDJSON_ERROR_SAMPLES = 25;

export interface LineSyntaxError {
  /** 1-based line number in the input file */
  line: number;
  message: string;
  preview: string;
}

export interface MultiFormatParseResult {
  headers: string[];
  rows: RawRow[];
  rawCsvText: string;
  /** Non-fatal or fatal per-line errors (primarily for NDJSON) */
  lineErrors: LineSyntaxError[];
  /** Fatal structural error message when the file cannot be parsed */
  error?: string;
  /** True if nested objects were truncated due to depth cap or key cap */
  truncatedNesting?: boolean;
  /** Total non-empty lines/records inspected before skipping malformed lines */
  totalRecordsInspected: number;
}

/**
 * Shared deterministic header normalization matching CSV/XLSX behavior:
 * trims whitespace, fills blanks with `column_<1-based-index>`, and
 * deduplicates collisions by appending `_2`, `_3`, etc.
 */
export function normalizeDatasetHeaders(rawHeaders: string[]): string[] {
  const seen = new Map<string, number>();
  return rawHeaders.map((h, idx) => {
    const clean = String(h ?? '').trim() || `column_${idx + 1}`;
    const count = seen.get(clean) ?? 0;
    seen.set(clean, count + 1);
    return count === 0 ? clean : `${clean}_${count + 1}`;
  });
}

function escapeCsvCell(value: string): string {
  const s = String(value ?? '');
  if (s.includes(',') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function buildCanonicalCsv(headers: string[], rows: RawRow[]): string {
  if (headers.length === 0) return '';
  const lines = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map((row) => headers.map((h) => escapeCsvCell(row.values[h] ?? '')).join(',')),
  ];
  return lines.join('\n');
}

export interface DelimitedParseOptions {
  delimiter?: string;
  onProgress?: (processedRows: number, totalRows: number) => void;
  progressInterval?: number;
}

/**
 * RFC-4180 compliant delimited text parser (used for `.tsv` with `\t`)
 * supporting quoted fields, escaped double-quotes (`""`), embedded tabs,
 * and embedded CR/LF newlines.
 */
export function parseDelimitedTextToMatrix(
  text: string,
  options: DelimitedParseOptions = {}
): { matrix: string[][]; error?: string } {
  const delimiter = options.delimiter ?? '\t';
  if (text.length === 0) {
    return { matrix: [] };
  }

  // Strip optional leading UTF-8 BOM
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;
  let fieldStartedQuoted = false;
  let i = 0;
  const len = src.length;
  const progressInterval = options.progressInterval ?? 500;

  // Quick estimate for progress callback based on newline count
  let estimatedLines = 1;
  if (options.onProgress) {
    for (let k = 0; k < len; k++) {
      if (src.charCodeAt(k) === 10) estimatedLines++;
    }
  }

  while (i < len) {
    const ch = src[i];

    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < len && src[i + 1] === '"') {
          currentField += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i++;
        continue;
      }
      currentField += ch;
      i++;
      continue;
    }

    if (ch === '"' && currentField.length === 0 && !fieldStartedQuoted) {
      inQuotes = true;
      fieldStartedQuoted = true;
      i++;
      continue;
    }

    if (ch === delimiter) {
      currentRow.push(currentField);
      currentField = '';
      fieldStartedQuoted = false;
      i++;
      continue;
    }

    if (ch === '\r') {
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = '';
      fieldStartedQuoted = false;
      if (i + 1 < len && src[i + 1] === '\n') {
        i += 2;
      } else {
        i++;
      }
      if (options.onProgress && rows.length % progressInterval === 0) {
        options.onProgress(rows.length, Math.max(rows.length, estimatedLines));
      }
      continue;
    }

    if (ch === '\n') {
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = '';
      fieldStartedQuoted = false;
      i++;
      if (options.onProgress && rows.length % progressInterval === 0) {
        options.onProgress(rows.length, Math.max(rows.length, estimatedLines));
      }
      continue;
    }

    currentField += ch;
    i++;
  }

  if (inQuotes) {
    return {
      matrix: rows,
      error: `Unclosed quoted field detected at row ${rows.length + 1}. Check TSV quoting and try again.`,
    };
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField);
    rows.push(currentRow);
  }

  if (options.onProgress) {
    options.onProgress(rows.length, Math.max(rows.length, estimatedLines));
  }

  return { matrix: rows };
}

/**
 * Parses a `.tsv` (tab-separated values) string into normalized headers,
 * deterministic 1-based `RawRow[]`, and canonical CSV text for downstream checks.
 */
export function parseTsvText(
  tsvText: string,
  options: { onProgress?: (processedRows: number, totalRows: number) => void } = {}
): MultiFormatParseResult {
  if (!tsvText || tsvText.trim().length === 0) {
    return {
      headers: [],
      rows: [],
      rawCsvText: '',
      lineErrors: [],
      error: 'TSV file is empty or contains only whitespace.',
      totalRecordsInspected: 0,
    };
  }

  const parsed = parseDelimitedTextToMatrix(tsvText, {
    delimiter: '\t',
    onProgress: options.onProgress,
  });

  if (parsed.error) {
    return {
      headers: [],
      rows: [],
      rawCsvText: '',
      lineErrors: [{ line: parsed.matrix.length + 1, message: parsed.error, preview: '' }],
      error: parsed.error,
      totalRecordsInspected: parsed.matrix.length,
    };
  }

  const nonEmptyRows = parsed.matrix.filter((row) =>
    row.some((cell) => String(cell ?? '').trim() !== '')
  );

  if (nonEmptyRows.length === 0) {
    return {
      headers: [],
      rows: [],
      rawCsvText: '',
      lineErrors: [],
      error: 'TSV file contains no header or data rows.',
      totalRecordsInspected: 0,
    };
  }

  const headers = normalizeDatasetHeaders(nonEmptyRows[0]);
  const rows: RawRow[] = [];

  for (let r = 1; r < nonEmptyRows.length; r++) {
    const arr = nonEmptyRows[r];
    const values: Record<string, string> = {};
    for (let colIdx = 0; colIdx < headers.length; colIdx++) {
      const cell = arr[colIdx];
      values[headers[colIdx]] = cell === undefined || cell === null ? '' : String(cell);
    }
    rows.push({
      sourceRow: r, // 1-based data row index identical to CSV/XLSX
      values,
    });
  }

  return {
    headers,
    rows,
    rawCsvText: buildCanonicalCsv(headers, rows),
    lineErrors: [],
    totalRecordsInspected: rows.length,
  };
}

export interface FlattenOptions {
  maxDepth?: number;
  maxKeysPerRow?: number;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Deterministically flattens a nested JSON object using dot-paths
 * (e.g., `{ user: { address: { city: "Pune" } } }` -> `{ "user.address.city": "Pune" }`)
 * with a safe depth cap and key count cap. Arrays and values beyond `maxDepth`
 * are safely serialized with `JSON.stringify`.
 */
export function flattenJsonObject(
  input: Record<string, unknown>,
  options: FlattenOptions = {}
): { flattened: Record<string, string>; truncated: boolean } {
  const maxDepth = Math.max(0, options.maxDepth ?? DEFAULT_MAX_FLATTEN_DEPTH);
  const maxKeys = Math.max(1, options.maxKeysPerRow ?? MAX_FLATTEN_KEYS_PER_ROW);
  const flattened: Record<string, string> = {};
  let keyCount = 0;
  let truncated = false;

  const walk = (obj: Record<string, unknown>, prefix: string, depth: number) => {
    const keys = Object.keys(obj).sort();
    for (const rawKey of keys) {
      if (rawKey === '__proto__' || rawKey === 'constructor' || rawKey === 'prototype') {
        continue;
      }
      if (keyCount >= maxKeys) {
        truncated = true;
        return;
      }

      const fullKey = prefix ? `${prefix}.${rawKey}` : rawKey;
      const val = obj[rawKey];

      if (val === null || val === undefined) {
        flattened[fullKey] = '';
        keyCount++;
      } else if (isPlainObject(val)) {
        const nestedKeys = Object.keys(val);
        if (nestedKeys.length === 0) {
          flattened[fullKey] = '';
          keyCount++;
        } else if (depth >= maxDepth) {
          truncated = true;
          try {
            flattened[fullKey] = JSON.stringify(val);
          } catch {
            flattened[fullKey] = '[unserializable object]';
          }
          keyCount++;
        } else {
          walk(val, fullKey, depth + 1);
        }
      } else if (Array.isArray(val)) {
        try {
          flattened[fullKey] = JSON.stringify(val);
        } catch {
          flattened[fullKey] = '[unserializable array]';
        }
        keyCount++;
      } else {
        flattened[fullKey] = String(val);
        keyCount++;
      }
    }
  };

  walk(input, '', 0);
  return { flattened, truncated };
}

function buildDatasetFromRecords(
  records: Array<{ sourceRow: number; flat: Record<string, string> }>,
  truncatedNesting: boolean,
  lineErrors: LineSyntaxError[],
  totalRecordsInspected: number
): MultiFormatParseResult {
  // Deterministic header discovery: preserve first-seen key order across sorted per-row keys
  const headerSet = new Set<string>();
  for (const rec of records) {
    for (const key of Object.keys(rec.flat)) {
      headerSet.add(key);
    }
  }

  const rawHeaders = Array.from(headerSet);
  const headers = normalizeDatasetHeaders(rawHeaders);

  const rows: RawRow[] = records.map((rec) => {
    const values: Record<string, string> = {};
    for (let i = 0; i < rawHeaders.length; i++) {
      const rawKey = rawHeaders[i];
      const normKey = headers[i];
      values[normKey] = rec.flat[rawKey] ?? '';
    }
    return {
      sourceRow: rec.sourceRow,
      values,
    };
  });

  return {
    headers,
    rows,
    rawCsvText: buildCanonicalCsv(headers, rows),
    lineErrors,
    truncatedNesting,
    totalRecordsInspected,
  };
}

/**
 * Parses a `.json` file containing a JSON array of objects.
 * Deterministically flattens nested objects using dot-paths up to `maxDepth`.
 */
export function parseJsonArrayText(
  jsonText: string,
  options: FlattenOptions & {
    onProgress?: (processedRows: number, totalRows: number) => void;
    progressInterval?: number;
  } = {}
): MultiFormatParseResult {
  const cleaned = jsonText.charCodeAt(0) === 0xfeff ? jsonText.slice(1).trim() : jsonText.trim();
  if (!cleaned) {
    return {
      headers: [],
      rows: [],
      rawCsvText: '',
      lineErrors: [],
      error: 'JSON file is empty or contains only whitespace.',
      totalRecordsInspected: 0,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Invalid JSON syntax';
    return {
      headers: [],
      rows: [],
      rawCsvText: '',
      lineErrors: [{ line: 1, message, preview: cleaned.slice(0, 120) }],
      error: `Invalid JSON syntax: ${message}`,
      totalRecordsInspected: 0,
    };
  }

  if (!Array.isArray(parsed)) {
    return {
      headers: [],
      rows: [],
      rawCsvText: '',
      lineErrors: [],
      error: 'JSON dataset must be a top-level array of objects (e.g., [{ "id": 1 }, ...]).',
      totalRecordsInspected: 0,
    };
  }

  if (parsed.length === 0) {
    return {
      headers: [],
      rows: [],
      rawCsvText: '',
      lineErrors: [],
      error: 'JSON array is empty and contains no records.',
      totalRecordsInspected: 0,
    };
  }

  const records: Array<{ sourceRow: number; flat: Record<string, string> }> = [];
  const lineErrors: LineSyntaxError[] = [];
  let truncatedNesting = false;
  const total = parsed.length;
  const progressInterval = options.progressInterval ?? 250;

  for (let i = 0; i < total; i++) {
    const item = parsed[i];
    if (!isPlainObject(item)) {
      if (lineErrors.length < MAX_NDJSON_ERROR_SAMPLES) {
        lineErrors.push({
          line: i + 1,
          message: `Expected an object at array index ${i}, found ${item === null ? 'null' : Array.isArray(item) ? 'array' : typeof item}.`,
          preview: String(item ?? '').slice(0, 80),
        });
      }
      continue;
    }

    const { flattened, truncated } = flattenJsonObject(item, options);
    if (truncated) truncatedNesting = true;
    records.push({
      sourceRow: i + 1, // 1-based data row index
      flat: flattened,
    });

    if (options.onProgress && (i + 1) % progressInterval === 0) {
      options.onProgress(i + 1, total);
    }
  }

  if (options.onProgress) {
    options.onProgress(total, total);
  }

  if (records.length === 0) {
    return {
      headers: [],
      rows: [],
      rawCsvText: '',
      lineErrors,
      error: 'JSON array contained no valid object records.',
      totalRecordsInspected: total,
    };
  }

  return buildDatasetFromRecords(records, truncatedNesting, lineErrors, total);
}

/**
 * Parses an `.ndjson` (newline-delimited JSON) string with per-line syntax error reporting.
 * Valid object lines are preserved with deterministic 1-based line numbers; malformed lines
 * are captured in `lineErrors` without crashing the whole import (unless zero valid records exist).
 */
export function parseNdjsonText(
  ndjsonText: string,
  options: FlattenOptions & {
    onProgress?: (processedRows: number, totalRows: number) => void;
    progressInterval?: number;
  } = {}
): MultiFormatParseResult {
  const cleaned = ndjsonText.charCodeAt(0) === 0xfeff ? ndjsonText.slice(1) : ndjsonText;
  if (!cleaned.trim()) {
    return {
      headers: [],
      rows: [],
      rawCsvText: '',
      lineErrors: [],
      error: 'NDJSON file is empty or contains only whitespace.',
      totalRecordsInspected: 0,
    };
  }

  const lines = cleaned.split(/\r?\n/);
  const totalLines = lines.length;
  const records: Array<{ sourceRow: number; flat: Record<string, string> }> = [];
  const lineErrors: LineSyntaxError[] = [];
  let truncatedNesting = false;
  let inspected = 0;
  const progressInterval = options.progressInterval ?? 250;

  for (let i = 0; i < totalLines; i++) {
    const rawLine = lines[i].trim();
    if (!rawLine) continue;
    inspected++;

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawLine);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Invalid JSON';
      if (lineErrors.length < MAX_NDJSON_ERROR_SAMPLES) {
        lineErrors.push({
          line: i + 1,
          message: `Line ${i + 1}: ${msg}`,
          preview: rawLine.slice(0, 120),
        });
      }
      continue;
    }

    if (!isPlainObject(parsed)) {
      if (lineErrors.length < MAX_NDJSON_ERROR_SAMPLES) {
        lineErrors.push({
          line: i + 1,
          message: `Line ${i + 1}: Expected JSON object, found ${parsed === null ? 'null' : Array.isArray(parsed) ? 'array' : typeof parsed}.`,
          preview: rawLine.slice(0, 120),
        });
      }
      continue;
    }

    const { flattened, truncated } = flattenJsonObject(parsed, options);
    if (truncated) truncatedNesting = true;
    records.push({
      sourceRow: inspected, // 1-based non-empty record index
      flat: flattened,
    });

    if (options.onProgress && inspected % progressInterval === 0) {
      options.onProgress(i + 1, totalLines);
    }
  }

  if (options.onProgress) {
    options.onProgress(totalLines, totalLines);
  }

  if (records.length === 0) {
    const firstErr = lineErrors[0]?.message;
    return {
      headers: [],
      rows: [],
      rawCsvText: '',
      lineErrors,
      error: firstErr
        ? `NDJSON contained no valid object records. First error: ${firstErr}`
        : 'NDJSON contained no valid object records.',
      totalRecordsInspected: inspected,
    };
  }

  return buildDatasetFromRecords(records, truncatedNesting, lineErrors, inspected);
}

export function isMultiFormatExtension(ext: string): ext is MultiFormatExtension {
  const lower = ext.toLowerCase();
  return lower === 'tsv' || lower === 'json' || lower === 'ndjson';
}

export function parseMultiFormatText(
  extension: MultiFormatExtension,
  text: string,
  options: FlattenOptions & { onProgress?: (processedRows: number, totalRows: number) => void } = {}
): MultiFormatParseResult {
  if (extension === 'tsv') {
    return parseTsvText(text, { onProgress: options.onProgress });
  }
  if (extension === 'json') {
    return parseJsonArrayText(text, options);
  }
  return parseNdjsonText(text, options);
}
