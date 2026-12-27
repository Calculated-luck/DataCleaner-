import type { FileValidationResult } from '../types/pipeline';

export type FileValidationCheck = FileValidationResult['checks'][number];

export const ALLOWED_EXTENSIONS = ['csv', 'xlsx', 'xls', 'tsv', 'json', 'ndjson'] as const;
export type AllowedExtension = (typeof ALLOWED_EXTENSIONS)[number];

export const MAX_FILE_SIZE_BYTES = 25 * 1024 * 1024; // 25 MB exact limit
export const LARGE_FILE_GUIDANCE_BYTES = 10 * 1024 * 1024; // 10 MB guidance banner threshold
export const MAX_FILE_NAME_LENGTH = 180;
const CSV_SAMPLE_INSPECT_BYTES = 64 * 1024;

export const FILE_ACCEPT_ATTRIBUTE =
  '.csv,.xlsx,.xls,.tsv,.json,.ndjson,text/csv,application/csv,text/tab-separated-values,application/json,application/x-ndjson,application/ndjson,text/plain,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel';

export const XLSX_SIGNATURE = [0x50, 0x4b, 0x03, 0x04] as const; // PK\x03\x04
export const XLS_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0] as const; // OLE2 CFBF

const KNOWN_BINARY_SIGNATURES: ReadonlyArray<{ label: string; bytes: readonly number[] }> = [
  { label: 'ZIP/XLSX archive', bytes: [0x50, 0x4b, 0x03, 0x04] },
  { label: 'ZIP empty archive', bytes: [0x50, 0x4b, 0x05, 0x06] },
  { label: 'ZIP spanned archive', bytes: [0x50, 0x4b, 0x07, 0x08] },
  { label: 'OLE2/XLS binary', bytes: [0xd0, 0xcf, 0x11, 0xe0] },
  { label: 'PDF document', bytes: [0x25, 0x50, 0x44, 0x46] },
  { label: 'PNG image', bytes: [0x89, 0x50, 0x4e, 0x47] },
  { label: 'JPEG image', bytes: [0xff, 0xd8, 0xff] },
  { label: 'GIF image', bytes: [0x47, 0x49, 0x46, 0x38] },
  { label: 'Windows executable (PE/MZ)', bytes: [0x4d, 0x5a] },
  { label: 'ELF executable', bytes: [0x7f, 0x45, 0x4c, 0x46] },
  { label: 'Mach-O executable', bytes: [0xca, 0xfe, 0xba, 0xbe] },
  { label: 'Mach-O executable', bytes: [0xfe, 0xed, 0xfa, 0xce] },
  { label: 'Mach-O executable', bytes: [0xcf, 0xfa, 0xed, 0xfe] },
  { label: 'GZIP archive', bytes: [0x1f, 0x8b] },
  { label: 'RAR archive', bytes: [0x52, 0x61, 0x72, 0x21] },
  { label: '7-Zip archive', bytes: [0x37, 0x7a, 0xbc, 0xaf] },
];

export const ALLOWED_MIME_TYPES: Readonly<Record<AllowedExtension, ReadonlySet<string>>> = {
  csv: new Set([
    '',
    'text/csv',
    'application/csv',
    'text/plain',
    'application/vnd.ms-excel', // Windows Excel reports .csv files with this MIME
    'text/x-csv',
    'application/x-csv',
    'text/comma-separated-values',
    'text/x-comma-separated-values',
  ]),
  xlsx: new Set([
    '',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/octet-stream',
    'application/zip',
    'application/x-zip-compressed',
  ]),
  xls: new Set([
    '',
    'application/vnd.ms-excel',
    'application/excel',
    'application/x-excel',
    'application/x-msexcel',
    'application/octet-stream',
  ]),
  tsv: new Set([
    '',
    'text/tab-separated-values',
    'text/tsv',
    'application/tsv',
    'text/plain',
    'application/octet-stream',
  ]),
  json: new Set([
    '',
    'application/json',
    'text/json',
    'text/plain',
    'application/octet-stream',
  ]),
  ndjson: new Set([
    '',
    'application/x-ndjson',
    'application/ndjson',
    'application/json-seq',
    'application/jsonl',
    'application/json',
    'text/plain',
    'application/octet-stream',
  ]),
};

