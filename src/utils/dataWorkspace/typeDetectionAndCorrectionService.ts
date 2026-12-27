import type { PreservedDataset, RawRow } from '../../types/pipeline';
import { cleanStructuralText, DEFAULT_NULL_TOKENS } from '../cleaningRules';
import { computeSha256FromText } from '../hash';
import { parseStrictCalendarDate } from '../rulesEngine/executors/dateAndTypeExecutor';
import type { SafeExecutionResult, SchemaValidationContext } from '../rulesEngine/phase2Types';
import { createRedactionTracker, redactDiagnosticMessage, redactValue } from '../rulesEngine/piiRedactor';
import { previewRules } from '../rulesEngine/rulePreviewEngine';
import { validateRuleConfig } from '../rulesEngine/ruleValidator';
import { executeRulesSafely } from '../rulesEngine/safeRuleExecutor';
import type { PreviewOptions, RedactionPolicy, RuleConfig, RuleScope } from '../rulesEngine/types';
import {
  assertDatasetReadAccess,
  DEFAULT_QUERY_TIMEOUT_MS,
  enforceTimeout,
  resolveDatasetChecksum,
  resolveDatasetId,
  verifyPreservedReadOnly,
} from './accessAndSafetyGuards';
import type {
  CompetingTypeCandidate,
  ConflictingSampleMasked,
  SemanticColumnType,
  TypeConversionSpec,
  TypeCorrectionExecutionOptions,
  TypeCorrectionPlanItem,
  TypeCorrectionPlanReport,
  TypeDetectionResult,
} from './profilingTypes';
import type { DataScopeView, DataWorkspaceDatasetRef, ReadAuthContext } from './types';
import { DataWorkspaceError } from './types';

export interface TypeDetectionOptions {
  authContext?: ReadAuthContext;
  scopeView?: Extract<DataScopeView, 'original_preserved' | 'current_cleaned'>;
  schemaContext?: SchemaValidationContext;
  scope?: RuleScope;
  customNullTokens?: readonly string[];
  failurePolicy?: 'quarantine' | 'nullify' | 'skip';
  maxSampleRows?: number;
  maxConflictingSamples?: number;
  redactionPolicy?: RedactionPolicy;
  timeoutMs?: number;
  signal?: AbortSignal;
  nowIso?: () => string;
}

const DEFAULT_NULL_SET = new Set(DEFAULT_NULL_TOKENS.map((t) => t.toLowerCase()));
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const URL_RE = /^https?:\/\/[^\s/$.?#].[^\s]*$/i;
const PHONE_RE = /^\+?(?:\d[\d\s\-().]{6,}\d)$/;
const STRICT_ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const STRICT_ISO_DATETIME_RE =
  /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:?\d{2})?$/;
const CURRENCY_TOKEN_RE = /[$€£₹¥]|\b(?:USD|EUR|GBP|INR|JPY|CAD|AUD|CHF)\b/i;
const TRUTHY_TOKENS = new Set(['true', 'yes', 'y', 't', '1']);
const FALSY_TOKENS = new Set(['false', 'no', 'n', 'f', '0']);
const NAMED_BOOL_TOKENS = new Set(['true', 'false', 'yes', 'no', 'y', 'n', 't', 'f']);

function round4(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.round(val * 10_000) / 10_000;
}

function resolveRowsAndHeaders(
  datasetRef: DataWorkspaceDatasetRef,
  scopeView: Extract<DataScopeView, 'original_preserved' | 'current_cleaned'>
): { rows: RawRow[]; headers: string[] } {
  const rawRows = [...(datasetRef.rawRows ?? datasetRef.dataset?.rows ?? [])];
  let rows: RawRow[];
  if (scopeView === 'original_preserved') {
    rows = rawRows;
  } else if (datasetRef.executionResult) {
    rows = [...datasetRef.executionResult.cleanedRows];
  } else if (Array.isArray(datasetRef.processedRows)) {
    rows = datasetRef.processedRows
      .filter((p) => p.status !== 'quarantined' && p.status !== 'excluded')
      .map((p) => ({ sourceRow: p.sourceRow, values: { ...p.cleanedValues } }));
  } else {
    rows = rawRows;
  }

  const seen = new Set<string>();
  const declared = datasetRef.headers ?? datasetRef.dataset?.headers ?? [];
  for (const h of declared) {
    if (typeof h === 'string' && h.trim()) seen.add(h);
  }
  for (const r of rows) {
    if (r?.values && typeof r.values === 'object') {
      for (const k of Object.keys(r.values)) {
        if (k.trim()) seen.add(k);
      }
    }
  }
  return { rows, headers: Array.from(seen) };
}

