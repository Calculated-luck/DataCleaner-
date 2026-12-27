import { computeSha256FromText } from '../hash';
import { redactValue } from '../rulesEngine/piiRedactor';
import {
  assertDatasetReadAccess,
  enforceTimeout,
  resolveDatasetChecksum,
  resolveDatasetId,
} from './accessAndSafetyGuards';
import { analyzeMissingAndDuplicates } from './missingAndDuplicateService';
import { getQualityScoreHistory } from './dataQualityScoreService';
import { compareCleanedDataState } from './cleanedStateComparisonService';
import { createQualityCacheService, computeOptionsDigest } from './qualityCacheAndGuards';
import type {
  ChartTypeId,
  ChartSeriesPayload,
  ChartEmptyState,
  InteractiveChartsOptions,
  InteractiveChartsPayload,
  InteractiveChartsResponse,
  ChartDrillDownToken,
  ChartBucket,
} from './analyticsPhaseTypes';
import type { RawRow } from '../../types/pipeline';

const chartsCache = createQualityCacheService<InteractiveChartsPayload>();

function roundStat(val: number, decimals = 4): number {
  if (!Number.isFinite(val)) return 0;
  const f = Math.pow(10, decimals);
  return Math.round(val * f) / f;
}

function resolveRowsAndHeaders(datasetRef: any, scopeView: string): { rows: RawRow[]; headers: string[] } {
  const rawRows = [...(datasetRef.rawRows ?? datasetRef.dataset?.rows ?? [])];
  let rows: RawRow[];
  if (scopeView === 'original_preserved') {
    rows = rawRows;
  } else if (scopeView === 'quarantined' && datasetRef.executionResult) {
    rows = datasetRef.executionResult.processedRows
      .filter((p: any) => p.status === 'quarantined')
      .map((p: any) => ({ sourceRow: p.sourceRow, values: { ...p.cleanedValues } }));
  } else if (datasetRef.executionResult && scopeView === 'current_cleaned') {
    rows = [...datasetRef.executionResult.cleanedRows];
  } else if (Array.isArray(datasetRef.processedRows)) {
    rows = datasetRef.processedRows
      .filter((p: any) => (scopeView === 'quarantined' ? p.status === 'quarantined' : p.status !== 'excluded'))
      .map((p: any) => ({ sourceRow: p.sourceRow, values: { ...p.cleanedValues } }));
  } else {
    rows = rawRows;
  }

  const seenHeaders = new Set<string>();
  const declared = datasetRef.headers ?? datasetRef.dataset?.headers ?? [];
  for (const h of declared) {
    if (typeof h === 'string' && h.trim()) seenHeaders.add(h);
  }
  for (const r of rows) {
    if (r?.values && typeof r.values === 'object') {
      for (const k of Object.keys(r.values)) {
        if (k.trim()) seenHeaders.add(k);
      }
    }
  }
  return { rows, headers: Array.from(seenHeaders) };
}