export const DANGEROUS_EXTENSIONS: ReadonlySet<string> = new Set([
  'exe', 'dll', 'bat', 'cmd', 'com', 'msi', 'msp', 'scr', 'pif',
  'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh', 'ps1', 'psm1',
  'sh', 'bash', 'zsh', 'py', 'rb', 'pl', 'php', 'asp', 'aspx', 'jsp',
  'jar', 'class', 'apk', 'dmg', 'app', 'deb', 'rpm', 'so', 'dylib',
  'bin', 'elf', 'reg', 'hta', 'cpl', 'lnk', 'iso', 'img',
  'svg', 'htm', 'html', 'xhtml', 'xml', 'pdf',
  'doc', 'docm', 'xlsm', 'xlsb', 'ppt', 'pptm',
  'zip', 'rar', '7z', 'tar', 'gz',
]);

// eslint-disable-next-line no-control-regex
const UNSAFE_NAME_CHARS_RE = /[\u0000-\u001f\u007f<>:"/\\|?*]+/g;
const BIDI_CONTROL_RE = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

export type DetectedTextEncoding = 'utf-8' | 'utf-16le' | 'utf-16be' | 'binary';

export interface FileLike {
  name: string;
  size: number;
  type: string;
  arrayBuffer?: () => Promise<ArrayBuffer>;
}

export interface FileUploadValidationOutcome {
  valid: boolean;
  sanitizedName: string;
  extension: string;
  mimeType: string;
  sizeBytes: number;
  encoding: DetectedTextEncoding | 'xlsx-zip' | 'xls-ole2' | 'unknown';
  encodingNote: string;
  checks: FileValidationCheck[];
  errorMessage: string | null;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function startsWithBytes(bytes: Uint8Array, prefix: readonly number[]): boolean {
  if (bytes.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (bytes[i] !== prefix[i]) return false;
  }
  return true;
}

function normalizeMimeType(mimeType: string | undefined): string {
  return String(mimeType ?? '')
    .split(';')[0]
    .trim()
    .toLowerCase();
}

export function isAllowedExtension(ext: string): ext is AllowedExtension {
  return (ALLOWED_EXTENSIONS as readonly string[]).includes(ext.toLowerCase());
}

export function hasBidiOverride(rawName: string): boolean {
  return BIDI_CONTROL_RE.test(rawName);
}

/**
 * Strips path segments, control/bidi chars, and unsafe filename characters
 * so file names are safe for display and browser downloads.
 */
export function sanitizeFileName(rawName: string, fallback = 'dataset.csv'): string {
  const withoutDirs = String(rawName ?? '')
    .replace(/\\/g, '/')
    .split('/')
    .pop() ?? '';

  const cleaned = withoutDirs
    .replace(new RegExp(BIDI_CONTROL_RE.source, 'g'), '')
    .replace(UNSAFE_NAME_CHARS_RE, '_')
    .replace(/\s+/g, ' ')
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '')
    .trim();

  if (!cleaned) return fallback;

  if (cleaned.length <= MAX_FILE_NAME_LENGTH) {
    return cleaned;
  }

  const lastDot = cleaned.lastIndexOf('.');
  if (lastDot > 0 && lastDot > cleaned.length - 12) {
    const ext = cleaned.slice(lastDot);
    const stem = cleaned.slice(0, MAX_FILE_NAME_LENGTH - ext.length).replace(/[. ]+$/, '');
    return `${stem}${ext}`;
  }

  return cleaned.slice(0, MAX_FILE_NAME_LENGTH).replace(/[. ]+$/, '') || fallback;
}

export function sanitizeDownloadBaseName(rawName: string): string {
  const safe = sanitizeFileName(rawName, 'dataset.csv');
  const stripped = safe.replace(/\.(csv|xlsx|xls|tsv|json|ndjson)$/i, '').replace(/[. ]+$/, '');
  return stripped || 'dataset';
}

export function getFileExtension(fileName: string): string {
  const safe = sanitizeFileName(fileName, '');
  const lastDot = safe.lastIndexOf('.');
  if (lastDot <= 0 || lastDot === safe.length - 1) return '';
  return safe.slice(lastDot + 1).toLowerCase();
}

/**
 * Rejects disguised double extensions like `file.exe.csv` or `page.html.xlsx`,
 * while allowing legitimate dotted names like `sales.v2.csv`.
 */
export function hasDisguisedExtension(fileName: string): { disguised: boolean; matchedExt?: string } {
  const safe = sanitizeFileName(fileName, '');
  const parts = safe.split('.');
  if (parts.length < 3) return { disguised: false };

  // Check every intermediate segment before the final extension
  for (let i = 1; i < parts.length - 1; i++) {
    const seg = parts[i].trim().toLowerCase();
    if (DANGEROUS_EXTENSIONS.has(seg)) {
      return { disguised: true, matchedExt: seg };
    }
  }
  return { disguised: false };
}

export function validateFileSelectionCount(count: number): { valid: boolean; error: string | null } {
  if (count === 0) {
    return { valid: false, error: 'No file detected. Please choose a single CSV, Excel, TSV, JSON, or NDJSON file.' };
  }
  if (count > 1) {
    return {
      valid: false,
      error: `Please upload one file at a time (${count} files detected). None of the files were loaded.`,
    };
  }
  return { valid: true, error: null };
}

export function validateFileName(rawName: string): {
  valid: boolean;
  sanitizedName: string;
  extension: string;
  check: FileValidationCheck;
} {
  const hasBidi = hasBidiOverride(rawName);
  const sanitizedName = sanitizeFileName(rawName, '');
  const extension = getFileExtension(sanitizedName);

  if (hasBidi) {
    return {
      valid: false,
      sanitizedName: sanitizeFileName(rawName, 'blocked_file'),
      extension,
      check: {
        name: 'File name',
        passed: false,
        detail: 'Rejected hidden text-direction control characters in file name.',
      },
    };
  }

  if (!sanitizedName) {
    return {
      valid: false,
      sanitizedName: '',
      extension: '',
      check: {
        name: 'File name',
        passed: false,
        detail: 'File name is empty or contains only unsafe characters.',
      },
    };
  }

  const disguise = hasDisguisedExtension(sanitizedName);
  if (disguise.disguised) {
    return {
      valid: false,
      sanitizedName,
      extension,
      check: {
        name: 'File name',
        passed: false,
        detail: `Disguised file name rejected (.${disguise.matchedExt} before .${extension || 'unknown'}).`,
      },
    };
  }

  return {
    valid: true,
    sanitizedName,
    extension,
    check: {
      name: 'File name',
      passed: true,
      detail: sanitizedName,
    },
  };
}

export function validateFileExtension(extension: string): { valid: boolean; check: FileValidationCheck } {
  const valid = isAllowedExtension(extension);
  return {
    valid,
    check: {
      name: 'File extension',
      passed: valid,
      detail: valid
        ? `.${extension.toUpperCase()} allowed`
        : extension
          ? `Unsupported extension .${extension} — use .csv, .xlsx, .xls, .tsv, .json, or .ndjson`
          : 'Missing file extension — use .csv, .xlsx, .xls, .tsv, .json, or .ndjson',
    },
  };
}

export function validateMimeType(extension: string, rawMimeType: string): {
  valid: boolean;
  mimeType: string;
  check: FileValidationCheck;
} {
  const mimeType = normalizeMimeType(rawMimeType);
  if (!isAllowedExtension(extension)) {
    return {
      valid: false,
      mimeType,
      check: {
        name: 'MIME type',
        passed: false,
        detail: mimeType ? `Cannot verify MIME type "${mimeType}" for unsupported extension` : 'Unsupported file type',
      },
    };
  }

  const allowed = ALLOWED_MIME_TYPES[extension];
  const valid = allowed.has(mimeType);
  return {
    valid,
    mimeType,
    check: {
      name: 'MIME type',
      passed: valid,
      detail: valid
        ? mimeType
          ? `${mimeType} accepted for .${extension.toUpperCase()}`
          : `Empty MIME type allowed for .${extension.toUpperCase()}`
        : `MIME type "${mimeType}" does not match .${extension.toUpperCase()}`,
    },
  };
}

export function validateFileSize(sizeBytes: number): { valid: boolean; check: FileValidationCheck } {
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    return {
      valid: false,
      check: {
        name: 'File size',
        passed: false,
        detail: 'File is empty (0 B). Please upload a file with data.',
      },
    };
  }

  if (sizeBytes > MAX_FILE_SIZE_BYTES) {
    return {
      valid: false,
      check: {
        name: 'File size',
        passed: false,
        detail: `${formatBytes(sizeBytes)} exceeds the 25 MB maximum limit.`,
      },
    };
  }

  return {
    valid: true,
    check: {
      name: 'File size',
      passed: true,
      detail: `${formatBytes(sizeBytes)} (limit 25 MB)`,
    },
  };
}

