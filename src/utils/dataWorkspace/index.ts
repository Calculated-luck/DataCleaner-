export * from './types';
export * from './accessAndSafetyGuards';
export * from './dataDashboardService';
export * from './datasetStatisticsService';
export * from './tableQueryService';

import {
  assertDatasetReadAccess,
  assertSafeOptionalRegex,
  normalizeSafeSearchQuery,
  validateAndCompileFilter,
  verifyPreservedReadOnly,
} from './accessAndSafetyGuards';
import {
  createDataDashboardService,
  type DataDashboardService,
} from './dataDashboardService';
import { computeDatasetStatistics } from './datasetStatisticsService';
import { queryDatasetTable, sliceDatasetRows } from './tableQueryService';
import type { DashboardCacheOptions } from './types';

export interface DataWorkspaceFacade {
  dashboard: DataDashboardService;
  computeDatasetStatistics: typeof computeDatasetStatistics;
  queryDatasetTable: typeof queryDatasetTable;
  sliceDatasetRows: typeof sliceDatasetRows;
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
 * - Interactive Data Table queries (cursor/offset pagination, multi-sort, filters, lineage)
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
    guards: {
      assertDatasetReadAccess,
      validateAndCompileFilter,
      normalizeSafeSearchQuery,
      assertSafeOptionalRegex,
      verifyPreservedReadOnly,
    },
  };
}
