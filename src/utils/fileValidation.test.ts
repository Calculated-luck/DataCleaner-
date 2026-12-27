import { describe, expect, it } from 'vitest';
import {
  decodeCsvBytes,
  hasDisguisedExtension,
  MAX_FILE_SIZE_BYTES,
  sanitizeDownloadBaseName,
  sanitizeFileName,
  validateFileSelectionCount,
  validateUploadedFile,
  validateUploadedFileBytes,
} from './fileValidation';

function makeCsvBytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function makeUtf16LeBytes(text: string): Uint8Array {
  const out = new Uint8Array(2 + text.length * 2);
  out[0] = 0xff;
  out[1] = 0xfe;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    out[2 + i * 2] = code & 0xff;
    out[2 + i * 2 + 1] = (code >> 8) & 0xff;
  }
  return out;
}

function makeUtf16BeBytes(text: string): Uint8Array {
  const out = new Uint8Array(2 + text.length * 2);
  out[0] = 0xfe;
  out[1] = 0xff;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    out[2 + i * 2] = (code >> 8) & 0xff;
    out[2 + i * 2 + 1] = code & 0xff;
  }
  return out;
}

function makeMockFile(name: string, bytes: Uint8Array, type = '', sizeOverride?: number) {
  return {
    name,
    type,
    size: sizeOverride ?? bytes.byteLength,
    arrayBuffer: async () => bytes.slice().buffer,
  };
}

const VALID_XLSX_BYTES = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00]);
const VALID_XLS_BYTES = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

