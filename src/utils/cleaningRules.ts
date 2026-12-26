/**
 * Universal, schema-agnostic, deterministic cleaning rule registry (JSON-serializable, zero randomness).
 * Implements tiered routing: auto_fix (safe), quarantine (review required), hard_reject (schema/fatal).
 */

export type RuleRoutingTier = 'auto_fix' | 'quarantine' | 'hard_reject';

export type UniversalDataType =
  | 'structural'
  | 'id'
  | 'string'
  | 'person_name'
  | 'integer'
  | 'float'
  | 'currency'
  | 'boolean'
  | 'date'
  | 'email'
  | 'phone'
  | 'url'
  | 'ip'
  | 'json'
  | 'category';

export interface RuleDefinition {
  id: string;
  version: string;
  dataType: UniversalDataType;
  tier: RuleRoutingTier;
  description: string;
  enabledByDefault: boolean;
}

export interface UniversalCellResult {
  raw: string;
  value: string;
  changed: boolean;
  routing: RuleRoutingTier | 'unchanged';
  ruleId?: string;
  reason?: string;
  metadata?: Record<string, string | number | boolean>;
}

export const UNIVERSAL_RULES_VERSION = 'v2.0.0';

export const DEFAULT_NULL_TOKENS: readonly string[] = [
  '',
  'n/a',
  'na',
  'null',
  'nan',
  'none',
  'nil',
  'missing',
  'undefined',
  'tbd',
  '??',
  '?',
  '-',
  '--',
];

export const EMAIL_DOMAIN_TYPOS: Readonly<Record<string, string>> = {
  'gamil.com': 'gmail.com',
  'gmial.com': 'gmail.com',
  'gmai.com': 'gmail.com',
  'gmail.co': 'gmail.com',
  'yaho.com': 'yahoo.com',
  'yahooo.com': 'yahoo.com',
  'hotmial.com': 'hotmail.com',
  'outlok.com': 'outlook.com',
};

export const JUNK_CATEGORY_PLACEHOLDERS: ReadonlySet<string> = new Set([
  '???',
  '??',
  '?',
  'home',
  'unknown',
  'misc',
  'other?',
  'asdf',
  'test',
]);

const TRUTHY_TOKENS = new Set(['true', '1', 'yes', 'y', 't']);
const FALSY_TOKENS = new Set(['false', '0', 'no', 'n', 'f']);

const CURRENCY_SYMBOL_TO_ISO: Readonly<Record<string, string>> = {
  '₹': 'INR',
  '$': 'USD',
  '€': 'EUR',
  '£': 'GBP',
  '¥': 'JPY',
};

const EMAIL_SYNTAX_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const MONTH_MAP: Readonly<Record<string, number>> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