function parseLooseCurrencyOrNumber(
  cleaned: string
): {
  kind: 'integer' | 'float' | 'currency' | 'none';
  hasCurrencyMarker: boolean;
  currencySymbol?: string;
  decimalSeparator: '.' | ',';
  thousandsSeparator: ',' | '.' | '';
} {
  const symMatch = /([$€£₹¥])/.exec(cleaned);
  const isoMatch = /\b(USD|EUR|GBP|INR|JPY|CAD|AUD|CHF)\b/i.exec(cleaned);
  const hasCurrencyMarker = Boolean(symMatch || isoMatch);
  const body = cleaned
    .replace(/[$€£₹¥]/g, '')
    .replace(/\b(?:USD|EUR|GBP|INR|JPY|CAD|AUD|CHF)\b/gi, '')
    .trim();

  if (!body) {
    return { kind: 'none', hasCurrencyMarker, decimalSeparator: '.', thousandsSeparator: '' };
  }

  // Reject alphabetic leftovers
  if (/[A-Za-z]/.test(body)) {
    return { kind: 'none', hasCurrencyMarker, decimalSeparator: '.', thousandsSeparator: '' };
  }

  // Detect standard US/UK thousands "," decimal "." vs EU thousands "." decimal ","
  let normalized = body.replace(/\s+/g, '');
  let decimalSeparator: '.' | ',' = '.';
  let thousandsSeparator: ',' | '.' | '' = '';

  if (/^-?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(normalized)) {
    normalized = normalized.replace(/,/g, '');
    decimalSeparator = '.';
    thousandsSeparator = ',';
  } else if (/^-?\d{1,3}(?:\.\d{3})+(?:,\d{1,4})$/.test(normalized)) {
    normalized = normalized.replace(/\./g, '').replace(',', '.');
    decimalSeparator = ',';
    thousandsSeparator = '.';
  } else if (/^-?\d+,\d{1,4}$/.test(normalized)) {
    normalized = normalized.replace(',', '.');
    decimalSeparator = ',';
  } else if (!/^-?\d+(?:\.\d+)?$/.test(normalized)) {
    return { kind: 'none', hasCurrencyMarker, decimalSeparator: '.', thousandsSeparator: '' };
  }

  const num = Number(normalized);
  if (!Number.isFinite(num)) {
    return { kind: 'none', hasCurrencyMarker, decimalSeparator: '.', thousandsSeparator: '' };
  }

  if (hasCurrencyMarker) {
    return {
      kind: 'currency',
      hasCurrencyMarker: true,
      currencySymbol: symMatch?.[1] ?? isoMatch?.[1].toUpperCase(),
      decimalSeparator,
      thousandsSeparator,
    };
  }

  return {
    kind: Number.isInteger(num) && !normalized.includes('.') ? 'integer' : 'float',
    hasCurrencyMarker: false,
    decimalSeparator,
    thousandsSeparator,
  };
}

interface InternalColumnEvidence {
  detection: TypeDetectionResult;
  dominantDateOrder: 'ISO' | 'DMY' | 'MDY' | 'YMD' | 'AMBIGUOUS' | 'NONE';
  excelSerialCount: number;
  decimalSeparator: '.' | ',';
  thousandsSeparator: ',' | '.' | '';
  booleanTruthyTokens: string[];
  booleanFalsyTokens: string[];
  enumValues: string[];
}

