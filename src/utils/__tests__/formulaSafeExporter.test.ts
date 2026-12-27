import { describe, expect, it } from 'vitest';
import type {
  AuditEvent,
  PipelineRunSummary,
  PreservedDataset,
  ProcessedRow,
} from '../../types/pipeline';
import {
  buildSafePrintableHtmlReport,
  escapeHtmlStrict,
  exportDatasetWithOptions,
  neutralizeSpreadsheetCell,
} from '../formulaSafeExporter';

describe('formulaSafeExporter', () => {
  it('neutralizes formula injection trigger prefixes (=, +, -, @, \\t, \\r)', () => {
    expect(neutralizeSpreadsheetCell('=SUM(A1:A5)')).toEqual({
      value: "'=SUM(A1:A5)",
      sanitized: true,
    });
    expect(neutralizeSpreadsheetCell("+cmd|' /C calc'!A0")).toEqual({
      value: "'+cmd|' /C calc'!A0",
      sanitized: true,
    });
    expect(neutralizeSpreadsheetCell('-2+3')).toEqual({
      value: "'-2+3",
      sanitized: true,
    });
    expect(neutralizeSpreadsheetCell('@SUM(1+1)')).toEqual({
      value: "'@SUM(1+1)",
      sanitized: true,
    });
    expect(neutralizeSpreadsheetCell('\t=1+1')).toEqual({
      value: "'\t=1+1",
      sanitized: true,
    });
    expect(neutralizeSpreadsheetCell('\r=1+1')).toEqual({
      value: "'\r=1+1",
      sanitized: true,
    });

    // Preserves plain negative numbers by default
    expect(neutralizeSpreadsheetCell('-42.5')).toEqual({
      value: '-42.5',
      sanitized: false,
    });
    // Strict mode escapes plain negative numbers too
    expect(neutralizeSpreadsheetCell('-42.5', false)).toEqual({
      value: "'-42.5",
      sanitized: true,
    });
  });

  it('supports CSV delimiter, quote modes, UTF-8 BOM, TSV, JSON, NDJSON and counts sanitized cells', () => {
    const headers = ['name', 'formula', 'amount'];
    const records = [
      { name: 'Alice', formula: '=HYPERLINK("http://evil")', amount: '100' },
      { name: 'Bob', formula: '@cmd', amount: '-5' },
    ];

    const csvRes = exportDatasetWithOptions(headers, records, {
      format: 'csv',
      delimiter: ';',
      quoteMode: 'all',
      includeBom: true,
      formulaSafe: true,
    });

    expect(csvRes.content.startsWith('\uFEFF')).toBe(true);
    expect(csvRes.sanitizedCellCount).toBe(2);
    expect(csvRes.content).toContain('"\'=HYPERLINK(""http://evil"")"');
    expect(csvRes.content).toContain('";"');

    const rawRes = exportDatasetWithOptions(headers, records, {
      format: 'csv',
      delimiter: ',',
      formulaSafe: false,
    });
    expect(rawRes.sanitizedCellCount).toBe(0);
    expect(rawRes.content).not.toContain("'@cmd");

    const tsvRes = exportDatasetWithOptions(headers, records, {
      format: 'tsv',
      formulaSafe: true,
    });
    expect(tsvRes.extension).toBe('tsv');
    expect(tsvRes.content.split('\n')[0]).toBe('name\tformula\tamount');

    const jsonRes = exportDatasetWithOptions(headers, records, {
      format: 'json',
      formulaSafe: true,
    });
    const parsed = JSON.parse(jsonRes.content);
    expect(parsed[0].formula).toBe("'=HYPERLINK(\"http://evil\")");

    const ndjsonRes = exportDatasetWithOptions(headers, records, {
      format: 'ndjson',
      formulaSafe: true,
    });
    expect(ndjsonRes.content.split('\n')).toHaveLength(2);
    expect(JSON.parse(ndjsonRes.content.split('\n')[1]).formula).toBe("'@cmd");
  });

  it('strictly escapes HTML entities in printable audit reports to prevent XSS', () => {
    const xssPayload = `<script>alert("xss")</script><img src=x onerror='evil()'>`;
    expect(escapeHtmlStrict(xssPayload)).not.toContain('<script>');
    expect(escapeHtmlStrict(xssPayload)).toContain('&lt;script&gt;');
    expect(escapeHtmlStrict('a/b`c')).toContain('&#x2F;');
    expect(escapeHtmlStrict('a/b`c')).toContain('&#96;');

    const dataset: PreservedDataset = {
      id: 'ds-xss',
      fileName: `bad_${xssPayload}.csv`,
      fileExtension: 'csv',
      fileSizeBytes: 120,
      sheetName: 'Sheet<1>',
      availableSheets: ['Sheet<1>'],
      uploadedAt: '2026-12-27T00:00:00.000Z',
      sha256: 'a'.repeat(64),
      rawCsvText: 'a\n1',
      headers: ['note'],
      rows: [{ sourceRow: 1, values: { note: xssPayload } }],
      validation: {
        valid: true,
        fileName: 'bad.csv',
        fileExtension: 'csv',
        fileSizeBytes: 120,
        sheetName: 'Sheet1',
        availableSheets: ['Sheet1'],
        encodingNote: 'UTF-8',
        checks: [],
      },
      sourceKind: 'upload',
    };

    const run: PipelineRunSummary = {
      runId: 'run-1',
      timestamp: '2026-12-27T00:00:00.000Z',
      ruleVersion: 'v1.0.0',
      ruleConfig: {
        version: 'v1.0.0',
        label: xssPayload,
        trimWhitespace: true,
        normalizeNullTokens: true,
        normalizeTextCasing: true,
        parseUnambiguousDates: true,
        dateDisambiguation: 'strict_quarantine',
        deduplicateExactRows: true,
        quarantineDuplicateKeys: true,
        primaryKeyColumn: '',
        autoFixOcrDigits: false,
        quarantineOutOfRange: true,
        quarantineMissingRequired: true,
        quarantineMissingOptional: false,
        detectOutliersIqr: true,
      },
      datasetName: dataset.fileName,
      datasetSha256: 'a'.repeat(64),
      schemaSnapshot: [],
      outputFingerprint: 'b'.repeat(64),
      totalRows: 1,
      cleanedCount: 0,
      overrideCount: 0,
      quarantinedCount: 1,
      excludedCount: 0,
      deduplicatedCount: 0,
      beforeCompletenessPct: 100,
      afterCompletenessPct: 100,
      issueCountsBefore: { INVALID_TYPE: 1 },
      auditEventCount: 1,
    };

    const processedRows: ProcessedRow[] = [
      {
        sourceRow: 1,
        status: 'quarantined',
        originalValues: { note: xssPayload },
        cleanedValues: { note: xssPayload },
        issues: [],
        reasonCodes: ['INVALID_TYPE'],
      },
    ];

    const auditEvents: AuditEvent[] = [
      {
        id: 'ev-1',
        timestamp: '2026-12-27T00:00:00.000Z',
        sourceRow: 1,
        column: 'note',
        ruleId: 'R1',
        ruleVersion: 'v1.0.0',
        actor: 'system',
        action: 'QUARANTINE',
        beforeValue: xssPayload,
        afterValue: xssPayload,
        reason: xssPayload,
        statusAfter: 'quarantined',
      },
    ];

    const html = buildSafePrintableHtmlReport(dataset, run, processedRows, auditEvents, {
      sanitizedCellCount: 3,
      formulaSafeEnabled: true,
      outputSha256: 'c'.repeat(64),
    });

    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('Content-Security-Policy');
    expect(html).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;&#x2F;script&gt;');
  });
});
