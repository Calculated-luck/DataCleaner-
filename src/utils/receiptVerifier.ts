import { computeManifestBodyCanonical } from './formulaSafeExporter';
import { computeSha256FromBuffer, computeSha256FromText } from './hash';

export type HashCheckStatus =
  | 'match'
  | 'mismatch'
  | 'missing_file'
  | 'not_provided'
  | 'not_in_manifest'
  | 'invalid';

export type ReceiptOverallStatus =
  | 'verified'
  | 'tampered'
  | 'incomplete'
  | 'invalid_manifest';

export interface HashCheckDetail {
  status: HashCheckStatus;
  label: string;
  expectedHash?: string;
  computedHash?: string;
  detail: string;
}

export interface ReceiptVerificationResult {
  overallStatus: ReceiptOverallStatus;
  summary: string;
  manifestIntegrity: HashCheckDetail;
  outputHash: HashCheckDetail;
  inputHash: HashCheckDetail;
  manifestMetadata?: {
    manifestVersion?: string;
    generatedAt?: string;
    ruleVersion?: string;
    inputFileName?: string;
    outputFileName?: string;
    sanitizedCellCount?: number;
    rowCounts?: {
      original?: number;
      cleaned?: number;
      quarantined?: number;
    };
  };
}

export interface VerifyReceiptInput {
  manifestText: string;
  cleanedFileBuffer?: ArrayBuffer | null;
  cleanedFileName?: string;
  originalFileBuffer?: ArrayBuffer | null;
  originalFileName?: string;
}

function normalizeHex(val: unknown): string | undefined {
  if (typeof val !== 'string') return undefined;
  const trimmed = val.trim().toLowerCase();
  return /^[0-9a-f]{64}$/.test(trimmed) ? trimmed : undefined;
}

/**
 * Verifies a CleanData `verification-manifest.json` (or legacy `provenance_manifest.json`)
 * locally in the browser using Web Crypto SHA-256 (`src/utils/hash.ts`).
 * Recomputes manifest self-integrity, cleaned output hash, and optional original input hash.
 */