export const UNIVERSAL_RULE_REGISTRY: readonly RuleDefinition[] = [
  { id: 'STRUCT_BOM_CTRL', version: UNIVERSAL_RULES_VERSION, dataType: 'structural', tier: 'auto_fix', description: 'Strip UTF-8 BOM and non-printable control characters.', enabledByDefault: true },
  { id: 'STRUCT_WHITESPACE', version: UNIVERSAL_RULES_VERSION, dataType: 'structural', tier: 'auto_fix', description: 'Trim edges and collapse internal whitespace runs.', enabledByDefault: true },
  { id: 'STRUCT_NULL_TOKENS', version: UNIVERSAL_RULES_VERSION, dataType: 'structural', tier: 'auto_fix', description: 'Normalize configured null placeholders to canonical empty value.', enabledByDefault: true },
  { id: 'ID_FLOAT_SUFFIX', version: UNIVERSAL_RULES_VERSION, dataType: 'id', tier: 'auto_fix', description: 'Strip unambiguous .00 decimal suffix from integer identifiers.', enabledByDefault: true },
  { id: 'ID_INVALID_OR_NEG', version: UNIVERSAL_RULES_VERSION, dataType: 'id', tier: 'quarantine', description: 'Quarantine negative, malformed, or colliding identifiers.', enabledByDefault: true },
  { id: 'STR_UNICODE_NFC', version: UNIVERSAL_RULES_VERSION, dataType: 'string', tier: 'auto_fix', description: 'Apply Unicode NFC normalization to text values.', enabledByDefault: true },
  { id: 'STR_FORMULA_SAFE', version: UNIVERSAL_RULES_VERSION, dataType: 'string', tier: 'auto_fix', description: 'Neutralize spreadsheet formula injection on CSV export.', enabledByDefault: true },
  { id: 'NAME_LAST_FIRST', version: UNIVERSAL_RULES_VERSION, dataType: 'person_name', tier: 'auto_fix', description: 'Opt-in flip of "Last, First" into "First Last".', enabledByDefault: false },
  { id: 'NAME_HAS_DIGITS', version: UNIVERSAL_RULES_VERSION, dataType: 'person_name', tier: 'quarantine', description: 'Flag digits or control tokens inside person names.', enabledByDefault: true },
  { id: 'NUM_THOUSANDS_SEP', version: UNIVERSAL_RULES_VERSION, dataType: 'float', tier: 'auto_fix', description: 'Parse unambiguous thousands separators (e.g., 1,250).', enabledByDefault: true },
  { id: 'NUM_INVALID', version: UNIVERSAL_RULES_VERSION, dataType: 'float', tier: 'quarantine', description: 'Reject NaN/Infinity and quarantine non-numeric values.', enabledByDefault: true },
  { id: 'CURR_EXTRACT_CODE', version: UNIVERSAL_RULES_VERSION, dataType: 'currency', tier: 'auto_fix', description: 'Extract currency symbol/ISO code without silent FX conversion.', enabledByDefault: true },
  { id: 'CURR_NEGATIVE', version: UNIVERSAL_RULES_VERSION, dataType: 'currency', tier: 'quarantine', description: 'Flag negative monetary amounts for reviewer inspection.', enabledByDefault: true },
  { id: 'BOOL_EXPLICIT_MAP', version: UNIVERSAL_RULES_VERSION, dataType: 'boolean', tier: 'auto_fix', description: 'Map explicit truthy/falsy tokens to true/false.', enabledByDefault: true },
  { id: 'DATE_ISO_ALLOWLIST', version: UNIVERSAL_RULES_VERSION, dataType: 'date', tier: 'auto_fix', description: 'Convert unambiguous named-month dates to ISO YYYY-MM-DD.', enabledByDefault: true },
  { id: 'DATE_IMPOSSIBLE', version: UNIVERSAL_RULES_VERSION, dataType: 'date', tier: 'quarantine', description: 'Quarantine impossible calendar dates (e.g., 2024-02-31) and out-of-bounds years.', enabledByDefault: true },
  { id: 'DATE_AMBIGUOUS_SWAP', version: UNIVERSAL_RULES_VERSION, dataType: 'date', tier: 'quarantine', description: 'Quarantine ambiguous DD/MM vs MM/DD dates unless a policy is pinned.', enabledByDefault: true },
  { id: 'EMAIL_DOMAIN_TYPO', version: UNIVERSAL_RULES_VERSION, dataType: 'email', tier: 'auto_fix', description: 'Opt-in repair of explicit email domain typos (e.g., gamil.com -> gmail.com).', enabledByDefault: false },
  { id: 'PHONE_DIGITS_NORM', version: UNIVERSAL_RULES_VERSION, dataType: 'phone', tier: 'auto_fix', description: 'Normalize phone formatting to clean digits / E.164 style.', enabledByDefault: true },
  { id: 'URL_SYNTAX', version: UNIVERSAL_RULES_VERSION, dataType: 'url', tier: 'quarantine', description: 'Validate http/https URL scheme and host syntax.', enabledByDefault: true },
  { id: 'IP_SYNTAX', version: UNIVERSAL_RULES_VERSION, dataType: 'ip', tier: 'quarantine', description: 'Validate IPv4 octet syntax.', enabledByDefault: true },
  { id: 'JSON_PARSEABLE', version: UNIVERSAL_RULES_VERSION, dataType: 'json', tier: 'quarantine', description: 'Validate JSON payload parseability.', enabledByDefault: true },
  { id: 'CAT_ALIAS_LOOKUP', version: UNIVERSAL_RULES_VERSION, dataType: 'category', tier: 'auto_fix', description: 'Map explicit category aliases via lookup tables.', enabledByDefault: true },
  { id: 'CAT_JUNK_PLACEHOLDER', version: UNIVERSAL_RULES_VERSION, dataType: 'category', tier: 'quarantine', description: 'Quarantine junk placeholders (???, home, unknown).', enabledByDefault: true },
];

