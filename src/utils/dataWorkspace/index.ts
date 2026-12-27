export * from './types';
export * from './profilingTypes';
export * from './qualityAnalysisTypes';
export * from './analyticsPhaseTypes';
export * from './accessAndSafetyGuards';
export * from './dataDashboardService';
export * from './datasetStatisticsService';
export * from './tableQueryService';
export * from './columnProfilingService';
export * from './issueHighlightingService';
export * from './typeDetectionAndCorrectionService';
export * from './correctionRecommendationAdapter';
export * from './missingAndDuplicateService';
export * from './dataQualityScoreService';
export * from './cleanedStateComparisonService';
export * from './datasetComparisonService';
export * from './interactiveChartsService';
export * from './aiDataInsightsService';
export * from './profilingReportService';

import {
  assertDatasetReadAccess,
  assertSafeOptionalRegex,
  normalizeSafeSearchQuery,
  validateAndCompileFilter,
  verifyPreservedReadOnly,
} from './accessAndSafetyGuards';
import { profileDatasetColumns } from './columnProfilingService';
import {
  applyApprovedColumnCorrections,
  recommendColumnCorrections,
} from './correctionRecommendationAdapter';
import {
  createDataDashboardService,
  type DataDashboardService,
} from './dataDashboardService';
import { computeDatasetStatistics } from './datasetStatisticsService';
import { buildIssueAnnotations } from './issueHighlightingService';
import { queryDatasetTable, sliceDatasetRows } from './tableQueryService';
import {
  detectAndPlanTypeCorrections,
  detectColumnSemanticTypes,
  executePlannedTypeCorrections,
} from './typeDetectionAndCorrectionService';
import { analyzeMissingAndDuplicates, invalidateMissingAndDuplicatesCache } from './missingAndDuplicateService';
import { computeDataQualityScore, getQualityScoreHistory, recordQualityScoreHistory, invalidateQualityScoreCache } from './dataQualityScoreService';
import { compareCleanedDataState, invalidateCleanedStateComparisonCache } from './cleanedStateComparisonService';
import { compareDatasets, invalidateDatasetComparisonCache } from './datasetComparisonService';
import { buildInteractiveChartPayloads } from './interactiveChartsService';
import { generateAiDataInsights } from './aiDataInsightsService';
import { generateProfilingReport, getProfilingReport, listProfilingReports, cleanupExpiredProfilingArtifacts } from './profilingReportService';
import type { DashboardCacheOptions } from './types';

export interface DataWorkspaceFacade {
  dashboard: DataDashboardService;
  computeDatasetStatistics: typeof computeDatasetStatistics;
  queryDatasetTable: typeof queryDatasetTable;
  sliceDatasetRows: typeof sliceDatasetRows;
  profiling: {
    profileDatasetColumns: typeof profileDatasetColumns;
  };
  issueHighlighting: {
    buildIssueAnnotations: typeof buildIssueAnnotations;
  };
  typeDetection: {
    detectColumnSemanticTypes: typeof detectColumnSemanticTypes;
    detectAndPlanTypeCorrections: typeof detectAndPlanTypeCorrections;
    executePlannedTypeCorrections: typeof executePlannedTypeCorrections;
  };
  correctionRecommendations: {
    recommendColumnCorrections: typeof recommendColumnCorrections;
    applyApprovedColumnCorrections: typeof applyApprovedColumnCorrections;
  };
  missingAndDuplicates: {
    analyzeMissingAndDuplicates: typeof analyzeMissingAndDuplicates;
    invalidateMissingAndDuplicatesCache: typeof invalidateMissingAndDuplicatesCache;
  };
  qualityScore: {
    computeDataQualityScore: typeof computeDataQualityScore;
    recordQualityScoreHistory: typeof recordQualityScoreHistory;
    getQualityScoreHistory: typeof getQualityScoreHistory;
    invalidateQualityScoreCache: typeof invalidateQualityScoreCache;
  };
  comparison: {
    compareCleanedDataState: typeof compareCleanedDataState;
    invalidateCleanedStateComparisonCache: typeof invalidateCleanedStateComparisonCache;
    compareDatasets: typeof compareDatasets;
    invalidateDatasetComparisonCache: typeof invalidateDatasetComparisonCache;
  };
  charts: {
    buildInteractiveChartPayloads: typeof buildInteractiveChartPayloads;
  };
  aiInsights: {
    generateAiDataInsights: typeof generateAiDataInsights;
  };
  profilingReports: {
    generateProfilingReport: typeof generateProfilingReport;
    getProfilingReport: typeof getProfilingReport;
    listProfilingReports: typeof listProfilingReports;
    cleanupExpiredProfilingArtifacts: typeof cleanupExpiredProfilingArtifacts;
  };
  guards: {
    assertDatasetReadAccess: typeof assertDatasetReadAccess;
    validateAndCompileFilter: typeof validateAndCompileFilter;
    normalizeSafeSearchQuery: typeof normalizeSafeSearchQuery;
    assertSafeOptionalRegex: typeof assertSafeOptionalRegex;
    verifyPreservedReadOnly: typeof verifyPreservedReadOnly;
  };
}

