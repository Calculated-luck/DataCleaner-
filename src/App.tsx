import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2 } from 'lucide-react';
import { AuditAndCompareView } from './components/AuditAndCompareView';
import { DataTablesView } from './components/DataTablesView';
import { ExportReportView } from './components/ExportReportView';
import { LineageModal } from './components/LineageModal';
import { PipelineStepper } from './components/PipelineStepper';
import { ProfileAndSchemaView } from './components/ProfileAndSchemaView';
import { RulesView } from './components/RulesView';
import { ThemeToggle } from './components/ThemeToggle';
import { UploadStage } from './components/UploadStage';
import { SAMPLE_DATASETS, type SampleDatasetDef } from './data/samples';
import type {
  AuditEvent,
  CleaningRuleConfig,
  ColumnSchemaRule,
  DatasetProfile,
  HumanActionType,
  PipelineRunSummary,
  PipelineStageInfo,
  PreservedDataset,
  ProcessedRow,
  WorkspaceTab,
} from './types/pipeline';
import { parseBufferSheet, parseSampleCsv, parseUploadedFile } from './utils/fileParser';
import { computeSha256FromText } from './utils/hash';
import {
  applyHumanReviewDecision,
  buildDefaultRuleConfig,
  clearSavedRuns,
  inferSchemaRules,
  loadSavedRuns,
  profileDataset,
  runCleaningPipeline,
  savePipelineRun,
} from './utils/pipelineEngine';

const NAV_TABS: Array<{ id: WorkspaceTab; label: string }> = [
  { id: 'upload', label: 'Upload' },
  { id: 'profile', label: 'Profile' },
  { id: 'rules', label: 'Rules' },
  { id: 'data', label: 'Data' },
  { id: 'audit', label: 'Audit' },
  { id: 'export', label: 'Export' },
];

