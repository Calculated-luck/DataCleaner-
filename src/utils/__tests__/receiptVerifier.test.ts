import { describe, expect, it } from 'vitest';
import type { PipelineRunSummary, PreservedDataset } from '../../types/pipeline';
import {
  exportDatasetWithOptions,
  generateVerificationManifest,
} from '../formulaSafeExporter';
import { computeSha256FromText } from '../hash';
import { verifyReceiptBundle } from '../receiptVerifier';

function encode(str: string): ArrayBuffer {
  const bytes = new TextEncoder().encode(str);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

async function createFixture() {
  const rawCsv = 'id,city\n1,Pune\n2,Indore';
  const inputSha = await computeSha256FromText(rawCsv);
  const dataset: PreservedDataset = {
    id: 'ds-rv',
    fileName: 'cities.csv',
    fileExtension: 'csv',
    fileSizeBytes: rawCsv.length,
    sheetName: 'Sheet1',
    availableSheets: ['Sheet1'],
    uploadedAt: '2026-12-27T00:00:00.000Z',
    sha256: inputSha,
    rawCsvText: rawCsv,
    headers: ['id', 'city'],
    rows: [
      { sourceRow: 1, values: { id: '1', city: 'Pune' } },
      { sourceRow: 2, values: { id: '2', city: 'Indore' } },
    ],
    validation: {
      valid: true,
      fileName: 'cities.csv',
      fileExtension: 'csv',
      fileSizeBytes: rawCsv.length,
      sheetName: 'Sheet1',
      availableSheets: ['Sheet1'],
      encodingNote: 'UTF-8',
      checks: [],
    },
    sourceKind: 'upload',
  };

  const run: PipelineRunSummary = {
    runId: 'run-rv',
    timestamp: '2026-12-27T00:00:00.000Z',
    ruleVersion: 'v1.0.0',
    ruleConfig: {
      version: 'v1.0.0',
      label: 'Safe Defaults',
      trimWhitespace: true,
      normalizeNullTokens: true,
      normalizeTextCasing: true,
      parseUnambiguousDates: true,
      dateDisambiguation: 'strict_quarantine',
      deduplicateExactRows: true,
      quarantineDuplicateKeys: true,
      primaryKeyColumn: 'id',
      autoFixOcrDigits: false,
      quarantineOutOfRange: true,
      quarantineMissingRequired: true,
      quarantineMissingOptional: false,
      detectOutliersIqr: true,
    },
    datasetName: dataset.fileName,
    datasetSha256: inputSha,
    schemaSnapshot: [],
    outputFingerprint: 'f'.repeat(64),
    totalRows: 2,
    cleanedCount: 2,
    overrideCount: 0,
    quarantinedCount: 0,
    excludedCount: 0,
    deduplicatedCount: 0,
    beforeCompletenessPct: 100,
    afterCompletenessPct: 100,
    issueCountsBefore: {},
    auditEventCount: 1,
  };

  const exportResult = exportDatasetWithOptions(
    ['id', 'city'],
    [
      { id: '1', city: 'Pune' },
      { id: '2', city: 'Indore' },
    ],
    { format: 'csv', formulaSafe: true }
  );

  const manifest = await generateVerificationManifest({
    dataset,
    run,
    exportResult,
    outputFileName: 'cities_cleaned.csv',
    generatedAt: '2026-12-27T00:00:00.000Z',
  });

  return { rawCsv, exportResult, manifest };
}

describe('receiptVerifier', () => {
  it('verifies authentic manifest, cleaned output, and original input hashes', async () => {
    const { rawCsv, exportResult, manifest } = await createFixture();
    const res = await verifyReceiptBundle({
      manifestText: JSON.stringify(manifest),
      cleanedFileBuffer: encode(exportResult.content),
      cleanedFileName: 'cities_cleaned.csv',
      originalFileBuffer: encode(rawCsv),
      originalFileName: 'cities.csv',
    });

    expect(res.overallStatus).toBe('verified');
    expect(res.manifestIntegrity.status).toBe('match');
    expect(res.outputHash.status).toBe('match');
    expect(res.inputHash.status).toBe('match');
  });

  it('detects tampering in cleaned output file', async () => {
    const { exportResult, manifest } = await createFixture();
    const tamperedCsv = exportResult.content.replace('Pune', 'Mumbai');
    const res = await verifyReceiptBundle({
      manifestText: JSON.stringify(manifest),
      cleanedFileBuffer: encode(tamperedCsv),
      cleanedFileName: 'cities_cleaned.csv',
    });

    expect(res.overallStatus).toBe('tampered');
    expect(res.outputHash.status).toBe('mismatch');
    expect(res.manifestIntegrity.status).toBe('match');
  });

  it('detects tampering in original source file', async () => {
    const { rawCsv, exportResult, manifest } = await createFixture();
    const res = await verifyReceiptBundle({
      manifestText: JSON.stringify(manifest),
      cleanedFileBuffer: encode(exportResult.content),
      originalFileBuffer: encode(`${rawCsv}\n3,Delhi`),
    });

    expect(res.overallStatus).toBe('tampered');
    expect(res.inputHash.status).toBe('mismatch');
    expect(res.outputHash.status).toBe('match');
  });

  it('detects tampering inside the manifest JSON itself', async () => {
    const { exportResult, manifest } = await createFixture();
    const alteredManifest = {
      ...manifest,
      rowCounts: { ...manifest.rowCounts, cleaned: 999 },
    };
    const res = await verifyReceiptBundle({
      manifestText: JSON.stringify(alteredManifest),
      cleanedFileBuffer: encode(exportResult.content),
    });

    expect(res.overallStatus).toBe('tampered');
    expect(res.manifestIntegrity.status).toBe('mismatch');
  });

  it('handles malformed manifest JSON gracefully', async () => {
    const res = await verifyReceiptBundle({
      manifestText: '{not valid json',
    });
    expect(res.overallStatus).toBe('invalid_manifest');
    expect(res.manifestIntegrity.status).toBe('invalid');
  });
});