/**
 * Unified backend facade exposing CleanData's read-only Data Workspace:
 * - Data Dashboard aggregation (with bounded LRU ETag cache & tenant isolation)
 * - Dataset & Column Statistics profiling across scoped views
 * - Deep Column Profiling, Issue Highlighting Metadata, Semantic Type Detection & Correction Planning
 * - AI-Assisted Per-Column Correction Recommendations (PII-scrubbed, explicit approval gated)
 * - Missing & Duplicate Analysis, Reproducible Data Quality Score Engine & History, Before/After State Comparison
 * - Cross-Dataset Comparison, Interactive Chart Payload Contracts, Grounded AI Data Insights, Idempotent Profiling Reports & TTL Cleanup
 * - Interactive Data Table queries (cursor/offset pagination, multi-sort, filters, lineage, opt-in issues)
 * - Bounded formula-safe row slicing & read-only preserved-file verification
 */
export function createDataWorkspaceFacade(
  dashboardCacheOptions: DashboardCacheOptions = {}
): DataWorkspaceFacade {
  const dashboard = createDataDashboardService(dashboardCacheOptions);

  return {
    dashboard,
    computeDatasetStatistics,
    queryDatasetTable,
    sliceDatasetRows,
    profiling: {
      profileDatasetColumns,
    },
    issueHighlighting: {
      buildIssueAnnotations,
    },
    typeDetection: {
      detectColumnSemanticTypes,
      detectAndPlanTypeCorrections,
      executePlannedTypeCorrections,
    },
    correctionRecommendations: {
      recommendColumnCorrections,
      applyApprovedColumnCorrections,
    },
    missingAndDuplicates: {
      analyzeMissingAndDuplicates,
      invalidateMissingAndDuplicatesCache,
    },
    qualityScore: {
      computeDataQualityScore,
      recordQualityScoreHistory,
      getQualityScoreHistory,
      invalidateQualityScoreCache,
    },
    comparison: {
      compareCleanedDataState,
      invalidateCleanedStateComparisonCache,
      compareDatasets,
      invalidateDatasetComparisonCache,
    },
    charts: {
      buildInteractiveChartPayloads,
    },
    aiInsights: {
      generateAiDataInsights,
    },
    profilingReports: {
      generateProfilingReport,
      getProfilingReport,
      listProfilingReports,
      cleanupExpiredProfilingArtifacts,
    },
    guards: {
      assertDatasetReadAccess,
      validateAndCompileFilter,
      normalizeSafeSearchQuery,
      assertSafeOptionalRegex,
      verifyPreservedReadOnly,
    },
  };
}
