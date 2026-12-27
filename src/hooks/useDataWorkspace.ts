import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  CleaningRuleConfig,
  ColumnSchemaRule,
  DatasetProfile,
  PipelineRunSummary,
  PreservedDataset,
  ProcessedRow,
} from '../types/pipeline';
import {
  buildInteractiveChartPayloads,
  compareCleanedDataState,
  compareDatasets,
  computeDataQualityScore,
  createDataDashboardService,
  generateAiDataInsights,
  generateProfilingReport,
  profileDatasetColumns,
  queryDatasetTable,
  type ChartDrillDownToken,
  type CleanedStateComparisonReport,
  type DataDashboardSummary,
  type DataInsightItem,
  type DataQualityScoreReport,
  type DataScopeView,
  type DatasetColumnProfileReport,
  type DatasetComparisonReport,
  type FilterGroup,
  type InteractiveChartsPayload,
  type ParameterizedFilterClause,
  type ProfilingReportArtifact,
  type ReadAuthContext,
  type SortSpec,
  type TableFacetFilters,
  type TableQueryResult,
  type TableQueryRow,
  DataWorkspaceError,
  type DataWorkspaceDatasetRef,
} from '../utils/dataWorkspace';
import {
  createRuleHistoryService,
  executeRulesSafely,
  previewRules,
  recommendRulesForDataset,
  validateRuleConfig,
  type PreviewResult,
  type RuleConfig,
  type SafeExecutionResult,
} from '../utils/rulesEngine';

const DEFAULT_AUTH_CONTEXT: ReadAuthContext = Object.freeze({
  tenantId: 'local-tenant',
  actorId: 'local-user',
  roles: ['owner'] as const,
  permissions: ['dataset:read', 'dataset:write'] as const,
});

export interface UseDataWorkspaceProps {
  dataset: PreservedDataset | null;
  schema?: ColumnSchemaRule[];
  rules?: CleaningRuleConfig | null;
  ruleConfigs?: readonly RuleConfig[];
  processedRows?: ProcessedRow[];
  currentRun?: PipelineRunSummary | null;
  authContext?: ReadAuthContext;
  initialScopeView?: DataScopeView;
}

export interface UseDataWorkspaceReturn {
  // Scope & Auth
  scopeView: DataScopeView;
  setScopeView: (scope: DataScopeView) => void;
  authContext: ReadAuthContext;

  // Unified Dataset Ref
  datasetRef: DataWorkspaceDatasetRef | null;

  // High-Level Data Models
  dashboardSummary: DataDashboardSummary | null;
  qualityScore: DataQualityScoreReport | null;
  cleanedComparison: CleanedStateComparisonReport | null;
  chartsPayload: InteractiveChartsPayload | null;
  columnProfile: DatasetColumnProfileReport | null;
  aiInsights: readonly DataInsightItem[];
  ruleRecommendations: readonly RuleConfig[];
  crossDatasetReport: DatasetComparisonReport | null;

  // Table Query & Filtering
  tableResult: TableQueryResult | null;
  page: number;
  pageSize: number;
  search: string;
  sort: readonly SortSpec[];
  facets: TableFacetFilters;
  activeDrillDownToken: ChartDrillDownToken | null;
  setPage: (p: number) => void;
  setPageSize: (s: number) => void;
  setSearch: (query: string) => void;
  setSort: (sortSpecs: readonly SortSpec[]) => void;
  setFacets: (facets: TableFacetFilters) => void;
  applyDrillDownFilter: (token: ChartDrillDownToken) => void;
  clearDrillDownFilter: () => void;
  resetAllFilters: () => void;

  // Rule Gating & Safe Execution
  previewResult: PreviewResult | null;
  isPreviewRunning: boolean;
  isExecutingRules: boolean;
  runPreview: (rulesToPreview: readonly RuleConfig[]) => Promise<PreviewResult | null>;
  clearPreview: () => void;
  applyRulesSafely: (rulesToApply: readonly RuleConfig[]) => Promise<SafeExecutionResult | null>;
  undoLatestRun: () => Promise<boolean>;

  // Cross-Dataset Comparison Trigger
  compareWithDataset: (targetDataset: PreservedDataset) => Promise<DatasetComparisonReport | null>;
  clearCrossDatasetComparison: () => void;

  // Profiling Report Artifact
  latestProfilingReport: ProfilingReportArtifact | null;
  createProfilingReport: (title?: string) => Promise<ProfilingReportArtifact | null>;

  // Loading & Error States
  isLoading: boolean;
  isTableLoading: boolean;
  error: string | null;
  errorCode: string | null;
  retry: () => void;
  refresh: () => void;
}