function analyzeColumnSemanticType(
  col: string,
  rows: readonly RawRow[],
  nullTokenSet: ReadonlySet<string>,
  maxConflictingSamples: number,
  redactionPolicy?: RedactionPolicy
): InternalColumnEvidence {
  const colLower = col.toLowerCase();
  const isDateColHint = colLower.includes('date') || colLower.endsWith('_at') || colLower.includes('time');
  const isPhoneColHint = colLower.includes('phone') || colLower.includes('tel') || colLower.includes('mobile');
  const isCurrencyColHint =
    colLower.includes('price') ||
    colLower.includes('amount') ||
    colLower.includes('cost') ||
    colLower.includes('revenue') ||
    colLower.includes('salary') ||
    colLower.includes('total') ||
    colLower.includes('currency');

  const counts: Record<SemanticColumnType, number> = {
    integer: 0,
    float: 0,
    currency: 0,
    boolean: 0,
    iso_date: 0,
    iso_datetime: 0,
    email: 0,
    phone: 0,
    url: 0,
    enum: 0,
    string: 0,
  };

  let nonMissingCount = 0;
  const distinctValues = new Map<string, number>();
  const currencySymbols = new Set<string>();
  const boolTokensSeen = new Set<string>();
  let namedBoolHits = 0;
  let numericBoolOnlyHits = 0;

  let isoDateHits = 0;
  let isoDateTimeHits = 0;
  let ymdSlashHits = 0;
  let dmyOnlyHits = 0;
  let mdyOnlyHits = 0;
  let ambiguousDateHits = 0;
  let excelSerialHits = 0;

  let dotDecimalCount = 0;
  let commaDecimalCount = 0;
  let commaThousandsCount = 0;
  let dotThousandsCount = 0;

  interface CellClassified {
    rowId: string;
    rowIndex: number;
    raw: string;
    cleaned: string;
    matchedTypes: Set<SemanticColumnType>;
    conflictNote?: string;
  }

  const classifiedCells: CellClassified[] = [];

  for (let idx = 0; idx < rows.length; idx++) {
    const row = rows[idx];
    const rowId = `row-${row.sourceRow}`;
    const raw = row.values?.[col] === undefined || row.values?.[col] === null ? '' : String(row.values[col]);
    const cleaned = cleanStructuralText(raw);
    const low = cleaned.toLowerCase();

    if (cleaned === '' || nullTokenSet.has(low)) {
      continue;
    }

    nonMissingCount += 1;
    distinctValues.set(cleaned, (distinctValues.get(cleaned) ?? 0) + 1);
    const matched = new Set<SemanticColumnType>(['string']);
    counts.string += 1;

    // 1. Email & URL
    if (EMAIL_RE.test(cleaned)) {
      counts.email += 1;
      matched.add('email');
    } else if (URL_RE.test(cleaned)) {
      counts.url += 1;
      matched.add('url');
    }

    // 2. Boolean checks
    if (TRUTHY_TOKENS.has(low) || FALSY_TOKENS.has(low)) {
      boolTokensSeen.add(low);
      if (NAMED_BOOL_TOKENS.has(low)) {
        namedBoolHits += 1;
      } else {
        numericBoolOnlyHits += 1;
      }
      counts.boolean += 1;
      matched.add('boolean');
    }

    // 3. Phone checks (require punctuation/+ or explicit phone col hint when plain digits)
    const hasPhoneFormatting = /[+\-()\s]/.test(cleaned);
    if (
      PHONE_RE.test(cleaned) &&
      !EMAIL_RE.test(cleaned) &&
      (hasPhoneFormatting || isPhoneColHint) &&
      !/^\d{4}[-/]\d{1,2}[-/]\d{1,2}$/.test(cleaned) &&
      !/^\d{1,2}[-/]\d{1,2}[-/]\d{2,4}$/.test(cleaned)
    ) {
      counts.phone += 1;
      matched.add('phone');
    }

    // 4. Date & DateTime checks (pure calendar-safe, never browser local timezone)
    let matchedDate = false;
    if (STRICT_ISO_DATETIME_RE.test(cleaned)) {
      const parsed = parseStrictCalendarDate(cleaned, { ambiguousPolicy: 'iso' });
      if (parsed.ok) {
        counts.iso_datetime += 1;
        matched.add('iso_datetime');
        isoDateTimeHits += 1;
        matchedDate = true;
      }
    } else if (STRICT_ISO_DATE_RE.test(cleaned)) {
      const parsed = parseStrictCalendarDate(cleaned, { ambiguousPolicy: 'iso' });
      if (parsed.ok) {
        counts.iso_date += 1;
        matched.add('iso_date');
        isoDateHits += 1;
        matchedDate = true;
      }
    } else if (/^\d{4}\/\d{1,2}\/\d{1,2}$/.test(cleaned)) {
      const parsed = parseStrictCalendarDate(cleaned, { ambiguousPolicy: 'iso' });
      if (parsed.ok) {
        counts.iso_date += 1;
        matched.add('iso_date');
        ymdSlashHits += 1;
        matchedDate = true;
      }
    } else {
      const slash = /^(\d{1,2})[/\-](\d{1,2})[/\-](\d{2,4})$/.exec(cleaned);
      if (slash) {
        const a = Number(slash[1]);
        const b = Number(slash[2]);
        if (a > 12 && b <= 12) {
          const parsed = parseStrictCalendarDate(cleaned, { ambiguousPolicy: 'DMY' });
          if (parsed.ok) {
            counts.iso_date += 1;
            matched.add('iso_date');
            dmyOnlyHits += 1;
            matchedDate = true;
          }
        } else if (b > 12 && a <= 12) {
          const parsed = parseStrictCalendarDate(cleaned, { ambiguousPolicy: 'MDY' });
          if (parsed.ok) {
            counts.iso_date += 1;
            matched.add('iso_date');
            mdyOnlyHits += 1;
            matchedDate = true;
          }
        } else if (a <= 12 && b <= 12) {
          const dmyOk = parseStrictCalendarDate(cleaned, { ambiguousPolicy: 'DMY' }).ok;
          const mdyOk = parseStrictCalendarDate(cleaned, { ambiguousPolicy: 'MDY' }).ok;
          if (dmyOk || mdyOk) {
            counts.iso_date += 1;
            matched.add('iso_date');
            ambiguousDateHits += 1;
            matchedDate = true;
          }
        }
      } else if (/^\d{1,2}[\s\-/]+[A-Za-z]+[\s\-/,]+\d{2,4}$/.test(cleaned) || /^[A-Za-z]+[\s\-/]+\d{1,2}[\s\-/,]+\d{2,4}$/.test(cleaned)) {
        const parsed = parseStrictCalendarDate(cleaned, { ambiguousPolicy: 'iso' });
        if (parsed.ok) {
          counts.iso_date += 1;
          matched.add('iso_date');
          isoDateHits += 1;
          matchedDate = true;
        }
      } else if (
        isDateColHint &&
        /^\d{5}(?:\.\d+)?$/.test(cleaned) &&
        Number(cleaned) >= 20_000 &&
        Number(cleaned) <= 80_000
      ) {
        const parsed = parseStrictCalendarDate(cleaned, { excelSerialDates: true });
        if (parsed.ok) {
          counts.iso_date += 1;
          matched.add('iso_date');
          excelSerialHits += 1;
          matchedDate = true;
        }
      }
    }

    // 5. Numeric & Currency checks (skip if matched as phone or non-excel date)
    if (!matchedDate && !matched.has('phone')) {
      const numInfo = parseLooseCurrencyOrNumber(cleaned);
      if (numInfo.kind === 'currency') {
        counts.currency += 1;
        counts.float += 1;
        matched.add('currency');
        matched.add('float');
        if (numInfo.currencySymbol) currencySymbols.add(numInfo.currencySymbol);
      } else if (numInfo.kind === 'integer') {
        counts.integer += 1;
        counts.float += 1;
        matched.add('integer');
        matched.add('float');
        if (isCurrencyColHint && CURRENCY_TOKEN_RE.test(cleaned)) {
          counts.currency += 1;
          matched.add('currency');
        }
      } else if (numInfo.kind === 'float') {
        counts.float += 1;
        matched.add('float');
        if (numInfo.decimalSeparator === ',') commaDecimalCount += 1;
        else dotDecimalCount += 1;
      }
      if (numInfo.thousandsSeparator === ',') commaThousandsCount += 1;
      if (numInfo.thousandsSeparator === '.') dotThousandsCount += 1;
      if (numInfo.decimalSeparator === ',' && numInfo.kind === 'currency') commaDecimalCount += 1;
      if (numInfo.decimalSeparator === '.' && numInfo.kind === 'currency') dotDecimalCount += 1;
    }

    classifiedCells.push({
      rowId,
      rowIndex: row.sourceRow,
      raw,
      cleaned,
      matchedTypes: matched,
    });
  }

  // Enum qualification (low-cardinality non-numeric / non-date / non-email labels with repetition)
  const enumCardinality = distinctValues.size;
  const maxEnumRatio = nonMissingCount >= 6 ? 0.4 : 0.5;
  const avgTokenLength =
    classifiedCells.length > 0
      ? classifiedCells.reduce((acc, c) => acc + c.cleaned.length, 0) / classifiedCells.length
      : 0;
  const qualifiesEnum =
    nonMissingCount >= 4 &&
    enumCardinality >= 2 &&
    enumCardinality <= 12 &&
    enumCardinality < nonMissingCount &&
    enumCardinality / nonMissingCount <= maxEnumRatio &&
    avgTokenLength <= 32 &&
    counts.email === 0 &&
    counts.url === 0 &&
    counts.iso_date === 0 &&
    counts.iso_datetime === 0 &&
    counts.integer + counts.float < nonMissingCount * 0.5 &&
    counts.boolean < nonMissingCount * 0.8;

  if (qualifiesEnum) {
    counts.enum = nonMissingCount;
    for (const c of classifiedCells) c.matchedTypes.add('enum');
  }

  // Compute competing candidates & select winner cleanly
  const specificTypes: SemanticColumnType[] = [
    'email',
    'url',
    'iso_datetime',
    'iso_date',
    'currency',
    'boolean',
    'integer',
    'float',
    'phone',
    'enum',
    'string',
  ];

  // Disallow pure 0/1 columns from overriding integer unless boolean tokens or col hint exist
  const allowNumericBool = namedBoolHits > 0 || (colLower.startsWith('is_') || colLower.startsWith('has_') || colLower.includes('flag') || colLower.includes('bool'));
  const effectiveBooleanCount = allowNumericBool ? counts.boolean : namedBoolHits;

  const candidateList: CompetingTypeCandidate[] = specificTypes
    .map((type): CompetingTypeCandidate => {
      let matchedCount = counts[type];
      if (type === 'boolean') matchedCount = effectiveBooleanCount;
      // Do not inflate currency when no symbol/ISO marker appeared
      const ratio = nonMissingCount > 0 ? matchedCount / nonMissingCount : 0;
      return {
        type,
        score: round4(ratio),
        matchedCount,
      };
    })
    .filter((c) => c.matchedCount > 0);

  // Rank candidates deterministically with semantic specificity tie-breakers
  const specificityRank: Record<SemanticColumnType, number> = {
    email: 11,
    url: 10,
    iso_datetime: 9,
    iso_date: 8,
    currency: 7,
    boolean: 6,
    phone: 5,
    integer: 4,
    float: 3,
    enum: 2,
    string: 1,
  };

  candidateList.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return specificityRank[b.type] - specificityRank[a.type];
  });

  // Winner selection threshold logic
  let detectedType: SemanticColumnType = 'string';
  if (nonMissingCount > 0) {
    const specificMatches = candidateList.filter((c) => c.type !== 'string');
    if (colLower.includes('email') && counts.email > 0) {
      detectedType = 'email';
    } else if (specificMatches.length > 0) {
      // If mixed currency + plain numbers exist (e.g. "100" and "$25.50"), currency should still rank cleanly if >= 0.25 and combined numeric >= 0.5
      const combinedNumCurrency =
        counts.currency > 0
          ? new Set(
              classifiedCells
                .filter((c) => c.matchedTypes.has('currency') || c.matchedTypes.has('float') || c.matchedTypes.has('integer'))
                .map((c) => c.rowIndex)
            ).size
          : 0;

      const best = specificMatches[0];
      if (
        counts.currency > 0 &&
        (best.type === 'float' || best.type === 'integer') &&
        counts.currency / nonMissingCount >= 0.2 &&
        (isCurrencyColHint || combinedNumCurrency >= nonMissingCount * 0.5)
      ) {
        detectedType = 'currency';
      } else if (best.type === 'enum') {
        detectedType = 'enum';
      } else if (best.matchedCount / nonMissingCount >= 0.5) {
        // Prefer iso_datetime if both iso_date & iso_datetime cover column, or integer over float if exact tie
        if (
          best.type === 'iso_date' &&
          isoDateTimeHits > 0 &&
          isoDateTimeHits >= isoDateHits
        ) {
          detectedType = 'iso_datetime';
        } else {
          detectedType = best.type;
        }
      } else if (
        counts.currency > 0 &&
        combinedNumCurrency / nonMissingCount >= 0.5
      ) {
        detectedType = 'currency';
      } else if (best.matchedCount / nonMissingCount >= 0.45 && specificMatches.length === 1) {
        detectedType = best.type;
      }
    }
  }

  // Determine match & conflict counts for winner
  const isCellCompatible = (cell: CellClassified, winner: SemanticColumnType): boolean => {
    if (winner === 'string') return true;
    if (winner === 'currency') {
      return (
        cell.matchedTypes.has('currency') ||
        cell.matchedTypes.has('float') ||
        cell.matchedTypes.has('integer')
      );
    }
    if (winner === 'float') {
      return cell.matchedTypes.has('float') || cell.matchedTypes.has('integer');
    }
    if (winner === 'iso_datetime') {
      return cell.matchedTypes.has('iso_datetime') || cell.matchedTypes.has('iso_date');
    }
    return cell.matchedTypes.has(winner);
  };

  let winnerMatchCount = 0;
  const conflictingCells: CellClassified[] = [];
  for (const cell of classifiedCells) {
    if (isCellCompatible(cell, detectedType)) {
      winnerMatchCount += 1;
    } else {
      conflictingCells.push(cell);
    }
  }

  const parseSuccessRatio =
    nonMissingCount > 0 ? round4(winnerMatchCount / nonMissingCount) : 1;
  const conflictCount = Math.max(0, nonMissingCount - winnerMatchCount);

  // Date order & ambiguity resolution
  let dominantDateOrder: 'ISO' | 'DMY' | 'MDY' | 'YMD' | 'AMBIGUOUS' | 'NONE' = 'NONE';
  const totalDateEvidence =
    isoDateHits + isoDateTimeHits + ymdSlashHits + dmyOnlyHits + mdyOnlyHits + ambiguousDateHits + excelSerialHits;
  let ambiguousDateDetected = false;

  if (totalDateEvidence > 0) {
    if (dmyOnlyHits > 0 && mdyOnlyHits > 0) {
      ambiguousDateDetected = true;
      dominantDateOrder = 'AMBIGUOUS';
    } else if (ambiguousDateHits > 0) {
      ambiguousDateDetected = true;
      dominantDateOrder = 'AMBIGUOUS';
    } else if (dmyOnlyHits > 0) {
      dominantDateOrder = 'DMY';
    } else if (mdyOnlyHits > 0) {
      dominantDateOrder = 'MDY';
    } else if (ymdSlashHits > 0 && isoDateHits + isoDateTimeHits === 0) {
      dominantDateOrder = 'YMD';
    } else {
      dominantDateOrder = 'ISO';
    }
  }

  // Calibrated confidence calculation: penalize mixed-type conflicts, competing candidates, and ambiguous dates
  let confidence = nonMissingCount > 0 ? parseSuccessRatio : 0.5;
  if (conflictCount > 0) {
    confidence = Math.max(0.15, confidence - Math.min(0.25, (conflictCount / Math.max(1, nonMissingCount)) * 0.35));
  }
  if (ambiguousDateDetected && (detectedType === 'iso_date' || detectedType === 'iso_datetime')) {
    confidence = Math.min(confidence, 0.72);
  }
  if (detectedType === 'currency' && counts.currency < winnerMatchCount && conflictCount > 0) {
    confidence = Math.min(confidence, 0.78);
  }
  confidence = round4(Math.max(0, Math.min(1, confidence)));

  const tracker = createRedactionTracker();
  const conflictingSamples: ConflictingSampleMasked[] = conflictingCells
    .slice(0, maxConflictingSamples)
    .map((c) => {
      const masked = redactValue(c.raw, col, redactionPolicy, tracker).value;
      return {
        rowId: c.rowId,
        rowIndex: c.rowIndex,
        maskedValue: masked,
        reason: `Token cannot safely parse as ${detectedType}.`,
      };
    });

  const enumValues = qualifiesEnum
    ? Array.from(distinctValues.keys()).sort((a, b) => a.localeCompare(b))
    : [];

  return {
    detection: {
      columnName: col,
      detectedType,
      confidence,
      parseSuccessRatio,
      nonMissingCount,
      conflictCount,
      ambiguousDateDetected,
      competingCandidates: candidateList,
      detectedEvidence: {
        currencySymbols: Array.from(currencySymbols).sort(),
        booleanTokenPairs: Array.from(boolTokensSeen).sort(),
        dominantDateOrder,
        enumCardinality: qualifiesEnum ? enumCardinality : null,
        regexPatternMatched:
          detectedType === 'email'
            ? '^[^\\s@]+@[^\\s@]+\\.[^\\s@]{2,}$'
            : detectedType === 'url'
            ? '^https?:\\/\\/[^\\s/$.?#].[^\\s]*$'
            : detectedType === 'phone'
            ? '^\\+?(?:\\d[\\d\\s\\-().]{6,}\\d)$'
            : undefined,
      },
      conflictingSamples,
    },
    dominantDateOrder,
    excelSerialCount: excelSerialHits,
    decimalSeparator: commaDecimalCount > dotDecimalCount ? ',' : '.',
    thousandsSeparator:
      commaDecimalCount > dotDecimalCount
        ? dotThousandsCount > 0
          ? '.'
          : ''
        : commaThousandsCount > 0
        ? ','
        : '',
    booleanTruthyTokens: Array.from(boolTokensSeen).filter((t) => TRUTHY_TOKENS.has(t)),
    booleanFalsyTokens: Array.from(boolTokensSeen).filter((t) => FALSY_TOKENS.has(t)),
    enumValues,
  };
}