export async function verifyReceiptBundle(
  input: VerifyReceiptInput
): Promise<ReceiptVerificationResult> {
  if (!input.manifestText || input.manifestText.trim().length === 0) {
    return {
      overallStatus: 'invalid_manifest',
      summary: 'No manifest content provided.',
      manifestIntegrity: {
        status: 'invalid',
        label: 'Manifest integrity',
        detail: 'Manifest file is empty.',
      },
      outputHash: {
        status: 'not_in_manifest',
        label: 'Cleaned output hash',
        detail: 'Cannot verify output hash without a valid manifest.',
      },
      inputHash: {
        status: 'not_in_manifest',
        label: 'Original input hash',
        detail: 'Cannot verify input hash without a valid manifest.',
      },
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(input.manifestText);
  } catch (err) {
    return {
      overallStatus: 'invalid_manifest',
      summary: 'Manifest JSON could not be parsed.',
      manifestIntegrity: {
        status: 'invalid',
        label: 'Manifest integrity',
        detail: err instanceof Error ? err.message : 'Invalid JSON syntax.',
      },
      outputHash: {
        status: 'not_in_manifest',
        label: 'Cleaned output hash',
        detail: 'Manifest is invalid JSON.',
      },
      inputHash: {
        status: 'not_in_manifest',
        label: 'Original input hash',
        detail: 'Manifest is invalid JSON.',
      },
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      overallStatus: 'invalid_manifest',
      summary: 'Manifest root must be a JSON object.',
      manifestIntegrity: {
        status: 'invalid',
        label: 'Manifest integrity',
        detail: 'Expected a JSON object.',
      },
      outputHash: {
        status: 'not_in_manifest',
        label: 'Cleaned output hash',
        detail: 'Manifest structure is invalid.',
      },
      inputHash: {
        status: 'not_in_manifest',
        label: 'Original input hash',
        detail: 'Manifest structure is invalid.',
      },
    };
  }

  const m = parsed as Record<string, unknown>;
  const inputObj = (m.input ?? m.source) as Record<string, unknown> | undefined;
  const outputObj = m.output as Record<string, unknown> | undefined;
  const ruleSetObj = (m.ruleSet ?? m.runSummary) as Record<string, unknown> | undefined;
  const rowCountsObj = m.rowCounts as Record<string, unknown> | undefined;

  const expectedInputHash = normalizeHex(inputObj?.checksumSha256 ?? inputObj?.sha256);
  const expectedOutputHash = normalizeHex(outputObj?.checksumSha256 ?? outputObj?.sha256);
  const expectedManifestHash = normalizeHex(m.manifestChecksumSha256);

  // 1. Manifest self-integrity verification
  let manifestIntegrity: HashCheckDetail;
  if (expectedManifestHash) {
    const canonicalBody = computeManifestBodyCanonical(m);
    const computedManifestHash = await computeSha256FromText(canonicalBody);
    if (computedManifestHash === expectedManifestHash) {
      manifestIntegrity = {
        status: 'match',
        label: 'Manifest integrity',
        expectedHash: expectedManifestHash,
        computedHash: computedManifestHash,
        detail: 'Manifest checksum matches — receipt has not been altered.',
      };
    } else {
      manifestIntegrity = {
        status: 'mismatch',
        label: 'Manifest integrity',
        expectedHash: expectedManifestHash,
        computedHash: computedManifestHash,
        detail: 'Manifest checksum mismatch — this receipt file was modified after generation.',
      };
    }
  } else {
    manifestIntegrity = {
      status: 'not_in_manifest',
      label: 'Manifest integrity',
      detail: 'Legacy manifest does not include a manifestChecksumSha256 field.',
    };
  }

  // 2. Cleaned output file hash verification
  let outputHash: HashCheckDetail;
  if (!expectedOutputHash) {
    outputHash = {
      status: 'not_in_manifest',
      label: 'Cleaned output hash',
      detail: 'Manifest does not declare an output SHA-256 checksum.',
    };
  } else if (!input.cleanedFileBuffer) {
    outputHash = {
      status: 'missing_file',
      label: 'Cleaned output hash',
      expectedHash: expectedOutputHash,
      detail: 'Select the cleaned export file to verify its SHA-256 checksum.',
    };
  } else {
    const computedOutputHash = await computeSha256FromBuffer(input.cleanedFileBuffer);
    if (computedOutputHash === expectedOutputHash) {
      outputHash = {
        status: 'match',
        label: 'Cleaned output hash',
        expectedHash: expectedOutputHash,
        computedHash: computedOutputHash,
        detail: `Exact SHA-256 match${input.cleanedFileName ? ` for "${input.cleanedFileName}"` : ''}.`,
      };
    } else {
      outputHash = {
        status: 'mismatch',
        label: 'Cleaned output hash',
        expectedHash: expectedOutputHash,
        computedHash: computedOutputHash,
        detail: 'Cleaned file SHA-256 does NOT match the manifest — file may be modified or from another run.',
      };
    }
  }

  // 3. Original input file hash verification (optional)
  let inputHash: HashCheckDetail;
  if (!expectedInputHash) {
    inputHash = {
      status: 'not_in_manifest',
      label: 'Original input hash',
      detail: 'Manifest does not declare an input SHA-256 checksum.',
    };
  } else if (!input.originalFileBuffer) {
    inputHash = {
      status: 'not_provided',
      label: 'Original input hash',
      expectedHash: expectedInputHash,
      detail: 'Optional: drop the original raw file to verify source provenance.',
    };
  } else {
    const computedInputHash = await computeSha256FromBuffer(input.originalFileBuffer);
    if (computedInputHash === expectedInputHash) {
      inputHash = {
        status: 'match',
        label: 'Original input hash',
        expectedHash: expectedInputHash,
        computedHash: computedInputHash,
        detail: `Exact SHA-256 match${input.originalFileName ? ` for "${input.originalFileName}"` : ''}.`,
      };
    } else {
      inputHash = {
        status: 'mismatch',
        label: 'Original input hash',
        expectedHash: expectedInputHash,
        computedHash: computedInputHash,
        detail: 'Original file SHA-256 does NOT match the manifest — source file differs from the run input.',
      };
    }
  }

  // Determine overall verdict
  const hasMismatch =
    manifestIntegrity.status === 'mismatch' ||
    outputHash.status === 'mismatch' ||
    inputHash.status === 'mismatch';

  let overallStatus: ReceiptOverallStatus;
  let summary: string;

  if (hasMismatch) {
    overallStatus = 'tampered';
    summary = 'Verification failed: one or more SHA-256 hashes do not match the manifest.';
  } else if (
    outputHash.status === 'match' &&
    (manifestIntegrity.status === 'match' || manifestIntegrity.status === 'not_in_manifest') &&
    (inputHash.status === 'match' || inputHash.status === 'not_provided' || inputHash.status === 'not_in_manifest')
  ) {
    overallStatus = 'verified';
    summary =
      inputHash.status === 'match'
        ? 'All hashes verified: manifest, original input, and cleaned output match exactly.'
        : 'Output and manifest hashes verified. Add the original file to confirm full end-to-end lineage.';
  } else if (
    inputHash.status === 'match' &&
    outputHash.status === 'not_in_manifest' &&
    manifestIntegrity.status !== 'mismatch'
  ) {
    overallStatus = 'verified';
    summary = 'Original source file SHA-256 verified against legacy manifest.';
  } else {
    overallStatus = 'incomplete';
    summary = 'Manifest loaded. Select the cleaned output file (and optional original file) to finish verification.';
  }

  return {
    overallStatus,
    summary,
    manifestIntegrity,
    outputHash,
    inputHash,
    manifestMetadata: {
      manifestVersion: typeof m.manifestVersion === 'string' ? m.manifestVersion : undefined,
      generatedAt: typeof m.generatedAt === 'string' ? m.generatedAt : undefined,
      ruleVersion:
        typeof ruleSetObj?.version === 'string'
          ? ruleSetObj.version
          : typeof ruleSetObj?.ruleVersion === 'string'
          ? ruleSetObj.ruleVersion
          : undefined,
      inputFileName: typeof inputObj?.fileName === 'string' ? inputObj.fileName : undefined,
      outputFileName: typeof outputObj?.fileName === 'string' ? outputObj.fileName : undefined,
      sanitizedCellCount:
        typeof outputObj?.sanitizedCellCount === 'number' ? outputObj.sanitizedCellCount : undefined,
      rowCounts: rowCountsObj
        ? {
            original: typeof rowCountsObj.original === 'number' ? rowCountsObj.original : undefined,
            cleaned: typeof rowCountsObj.cleaned === 'number' ? rowCountsObj.cleaned : undefined,
            quarantined:
              typeof rowCountsObj.quarantined === 'number' ? rowCountsObj.quarantined : undefined,
          }
        : undefined,
    },
  };
}