export default function App() {
  const [isDark, setIsDark] = useState<boolean>(() =>
    typeof document !== 'undefined'
      ? document.documentElement.classList.contains('dark')
      : true
  );
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('upload');
  const [dataset, setDataset] = useState<PreservedDataset | null>(null);
  const [schema, setSchema] = useState<ColumnSchemaRule[]>([]);
  const [rules, setRules] = useState<CleaningRuleConfig | null>(null);
  const [beforeProfile, setBeforeProfile] = useState<DatasetProfile | null>(null);
  const [afterProfile, setAfterProfile] = useState<DatasetProfile | null>(null);
  const [processedRows, setProcessedRows] = useState<ProcessedRow[]>([]);
  const [auditEvents, setAuditEvents] = useState<AuditEvent[]>([]);
  const [currentRun, setCurrentRun] = useState<PipelineRunSummary | null>(null);
  const [savedRuns, setSavedRuns] = useState<PipelineRunSummary[]>(() => loadSavedRuns());
  const [lineageRow, setLineageRow] = useState<ProcessedRow | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Retain raw uploaded workbook buffer for instant multi-sheet switching
  const workbookBufferRef = useRef<{
    buffer: ArrayBuffer;
    fileName: string;
    extension: string;
    sizeBytes: number;
    sha256: string;
  } | null>(null);

  const notify = useCallback((message: string) => {
    setToast(message);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 3600);
    return () => window.clearTimeout(t);
  }, [toast]);

  const toggleTheme = () => {
    setIsDark((prev) => {
      const next = !prev;
      if (next) {
        document.documentElement.classList.add('dark');
      } else {
        document.documentElement.classList.remove('dark');
      }
      try {
        localStorage.setItem('cleandata-theme', next ? 'dark' : 'light');
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const executePipeline = useCallback(
    async (
      ds: PreservedDataset,
      activeSchema: ColumnSchemaRule[],
      activeRules: CleaningRuleConfig,
      options?: { saveSnapshot?: boolean; notifyText?: string }
    ) => {
      const result = await runCleaningPipeline(ds, activeSchema, activeRules);
      setBeforeProfile(result.beforeProfile);
      setAfterProfile(result.afterProfile);
      setProcessedRows(result.processedRows);
      setAuditEvents(result.auditEvents);
      setCurrentRun(result.summary);
      if (options?.saveSnapshot) {
        const updated = savePipelineRun(result.summary);
        setSavedRuns(updated);
      }
      if (options?.notifyText) {
        notify(options.notifyText);
      }
    },
    [notify]
  );

  // Load Slide 2 pitch deck dataset automatically on first visit so every view works immediately
  useEffect(() => {
    let active = true;
    const boot = async () => {
      const slide2 = SAMPLE_DATASETS[0];
      const ds = await parseSampleCsv(slide2.csv, slide2.fileName, slide2.title);
      if (!active) return;
      const inferred = inferSchemaRules(ds.headers, ds.rows);
      const defaultRules = buildDefaultRuleConfig(inferred);
      setDataset(ds);
      setSchema(inferred);
      setRules(defaultRules);
      await executePipeline(ds, inferred, defaultRules, { saveSnapshot: false });
    };
    boot();
    return () => {
      active = false;
    };
  }, [executePipeline]);

  const handleLoadSample = async (sample: SampleDatasetDef) => {
    setUploadError(null);
    setIsProcessing(true);
    workbookBufferRef.current = null;
    try {
      const ds = await parseSampleCsv(sample.csv, sample.fileName, sample.title);
      const inferred = inferSchemaRules(ds.headers, ds.rows);
      const defaultRules = buildDefaultRuleConfig(inferred);
      setDataset(ds);
      setSchema(inferred);
      setRules(defaultRules);
      await executePipeline(ds, inferred, defaultRules, {
        saveSnapshot: true,
        notifyText: `Loaded "${sample.title}" (${ds.rows.length} rows) with SHA-256 hash.`,
      });
    } finally {
      setIsProcessing(false);
    }
  };

  const handleUploadFile = async (file: File) => {
    setUploadError(null);
    setIsProcessing(true);
    try {
      const parsed = await parseUploadedFile(file);
      if (!parsed.validation.valid) {
        setUploadError(
          parsed.validation.checks
            .filter((c) => !c.passed)
            .map((c) => `${c.name}: ${c.detail}`)
            .join(' · ')
        );
        return;
      }
      if (parsed.workbookBuffer) {
        workbookBufferRef.current = {
          buffer: parsed.workbookBuffer,
          fileName: parsed.fileName,
          extension: parsed.extension,
          sizeBytes: parsed.sizeBytes,
          sha256: parsed.sha256,
        };
      }
      const ds: PreservedDataset = {
        id: `ds-${Date.now()}`,
        fileName: parsed.fileName,
        fileExtension: parsed.extension,
        fileSizeBytes: parsed.sizeBytes,
        sheetName: parsed.selectedSheet,
        availableSheets: parsed.sheetNames,
        uploadedAt: new Date().toISOString(),
        sha256: parsed.sha256,
        rawCsvText: parsed.rawCsvText,
        headers: parsed.headers,
        rows: parsed.rows,
        validation: parsed.validation,
        sourceKind: 'upload',
      };
      const inferred = inferSchemaRules(ds.headers, ds.rows);
      const defaultRules = buildDefaultRuleConfig(inferred);
      setDataset(ds);
      setSchema(inferred);
      setRules(defaultRules);
      await executePipeline(ds, inferred, defaultRules, {
        saveSnapshot: true,
        notifyText: `Uploaded ${ds.fileName} (${ds.rows.length} rows) — original preserved.`,
      });
    } catch (err) {
      setUploadError(
        err instanceof Error
          ? `Could not parse file: ${err.message}`
          : 'Could not read this file. Please upload a valid CSV, XLSX, or XLS file.'
      );
    } finally {
      setIsProcessing(false);
    }
  };

  const handleSelectSheet = async (sheetName: string) => {
    const ref = workbookBufferRef.current;
    if (!ref || !dataset) return;
    setIsProcessing(true);
    try {
      const parsed = await parseBufferSheet(
        ref.buffer,
        ref.fileName,
        ref.extension,
        ref.sizeBytes,
        ref.sha256,
        sheetName
      );
      const ds: PreservedDataset = {
        ...dataset,
        sheetName: parsed.selectedSheet,
        headers: parsed.headers,
        rows: parsed.rows,
        rawCsvText: parsed.rawCsvText,
        validation: parsed.validation,
      };
      const inferred = inferSchemaRules(ds.headers, ds.rows);
      const defaultRules = buildDefaultRuleConfig(inferred);
      setDataset(ds);
      setSchema(inferred);
      setRules(defaultRules);
      await executePipeline(ds, inferred, defaultRules, {
        saveSnapshot: true,
        notifyText: `Switched to sheet "${sheetName}" (${ds.rows.length} rows).`,
      });
    } finally {
      setIsProcessing(false);
    }
  };

  const handleUpdateSchema = (nextSchema: ColumnSchemaRule[]) => {
    setSchema(nextSchema);
    if (dataset && rules) {
      void executePipeline(dataset, nextSchema, rules);
    }
  };

  const handleResetSchema = () => {
    if (!dataset || !rules) return;
    const inferred = inferSchemaRules(dataset.headers, dataset.rows);
    setSchema(inferred);
    void executePipeline(dataset, inferred, rules, {
      notifyText: 'Schema reset to auto-inferred rules.',
    });
  };

  const handleUpdateRules = (patch: Partial<CleaningRuleConfig>) => {
    if (!rules || !dataset) return;
    const nextRules: CleaningRuleConfig = { ...rules, ...patch };
    setRules(nextRules);
    void executePipeline(dataset, schema, nextRules);
  };

  const handleResetSafeDefaults = () => {
    if (!dataset) return;
    const defaults = buildDefaultRuleConfig(schema);
    setRules(defaults);
    void executePipeline(dataset, schema, defaults, {
      saveSnapshot: true,
      notifyText: 'Restored safe default rule policy (v1.0.0).',
    });
  };

  const handleRunAndSaveSnapshot = () => {
    if (!dataset || !rules) return;
    void executePipeline(dataset, schema, rules, {
      saveSnapshot: true,
      notifyText: `Saved reproducible snapshot (${rules.version}).`,
    });
  };

  const handleHumanDecision = async (
    sourceRow: number,
    action: HumanActionType,
    note: string,
    editedValues: Record<string, string> | null
  ) => {
    if (!dataset || !rules || !currentRun) return;
    const target = processedRows.find((r) => r.sourceRow === sourceRow);
    if (!target) return;

    const { updatedRow, newEvents } = applyHumanReviewDecision(
      target,
      action,
      note,
      editedValues,
      dataset.headers,
      schema,
      rules
    );

    const nextRows = processedRows.map((r) => (r.sourceRow === sourceRow ? updatedRow : r));
    const nextEvents = [...auditEvents, ...newEvents];
    const cleanedActive = nextRows.filter(
      (r) => r.status === 'cleaned' || r.status === 'approved_override'
    );
    const nextAfterProfile = profileDataset(
      dataset.headers,
      cleanedActive.map((r) => r.cleanedValues),
      schema,
      rules
    );
    const fingerprint = await computeSha256FromText(
      JSON.stringify({
        datasetSha256: dataset.sha256,
        ruleVersion: rules.version,
        rows: nextRows.map((r) => ({ s: r.sourceRow, st: r.status, cv: r.cleanedValues })),
      })
    );

    const nextSummary: PipelineRunSummary = {
      ...currentRun,
      outputFingerprint: fingerprint,
      cleanedCount: nextRows.filter((r) => r.status === 'cleaned').length,
      quarantinedCount: nextRows.filter((r) => r.status === 'quarantined').length,
      excludedCount: nextRows.filter((r) => r.status === 'excluded').length,
      overrideCount: nextRows.filter((r) => r.status === 'approved_override').length,
      auditEventCount: nextEvents.length,
      afterCompletenessPct: nextAfterProfile.completenessPct,
    };

    setProcessedRows(nextRows);
    setAuditEvents(nextEvents);
    setAfterProfile(nextAfterProfile);
    setCurrentRun(nextSummary);

    notify(
      action === 'correct'
        ? `Row #${sourceRow} corrected & logged to audit trail.`
        : action === 'keep_as_is'
        ? `Row #${sourceRow} approved as-is & logged.`
        : `Row #${sourceRow} excluded & logged.`
    );
  };

  const handleClearHistory = () => {
    clearSavedRuns();
    setSavedRuns([]);
    notify('Cleared saved snapshot history.');
  };

  const quarantineCount = useMemo(
    () => processedRows.filter((r) => r.status === 'quarantined').length,
    [processedRows]
  );

  const stages: PipelineStageInfo[] = useMemo(() => {
    const hasData = Boolean(dataset);
    const hasRun = Boolean(currentRun);
    return [
      {
        stage: 1,
        title: 'Upload CSV / XLSX',
        shortTitle: 'Upload',
        description: 'Upload messy CSV or Excel file',
        status: hasData ? 'complete' : 'active',
      },
      {
        stage: 2,
        title: 'Validate the file',
        shortTitle: 'File check',
        description: 'Verify format, size, headers, encoding',
        status: dataset?.validation.valid ? 'complete' : 'pending',
      },
      {
        stage: 3,
        title: 'Preserve original',
        shortTitle: 'SHA-256',
        description: 'Hash and lock unaltered original',
        status: dataset?.sha256 ? 'complete' : 'pending',
      },
      {
        stage: 4,
        title: 'Profile the dataset',
        shortTitle: 'Profile',
        description: 'Measure completeness and distributions',
        status: beforeProfile ? 'complete' : 'pending',
      },
      {
        stage: 5,
        title: 'Validate schema',
        shortTitle: 'Schema',
        description: 'Check column types, bounds, keys',
        status: schema.length > 0 ? 'complete' : 'pending',
      },
      {
        stage: 6,
        title: 'Detect quality issues',
        shortTitle: 'Issues',
        description: 'Classify invalid vs ambiguous values',
        status: beforeProfile ? 'complete' : 'pending',
      },
      {
        stage: 7,
        title: 'Apply safe rules',
        shortTitle: 'Rules',
        description: 'Run explicit versioned rule policy',
        status: hasRun ? 'complete' : 'pending',
      },
      {
        stage: 8,
        title: 'Split rows',
        shortTitle: 'Quarantine',
        description: 'Cleaned vs Quarantine + human review',
        status: hasRun ? (quarantineCount > 0 ? 'attention' : 'complete') : 'pending',
      },
      {
        stage: 9,
        title: 'Audit logs',
        shortTitle: 'Audit',
        description: 'Row-level provenance & repeatability',
        status: auditEvents.length > 0 ? 'complete' : 'pending',
      },
      {
        stage: 10,
        title: 'Download results',
        shortTitle: 'Export',
        description: 'Cleaned, Quarantine, Audit, Report',
        status: hasRun ? 'complete' : 'pending',
      },
    ];
  }, [dataset, beforeProfile, schema, currentRun, quarantineCount, auditEvents.length]);

  return (
    <div className="ambient-canvas min-h-screen flex flex-col">
      {/* Sticky Single-Row Frosted Glass Top Bar */}
      <header className="sticky top-0 z-40 px-4 sm:px-6 pt-3 sm:pt-4 no-print">
        <div className="glass-nav mx-auto max-w-[1380px] rounded-2xl px-4 sm:px-6 py-3 flex items-center justify-between gap-4 sm:gap-8">
          {/* Zone 1: Brand Wordmark (single element) */}
          <button
            type="button"
            onClick={() => setActiveTab('upload')}
            className="font-display text-2xl font-extrabold tracking-tight text-slate-950 dark:text-white cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-teal-500 rounded-md"
          >
            CleanData
          </button>

          {/* Zone 2: Concise single-line navigation links */}
          <nav
            aria-label="Primary workspace navigation"
            className="hidden md:flex items-center gap-1 lg:gap-2 overflow-x-auto"
          >
            {NAV_TABS.map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`rounded-xl px-3.5 py-2 text-sm font-semibold transition-all duration-150 cursor-pointer whitespace-nowrap shrink-0 tabular-nums ${
                    active
                      ? 'bg-teal-600 text-white dark:bg-teal-400 dark:text-slate-950'
                      : 'text-slate-700 dark:text-slate-200 hover:bg-slate-900/8 dark:hover:bg-white/10'
                  }`}
                >
                  {tab.label}
                  {tab.id === 'data' && quarantineCount > 0 ? ` (${quarantineCount})` : ''}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: Top-right Light / Night Mode Toggle */}
          <ThemeToggle isDark={isDark} onToggle={toggleTheme} />
        </div>

        {/* Compact mobile navigation row */}
        <nav
          aria-label="Mobile navigation"
          className="md:hidden glass-nav mx-auto mt-2 max-w-[1380px] rounded-xl p-1.5 flex items-center gap-1 overflow-x-auto"
        >
          {NAV_TABS.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-teal-600 text-white dark:bg-teal-400 dark:text-slate-950'
                    : 'text-slate-700 dark:text-slate-300'
                }`}
              >
                {tab.label}
                {tab.id === 'data' && quarantineCount > 0 ? ` (${quarantineCount})` : ''}
              </button>
            );
          })}
        </nav>
      </header>

      {/* Main Content Container */}
      <main className="flex-1 mx-auto w-full max-w-[1380px] px-4 sm:px-6 py-6 sm:py-8 space-y-6">
        <div className="no-print">
          <PipelineStepper stages={stages} onSelectTab={setActiveTab} />
        </div>

        {activeTab === 'upload' && (
          <UploadStage
            dataset={dataset}
            availableSheets={dataset?.availableSheets || []}
            onUploadFile={handleUploadFile}
            onSelectSheet={handleSelectSheet}
            onLoadSample={handleLoadSample}
            onProceedToProfile={() => setActiveTab('profile')}
            isProcessing={isProcessing}
            uploadError={uploadError}
          />
        )}

        {activeTab === 'profile' && dataset && beforeProfile && afterProfile && (
          <ProfileAndSchemaView
            dataset={dataset}
            beforeProfile={beforeProfile}
            afterProfile={afterProfile}
            schema={schema}
            isDark={isDark}
            onUpdateSchema={handleUpdateSchema}
            onResetSchema={handleResetSchema}
            onRerunPipeline={() => {
              if (rules) {
                void executePipeline(dataset, schema, rules, {
                  notifyText: 'Re-validated schema and refreshed profile.',
                });
              }
            }}
            onProceedToRules={() => setActiveTab('rules')}
          />
        )}

        {activeTab === 'rules' && dataset && rules && (
          <RulesView
            headers={dataset.headers}
            rules={rules}
            latestRun={currentRun}
            onUpdateRules={handleUpdateRules}
            onResetSafeDefaults={handleResetSafeDefaults}
            onRunPipeline={handleRunAndSaveSnapshot}
            onProceedToData={() => setActiveTab('data')}
          />
        )}

        {activeTab === 'data' && dataset && rules && (
          <DataTablesView
            dataset={dataset}
            processedRows={processedRows}
            schema={schema}
            rules={rules}
            onHumanDecision={(rowNum, action, note, edited) => {
              void handleHumanDecision(rowNum, action, note, edited);
            }}
            onInspectLineage={(row) => setLineageRow(row)}
          />
        )}

        {activeTab === 'audit' && (
          <AuditAndCompareView
            auditEvents={auditEvents}
            savedRuns={savedRuns}
            currentRun={currentRun}
            onRerunAndSaveSnapshot={handleRunAndSaveSnapshot}
            onClearHistory={handleClearHistory}
          />
        )}

        {activeTab === 'export' && dataset && currentRun && (
          <ExportReportView
            dataset={dataset}
            run={currentRun}
            processedRows={processedRows}
            auditEvents={auditEvents}
            onNotify={notify}
          />
        )}
      </main>

      {/* Quiet Editorial Footer */}
      <footer className="px-4 sm:px-6 pb-8 pt-2 no-print">
        <div className="mx-auto max-w-[1380px] border-t border-slate-900/10 dark:border-white/10 pt-5 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600 dark:text-slate-400">
          <p className="font-semibold text-slate-800 dark:text-slate-200">
            CleanData · Clean Data. Transparent Decisions. Trustworthy Insights.
          </p>
          <p>
            Public Dataset Cleaning &amp; Provenance Pipeline · All processing stays in your browser
          </p>
        </div>
      </footer>

      {/* Row-Level Lineage Modal */}
      <LineageModal
        row={lineageRow}
        headers={dataset?.headers || []}
        auditEvents={auditEvents}
        onClose={() => setLineageRow(null)}
      />

      {/* Non-Blocking Toast Feedback */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-5 right-5 z-50 glass-nav rounded-2xl px-4 py-3 flex items-center gap-2.5 text-sm font-semibold text-slate-950 dark:text-white max-w-md no-print"
        >
          <CheckCircle2 className="h-4 w-4 text-teal-600 dark:text-teal-400 shrink-0" aria-hidden="true" />
          <span>{toast}</span>
        </div>
      )}
    </div>
  );
}
