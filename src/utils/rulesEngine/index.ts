export * from './types';
export * from './ruleCategoriesRegistry';
export * from './piiRedactor';
export * from './ruleEvaluators';
export * from './ruleConfigService';
export * from './rulePreviewEngine';

import {
  redactDiagnosticMessage,
  redactSampleEntry,
  redactValue,
} from './piiRedactor';
import {
  getCategory,
  getCategoryParamSchema,
  isCategoryCompatibleWithType,
  listCategories,
  loadCategoriesRegistry,
  persistCategoriesRegistry,
  resetRegistryToDefaults,
} from './ruleCategoriesRegistry';
import {
  analyzeConflicts,
  buildExecutionPlan,
  buildScopeKey,
  createRuleConfigService,
  validateRuleConfiguration,
  type RuleConfigService,
} from './ruleConfigService';
import {
  evaluateExecutionPlan,
  evaluateRuleOnRows,
  safeRegexTest,
  validateSafeRegexPattern,
} from './ruleEvaluators';
import { previewRules } from './rulePreviewEngine';
import type { RulesEnginePersistenceOptions } from './types';

export interface RulesEngineFacade {
  registry: {
    getCategory: typeof getCategory;
    listCategories: typeof listCategories;
    getCategoryParamSchema: typeof getCategoryParamSchema;
    isCategoryCompatibleWithType: typeof isCategoryCompatibleWithType;
    loadCategoriesRegistry: typeof loadCategoriesRegistry;
    persistCategoriesRegistry: typeof persistCategoriesRegistry;
    resetRegistryToDefaults: typeof resetRegistryToDefaults;
  };
  configService: RuleConfigService;
  validation: {
    validateRuleConfiguration: typeof validateRuleConfiguration;
    validateSafeRegexPattern: typeof validateSafeRegexPattern;
    safeRegexTest: typeof safeRegexTest;
    analyzeConflicts: typeof analyzeConflicts;
    buildExecutionPlan: typeof buildExecutionPlan;
    buildScopeKey: typeof buildScopeKey;
  };
  evaluator: {
    evaluateRuleOnRows: typeof evaluateRuleOnRows;
    evaluateExecutionPlan: typeof evaluateExecutionPlan;
  };
  redactor: {
    redactValue: typeof redactValue;
    redactSampleEntry: typeof redactSampleEntry;
    redactDiagnosticMessage: typeof redactDiagnosticMessage;
  };
  previewRules: typeof previewRules;
}

/**
 * Unified backend facade exposing the Rules Categories Registry, Scoped Config
 * Service, Conflict/DAG Planner, Safe Evaluators, PII Redactor, and Preview Engine.
 */
export function createRulesEngineFacade(
  options: RulesEnginePersistenceOptions = {}
): RulesEngineFacade {
  const configService = createRuleConfigService(options);

  return {
    registry: {
      getCategory,
      listCategories,
      getCategoryParamSchema,
      isCategoryCompatibleWithType,
      loadCategoriesRegistry,
      persistCategoriesRegistry,
      resetRegistryToDefaults,
    },
    configService,
    validation: {
      validateRuleConfiguration,
      validateSafeRegexPattern,
      safeRegexTest,
      analyzeConflicts,
      buildExecutionPlan,
      buildScopeKey,
    },
    evaluator: {
      evaluateRuleOnRows,
      evaluateExecutionPlan,
    },
    redactor: {
      redactValue,
      redactSampleEntry,
      redactDiagnosticMessage,
    },
    previewRules,
  };
}