describe('fileValidation', () => {
  describe('valid files', () => {
    it('accepts UTF-8 CSV with common and empty MIME types', () => {
      const bytes = makeCsvBytes('id,city\n1,Indore\n');
      for (const mime of ['', 'text/csv', 'application/csv', 'text/plain', 'application/vnd.ms-excel']) {
        const res = validateUploadedFileBytes({ name: 'sales.csv', size: bytes.length, type: mime }, bytes);
        expect(res.valid, `MIME "${mime}" should be accepted`).toBe(true);
        expect(res.encoding).toBe('utf-8');
      }
    });

    it('accepts UTF-8 CSV with BOM', () => {
      const raw = makeCsvBytes('id,name\n1,Asha\n');
      const withBom = new Uint8Array([0xef, 0xbb, 0xbf, ...raw]);
      const res = validateUploadedFileBytes({ name: 'bom.csv', size: withBom.length, type: 'text/csv' }, withBom);
      expect(res.valid).toBe(true);
      expect(res.encoding).toBe('utf-8');
      expect(decodeCsvBytes(withBom).text).toBe('id,name\n1,Asha\n');
    });

    it('accepts UTF-16 LE and UTF-16 BE CSV files', () => {
      const text = 'id,city\n1,Bhopal\n';
      const le = makeUtf16LeBytes(text);
      const be = makeUtf16BeBytes(text);

      const resLe = validateUploadedFileBytes({ name: 'utf16le.csv', size: le.length, type: 'text/csv' }, le);
      expect(resLe.valid).toBe(true);
      expect(resLe.encoding).toBe('utf-16le');
      expect(decodeCsvBytes(le).text).toBe(text);

      const resBe = validateUploadedFileBytes({ name: 'utf16be.csv', size: be.length, type: 'text/csv' }, be);
      expect(resBe.valid).toBe(true);
      expect(resBe.encoding).toBe('utf-16be');
      expect(decodeCsvBytes(be).text).toBe(text);
    });

    it('accepts valid XLSX with 50 4B 03 04 signature', () => {
      const res = validateUploadedFileBytes(
        {
          name: 'report.xlsx',
          size: VALID_XLSX_BYTES.length,
          type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        },
        VALID_XLSX_BYTES
      );
      expect(res.valid).toBe(true);
      expect(res.encoding).toBe('xlsx-zip');
    });

    it('accepts valid XLS with D0 CF 11 E0 signature', () => {
      const res = validateUploadedFileBytes(
        { name: 'legacy.xls', size: VALID_XLS_BYTES.length, type: 'application/vnd.ms-excel' },
        VALID_XLS_BYTES
      );
      expect(res.valid).toBe(true);
      expect(res.encoding).toBe('xls-ole2');
    });

    it('allows dotted versioned file names such as sales.v2.csv', () => {
      const bytes = makeCsvBytes('id,amount\n1,10\n');
      expect(hasDisguisedExtension('sales.v2.csv').disguised).toBe(false);
      const res = validateUploadedFileBytes({ name: 'sales.v2.csv', size: bytes.length, type: 'text/csv' }, bytes);
      expect(res.valid).toBe(true);
      expect(res.sanitizedName).toBe('sales.v2.csv');

      const xlsxRes = validateUploadedFileBytes(
        { name: 'municipal.2026.04.xlsx', size: VALID_XLSX_BYTES.length, type: '' },
        VALID_XLSX_BYTES
      );
      expect(xlsxRes.valid).toBe(true);
    });
  });

  describe('size checks and boundaries', () => {
    it('rejects empty files (0 bytes)', async () => {
      const file = makeMockFile('empty.csv', new Uint8Array(0), 'text/csv');
      const { outcome } = await validateUploadedFile(file);
      expect(outcome.valid).toBe(false);
      expect(outcome.errorMessage).toMatch(/empty/i);
    });

    it('accepts exactly 25 MB boundary file size', () => {
      const sample = makeCsvBytes('id,name\n1,Boundary\n');
      const res = validateUploadedFileBytes(
        { name: 'boundary.csv', size: MAX_FILE_SIZE_BYTES, type: 'text/csv' },
        sample
      );
      expect(res.valid).toBe(true);
    });

    it('rejects files over 25 MB by 1 byte without reading buffer', async () => {
      let readCalled = false;
      const oversizedFile = {
        name: 'too_big.csv',
        type: 'text/csv',
        size: MAX_FILE_SIZE_BYTES + 1,
        arrayBuffer: async () => {
          readCalled = true;
          return new ArrayBuffer(1);
        },
      };
      const { outcome } = await validateUploadedFile(oversizedFile);
      expect(outcome.valid).toBe(false);
      expect(readCalled).toBe(false);
      expect(outcome.errorMessage).toMatch(/25 MB/i);
    });
  });

  describe('wrong extension and MIME types', () => {
    it('rejects disallowed extensions', async () => {
      const bytes = makeCsvBytes('a,b\n1,2\n');
      for (const name of ['notes.txt', 'malware.exe', 'doc.pdf', 'config.yaml', 'noext']) {
        const { outcome } = await validateUploadedFile(makeMockFile(name, bytes, ''));
        expect(outcome.valid, `${name} should be rejected`).toBe(false);
      }
    });

    it('accepts valid TSV, JSON, and NDJSON files and rejects binary content renamed to them', async () => {
      const tsvBytes = makeCsvBytes('id\tcity\n1\tIndore\n');
      const jsonBytes = makeCsvBytes('[{"id":1,"city":"Indore"}]');
      const ndjsonBytes = makeCsvBytes('{"id":1,"city":"Indore"}\n');

      expect((await validateUploadedFile(makeMockFile('data.tsv', tsvBytes, 'text/tab-separated-values'))).outcome.valid).toBe(true);
      expect((await validateUploadedFile(makeMockFile('data.json', jsonBytes, 'application/json'))).outcome.valid).toBe(true);
      expect((await validateUploadedFile(makeMockFile('data.ndjson', ndjsonBytes, 'application/x-ndjson'))).outcome.valid).toBe(true);

      // Binary MZ header renamed to .json / .tsv / .ndjson must be rejected
      const exeBytes = new Uint8Array([0x4d, 0x5a, 0x90, 0x00]);
      expect(validateUploadedFileBytes({ name: 'bad.tsv', size: exeBytes.length, type: 'text/tab-separated-values' }, exeBytes).valid).toBe(false);
      expect(validateUploadedFileBytes({ name: 'bad.json', size: exeBytes.length, type: 'application/json' }, exeBytes).valid).toBe(false);
      expect(validateUploadedFileBytes({ name: 'bad.ndjson', size: exeBytes.length, type: 'application/x-ndjson' }, exeBytes).valid).toBe(false);
    });

    it('rejects mismatched MIME types', async () => {
      const csvBytes = makeCsvBytes('a,b\n1,2\n');
      expect((await validateUploadedFile(makeMockFile('data.csv', csvBytes, 'application/pdf'))).outcome.valid).toBe(false);
      expect((await validateUploadedFile(makeMockFile('data.csv', csvBytes, 'application/zip'))).outcome.valid).toBe(false);
      expect((await validateUploadedFile(makeMockFile('book.xlsx', VALID_XLSX_BYTES, 'image/png'))).outcome.valid).toBe(false);
      expect((await validateUploadedFile(makeMockFile('old.xls', VALID_XLS_BYTES, 'text/html'))).outcome.valid).toBe(false);
    });
  });

  describe('file signature verification', () => {
    it('rejects XLSX with wrong magic bytes', () => {
      const fakeXlsx = makeCsvBytes('not actually a zip archive');
      const res = validateUploadedFileBytes({ name: 'fake.xlsx', size: fakeXlsx.length, type: '' }, fakeXlsx);
      expect(res.valid).toBe(false);
      expect(res.errorMessage).toMatch(/50 4B 03 04/i);
    });

    it('rejects XLS with wrong magic bytes', () => {
      const res = validateUploadedFileBytes({ name: 'fake.xls', size: VALID_XLSX_BYTES.length, type: '' }, VALID_XLSX_BYTES);
      expect(res.valid).toBe(false);
      expect(res.errorMessage).toMatch(/D0 CF 11 E0/i);
    });

    it('rejects binary executables, PDFs, PNGs, archives, and NUL bytes renamed to .csv', () => {
      const samples = [
        new Uint8Array([0x4d, 0x5a, 0x90, 0x00]), // MZ EXE
        new Uint8Array([0x7f, 0x45, 0x4c, 0x46]), // ELF
        new Uint8Array([0x25, 0x50, 0x44, 0x46]), // PDF
        new Uint8Array([0x89, 0x50, 0x4e, 0x47]), // PNG
        VALID_XLSX_BYTES, // ZIP/XLSX renamed to .csv
        VALID_XLS_BYTES, // OLE2/XLS renamed to .csv
        new Uint8Array([0x61, 0x00, 0x62, 0x63]), // NUL byte
        new Uint8Array([0xc3, 0x28]), // invalid UTF-8 sequence
      ];
      for (const bytes of samples) {
        const res = validateUploadedFileBytes({ name: 'renamed.csv', size: bytes.length, type: 'text/csv' }, bytes);
        expect(res.valid).toBe(false);
      }
    });
  });

  describe('disguised and unsafe file names', () => {
    it('rejects double-extension disguised file names', () => {
      const bytes = makeCsvBytes('id,val\n1,2\n');
      for (const name of ['file.exe.csv', 'script.js.xlsx', 'macro.xlsm.csv', 'page.html.xls', 'report.pdf.csv']) {
        expect(hasDisguisedExtension(name).disguised, `${name} should be flagged`).toBe(true);
        const res = validateUploadedFileBytes({ name, size: bytes.length, type: '' }, bytes);
        expect(res.valid, `${name} should be rejected`).toBe(false);
      }
    });

    it('rejects bidi override spoofing characters in raw file names', () => {
      const bytes = makeCsvBytes('id,val\n1,2\n');
      const res = validateUploadedFileBytes({ name: 'report\u202evsc.csv', size: bytes.length, type: 'text/csv' }, bytes);
      expect(res.valid).toBe(false);
    });

    it('sanitizes directory traversal, fakepath, and illegal chars for display/download', () => {
      expect(sanitizeFileName('../../etc/passwd.csv')).toBe('passwd.csv');
      expect(sanitizeFileName('C:\\fakepath\\sales:2026?.csv')).toBe('sales_2026_.csv');
      expect(sanitizeDownloadBaseName('../dirty/report.v2.xlsx')).toBe('report.v2');
    });
  });

  describe('multi-file selection guard', () => {
    it('allows exactly one file and rejects multiple dropped files', () => {
      expect(validateFileSelectionCount(1).valid).toBe(true);
      expect(validateFileSelectionCount(0).valid).toBe(false);
      const multi = validateFileSelectionCount(3);
      expect(multi.valid).toBe(false);
      expect(multi.error).toMatch(/one file at a time/i);
    });
  });
});