export function serializeRuleRegistry(): string {
  return JSON.stringify(
    {
      version: UNIVERSAL_RULES_VERSION,
      rules: UNIVERSAL_RULE_REGISTRY,
      nullTokens: DEFAULT_NULL_TOKENS,
      emailDomainTypos: EMAIL_DOMAIN_TYPOS,
    },
    null,
    2
  );
}

export function stripBomAndControlChars(raw: string): string {
  // Remove UTF-8 BOM and C0/DEL control characters except standard space
  // eslint-disable-next-line no-control-regex
  return raw.replace(/^\uFEFF/, '').replace(/[\u0000-\u001F\u007F]/g, ' ');
}

export function normalizeUnicodeNfc(raw: string): string {
  return typeof raw.normalize === 'function' ? raw.normalize('NFC') : raw;
}

export function collapseWhitespace(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ');
}

export function cleanStructuralText(raw: string): string {
  return collapseWhitespace(normalizeUnicodeNfc(stripBomAndControlChars(raw)));
}

export function isUniversalNullToken(
  raw: string,
  nullTokens: readonly string[] = DEFAULT_NULL_TOKENS
): boolean {
  const normalized = cleanStructuralText(raw).toLowerCase();
  return nullTokens.includes(normalized);
}

/**
 * Neutralizes spreadsheet formula injection (=, +, -, @) on CSV export
 * while preserving legitimate numeric negative values like "-4" or "-12.50".
 */