function isDisallowedControlCode(code: number): boolean {
  // Allow tab (9), LF (10), CR (13); reject NUL and other C0 control codes
  return code < 0x09 || code === 0x0b || code === 0x0c || (code >= 0x0e && code <= 0x1f);
}

/**
 * Detects whether bytes represent valid UTF-8, UTF-16 LE/BE text, or binary data.
 */
export function detectTextEncoding(bytes: Uint8Array): DetectedTextEncoding {
  if (bytes.length === 0) return 'binary';

  // Reject well-known binary/archive/executable magic headers immediately
  for (const sig of KNOWN_BINARY_SIGNATURES) {
    if (startsWithBytes(bytes, sig.bytes)) {
      return 'binary';
    }
  }

  const sampleLength = Math.min(bytes.length, CSV_SAMPLE_INSPECT_BYTES);
  const sample = bytes.subarray(0, sampleLength);

  // UTF-16 LE BOM (FF FE)
  if (sample.length >= 2 && sample[0] === 0xff && sample[1] === 0xfe) {
    if (bytes.length % 2 !== 0) return 'binary';
    const evenSampleEnd = sample.length % 2 === 0 ? sample.length : sample.length - 1;
    const payload = sample.subarray(2, evenSampleEnd);
    try {
      const text = new TextDecoder('utf-16le', { fatal: true }).decode(payload);
      for (let i = 0; i < text.length; i++) {
        if (isDisallowedControlCode(text.charCodeAt(i))) return 'binary';
      }
      return 'utf-16le';
    } catch {
      return 'binary';
    }
  }

  // UTF-16 BE BOM (FE FF)
  if (sample.length >= 2 && sample[0] === 0xfe && sample[1] === 0xff) {
    if (bytes.length % 2 !== 0) return 'binary';
    const evenSampleEnd = sample.length % 2 === 0 ? sample.length : sample.length - 1;
    const payload = sample.subarray(2, evenSampleEnd);
    try {
      const text = new TextDecoder('utf-16be', { fatal: true }).decode(payload);
      for (let i = 0; i < text.length; i++) {
        if (isDisallowedControlCode(text.charCodeAt(i))) return 'binary';
      }
      return 'utf-16be';
    } catch {
      return 'binary';
    }
  }

  // UTF-8 (with or without EF BB BF BOM)
  const hasUtf8Bom = sample.length >= 3 && sample[0] === 0xef && sample[1] === 0xbb && sample[2] === 0xbf;
  const startOffset = hasUtf8Bom ? 3 : 0;

  // Trim up to 3 trailing continuation bytes only when we sliced mid-file
  let endOffset = sample.length;
  if (bytes.length > CSV_SAMPLE_INSPECT_BYTES) {
    let trimmed = 0;
    while (endOffset > startOffset && trimmed < 3 && (sample[endOffset - 1] & 0xc0) === 0x80) {
      endOffset--;
      trimmed++;
    }
    if (endOffset > startOffset && (sample[endOffset - 1] & 0xc0) === 0xc0) {
      endOffset--;
    }
  }

  const utf8Sample = sample.subarray(startOffset, endOffset);
  for (let i = 0; i < utf8Sample.length; i++) {
    if (isDisallowedControlCode(utf8Sample[i])) {
      return 'binary';
    }
  }

  try {
    new TextDecoder('utf-8', { fatal: true }).decode(utf8Sample);
    return 'utf-8';
  } catch {
    return 'binary';
  }
}

