export * from './types';
export * from './phase2Types';
export * from './ruleCategoriesRegistry';
export * from './piiRedactor';
export * from './ruleEvaluators';
export * from './ruleConfigService';
export * from './rulePreviewEngine';
export * from './ruleValidator';
export * from './ruleAuditLogger';
export * from './ruleToggleService';
export * from './idempotencyLedger';
export * from './safeRuleExecutor';
export * from './executors';
export * from './phase4Types';
export * from './safeExpressionEngine';
export * from './ruleTemplateService';
export * from './ruleHistoryService';
export * from './datasetProfilerForRecommendations';
export * from './ruleRecommendationEngine';

import { profileDatasetForRecommendations } from './datasetProfilerForRecommendations';
import {
  dispatchRuleExecutor,
  getExecutorForRule,
  listRegisteredExecutors,
  requiresFullSliceExecution,
} from './executors';
import {
  createIdempotencyLedger,
  deriveRulesExecutionIdempotencyKey,
} from './idempotencyLedger';
import {
  createRuleHistoryService,
  type RuleHistoryService,
} from './ruleHistoryService';
import {
  applyApprovedRecommendations,
  createApprovalPlan,
  recommendRulesForDataset,
} from './ruleRecommendationEngine';
import {
  createRuleTemplateService,
  type RuleTemplateService,
} from './ruleTemplateService';
import {
  analyzeExpressionSafety,
  compileSafeExpression,
  evaluateSafeExpression,
} from './safeExpressionEngine';
import type {
  IdempotencyLedgerService,
  RuleAuditLogger,
  RuleAuditLoggerOptions,
} from './phase2Types';
import {
  redactDiagnosticMessage,
  redactSampleEntry,
  redactValue,
} from './piiRedactor';
import { createRuleAuditLogger } from './ruleAuditLogger';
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
import {
  createRuleToggleService,
  type RuleToggleService,
  type RuleToggleServiceOptions,
} from './ruleToggleService';
import { validateRuleConfig, validateRuleSet } from './ruleValidator';
import { executeRulesSafely } from './safeRuleExecutor';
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
  toggleService: RuleToggleService;
  auditLogger: RuleAuditLogger;
  idempotencyLedger: IdempotencyLedgerService;
  validation: {
    validateRuleConfiguration: typeof validateRuleConfiguration;
    validateRuleConfig: typeof validateRuleConfig;
    validateRuleSet: typeof validateRuleSet;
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
  executors: {
    dispatchRuleExecutor: typeof dispatchRuleExecutor;
    getExecutorForRule: typeof getExecutorForRule;
    listRegisteredExecutors: typeof listRegisteredExecutors;
    requiresFullSliceExecution: typeof requiresFullSliceExecution;
  };
  redactor: {
    redactValue: typeof redactValue;
    redactSampleEntry: typeof redactSampleEntry;
    redactDiagnosticMessage: typeof redactDiagnosticMessage;
  };
  previewRules: typeof previewRules;
  executeRulesSafely: typeof executeRulesSafely;
  deriveIdempotencyKey: typeof deriveRulesExecutionIdempotencyKey;
  templateService: RuleTemplateService;
  historyService: RuleHistoryService;
  expressions: {
    compileSafeExpression: typeof compileSafeExpression;
    analyzeExpressionSafety: typeof analyzeExpressionSafety;
    evaluateSafeExpression: typeof evaluateSafeExpression;
  };
  recommendations: {
    profileDatasetForRecommendations: typeof profileDatasetForRecommendations;
    recommendRulesForDataset: typeof recommendRulesForDataset;
    createApprovalPlan: typeof createApprovalPlan;
    applyApprovedRecommendations: typeof applyApprovedRecommendations;
  };
}

export interface RulesEngineFacadeOptions extends RulesEnginePersistenceOptions {
  auditOptions?: Omit<RuleAuditLoggerOptions, 'indexedDB' | 'logger' | 'nowIso'>;
  toggleOptions?: Omit<RuleToggleServiceOptions, 'configService' | 'auditLogger' | 'indexedDB' | 'logger' | 'nowIso'>;
}

/**
 * Unified backend facade exposing Phase 1 & Phase 2 Rules Engine capabilities:
 * Categories Registry, Scoped Config Service, Strict Pre-Save/Pre-Run Validator,
 * Optimistic Toggle State Service, Privacy-Safe Audit Logger, Atomic Idempotency
 * Ledger, Preview Engine, and Safe Rule Execution Engine.
 *
 * All execution/preview entrypoints preserve original inputs cleanly via deep freezing
 * and SHA-256 verification without mutating source files or UI state.
 */
export function createRulesEngineFacade(
  options: RulesEngineFacadeOptions = {}
): RulesEngineFacade {
  const baseDbName = options.dbName;
  const scopedDb = (suffix: string) => (baseDbName ? `${baseDbName}::${suffix}` : undefined);

  const configService = createRuleConfigService(options);
  const auditLogger = createRuleAuditLogger({
    ...options.auditOptions,
    indexedDB: options.indexedDB,
    dbName: scopedDb('audit'),
    eventLog: options.logger ? options.logger : undefined,
    nowIso: options.nowIso,
  });
  const toggleService = createRuleToggleService({
    ...options.toggleOptions,
    configService,
    auditLogger,
    indexedDB: options.indexedDB,
    dbName: baseDbName,
    logger: options.logger,
    nowIso: options.nowIso,
  });
  const idempotencyLedger = createIdempotencyLedger({
    ...options,
    dbName: scopedDb('ledger'),
  });
  const templateService = createRuleTemplateService({
    ...options,
    dbName: scopedDb('templates'),
    configService,
    auditLogger,
  });
  const historyService = createRuleHistoryService({
    ...options,
    dbName: scopedDb('history'),
    auditLogger,
  });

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
    toggleService,
    auditLogger,
    idempotencyLedger,
    validation: {
      validateRuleConfiguration,
      validateRuleConfig,
      validateRuleSet,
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
    executors: {
      dispatchRuleExecutor,
      getExecutorForRule,
      listRegisteredExecutors,
      requiresFullSliceExecution,
    },
    redactor: {
      redactValue,
      redactSampleEntry,
      redactDiagnosticMessage,
    },
    previewRules,
    executeRulesSafely,
    deriveIdempotencyKey: deriveRulesExecutionIdempotencyKey,
    templateService,
    historyService,
    expressions: {
      compileSafeExpression,
      analyzeExpressionSafety,
      evaluateSafeExpression,
    },
    recommendations: {
      profileDatasetForRecommendations,
      recommendRulesForDataset,
      createApprovalPlan,
      applyApprovedRecommendations,
    },
  };
}
