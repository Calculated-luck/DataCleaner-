import { getRuleCategoryDefinition, type RuleCategoryKey } from './ruleCategoriesRegistry';

export interface RuleConfiguration {
  ruleId: string;
  category: RuleCategoryKey;
  targetFields: string[];
  params: Record<string, unknown>;
  enabled: boolean;
  priority: number;
  severity: 'invalid' | 'warning';
  scope?: {
    datasetId?: string;
    tenantId?: string;
  };
}

export interface RuleValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

const STORAGE_KEY = 'cleandata_rule_configs_v1';

let inMemoryRules: RuleConfiguration[] = [];

function loadFromStorage(): RuleConfiguration[] {
  if (typeof localStorage === 'undefined') return inMemoryRules;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return inMemoryRules;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed;
  } catch {
    // fallback
  }
  return inMemoryRules;
}

function saveToStorage(configs: RuleConfiguration[]): void {
  inMemoryRules = [...configs];
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(configs));
  } catch {
    // fallback
  }
}

/**
 * Validates a rule configuration for strict correctness, category existence,
 * target fields, priority uniqueness, and conflict prevention.
 */
export function validateRuleConfig(
  config: Partial<RuleConfiguration>,
  existingConfigs: RuleConfiguration[] = []
): RuleValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!config.ruleId || typeof config.ruleId !== 'string' || !config.ruleId.trim()) {
    errors.push('Rule ID is required and must be a non-empty string.');
  }

  if (!config.category || !getRuleCategoryDefinition(config.category)) {
    errors.push(`Invalid or missing rule category "${String(config.category)}".`);
  }

  if (!Array.isArray(config.targetFields) || config.targetFields.length === 0) {
    errors.push('Target fields must be a non-empty array of field names or ["*"].');
  }

  if (typeof config.priority !== 'number' || !Number.isFinite(config.priority)) {
    errors.push('Priority must be a finite number.');
  } else {
    const duplicatePriority = existingConfigs.find(
      (c) => c.ruleId !== config.ruleId && c.priority === config.priority
    );
    if (duplicatePriority) {
      warnings.push(`Priority conflict: Rule "${duplicatePriority.ruleId}" shares priority ${config.priority}.`);
    }
  }

  if (config.severity && config.severity !== 'invalid' && config.severity !== 'warning') {
    errors.push('Severity must be either "invalid" or "warning".');
  }

  // Check conflicting destructive rules on the same fields
  if (config.enabled !== false && Array.isArray(config.targetFields)) {
    for (const existing of existingConfigs) {
      if (existing.ruleId === config.ruleId || !existing.enabled) continue;
      const overlaps =
        config.targetFields.includes('*') ||
        existing.targetFields.includes('*') ||
        config.targetFields.some((f) => existing.targetFields.includes(f));

      if (overlaps && config.category === existing.category && config.category === 'deduplication') {
        warnings.push(`Overlapping deduplication rules detected between "${config.ruleId}" and "${existing.ruleId}".`);
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}

export function getRuleConfigs(): RuleConfiguration[] {
  return loadFromStorage();
}

export function saveRuleConfig(config: RuleConfiguration): RuleConfiguration {
  const current = loadFromStorage();
  const validation = validateRuleConfig(config, current);
  if (!validation.valid) {
    throw new Error(`Cannot save invalid rule config: ${validation.errors.join(' | ')}`);
  }

  const idx = current.findIndex((c) => c.ruleId === config.ruleId);
  let next: RuleConfiguration[];
  if (idx >= 0) {
    next = [...current];
    next[idx] = { ...config };
  } else {
    next = [...current, { ...config }];
  }

  next.sort((a, b) => a.priority - b.priority);
  saveToStorage(next);
  return config;
}

export function deleteRuleConfig(ruleId: string): boolean {
  const current = loadFromStorage();
  const filtered = current.filter((c) => c.ruleId !== ruleId);
  if (filtered.length === current.length) return false;
  saveToStorage(filtered);
  return true;
}

export function resetRuleConfigs(defaultConfigs: RuleConfiguration[] = []): void {
  saveToStorage(defaultConfigs);
}