export function decodeCsvBytes(bytes: Uint8Array): { text: string; encoding: DetectedTextEncoding } {
  const encoding = detectTextEncoding(bytes);
  if (encoding === 'utf-16le') {
    return {
      text: new TextDecoder('utf-16le').decode(bytes.subarray(2)),
      encoding,
    };
  }
  if (encoding === 'utf-16be') {
    return {
      text: new TextDecoder('utf-16be').decode(bytes.subarray(2)),
      encoding,
    };
  }
  const hasUtf8Bom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  return {
    text: new TextDecoder('utf-8').decode(hasUtf8Bom ? bytes.subarray(3) : bytes),
    encoding,
  };
}

export function validateFileSignature(
  extension: string,
  bytes: Uint8Array
): {
  valid: boolean;
  encoding: DetectedTextEncoding | 'xlsx-zip' | 'xls-ole2' | 'unknown';
  encodingNote: string;
  check: FileValidationCheck;
} {
  if (!isAllowedExtension(extension)) {
    return {
      valid: false,
      encoding: 'unknown',
      encodingNote: 'Signature not checked for unsupported extension',
      check: {
        name: 'File signature',
        passed: false,
        detail: 'Unsupported file extension.',
      },
    };
  }

  if (extension === 'xlsx') {
    const ok = startsWithBytes(bytes, XLSX_SIGNATURE);
    return {
      valid: ok,
      encoding: ok ? 'xlsx-zip' : 'unknown',
      encodingNote: ok ? 'Valid XLSX ZIP signature (50 4B 03 04)' : 'Invalid XLSX signature',
      check: {
        name: 'File signature',
        passed: ok,
        detail: ok
          ? 'Matches XLSX header (50 4B 03 04)'
          : 'File content does not match XLSX signature (expected 50 4B 03 04).',
      },
    };
  }

  if (extension === 'xls') {
    const ok = startsWithBytes(bytes, XLS_SIGNATURE);
    return {
      valid: ok,
      encoding: ok ? 'xls-ole2' : 'unknown',
      encodingNote: ok ? 'Valid XLS OLE2 signature (D0 CF 11 E0)' : 'Invalid XLS signature',
      check: {
        name: 'File signature',
        passed: ok,
        detail: ok
          ? 'Matches XLS header (D0 CF 11 E0)'
          : 'File content does not match XLS signature (expected D0 CF 11 E0).',
      },
    };
  }

  // Text formats (CSV, TSV, JSON, NDJSON): allow valid UTF-8 / UTF-16 text, reject binary files renamed
  const extUpper = extension.toUpperCase();
  for (const sig of KNOWN_BINARY_SIGNATURES) {
    if (startsWithBytes(bytes, sig.bytes)) {
      return {
        valid: false,
        encoding: 'binary',
        encodingNote: `Binary content detected (${sig.label})`,
        check: {
          name: 'File signature',
          passed: false,
          detail: `Binary content (${sig.label}) renamed to .${extension} was rejected.`,
        },
      };
    }
  }

  const encoding = detectTextEncoding(bytes);
  if (encoding === 'binary') {
    return {
      valid: false,
      encoding: 'binary',
      encodingNote: 'Binary or invalid text encoding detected',
      check: {
        name: 'File signature',
        passed: false,
        detail: `Content appears to be binary or invalid text encoding; upload UTF-8 or UTF-16 ${extUpper} text.`,
      },
    };
  }

  const label = encoding === 'utf-16le' ? 'UTF-16 LE' : encoding === 'utf-16be' ? 'UTF-16 BE' : 'UTF-8';
  return {
    valid: true,
    encoding,
    encodingNote: `${label} text verified`,
    check: {
      name: 'File signature',
      passed: true,
      detail: `Valid ${label} text content`,
    },
  };
}