/**
 * Pure read-only semantic detector shared across column profiling, issue highlighting,
 * and correction planning without circular dependencies.
 */
export function detectColumnSemanticTypes(
  rows: readonly RawRow[],
  headers: readonly string[],
  options: {
    customNullTokens?: readonly string[];
    maxConflictingSamples?: number;
    redactionPolicy?: RedactionPolicy;
  } = {}
): InternalColumnEvidence[] {
  const nullSet = new Set(DEFAULT_NULL_SET);
  if (options.customNullTokens) {
    for (const tok of options.customNullTokens) {
      const t = String(tok ?? '').trim().toLowerCase();
      if (t) nullSet.add(t);
    }
  }
  const maxSamples = Math.max(0, Math.floor(options.maxConflictingSamples ?? 10));
  return headers.map((col) =>
    analyzeColumnSemanticType(col, rows, nullSet, maxSamples, options.redactionPolicy)
  );
}

function mapFailurePolicyToOnInvalid(
  policy: 'quarantine' | 'nullify' | 'skip'
): 'quarantine' | 'nullify' | 'flag_only' {
  if (policy === 'nullify') return 'nullify';
  if (policy === 'skip') return 'flag_only';
  return 'quarantine';
}

function buildRuleDraftForSemanticSpec(
  evidence: InternalColumnEvidence,
  spec: TypeConversionSpec,
  scope: RuleScope,
  schemaContext: SchemaValidationContext | undefined,
  priority: number,
  nowIso: string
): RuleConfig {
  const col = spec.columnName;
  const schemaCol = schemaContext?.columns.find((c) => c.column === col);
  const schemaDataType = schemaCol?.dataType;

  // Use formatting/constraints whenever schema column type is 'email' or semantic target is regex/enum
  if (spec.targetType === 'email') {
    if (schemaDataType === 'email' || !schemaDataType || schemaDataType === 'string') {
      return {
        ruleId: `typeplan:constraint:email:${col}`,
        category: 'constraints',
        name: `Validate email format on ${col}`,
        targetFields: [col],
        params: {
          regexPattern: '^[^\\s@]+@[^\\s@]+\\.[^\\s@]{2,}$',
          action: spec.failurePolicy === 'skip' ? 'flag_only' : 'quarantine',
        },
        enabled: true,
        priority,
        severity: 'invalid',
        scope,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
    }
  }

  if (spec.targetType === 'phone' || spec.targetType === 'url') {
    const regexPattern =
      spec.targetType === 'url'
        ? '^https?:\\/\\/[^\\s/$.?#].[^\\s]*$'
        : '^\\+?(?:\\d[\\d\\s\\-().]{6,}\\d)$';
    return {
      ruleId: `typeplan:constraint:${spec.targetType}:${col}`,
      category: 'constraints',
      name: `Validate ${spec.targetType} format on ${col}`,
      targetFields: [col],
      params: {
        regexPattern,
        action: spec.failurePolicy === 'skip' ? 'flag_only' : 'quarantine',
      },
      enabled: true,
      priority,
      severity: 'invalid',
      scope,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
  }

  if (spec.targetType === 'enum') {
    return {
      ruleId: `typeplan:enum:${col}`,
      category: 'constraints',
      name: `Enforce allowed enum vocabulary on ${col}`,
      targetFields: [col],
      params: {
        enumAllowlist: [...(spec.allowedEnumValues ?? evidence.enumValues)],
        caseInsensitive: true,
        action: spec.failurePolicy === 'skip' ? 'flag_only' : 'quarantine',
      },
      enabled: true,
      priority,
      severity: 'invalid',
      scope,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
  }

  if (spec.targetType === 'iso_date' || spec.targetType === 'iso_datetime') {
    const localeParam =
      spec.dateOrder === 'DMY'
        ? 'dmy'
        : spec.dateOrder === 'MDY'
        ? 'mdy'
        : spec.dateOrder === 'YMD'
        ? 'iso'
        : 'strict_quarantine';
    const ambiguousPolicy =
      spec.dateOrder === 'DMY' || spec.dateOrder === 'MDY' || spec.dateOrder === 'YMD'
        ? spec.dateOrder
        : 'strict_reject';
    return {
      ruleId: `typeplan:coerce:${spec.targetType}:${col}`,
      category: 'type_coercion',
      name: `Canonicalize ${col} to ${spec.targetType}`,
      targetFields: [col],
      params: {
        targetType: spec.targetType === 'iso_datetime' ? 'datetime' : 'date',
        dateFormat: spec.targetType === 'iso_datetime' ? 'iso_utc_timestamp' : 'iso_date',
        strictMode: true,
        locale: localeParam,
        ambiguousPolicy,
        defaultSourceOffset: spec.defaultSourceOffset,
        excelSerialDates: spec.excelSerialDates ?? false,
        onInvalid: mapFailurePolicyToOnInvalid(spec.failurePolicy),
      },
      enabled: true,
      priority,
      severity: 'invalid',
      scope,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
  }

  const mappedTarget =
    spec.targetType === 'integer' ||
    spec.targetType === 'float' ||
    spec.targetType === 'currency' ||
    spec.targetType === 'boolean' ||
    spec.targetType === 'string'
      ? spec.targetType
      : 'string';

  return {
    ruleId: `typeplan:coerce:${mappedTarget}:${col}`,
    category: 'type_coercion',
    name: `Coerce ${col} to ${mappedTarget}`,
    targetFields: [col],
    params: {
      targetType: mappedTarget,
      strictMode: true,
      allowThousandsSeparator: spec.thousandsSeparator !== '',
      decimalSeparator: spec.decimalSeparator,
      thousandsSeparator: spec.thousandsSeparator,
      onInvalid: mapFailurePolicyToOnInvalid(spec.failurePolicy),
      ...(mappedTarget === 'boolean' && (spec.booleanTruthyTokens?.length || spec.booleanFalsyTokens?.length)
        ? {
            truthyTokens: spec.booleanTruthyTokens,
            falsyTokens: spec.booleanFalsyTokens,
          }
        : {}),
      ...(mappedTarget === 'currency' ? { decimalPrecision: 2 } : {}),
    },
    enabled: true,
    priority,
    severity: 'invalid',
    scope,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

function isTypeOptionsObject(
  input: SchemaValidationContext | TypeDetectionOptions | undefined
): input is TypeDetectionOptions {
  if (!input || typeof input !== 'object') return false;
  return !('schemaVersion' in input && 'columns' in input && Array.isArray((input as SchemaValidationContext).columns));
}

/**
 * Semantic Data Type Detection & Explicit Correction Planning Service.
 * Detects column semantic types read-only with confidence scores, competing candidates,
 * masked conflicting samples, explicit DMY/MDY/YMD/strict date orders, explicit UTC
 * offset defaults (never host-local timezone), validated rule drafts, and non-destructive
 * `previewHook` previews without modifying preserved inputs or executing mutations.
 */
export async function detectAndPlanTypeCorrections(
  datasetRef: DataWorkspaceDatasetRef,
  schemaOrOptions?: SchemaValidationContext | TypeDetectionOptions
): Promise<TypeCorrectionPlanReport> {
  const opts: TypeDetectionOptions = isTypeOptionsObject(schemaOrOptions)
    ? schemaOrOptions
    : { schemaContext: schemaOrOptions };

  const timeoutMs = Math.max(0, Math.floor(opts.timeoutMs ?? DEFAULT_QUERY_TIMEOUT_MS));
  const deadlineMs = Date.now() + timeoutMs;

  if (
    opts.authContext ||
    datasetRef.tenantId ||
    datasetRef.ownerId ||
    (datasetRef.allowedRoles && datasetRef.allowedRoles.length > 0)
  ) {
    await assertDatasetReadAccess(datasetRef, opts.authContext);
  }
  enforceTimeout(deadlineMs, opts.signal, 'type detection auth');

  const verified = await verifyPreservedReadOnly(datasetRef);
  const checksumSha256 = verified.checksumSha256 || resolveDatasetChecksum(datasetRef);
  const scopeView: Extract<DataScopeView, 'original_preserved' | 'current_cleaned'> =
    opts.scopeView ?? 'current_cleaned';

  const { rows: allRows, headers } = resolveRowsAndHeaders(datasetRef, scopeView);
  const maxSampleRows = Math.max(1, Math.floor(opts.maxSampleRows ?? Math.max(1, allRows.length)));
  const rows = allRows.slice(0, maxSampleRows);
  enforceTimeout(deadlineMs, opts.signal, 'type detection row scan');

  const evidences = detectColumnSemanticTypes(rows, headers, {
    customNullTokens: opts.customNullTokens,
    maxConflictingSamples: opts.maxConflictingSamples,
    redactionPolicy: opts.redactionPolicy,
  });

  const nowIso = (opts.nowIso ?? (() => new Date().toISOString()))();
  const scope: RuleScope = opts.scope ?? datasetRef.scope ?? {
    tenantId: datasetRef.tenantId ?? 'default',
    datasetId: resolveDatasetId(datasetRef),
    schemaVersion: opts.schemaContext?.schemaVersion ?? datasetRef.schemaContext?.schemaVersion ?? 'v1.0.0',
  };
  const schemaContext = opts.schemaContext ?? datasetRef.schemaContext;
  const defaultFailurePolicy = opts.failurePolicy ?? 'quarantine';

  const detections: TypeDetectionResult[] = evidences.map((e) => e.detection);
  const planItems: TypeCorrectionPlanItem[] = [];

  for (let i = 0; i < evidences.length; i++) {
    enforceTimeout(deadlineMs, opts.signal, `type plan ${evidences[i].detection.columnName}`);
    const ev = evidences[i];
    const det = ev.detection;
    const schemaCol = schemaContext?.columns.find((c) => c.column === det.columnName);
    const currentSchemaType = schemaCol?.dataType ?? null;

    const dateOrder: TypeConversionSpec['dateOrder'] =
      ev.dominantDateOrder === 'DMY'
        ? 'DMY'
        : ev.dominantDateOrder === 'MDY'
        ? 'MDY'
        : ev.dominantDateOrder === 'YMD' || ev.dominantDateOrder === 'ISO'
        ? 'YMD'
        : 'strict_reject';

    const conversionSpec: TypeConversionSpec = {
      columnName: det.columnName,
      targetType: det.detectedType,
      dateOrder,
      defaultSourceOffset: 'Z',
      stripCurrencySymbols: det.detectedType === 'currency',
      decimalSeparator: ev.decimalSeparator,
      thousandsSeparator: ev.thousandsSeparator,
      ...(det.detectedType === 'boolean'
        ? {
            booleanTruthyTokens: ev.booleanTruthyTokens,
            booleanFalsyTokens: ev.booleanFalsyTokens,
          }
        : {}),
      ...(det.detectedType === 'enum'
        ? {
            allowedEnumValues: ev.enumValues,
          }
        : {}),
      excelSerialDates: ev.excelSerialCount > 0,
      failurePolicy: defaultFailurePolicy,
    };

    const ruleDraft = buildRuleDraftForSemanticSpec(
      ev,
      conversionSpec,
      scope,
      schemaContext,
      (i + 1) * 10,
      nowIso
    );
    const validation = validateRuleConfig(ruleDraft, schemaContext);
    const planDigest = await computeSha256FromText(
      `${checksumSha256}:${det.columnName}:${det.detectedType}:${ruleDraft.ruleId}`
    );

    const previewDataset =
      datasetRef.dataset ?? {
        rows,
        headers,
        sha256: checksumSha256,
        rawCsvText: '',
        fileName: datasetRef.preservedMetadata?.sanitizedName ?? 'dataset.csv',
      };

    planItems.push({
      planId: `tplan-${planDigest.slice(0, 12)}`,
      columnName: det.columnName,
      currentSchemaType,
      targetSemanticType: det.detectedType,
      confidence: det.confidence,
      estimatedAffectedRows: det.nonMissingCount,
      estimatedFailureRows: det.conflictCount,
      conversionSpec,
      ruleDraft,
      validation,
      requiresExplicitApproval: true,
      previewHook: (previewOptions?: PreviewOptions) =>
        previewRules(previewDataset, [ruleDraft], {
          scope,
          redactionPolicy: opts.redactionPolicy,
          ...previewOptions,
        }),
    });
  }

  const planSetDigest = await computeSha256FromText(
    `${checksumSha256}:${scopeView}:${planItems.map((p) => p.planId).join(',')}`
  );

  return {
    planSetId: `tplanset-${planSetDigest.slice(0, 12)}`,
    scopeView,
    checksumSha256,
    preservedFileVerified: verified.verified,
    schemaVersion: schemaContext?.schemaVersion ?? 'v1.0.0',
    detections,
    planItems,
    generatedAt: nowIso,
  };
}

/**
 * Executes explicitly approved type-correction plan items strictly through
 * `validateRuleConfig` -> `executeRulesSafely` with full read-only preserved verification.
 * Rejects unapproved or empty plans fail-closed.
 */
export async function executePlannedTypeCorrections(
  datasetRef: DataWorkspaceDatasetRef,
  planItems: readonly TypeCorrectionPlanItem[],
  executionContext: TypeCorrectionExecutionOptions
): Promise<SafeExecutionResult> {
  await assertDatasetReadAccess(datasetRef, executionContext.authContext, {
    auditLogger: executionContext.auditLogger,
  });

  if (executionContext.explicitlyApproved !== true) {
    throw new DataWorkspaceError(
      'UNAUTHORIZED_ACCESS',
      'Type correction execution requires explicitlyApproved === true.'
    );
  }
  if (!Array.isArray(planItems) || planItems.length === 0) {
    throw new DataWorkspaceError(
      'INVALID_QUERY',
      'At least one TypeCorrectionPlanItem must be provided for execution.'
    );
  }

  await verifyPreservedReadOnly(datasetRef);

  const schemaContext = executionContext.schemaContext ?? datasetRef.schemaContext;
  const rules: RuleConfig[] = [];
  for (const item of planItems) {
    const val = validateRuleConfig(item.ruleDraft, schemaContext);
    if (!val.isValid) {
      throw new DataWorkspaceError(
        'INVALID_QUERY',
        redactDiagnosticMessage(
          `Type correction plan "${item.planId}" failed validation: ${val.errors.map((e) => e.message).join('; ')}`
        ).message
      );
    }
    rules.push(item.ruleDraft);
  }

  const checksumSha256 = resolveDatasetChecksum(datasetRef);
  const { rows, headers } = resolveRowsAndHeaders(datasetRef, 'original_preserved');
  const safeInput =
    datasetRef.dataset ?? {
      rows,
      headers,
      sha256: checksumSha256,
      checksumSha256,
      fileName: datasetRef.preservedMetadata?.sanitizedName ?? 'dataset.csv',
      rawCsvText: '',
    };

  return executeRulesSafely(safeInput, {
    rules,
    scope: executionContext.scope ?? datasetRef.scope,
    schemaContext,
    errorPolicy: executionContext.errorPolicy ?? 'quarantine',
    auditLogger: executionContext.auditLogger,
    ruleSetVersion: executionContext.ruleSetVersion ?? 'v1.0.0',
    preservedFileBytes: datasetRef.preservedFileBytes,
    timeoutMs: executionContext.timeoutMs,
    abortSignal: executionContext.abortSignal,
  });
}
