import type {
  PreviewSampleEntry,
  RedactionPolicy,
  RedactionReport,
} from './types';

const SENSITIVE_COLUMN_RE =
  /(password|passwd|pwd|secret|token|apikey|api_key|access_key|private_key|ssn|pan|aadhaar|card|cvv|iban|bank|account_no|routing|email|phone|mobile|tel)/i;

const SECRET_COLUMN_RE =
  /(password|passwd|pwd|secret|token|apikey|api_key|access_key|private_key|cvv|iban|bank|ssn|pan|aadhaar|card)/i;

const EMAIL_VALUE_RE = /([A-Za-z0-9._%+-]+)@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;
const JWT_VALUE_RE = /\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9._-]{6,}\.[A-Za-z0-9._-]{4,}\b/g;
const BEARER_VALUE_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}\b/gi;
const API_KEY_VALUE_RE = /\b(?:sk-[A-Za-z0-9]{12,}|AIza[0-9A-Za-z_-]{20,}|ghp_[0-9A-Za-z]{20,}|xox[baprs]-[0-9A-Za-z-]{10,}|AKIA[0-9A-Z]{16})\b/g;
const SSN_VALUE_RE = /\b\d{3}-\d{2}-\d{4}\b/g;
const CARD_VALUE_RE = /\b(?:\d[ -]*?){13,19}\b/g;
const PHONE_VALUE_RE = /(?:\+?\d[\d\s\-().]{6,}\d)/g;

export interface RedactionTracker {
  recordField: (column: string) => void;
  recordPattern: (patternName: string) => void;
  buildReport: (enabled: boolean) => RedactionReport;
}

export function createRedactionTracker(): RedactionTracker {
  let redactedFieldCount = 0;
  let redactedPatternCount = 0;
  const columns = new Set<string>();
  const patterns = new Set<string>();

  return {
    recordField(column: string) {
      redactedFieldCount += 1;
      if (column) columns.add(column);
    },
    recordPattern(patternName: string) {
      redactedPatternCount += 1;
      patterns.add(patternName);
    },
    buildReport(enabled: boolean): RedactionReport {
      return {
        enabled,
        redactedFieldCount,
        redactedPatternCount,
        redactedColumns: Array.from(columns).sort(),
        matchedPatterns: Array.from(patterns).sort(),
      };
    },
  };
}

function isSensitiveColumn(columnName: string, policy?: RedactionPolicy): boolean {
  if (!columnName) return false;
  if (SENSITIVE_COLUMN_RE.test(columnName)) return true;
  if (policy?.extraSensitiveColumns) {
    const low = columnName.trim().toLowerCase();
    return policy.extraSensitiveColumns.some((c) => c.trim().toLowerCase() === low);
  }
  return false;
}

function maskToken(char: string, len = 4): string {
  const safeChar = char && char.length === 1 ? char : '*';
  return safeChar.repeat(len);
}

/**
 * Deterministically redacts sensitive values based on both column name
 * classification and inline value patterns (emails, phones, JWTs, API keys,
 * cards, SSNs).
 */
export function redactValue(
  value: string,
  columnName = '',
  policy: RedactionPolicy = {},
  tracker?: RedactionTracker
): { value: string; redacted: boolean } {
  if (policy.enabled === false) {
    return { value, redacted: false };
  }

  const raw = String(value ?? '');
  if (!raw) return { value: raw, redacted: false };

  const maskChar = policy.maskCharacter ?? '*';
  const preserveDomain = policy.preserveDomainOnEmail ?? true;

  // Hard redaction on secret/credential columns
  if (columnName && SECRET_COLUMN_RE.test(columnName)) {
    tracker?.recordField(columnName);
    return { value: '[REDACTED_SECRET]', redacted: true };
  }

  let current = raw;
  let patternRedacted = false;

  // Apply value pattern scrubbing in order of specificity
  current = current.replace(JWT_VALUE_RE, () => {
    patternRedacted = true;
    tracker?.recordPattern('jwt');
    return '[REDACTED_JWT]';
  });

  current = current.replace(BEARER_VALUE_RE, () => {
    patternRedacted = true;
    tracker?.recordPattern('bearer_token');
    return 'Bearer [REDACTED_TOKEN]';
  });

  current = current.replace(API_KEY_VALUE_RE, () => {
    patternRedacted = true;
    tracker?.recordPattern('api_key');
    return '[REDACTED_API_KEY]';
  });

  current = current.replace(SSN_VALUE_RE, () => {
    patternRedacted = true;
    tracker?.recordPattern('ssn');
    return '[REDACTED_SSN]';
  });

  current = current.replace(EMAIL_VALUE_RE, (_m, local: string, domain: string) => {
    patternRedacted = true;
    tracker?.recordPattern('email');
    if (preserveDomain) {
      const prefix = local.length <= 1 ? maskToken(maskChar, 3) : `${local[0]}${maskToken(maskChar, 3)}`;
      return `${prefix}@${domain}`;
    }
    return '[REDACTED_EMAIL]';
  });

  current = current.replace(CARD_VALUE_RE, (match) => {
    const digits = match.replace(/\D/g, '');
    if (digits.length >= 13 && digits.length <= 19) {
      patternRedacted = true;
      tracker?.recordPattern('payment_card');
      return `${maskToken(maskChar, 4)}-${digits.slice(-4)}`;
    }
    return match;
  });

  current = current.replace(PHONE_VALUE_RE, (match) => {
    const digits = match.replace(/\D/g, '');
    if (digits.length >= 7 && digits.length <= 15) {
      patternRedacted = true;
      tracker?.recordPattern('phone');
      return `${maskToken(maskChar, 3)}-${digits.slice(-4)}`;
    }
    return match;
  });

  // If column is sensitive (e.g., email/phone/extra) and still matches unformatted value
  if (columnName && isSensitiveColumn(columnName, policy)) {
    if (!patternRedacted) {
      tracker?.recordField(columnName);
      const trimmed = current.trim();
      const masked = trimmed.length <= 2 ? maskToken(maskChar, 4) : `${trimmed[0]}${maskToken(maskChar, 4)}`;
      return { value: masked, redacted: true };
    }
    tracker?.recordField(columnName);
    return { value: current, redacted: true };
  }

  return { value: current, redacted: patternRedacted };
}

export function redactSampleEntry(
  entry: PreviewSampleEntry,
  policy: RedactionPolicy = {},
  tracker?: RedactionTracker
): PreviewSampleEntry {
  const before = redactValue(entry.beforeValue, entry.column, policy, tracker);
  const after = redactValue(entry.afterValue, entry.column, policy, tracker);
  const reason = entry.reason
    ? redactDiagnosticMessage(entry.reason, policy, tracker).message
    : undefined;

  return {
    ...entry,
    beforeValue: before.value,
    afterValue: after.value,
    reason,
    redacted: entry.redacted || before.redacted || after.redacted,
  };
}

export function redactDiagnosticMessage(
  message: string,
  policy: RedactionPolicy = {},
  tracker?: RedactionTracker
): { message: string; redacted: boolean } {
  const res = redactValue(message, '', policy, tracker);
  return { message: res.value, redacted: res.redacted };
}