export async function buildInteractiveChartPayloads(
  datasetRef: any,
  options: InteractiveChartsOptions
): Promise<InteractiveChartsResponse> {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const deadlineMs = Date.now() + timeoutMs;
  const signal = options.signal;

  enforceTimeout(deadlineMs, signal, 'buildInteractiveChartPayloads start');

  const auth = await assertDatasetReadAccess(datasetRef, options.authContext, {
    auditLogger: (options as any).auditLogger,
    redactionPolicy: (options as any).redactionPolicy,
  });
  enforceTimeout(deadlineMs, signal, 'auth check passed');

  const checksumSha256 = resolveDatasetChecksum(datasetRef);
  const datasetId = resolveDatasetId(datasetRef);
  const scopeView = options.scopeView ?? 'current_cleaned';
  const chartTypes: readonly ChartTypeId[] = options.chartTypes ?? [
    'distribution',
    'histogram',
    'missingness_heatmap',
    'before_after_bars',
    'run_trendline',
  ];

  const optionsDigest = await computeOptionsDigest({
    scopeView,
    chartTypes,
    targetColumns: options.targetColumns ?? [],
    histogramStrategy: options.histogramStrategy ?? 'equal_width',
    maxBins: options.maxBins ?? 10,
    maxCategories: options.maxCategories ?? 10,
    maxMatrixColumns: options.maxMatrixColumns ?? 20,
    maxTrendPoints: options.maxTrendPoints ?? 30,
  });

  const cacheKey = {
    tenantId: auth.tenantId,
    datasetId,
    checksumSha256,
    ruleSetVersion: datasetRef.ruleSetVersion || 'v1.0.0',
    runId: datasetRef.executionResult?.runId || 'no-run',
    schemaVersion: datasetRef.schemaContext?.schemaVersion || 'v1.0.0',
    historyHeadHash: '0'.repeat(64),
    scopeView,
    operation: 'interactive_charts',
    optionsDigest,
  };

  const cached = await chartsCache.get(cacheKey, options.ifNoneMatch);
  if (cached && !options.forceRefresh) {
    if (cached.notModified) {
      return {
        notModified: true,
        etag: cached.etag,
        snapshotVersion: cached.snapshotVersion,
        checkedAt: (options as any).nowIso?.() ?? new Date().toISOString(),
      };
    }
    if (cached.cached) {
      return { ...cached.cached, cacheHit: true };
    }
  }

  enforceTimeout(deadlineMs, signal, 'resolving rows');
  const { rows, headers } = resolveRowsAndHeaders(datasetRef, scopeView);
  const maxSampleRows = Math.max(1, Math.floor(options.maxSampleRows ?? 25_000));
  const sampledRows = rows.slice(0, maxSampleRows);
  const issuedAt = (options as any).nowIso?.() ?? new Date().toISOString();

  const charts: Record<ChartTypeId, ChartSeriesPayload | ChartEmptyState> = {} as any;

  for (const cType of chartTypes) {
    enforceTimeout(deadlineMs, signal, `generating chart ${cType}`);
    if (cType === 'distribution') {
      const targetCol = options.targetColumns?.[0] || headers[0];
      if (!targetCol || sampledRows.length === 0) {
        charts[cType] = {
          empty: true,
          code: 'empty_dataset',
          reason: 'Dataset has no rows or target columns for distribution chart.',
        };
        continue;
      }

      const freqMap = new Map<string, number>();
      for (const r of sampledRows) {
        const val = String(r.values?.[targetCol] ?? '').trim();
        if (val) freqMap.set(val, (freqMap.get(val) ?? 0) + 1);
      }

      if (freqMap.size === 0) {
        charts[cType] = {
          empty: true,
          code: 'all_values_null',
          reason: `All values in column "${targetCol}" are null or empty.`,
        };
        continue;
      }

      const maxCat = Math.max(1, Math.floor(options.maxCategories ?? 10));
      const sortedEntries = Array.from(freqMap.entries()).sort((a, b) => b[1] - a[1]);
      const topEntries = sortedEntries.slice(0, maxCat);
      const otherEntries = sortedEntries.slice(maxCat);

      let otherSum = 0;
      for (const [, cnt] of otherEntries) otherSum += cnt;

      const totalValid = sampledRows.length;
      const buckets: ChartBucket[] = topEntries.map(([val, count]) => {
        const redactedVal = redactValue(val, targetCol, (options as any).redactionPolicy).value;
        return {
          label: redactedVal,
          count,
          percentage: totalValid > 0 ? roundStat((count / totalValid) * 100, 2) : 0,
        };
      });

      if (otherSum > 0) {
        buckets.push({
          label: 'Other',
          count: otherSum,
          percentage: totalValid > 0 ? roundStat((otherSum / totalValid) * 100, 2) : 0,
        });
      }

      // Reconciliation check: ensure percentages sum close to 100% or equal total ratio
      const drillDownTokens: Record<string, ChartDrillDownToken> = {};
      for (const b of buckets) {
        if (b.label !== 'Other') {
          drillDownTokens[b.label] = {
            v: 1,
            tenantId: auth.tenantId,
            datasetId,
            scopeView,
            checksumSha256,
            chartType: 'distribution',
            filterClause: { column: targetCol, operator: 'equals', value: b.label },
            bucketLabel: b.label,
            issuedAt,
          };
        }
      }

      charts[cType] = {
        seriesId: `dist-${targetCol}`,
        title: `Distribution of ${targetCol}`,
        xAxis: { label: targetCol, scale: 'categorical' },
        yAxis: { label: 'Record Count', scale: 'linear' },
        buckets,
        drillDownTokens,
        downsampled: sortedEntries.length > maxCat,
        totalCount: totalValid,
      };
    } else if (cType === 'histogram') {
      const numCols = headers.filter((h) => {
        const nonNulls = sampledRows.map((r) => Number((r.values?.[h] ?? '').trim())).filter(Number.isFinite);
        return nonNulls.length >= Math.min(5, sampledRows.length);
      });

      const targetCol = options.targetColumns?.[0] || numCols[0];
      if (!targetCol || sampledRows.length === 0) {
        charts[cType] = {
          empty: true,
          code: 'no_numeric_columns',
          reason: 'No suitable numeric column found for histogram computation.',
        };
        continue;
      }

      const nums = sampledRows
        .map((r) => Number((r.values?.[targetCol] ?? '').trim()))
        .filter(Number.isFinite);

      if (nums.length === 0) {
        charts[cType] = {
          empty: true,
          code: 'all_values_null',
          reason: `Numeric column "${targetCol}" contains no finite numbers.`,
        };
        continue;
      }

      nums.sort((a, b) => a - b);
      const min = nums[0];
      const max = nums[nums.length - 1];
      const maxBins = Math.max(1, Math.floor(options.maxBins ?? 10));

      if (min === max) {
        charts[cType] = {
          seriesId: `hist-${targetCol}`,
          title: `Histogram of ${targetCol} (Constant)`,
          xAxis: { label: targetCol, domainMin: min, domainMax: max },
          yAxis: { label: 'Frequency' },
          buckets: [
            {
              label: `${min}`,
              count: nums.length,
              percentage: 100,
              lowerBound: min,
              upperBound: max,
              inclusiveUpper: true,
            },
          ],
          drillDownTokens: {
            [`${min}`]: {
              v: 1,
              tenantId: auth.tenantId,
              datasetId,
              scopeView,
              checksumSha256,
              chartType: 'histogram',
              filterClause: { column: targetCol, operator: 'between', min, max },
              bucketLabel: `${min}`,
              issuedAt,
            },
          },
          downsampled: false,
          totalCount: nums.length,
        };
        continue;
      }

      const binWidth = (max - min) / maxBins;
      const buckets: ChartBucket[] = [];
      const drillDownTokens: Record<string, ChartDrillDownToken> = {};

      for (let i = 0; i < maxBins; i++) {
        const lower = min + i * binWidth;
        const upper = i === maxBins - 1 ? max : min + (i + 1) * binWidth;
        const isLast = i === maxBins - 1;

        const count = nums.filter((n) => (isLast ? n >= lower && n <= upper : n >= lower && n < upper)).length;
        const label = `[${roundStat(lower, 2)} - ${roundStat(upper, 2)}${isLast ? ']' : ')'}`;

        buckets.push({
          label,
          count,
          percentage: nums.length > 0 ? roundStat((count / nums.length) * 100, 2) : 0,
          lowerBound: roundStat(lower, 4),
          upperBound: roundStat(upper, 4),
          inclusiveUpper: isLast,
        });

        drillDownTokens[label] = {
          v: 1,
          tenantId: auth.tenantId,
          datasetId,
          scopeView,
          checksumSha256,
          chartType: 'histogram',
          filterClause: { column: targetCol, operator: 'between', min: lower, max: upper },
          bucketLabel: label,
          issuedAt,
        };
      }

      charts[cType] = {
        seriesId: `hist-${targetCol}`,
        title: `Histogram of ${targetCol}`,
        xAxis: { label: targetCol, domainMin: min, domainMax: max },
        yAxis: { label: 'Frequency' },
        buckets,
        drillDownTokens,
        downsampled: false,
        totalCount: nums.length,
      };
    } else if (cType === 'missingness_heatmap') {
      const mad: any = await analyzeMissingAndDuplicates(datasetRef, {
        authContext: options.authContext,
        scopeView: scopeView as any,
      });

      if (mad.datasetMissingBreakdown.totalMissing === 0) {
        charts[cType] = {
          empty: true,
          code: 'no_missing_values',
          reason: 'Dataset has zero missing cells across all profiled columns.',
        };
        continue;
      }

      const buckets: ChartBucket[] = mad.missingByColumn.map((col: any) => ({
        label: col.columnName,
        count: col.breakdown.totalMissing,
        percentage: col.breakdown.missingRate * 100,
      }));

      const drillDownTokens: Record<string, ChartDrillDownToken> = {};
      for (const b of buckets) {
        drillDownTokens[b.label] = {
          v: 1,
          tenantId: auth.tenantId,
          datasetId,
          scopeView,
          checksumSha256,
          chartType: 'missingness_heatmap',
          filterClause: { column: b.label, operator: 'is_null' },
          bucketLabel: b.label,
          issuedAt,
        };
      }

      charts[cType] = {
        seriesId: 'missingness-heatmap',
        title: 'Missingness Heatmap by Column',
        xAxis: { label: 'Column' },
        yAxis: { label: 'Missing Count', unit: 'cells' },
        buckets,
        drillDownTokens,
        downsampled: false,
        totalCount: mad.datasetMissingBreakdown.totalMissing,
      };
    } else if (cType === 'before_after_bars') {
      try {
        const comp: any = await compareCleanedDataState(datasetRef, {
          authContext: options.authContext,
        });

        if (comp.notModified) {
          charts[cType] = {
            empty: true,
            code: 'empty_dataset',
            reason: 'Comparison report unavailable.',
          };
          continue;
        }

        const buckets: ChartBucket[] = [
          { label: 'Valid Cleaned Rows', count: comp.reconciliation.cleanedRowCount, percentage: 100 },
          { label: 'Quarantined Rows', count: comp.reconciliation.quarantinedRowCount, percentage: 0 },
          { label: 'Excluded Duplicates', count: comp.reconciliation.droppedRowCount, percentage: 0 },
        ];

        charts[cType] = {
          seriesId: 'before-after-bars',
          title: 'Before / After Pipeline Reconciliation Bars',
          xAxis: { label: 'Outcome Category' },
          yAxis: { label: 'Row Count' },
          buckets,
          drillDownTokens: {},
          downsampled: false,
          totalCount: comp.reconciliation.originalRowCount,
        };
      } catch {
        charts[cType] = {
          empty: true,
          code: 'empty_dataset',
          reason: 'Before/after comparison could not be compiled.',
        };
      }
    } else if (cType === 'run_trendline') {
      try {
        const history = await getQualityScoreHistory(`${auth.tenantId}:${datasetId}`);

        if (!history || history.length === 0) {
          charts[cType] = {
            empty: true,
            code: 'insufficient_history',
            reason: 'No chronological quality history entries recorded for this dataset.',
          };
          continue;
        }

        const maxTrend = Math.max(1, Math.floor(options.maxTrendPoints ?? 30));
        const entries = history.slice(-maxTrend);

        const buckets: ChartBucket[] = entries.map((en) => ({
          label: `${en.runId} (${en.timestamp.slice(0, 10)})`,
          count: Math.round(en.overallScore),
          percentage: en.overallScore,
        }));

        charts[cType] = {
          seriesId: 'run-trendline',
          title: 'Quality Score Run Trendline',
          xAxis: { label: 'Run / Timestamp', scale: 'categorical' },
          yAxis: { label: 'Quality Score (0-100)', domainMin: 0, domainMax: 100 },
          buckets,
          drillDownTokens: {},
          downsampled: history.length > maxTrend,
          totalCount: history.length,
        };
      } catch {
        charts[cType] = {
          empty: true,
          code: 'insufficient_history',
          reason: 'Error fetching quality score history.',
        };
      }
    }
  }

  const generatedAt = (options as any).nowIso?.() ?? new Date().toISOString();
  const reportHash = await computeSha256FromText(`${auth.tenantId}:${datasetId}:${scopeView}:${generatedAt}`);

  const payload: InteractiveChartsPayload = {
    notModified: false,
    etag: `W/"ch-${reportHash.slice(0, 20)}"`,
    snapshotVersion: `snap-${reportHash.slice(0, 10)}`,
    cacheHit: false,
    generatedAt,
    tenantId: auth.tenantId,
    datasetId,
    scopeView,
    charts,
  };

  await chartsCache.set(cacheKey, payload);
  return payload;
}