export function neutralizeFormulaInjection(raw: string): string {
  if (!raw) return raw;
  const trimmed = raw.trimStart();
  const first = trimmed[0];
  if (first === '=' || first === '+' || first === '@') {
    return `'${raw}`;
  }
  if (first === '-' && !/^-\d+(\.\d+)?$/.test(raw.trim())) {
    return `'${raw}`;
  }
  return raw;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function isValidCalendar(year: number, month: number, day: number, minYear = 1900, maxYear = 2100): boolean {
  if (year < minYear || year > maxYear || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

export interface EvaluateUniversalOptions {
  nullTokens?: readonly string[];
  flipLastFirstName?: boolean;
  repairEmailDomainTypos?: boolean;
  datePolicy?: 'strict_quarantine' | 'dmy' | 'mdy';
  minYear?: number;
  maxYear?: number;
  categoryAliases?: Readonly<Record<string, string>>;
  requiredJsonKeys?: readonly string[];
  fxRate?: number;
  fxRateDate?: string;
}

export function evaluateUniversalCell(
  dataType: UniversalDataType,
  raw: string,
  options: EvaluateUniversalOptions = {}
): UniversalCellResult {
  const nullTokens = options.nullTokens ?? DEFAULT_NULL_TOKENS;
  const cleaned = cleanStructuralText(raw);

  if (cleaned === '' || nullTokens.includes(cleaned.toLowerCase())) {
    return {
      raw,
      value: '',
      changed: raw !== '',
      routing: raw !== '' ? 'auto_fix' : 'unchanged',
      ruleId: 'STRUCT_NULL_TOKENS',
    };
  }

  switch (dataType) {
    case 'structural':
    case 'string':
      return {
        raw,
        value: cleaned,
        changed: cleaned !== raw,
        routing: cleaned !== raw ? 'auto_fix' : 'unchanged',
        ruleId: cleaned !== raw ? 'STRUCT_WHITESPACE' : undefined,
      };

    case 'id': {
      const noDotZero = /^(\d+)\.0+$/.exec(cleaned);
      if (noDotZero) {
        return {
          raw,
          value: noDotZero[1],
          changed: true,
          routing: 'auto_fix',
          ruleId: 'ID_FLOAT_SUFFIX',
        };
      }
      if (/^-/.test(cleaned)) {
        return { raw, value: cleaned, changed: false, routing: 'quarantine', ruleId: 'ID_INVALID_OR_NEG', reason: 'Identifier cannot be negative.' };
      }
      if (!/^[A-Za-z0-9._-]+$/.test(cleaned)) {
        return { raw, value: cleaned, changed: false, routing: 'quarantine', ruleId: 'ID_INVALID_OR_NEG', reason: 'Malformed identifier characters.' };
      }
      return { raw, value: cleaned, changed: cleaned !== raw, routing: cleaned !== raw ? 'auto_fix' : 'unchanged' };
    }

    case 'person_name': {
      let next = cleaned;
      let changed = next !== raw;
      let ruleId: string | undefined = changed ? 'STR_UNICODE_NFC' : undefined;
      if (/\d/.test(next)) {
        return { raw, value: next, changed, routing: 'quarantine', ruleId: 'NAME_HAS_DIGITS', reason: 'Person name contains digits.' };
      }
      if (options.flipLastFirstName) {
        const lf = /^([^,]+),\s*([^,]+)$/.exec(next);
        if (lf) {
          next = `${lf[2].trim()} ${lf[1].trim()}`;
          changed = true;
          ruleId = 'NAME_LAST_FIRST';
        }
      }
      return { raw, value: next, changed, routing: changed ? 'auto_fix' : 'unchanged', ruleId };
    }

    case 'integer':
    case 'float': {
      const stripped = /^[-+]?\d{1,3}(,\d{3})+(\.\d+)?$/.test(cleaned)
        ? cleaned.replace(/,/g, '')
        : cleaned;
      const num = Number(stripped);
      if (!Number.isFinite(num)) {
        return { raw, value: cleaned, changed: false, routing: 'quarantine', ruleId: 'NUM_INVALID', reason: `Invalid ${dataType} value "${cleaned}".` };
      }
      if (dataType === 'integer' && !Number.isInteger(num)) {
        return { raw, value: cleaned, changed: false, routing: 'quarantine', ruleId: 'NUM_INVALID', reason: `Expected integer, got "${cleaned}".` };
      }
      return {
        raw,
        value: stripped,
        changed: stripped !== raw,
        routing: stripped !== raw ? 'auto_fix' : 'unchanged',
        ruleId: stripped !== raw ? 'NUM_THOUSANDS_SEP' : undefined,
      };
    }

    case 'currency': {
      const match = /^([₹$€£]|USD|INR|EUR|GBP|JPY)?\s*(-?[\d,]+(?:\.\d{1,4})?)\s*(USD|INR|EUR|GBP|JPY)?$/i.exec(cleaned);
      if (!match) {
        return { raw, value: cleaned, changed: false, routing: 'quarantine', ruleId: 'NUM_INVALID', reason: `Unparseable currency value "${cleaned}".` };
      }
      const rawCode = match[1] || match[3] || '';
      const iso = CURRENCY_SYMBOL_TO_ISO[rawCode] || rawCode.toUpperCase() || 'UNKNOWN';
      const numericStr = match[2].replace(/,/g, '');
      const amount = Number(numericStr);
      if (!Number.isFinite(amount)) {
        return { raw, value: cleaned, changed: false, routing: 'quarantine', ruleId: 'NUM_INVALID', reason: `Invalid numeric amount "${cleaned}".` };
      }
      if (amount < 0) {
        return {
          raw,
          value: numericStr,
          changed: numericStr !== raw,
          routing: 'quarantine',
          ruleId: 'CURR_NEGATIVE',
          reason: `Negative currency amount (${iso} ${amount}).`,
          metadata: { currency: iso, amount },
        };
      }
      return {
        raw,
        value: numericStr,
        changed: numericStr !== raw,
        routing: numericStr !== raw ? 'auto_fix' : 'unchanged',
        ruleId: 'CURR_EXTRACT_CODE',
        metadata: {
          currency: iso,
          amount,
          fxApplied: Boolean(options.fxRate && options.fxRateDate),
        },
      };
    }

    case 'boolean': {
      const low = cleaned.toLowerCase();
      if (TRUTHY_TOKENS.has(low)) {
        return { raw, value: 'true', changed: raw !== 'true', routing: 'auto_fix', ruleId: 'BOOL_EXPLICIT_MAP' };
      }
      if (FALSY_TOKENS.has(low)) {
        return { raw, value: 'false', changed: raw !== 'false', routing: 'auto_fix', ruleId: 'BOOL_EXPLICIT_MAP' };
      }
      return { raw, value: cleaned, changed: false, routing: 'quarantine', ruleId: 'BOOL_EXPLICIT_MAP', reason: `Ambiguous boolean "${cleaned}".` };
    }

    case 'date': {
      const minY = options.minYear ?? 1900;
      const maxY = options.maxYear ?? 2100;
      const policy = options.datePolicy ?? 'strict_quarantine';

      const isoMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(cleaned);
      if (isoMatch) {
        const [y, m, d] = [Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3])];
        if (!isValidCalendar(y, m, d, minY, maxY)) {
          return { raw, value: cleaned, changed: false, routing: 'quarantine', ruleId: 'DATE_IMPOSSIBLE', reason: `Impossible calendar date "${cleaned}".` };
        }
        return { raw, value: cleaned, changed: cleaned !== raw, routing: cleaned !== raw ? 'auto_fix' : 'unchanged' };
      }

      const dMonY = /^(\d{1,2})[\s\-/]+([A-Za-z]+)[\s\-/,]+(\d{2,4})$/.exec(cleaned);
      if (dMonY) {
        const d = Number(dMonY[1]);
        const m = MONTH_MAP[dMonY[2].toLowerCase()];
        let y = Number(dMonY[3]);
        if (y < 100) y += y >= 70 ? 1900 : 2000;
        if (!m || !isValidCalendar(y, m, d, minY, maxY)) {
          return { raw, value: cleaned, changed: false, routing: 'quarantine', ruleId: 'DATE_IMPOSSIBLE', reason: `Invalid date "${cleaned}".` };
        }
        return { raw, value: `${y}-${pad2(m)}-${pad2(d)}`, changed: true, routing: 'auto_fix', ruleId: 'DATE_ISO_ALLOWLIST' };
      }

      const slash = /^(\d{1,2})[/\-](\d{1,2})[/\-](\d{2,4})$/.exec(cleaned);
      if (slash) {
        const a = Number(slash[1]);
        const b = Number(slash[2]);
        let y = Number(slash[3]);
        if (y < 100) y += y >= 70 ? 1900 : 2000;
        if (a > 12 && b <= 12 && isValidCalendar(y, b, a, minY, maxY)) {
          return { raw, value: `${y}-${pad2(b)}-${pad2(a)}`, changed: true, routing: 'auto_fix', ruleId: 'DATE_ISO_ALLOWLIST' };
        }
        if (b > 12 && a <= 12 && isValidCalendar(y, a, b, minY, maxY)) {
          return { raw, value: `${y}-${pad2(a)}-${pad2(b)}`, changed: true, routing: 'auto_fix', ruleId: 'DATE_ISO_ALLOWLIST' };
        }
        if (a <= 12 && b <= 12) {
          if (policy === 'dmy' && isValidCalendar(y, b, a, minY, maxY)) {
            return { raw, value: `${y}-${pad2(b)}-${pad2(a)}`, changed: true, routing: 'auto_fix', ruleId: 'DATE_ISO_ALLOWLIST' };
          }
          if (policy === 'mdy' && isValidCalendar(y, a, b, minY, maxY)) {
            return { raw, value: `${y}-${pad2(a)}-${pad2(b)}`, changed: true, routing: 'auto_fix', ruleId: 'DATE_ISO_ALLOWLIST' };
          }
          return { raw, value: cleaned, changed: false, routing: 'quarantine', ruleId: 'DATE_AMBIGUOUS_SWAP', reason: `Ambiguous date "${cleaned}" (DD/MM vs MM/DD).` };
        }
      }
      return { raw, value: cleaned, changed: false, routing: 'quarantine', ruleId: 'DATE_IMPOSSIBLE', reason: `Unrecognized or invalid date "${cleaned}".` };
    }

    case 'email': {
      let email = cleaned.toLowerCase();
      let ruleId: string | undefined = email !== raw ? 'STRUCT_WHITESPACE' : undefined;
      if (options.repairEmailDomainTypos && email.includes('@')) {
        const [local, domain] = email.split('@');
        if (domain && EMAIL_DOMAIN_TYPOS[domain]) {
          email = `${local}@${EMAIL_DOMAIN_TYPOS[domain]}`;
          ruleId = 'EMAIL_DOMAIN_TYPO';
        }
      }
      if (!EMAIL_SYNTAX_RE.test(email)) {
        return { raw, value: email, changed: email !== raw, routing: 'quarantine', ruleId: 'EMAIL_DOMAIN_TYPO', reason: `Invalid email syntax "${email}".` };
      }
      return { raw, value: email, changed: email !== raw, routing: email !== raw ? 'auto_fix' : 'unchanged', ruleId };
    }

    case 'phone': {
      const plus = cleaned.startsWith('+');
      const digits = cleaned.replace(/\D/g, '');
      if (digits.length < 7 || digits.length > 15) {
        return { raw, value: cleaned, changed: false, routing: 'quarantine', ruleId: 'PHONE_DIGITS_NORM', reason: `Invalid phone length (${digits.length} digits).` };
      }
      const norm = plus ? `+${digits}` : digits;
      return { raw, value: norm, changed: norm !== raw, routing: norm !== raw ? 'auto_fix' : 'unchanged', ruleId: 'PHONE_DIGITS_NORM' };
    }

    case 'url': {
      try {
        const u = new URL(cleaned);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') {
          return { raw, value: cleaned, changed: false, routing: 'quarantine', ruleId: 'URL_SYNTAX', reason: `Disallowed URL scheme "${u.protocol}".` };
        }
        return { raw, value: u.toString(), changed: u.toString() !== raw, routing: u.toString() !== raw ? 'auto_fix' : 'unchanged', ruleId: 'URL_SYNTAX' };
      } catch {
        return { raw, value: cleaned, changed: false, routing: 'quarantine', ruleId: 'URL_SYNTAX', reason: `Malformed URL "${cleaned}".` };
      }
    }

    case 'ip': {
      const m = IPV4_RE.exec(cleaned);
      if (!m || m.slice(1).some((part) => Number(part) > 255)) {
        return { raw, value: cleaned, changed: false, routing: 'quarantine', ruleId: 'IP_SYNTAX', reason: `Invalid IPv4 address "${cleaned}".` };
      }
      return { raw, value: cleaned, changed: cleaned !== raw, routing: cleaned !== raw ? 'auto_fix' : 'unchanged' };
    }

    case 'json': {
      try {
        const parsed = JSON.parse(cleaned);
        if (options.requiredJsonKeys && options.requiredJsonKeys.length > 0) {
          if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
            return { raw, value: cleaned, changed: false, routing: 'quarantine', ruleId: 'JSON_PARSEABLE', reason: 'Expected JSON object.' };
          }
          const missing = options.requiredJsonKeys.filter((k) => !(k in parsed));
          if (missing.length > 0) {
            return { raw, value: cleaned, changed: false, routing: 'quarantine', ruleId: 'JSON_PARSEABLE', reason: `Missing JSON keys: ${missing.join(', ')}.` };
          }
        }
        const canonical = JSON.stringify(parsed);
        const changed = canonical !== raw;
        return { raw, value: canonical, changed, routing: changed ? 'auto_fix' : 'unchanged', ruleId: changed ? 'JSON_PARSEABLE' : undefined };
      } catch {
        return { raw, value: cleaned, changed: false, routing: 'quarantine', ruleId: 'JSON_PARSEABLE', reason: 'Unparseable JSON payload.' };
      }
    }

    case 'category': {
      const low = cleaned.toLowerCase();
      if (JUNK_CATEGORY_PLACEHOLDERS.has(low)) {
        return { raw, value: cleaned, changed: false, routing: 'quarantine', ruleId: 'CAT_JUNK_PLACEHOLDER', reason: `Junk category placeholder "${cleaned}".` };
      }
      const mapped = options.categoryAliases?.[low];
      if (mapped) {
        return { raw, value: mapped, changed: mapped !== raw, routing: 'auto_fix', ruleId: 'CAT_ALIAS_LOOKUP' };
      }
      return { raw, value: cleaned, changed: cleaned !== raw, routing: cleaned !== raw ? 'auto_fix' : 'unchanged' };
    }
  }
}
