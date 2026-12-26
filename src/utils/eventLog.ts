export const DEFAULT_EVENT_LOG_LIMIT = 100;

export type StructuredEventType =
  | 'validation_rejection'
  | 'preservation_duration'
  | 'checksum_failure'
  | 'retry_count'
  | 'reconciliation_complete'
  | 'retention_pruned'
  | 'rules_config_change'
  | 'rules_preview_executed';

export interface StructuredEvent {
  id: number;
  type: StructuredEventType;
  timestamp: string;
  fields: Record<string, string | number | boolean>;
}

const ALLOWED_KEYS_BY_TYPE: Readonly<Record<StructuredEventType, ReadonlySet<string>>> = {
  validation_rejection: new Set(['reasonCode', 'extension', 'mimeType', 'sizeBytes']),
  preservation_duration: new Set(['durationMs', 'sizeBytes', 'deduplicated', 'outcome']),
  checksum_failure: new Set(['stage', 'sizeBytes', 'expectedPrefix', 'actualPrefix']),
  retry_count: new Set(['retryCount', 'outcome', 'ruleVersion']),
  reconciliation_complete: new Set([
    'scannedCount',
    'issueCount',
    'missingFileCount',
    'orphanedMetaCount',
    'sizeMismatchCount',
    'checksumMismatchCount',
    'durationMs',
  ]),
  retention_pruned: new Set(['removedCount', 'keptCount', 'maxFiles', 'protectedActive']),
  rules_config_change: new Set(['action', 'category', 'ruleCount', 'revision', 'outcome']),
  rules_preview_executed: new Set([
    'durationMs',
    'sampledCount',
    'modifiedCells',
    'truncated',
    'redactedCount',
    'strategy',
  ]),
};

const FORBIDDEN_KEY_RE =
  /(file.?name|orig.?name|sanitiz|content|raw|body|text|byte|blob|csv|xlsx|xls|email|phone|user|name|address|path|row|value|note|token|secret|password|ssn|dob|pii)/i;

const EMAIL_VALUE_RE = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const FILE_NAME_VALUE_RE = /\b[\w-]+\.(csv|xlsx|xls|exe|pdf|json|txt|html|js|sh|zip)\b/i;
const PATH_VALUE_RE = /[\\/]/;
const PHONE_VALUE_RE = /\+?\d[\d\s\-()]{6,}\d/;

const MAX_SAFE_STRING_LEN = 48;

function sanitizeStringValue(key: string, value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';

  // MIME types legitimately contain a single "/" (e.g., "text/csv", "application/pdf")
  const isMimeField = key === 'mimeType';
  if (
    EMAIL_VALUE_RE.test(trimmed) ||
    FILE_NAME_VALUE_RE.test(trimmed) ||
    PHONE_VALUE_RE.test(trimmed) ||
    (!isMimeField && PATH_VALUE_RE.test(trimmed))
  ) {
    return '[redacted]';
  }

  if (trimmed.length > MAX_SAFE_STRING_LEN) {
    return '[redacted]';
  }

  return trimmed;
}

function sanitizeFields(
  type: StructuredEventType,
  rawFields: Record<string, unknown>
): Record<string, string | number | boolean> {
  const allowedKeys = ALLOWED_KEYS_BY_TYPE[type];
  const clean: Record<string, string | number | boolean> = {};

  for (const [key, val] of Object.entries(rawFields)) {
    if (!allowedKeys.has(key)) continue;
    if (FORBIDDEN_KEY_RE.test(key)) continue;

    if (typeof val === 'boolean') {
      clean[key] = val;
    } else if (typeof val === 'number' && Number.isFinite(val)) {
      clean[key] = val;
    } else if (typeof val === 'string') {
      clean[key] = sanitizeStringValue(key, val);
    }
  }

  return clean;
}

export interface EventLogger {
  readonly maxSize: number;
  record: (type: StructuredEventType, fields?: Record<string, unknown>) => StructuredEvent;
  getEvents: () => StructuredEvent[];
  clear: () => void;
  getSize: () => number;
}

/**
 * Bounded, in-memory structured event logger.
 * Enforces strict key allowlisting and value redaction so file contents,
 * file names, and personal data are never recorded.
 */
export function createEventLog(maxSize = DEFAULT_EVENT_LOG_LIMIT): EventLogger {
  const limit = Math.max(1, Math.floor(maxSize));
  const buffer: StructuredEvent[] = [];
  let nextId = 1;

  return {
    get maxSize() {
      return limit;
    },
    record(type, fields = {}) {
      const entry: StructuredEvent = {
        id: nextId++,
        type,
        timestamp: new Date().toISOString(),
        fields: sanitizeFields(type, fields),
      };
      buffer.push(entry);
      if (buffer.length > limit) {
        buffer.splice(0, buffer.length - limit);
      }
      return entry;
    },
    getEvents() {
      return buffer.map((ev) => ({
        ...ev,
        fields: { ...ev.fields },
      }));
    },
    clear() {
      buffer.length = 0;
    },
    getSize() {
      return buffer.length;
    },
  };
}

export const eventLog = createEventLog(DEFAULT_EVENT_LOG_LIMIT);