export function validateUploadedFileBytes(
  file: Pick<FileLike, 'name' | 'size' | 'type'>,
  bytes: Uint8Array
): FileUploadValidationOutcome {
  const nameRes = validateFileName(file.name);
  const extRes = validateFileExtension(nameRes.extension);
  const mimeRes = validateMimeType(nameRes.extension, file.type);
  const sizeRes = validateFileSize(file.size);
  const sigRes =
    nameRes.valid && extRes.valid && sizeRes.valid
      ? validateFileSignature(nameRes.extension, bytes)
      : {
          valid: extRes.valid && sizeRes.valid,
          encoding: 'unknown' as const,
          encodingNote: 'Skipped content check after earlier validation failure',
          check: {
            name: 'File signature',
            passed: false,
            detail: 'Fix file name, extension, or size before content verification.',
          },
        };

  const checks: FileValidationCheck[] = [
    nameRes.check,
    extRes.check,
    mimeRes.check,
    sizeRes.check,
    sigRes.check,
  ];

  const failedChecks = checks.filter((c) => !c.passed);
  const valid = failedChecks.length === 0;

  return {
    valid,
    sanitizedName: nameRes.sanitizedName || 'dataset.csv',
    extension: nameRes.extension,
    mimeType: mimeRes.mimeType,
    sizeBytes: file.size,
    encoding: sigRes.encoding,
    encodingNote: sigRes.encodingNote,
    checks,
    errorMessage: valid ? null : failedChecks.map((c) => `${c.name}: ${c.detail}`).join(' · '),
  };
}

