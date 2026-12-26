export type RuleCategoryKey =
  | 'formatting'
  | 'missing_values'
  | 'type_coercion'
  | 'deduplication'
  | 'constraints'
  | 'lookup_normalization';

export interface RuleParameterSpec {
  name: string;
  type: 'boolean' | 'string' | 'number' | 'array';
  default: unknown;
  description: string;
}

export interface RuleCategoryDefinition {
  id: RuleCategoryKey;
  name: string;
  order: number;
  defaultSeverity: 'invalid' | 'warning';
  description: string;
  allowedParameters: RuleParameterSpec[];
}

export const RULE_CATEGORIES_REGISTRY: Record<RuleCategoryKey, RuleCategoryDefinition> = {
  formatting: {
    id: 'formatting',
    name: 'Universal & Text Formatting',
    order: 1,
    defaultSeverity: 'warning',
    description: 'Trims whitespace, strips control characters, normalizes Unicode NFC, and neutralizes formula injections.',
    allowedParameters: [
      { name: 'trimWhitespace', type: 'boolean', default: true, description: 'Strip leading and trailing whitespace' },
      { name: 'collapseInternalSpaces', type: 'boolean', default: false, description: 'Collapse multiple internal spaces' },
      { name: 'casingMode', type: 'string', default: 'none', description: 'Text casing transformation (none, title_case, upper_case, lower_case)' },
      { name: 'neutralizeFormulas', type: 'boolean', default: true, description: 'Neutralize leading formula triggers (=, +, -, @)' },
    ],
  },
  missing_values: {
    id: 'missing_values',
    name: 'Missing Values & Null Tokens',
    order: 2,
    defaultSeverity: 'invalid',
    description: 'Detects configurable null tokens ("N/A", "NULL", "-", "?") and enforces required vs optional field completeness.',
    allowedParameters: [
      { name: 'normalizeNullTokens', type: 'boolean', default: true, description: 'Normalize null tokens to empty/SQL NULL' },
      { name: 'dropBlankRows', type: 'boolean', default: true, description: 'Drop 100% blank rows' },
      { name: 'quarantineMissingRequired', type: 'boolean', default: true, description: 'Quarantine rows missing required fields' },
    ],
  },
  type_coercion: {
    id: 'type_coercion',
    name: 'Type Coercion & Parsing',
    order: 3,
    defaultSeverity: 'invalid',
    description: 'Parses integers, floats with locale separators, dates with allowlists, booleans, and OCR digit typos.',
    allowedParameters: [
      { name: 'parseNumbers', type: 'boolean', default: true, description: 'Parse integers and floats cleanly' },
      { name: 'autoFixOcrDigits', type: 'boolean', default: false, description: 'Safely repair OCR digit confusions (0/O, 1/l)' },
      { name: 'dateDisambiguation', type: 'string', default: 'strict_quarantine', description: 'Policy for ambiguous dates (strict_quarantine, dmy, mdy)' },
      { name: 'strictBooleans', type: 'boolean', default: true, description: 'Map explicit truthy/falsy sets only' },
    ],
  },
  deduplication: {
    id: 'deduplication',
    name: 'Deduplication & Keys',
    order: 4,
    defaultSeverity: 'invalid',
    description: 'Detects exact row duplicates and primary key collisions, keeping first occurrence and routing duplicates to quarantine/exclusion.',
    allowedParameters: [
      { name: 'deduplicateExactRows', type: 'boolean', default: true, description: 'Deduplicate exact row values keep="first"' },
      { name: 'quarantineDuplicateKeys', type: 'boolean', default: true, description: 'Quarantine primary key collisions' },
      { name: 'primaryKeyColumn', type: 'string', default: 'id', description: 'Primary key column name' },
    ],
  },
  constraints: {
    id: 'constraints',
    name: 'Constraints & Outliers',
    order: 5,
    defaultSeverity: 'warning',
    description: 'Enforces numeric range bounds and detects statistical outliers via IQR.',
    allowedParameters: [
      { name: 'quarantineOutOfRange', type: 'boolean', default: true, description: 'Quarantine values violating numeric min/max bounds' },
      { name: 'detectOutliersIqr', type: 'boolean', default: false, description: 'Flag statistical outliers via IQR' },
    ],
  },
  lookup_normalization: {
    id: 'lookup_normalization',
    name: 'Lookup & Domain Normalization',
    order: 6,
    defaultSeverity: 'warning',
    description: 'Validates emails, normalizes phone numbers (E.164), repairs explicit domain typos, and maps categorical aliases.',
    allowedParameters: [
      { name: 'repairDomainTypos', type: 'boolean', default: true, description: 'Repair domain typos like gamil.com -> gmail.com' },
      { name: 'validateEmails', type: 'boolean', default: true, description: 'Validate email syntax and hostname' },
      { name: 'normalizePhones', type: 'boolean', default: true, description: 'Normalize phone numbers' },
    ],
  },
};

export function getRuleCategoryDefinition(categoryId: string): RuleCategoryDefinition | null {
  if (categoryId in RULE_CATEGORIES_REGISTRY) {
    return RULE_CATEGORIES_REGISTRY[categoryId as RuleCategoryKey];
  }
  return null;
}

export function listRuleCategories(): RuleCategoryDefinition[] {
  return Object.values(RULE_CATEGORIES_REGISTRY).sort((a, b) => a.order - b.order);
}