export function useDataWorkspace({
  dataset,
  schema = [],
  rules = null,
  ruleConfigs = [],
  processedRows = [],
  currentRun = null,
  authContext = DEFAULT_AUTH_CONTEXT,
  initialScopeView = 'current_cleaned',
}: UseDataWorkspaceProps): UseDataWorkspaceReturn {
  const [scopeView, setScopeView] = useState<DataScopeView>(initialScopeView);
  const [activeDrillDownToken, setActiveDrillDownToken] = useState<ChartDrillDownToken | null>(null);

  // Table Query parameters
  const [page, setPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(25);
  const [search, setSearch] = useState<string>('');
  const [sort, setSort] = useState<readonly SortSpec[]>([]);
  const [facets, setFacets] = useState<TableFacetFilters>({});

  // High-level data state
  const [dashboardSummary, setDashboardSummary] = useState<DataDashboardSummary | null>(null);
  const [qualityScore, setQualityScore] = useState<DataQualityScoreReport | null>(null);
  const [cleanedComparison, setCleanedComparison] = useState<CleanedStateComparisonReport | null>(null);
  const [chartsPayload, setChartsPayload] = useState<InteractiveChartsPayload | null>(null);
  const [columnProfile, setColumnProfile] = useState<DatasetColumnProfileReport | null>(null);
  const [aiInsights, setAiInsights] = useState<readonly DataInsightItem[]>([]);
  const [ruleRecommendations, setRuleRecommendations] = useState<readonly RuleConfig[]>([]);
  const [crossDatasetReport, setCrossDatasetReport] = useState<DatasetComparisonReport | null>(null);
  const [tableResult, setTableResult] = useState<TableQueryResult | null>(null);

  // Profiling report artifact
  const [latestProfilingReport, setLatestProfilingReport] = useState<ProfilingReportArtifact | null>(null);

  // Rule Gating & Execution
  const [previewResult, setPreviewResult] = useState<PreviewResult | null>(null);
  const [isPreviewRunning, setIsPreviewRunning] = useState<boolean>(false);
  const [isExecutingRules, setIsExecutingRules] = useState<boolean>(false);

  // General loading and error
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [isTableLoading, setIsTableLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);

  // Trigger counters for manual reloads
  const [refreshTrigger, setRefreshTrigger] = useState<number>(0);
  const requestSeqRef = useRef<number>(0);
  const tableSeqRef = useRef<number>(0);

  // Persistent service references
  const dashboardService = useMemo(() => createDataDashboardService(), []);
  const historyService = useMemo(() => createRuleHistoryService({ indexedDB: null }), []);

  // Build unified Dataset Ref
  const datasetRef: DataWorkspaceDatasetRef | null = useMemo(() => {
    if (!dataset) return null;
    return {
      dataset,
      rawRows: dataset.rows,
      headers: dataset.headers,
      checksumSha256: dataset.sha256,
      processedRows,
      cleaningRules: rules,
      ruleConfigs,
      schemaRules: schema,
      latestRun: currentRun,
      tenantId: authContext.tenantId,
      datasetId: dataset.id,
      ownerId: authContext.datasetOwnerId ?? authContext.actorId,
    };
  }, [dataset, processedRows, rules, ruleConfigs, schema, currentRun, authContext]);

  // Main high-level data loader (Dashboard, Quality Score, Charts, Profiling, Insights)
  useEffect(() => {
    if (!datasetRef || !dataset) {
      setDashboardSummary(null);
      setQualityScore(null);
      setCleanedComparison(null);
      setChartsPayload(null);
      setColumnProfile(null);
      setAiInsights([]);
      setRuleRecommendations([]);
      setTableResult(null);
      return;
    }

    const currentSeq = ++requestSeqRef.current;
    const abortController = new AbortController();
    setIsLoading(true);
    setError(null);
    setErrorCode(null);

    const loadWorkspaceData = async () => {
      try {
        // 1. Dashboard Summary
        const dashResp = await dashboardService.getDataDashboardSummary(datasetRef, {
          authContext,
          forceRefresh: refreshTrigger > 0,
        });

        const analysisScope: 'current_cleaned' | 'original_preserved' =
          scopeView === 'quarantined' ? 'current_cleaned' : scopeView;

        // 2. Data Quality Score
        const qualityResp = await computeDataQualityScore(datasetRef, {
          authContext,
          scopeView: analysisScope,
          forceRefresh: refreshTrigger > 0,
        });

        // 3. Cleaned State Comparison (if processedRows exist)
        let compResp: CleanedStateComparisonReport | null = null;
        if (processedRows.length > 0) {
          const comp = await compareCleanedDataState(datasetRef, {
            authContext,
            forceRefresh: refreshTrigger > 0,
          });
          if (!comp.notModified) {
            compResp = comp;
          }
        }

        // 4. Interactive Charts Payloads
        const chartResp = await buildInteractiveChartPayloads(datasetRef, {
          authContext,
          scopeView,
          forceRefresh: refreshTrigger > 0,
        });

        // 5. Deep Column Profiling
        const profileResp = await profileDatasetColumns(datasetRef, {
          authContext,
          scopeView: analysisScope,
        });

        // 6. Grounded AI Insights
        const insightsResp = await generateAiDataInsights(datasetRef, {
          authContext,
          scopeView,
        });

        // 7. Rule Recommendations
        const recResult = await recommendRulesForDataset(
          {
            rows: dataset.rows,
            headers: dataset.headers,
            sha256: dataset.sha256,
          },
          {
            allowExternalProvider: false,
          }
        );

        if (requestSeqRef.current === currentSeq) {
          if (!dashResp.notModified) setDashboardSummary(dashResp);
          if (!qualityResp.notModified) setQualityScore(qualityResp);
          setCleanedComparison(compResp);
          if (!chartResp.notModified) setChartsPayload(chartResp);
          setColumnProfile(profileResp);
          setAiInsights(insightsResp.insights);
          setRuleRecommendations(recResult.recommendations.map((rec) => rec.ruleDraft));
          setIsLoading(false);
        }
      } catch (err) {
        if (requestSeqRef.current === currentSeq) {
          const message = err instanceof Error ? err.message : 'Failed to load workspace data';
          const code = err instanceof DataWorkspaceError ? err.code : 'UNKNOWN_ERROR';
          setError(message);
          setErrorCode(code);
          setIsLoading(false);
        }
      }
    };

    void loadWorkspaceData();

    return () => {
      abortController.abort();
    };
  }, [datasetRef, dataset, authContext, scopeView, processedRows.length, refreshTrigger, dashboardService]);

  // Dedicated Data Table Query loader with debounced / immediate triggers
  useEffect(() => {
    if (!datasetRef) {
      setTableResult(null);
      return;
    }

    const currentSeq = ++tableSeqRef.current;
    const abortController = new AbortController();
    setIsTableLoading(true);

    const loadTableData = async () => {
      try {
        // Compose filter with active drill down token if present
        let filterClause: FilterGroup | ParameterizedFilterClause | undefined = undefined;
        if (activeDrillDownToken) {
          filterClause = activeDrillDownToken.filterClause;
        }

        const queryRes = await queryDatasetTable(datasetRef, {
          authContext,
          scopeView,
          page,
          pageSize,
          search: search.trim() || undefined,
          sort: sort.length > 0 ? sort : undefined,
          facets,
          filters: filterClause,
          includeIssues: true,
          signal: abortController.signal,
        });

        if (tableSeqRef.current === currentSeq) {
          setTableResult(queryRes);
          setIsTableLoading(false);
        }
      } catch (err) {
        if (tableSeqRef.current === currentSeq) {
          if (err instanceof Error && err.name !== 'AbortError') {
            setError(err.message);
          }
          setIsTableLoading(false);
        }
      }
    };

    void loadTableData();

    return () => {
      abortController.abort();
    };
  }, [datasetRef, authContext, scopeView, page, pageSize, search, sort, facets, activeDrillDownToken, refreshTrigger]);

  // Chart Drill-Down Handlers
  const applyDrillDownFilter = useCallback((token: ChartDrillDownToken) => {
    setActiveDrillDownToken(token);
    setPage(1); // Reset to page 1 on filter change
  }, []);

  const clearDrillDownFilter = useCallback(() => {
    setActiveDrillDownToken(null);
    setPage(1);
  }, []);

  const resetAllFilters = useCallback(() => {
    setActiveDrillDownToken(null);
    setSearch('');
    setFacets({});
    setSort([]);
    setPage(1);
  }, []);

  // Rule Gating: Dry-run preview
  const runPreview = useCallback(
    async (rulesToPreview: readonly RuleConfig[]): Promise<PreviewResult | null> => {
      if (!dataset) return null;
      setIsPreviewRunning(true);
      try {
        const preview = await previewRules(
          {
            rows: dataset.rows,
            headers: dataset.headers,
            sha256: dataset.sha256,
            rawCsvText: dataset.rawCsvText,
          },
          rulesToPreview,
          {
            strategy: 'head',
            maxRows: 50,
          }
        );
        setPreviewResult(preview);
        return preview;
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Preview generation failed');
        return null;
      } finally {
        setIsPreviewRunning(false);
      }
    },
    [dataset]
  );

  const clearPreview = useCallback(() => {
    setPreviewResult(null);
  }, []);

  // Rule Gating: Safe Execution
  const applyRulesSafely = useCallback(
    async (rulesToApply: readonly RuleConfig[]): Promise<SafeExecutionResult | null> => {
      if (!dataset) return null;
      setIsExecutingRules(true);
      try {
        // 1. Pre-execution validation
        const schemaCtx = {
          schemaVersion: 'v1.0.0',
          columns: dataset.headers.map((column) => ({
            column,
            dataType: schema.find((s) => s.column === column)?.expectedType ?? 'string',
          })),
        };
        for (const rule of rulesToApply) {
          const valRes = validateRuleConfig(rule, schemaCtx);
          if (!valRes.isValid) {
            throw new Error(
              `Rule ${rule.ruleId} failed validation: ${valRes.errors.map((e) => e.message).join(', ')}`
            );
          }
        }

        // 2. Safe execution
        const execResult = await executeRulesSafely(
          {
            rows: dataset.rows,
            headers: dataset.headers,
            sha256: dataset.sha256,
          },
          {
            rules: rulesToApply,
            errorPolicy: 'quarantine',
            skipScope: 'row',
            ruleSetVersion: 'v1.1.0',
            scope: {
              tenantId: authContext.tenantId,
              datasetId: dataset.id,
              schemaVersion: 'v1.0.0',
            },
          }
        );

        // Clear preview upon successful commit
        setPreviewResult(null);
        // Trigger workspace refresh
        setRefreshTrigger((v) => v + 1);
        return execResult;
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Execution failed');
        return null;
      } finally {
        setIsExecutingRules(false);
      }
    },
    [dataset, authContext]
  );

  // Compensating Undo
  const undoLatestRun = useCallback(async (): Promise<boolean> => {
    if (!dataset || !currentRun) return false;
    try {
      const undoRes = await historyService.undoRuleRun({
        runId: currentRun.runId,
        actor: authContext.actorId,
        reason: 'User triggered compensating undo from UI',
        expectedChecksumSha256: dataset.sha256,
        scope: {
          tenantId: authContext.tenantId,
          datasetId: dataset.id,
          schemaVersion: 'v1.0.0',
        },
      });

      if (undoRes.success) {
        setRefreshTrigger((v) => v + 1);
        return true;
      } else {
        setError(`Undo rejected: ${undoRes.errorMessage ?? 'Unknown reason'}`);
        return false;
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to undo run');
      return false;
    }
  }, [dataset, currentRun, authContext, historyService]);

  // Cross-Dataset Comparison
  const compareWithDataset = useCallback(
    async (targetDataset: PreservedDataset): Promise<DatasetComparisonReport | null> => {
      if (!datasetRef) return null;
      try {
        const targetRef: DataWorkspaceDatasetRef = {
          dataset: targetDataset,
          rawRows: targetDataset.rows,
          headers: targetDataset.headers,
          checksumSha256: targetDataset.sha256,
          tenantId: authContext.tenantId,
          datasetId: targetDataset.id,
        };

        const compReport = await compareDatasets(datasetRef, targetRef, {
          authContext,
          mode: 'cross_upload',
        });

        if (!compReport.notModified) {
          setCrossDatasetReport(compReport);
          return compReport;
        }
        return null;
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Dataset comparison failed');
        return null;
      }
    },
    [datasetRef, authContext]
  );

  const clearCrossDatasetComparison = useCallback(() => {
    setCrossDatasetReport(null);
  }, []);

  // Profiling Report Generation
  const createProfilingReport = useCallback(
    async (_title = 'Dataset Profiling Report'): Promise<ProfilingReportArtifact | null> => {
      if (!datasetRef) return null;
      try {
        const result = await generateProfilingReport(datasetRef, {
          authContext,
          scopeView,
          ttlMs: 86400 * 1000, // 24 hours
        });
        const primaryArtifact = result.artifacts[0] ?? null;
        setLatestProfilingReport(primaryArtifact);
        return primaryArtifact;
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Profiling report generation failed');
        return null;
      }
    },
    [datasetRef, authContext, scopeView]
  );

  const retry = useCallback(() => {
    setError(null);
    setErrorCode(null);
    setRefreshTrigger((v) => v + 1);
  }, []);

  const refresh = useCallback(() => {
    setRefreshTrigger((v) => v + 1);
  }, []);

  return {
    scopeView,
    setScopeView,
    authContext,
    datasetRef,
    dashboardSummary,
    qualityScore,
    cleanedComparison,
    chartsPayload,
    columnProfile,
    aiInsights,
    ruleRecommendations,
    crossDatasetReport,
    tableResult,
    page,
    pageSize,
    search,
    sort,
    facets,
    activeDrillDownToken,
    setPage,
    setPageSize,
    setSearch,
    setSort,
    setFacets,
    applyDrillDownFilter,
    clearDrillDownFilter,
    resetAllFilters,
    previewResult,
    isPreviewRunning,
    isExecutingRules,
    runPreview,
    clearPreview,
    applyRulesSafely,
    undoLatestRun,
    compareWithDataset,
    clearCrossDatasetComparison,
    latestProfilingReport,
    createProfilingReport,
    isLoading,
    isTableLoading,
    error,
    errorCode,
    retry,
    refresh,
  };
}