export async function validateUploadedFile(file: FileLike): Promise<{
  outcome: FileUploadValidationOutcome;
  buffer?: ArrayBuffer;
}> {
  const nameRes = validateFileName(file.name);
  const extRes = validateFileExtension(nameRes.extension);
  const mimeRes = validateMimeType(nameRes.extension, file.type);
  const sizeRes = validateFileSize(file.size);

  // Short-circuit before reading oversized or invalid files into memory
  if (!nameRes.valid || !extRes.valid || !mimeRes.valid || !sizeRes.valid) {
    const checks = [nameRes.check, extRes.check, mimeRes.check, sizeRes.check];
    const failed = checks.filter((c) => !c.passed);
    return {
      outcome: {
        valid: false,
        sanitizedName: nameRes.sanitizedName || 'dataset.csv',
        extension: nameRes.extension,
        mimeType: mimeRes.mimeType,
        sizeBytes: file.size,
        encoding: 'unknown',
        encodingNote: 'Skipped content check after earlier validation failure',
        checks,
        errorMessage: failed.map((c) => `${c.name}: ${c.detail}`).join(' · '),
      },
    };
  }

  if (!file.arrayBuffer) {
    throw new Error('File object does not support arrayBuffer reading.');
  }

  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const outcome = validateUploadedFileBytes(file, bytes);
  return { outcome, buffer };
}

export function buildFileValidationResult(params: {
  fileName: string;
  extension: string;
  sizeBytes: number;
  sheetNames: string[];
  selectedSheet: string;
  headers: string[];
  rowCount: number;
  rawCsvText: string;
  baseChecks: FileValidationCheck[];
  encodingNote?: string;
}): FileValidationResult {
  const headerValid = params.headers.length > 0;
  const hasDataRows = params.rowCount > 0;
  const hasHeaderDupes = new Set(params.headers).size === params.headers.length;
  const hasReplacementChars = params.rawCsvText.includes('\uFFFD');
  const encodingNote = hasReplacementChars
    ? 'Replacement characters detected — check file encoding'
    : params.encodingNote || 'UTF-8 clean';

  const checks: FileValidationCheck[] = [
    ...params.baseChecks,
    {
      name: 'Header structure',
      passed: headerValid && hasHeaderDupes,
      detail: headerValid
        ? hasHeaderDupes
          ? `${params.headers.length} columns detected`
          : 'Duplicate column header names detected'
        : 'No header row found',
    },
    {
      name: 'Data rows',
      passed: hasDataRows,
      detail: hasDataRows
        ? `${params.rowCount} record${params.rowCount === 1 ? '' : 's'} ready`
        : 'Dataset contains no data rows',
    },
    {
      name: 'Text encoding',
      passed: !hasReplacementChars,
      detail: encodingNote,
    },
  ];

  const requiredChecksPassed = checks
    .filter((c) => c.name !== 'Text encoding')
    .every((c) => c.passed);

  return {
    valid: requiredChecksPassed,
    fileName: params.fileName,
    fileExtension: params.extension.toLowerCase(),
    fileSizeBytes: params.sizeBytes,
    sheetName: params.selectedSheet,
    availableSheets: params.sheetNames,
    encodingNote,
    checks,
  };
}
