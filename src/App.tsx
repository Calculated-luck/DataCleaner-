import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Compass,
  Database,
  FlaskConical,
  Keyboard,
  Search,
} from 'lucide-react';
import { AuditAndCompareView } from './components/AuditAndCompareView';
import { PipelineInspectorDrawer } from './components/PipelineInspectorDrawer';
import { getStoredTheme, setTheme, type ThemeMode } from './utils/themeEngine';
import {
  CommandPalette,
  isEditableEventTarget,
  KeyboardShortcutsModal,
  type PaletteCommand,
} from './components/CommandPalette';
import { DataTablesView } from './components/DataTablesView';
import { ExportReportView } from './components/ExportReportView';
import {
  GuidedTour,
  isTourDismissed,
  setTourDismissed,
} from './components/GuidedTour';
import { HeroOverviewPage } from './components/HeroOverviewPage';
import { LineageModal } from './components/LineageModal';
import { PipelineStepper } from './components/PipelineStepper';
import { LanguageToggle } from './components/LanguageToggle';
import { ProfileAndSchemaView } from './components/ProfileAndSchemaView';
import { RulesView } from './components/RulesView';
import { SessionManagerModal } from './components/SessionManagerModal';
import { ThemeToggle } from './components/ThemeToggle';
import { UploadStage } from './components/UploadStage';
import { useI18n } from './i18n/I18nContext';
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
  RuleRecipePreset,
  WorkspaceTab,
} from './types/pipeline';
import {
  applyMultiColumnRule,
  canRedo as canRedoEditStack,
  canUndo as canUndoEditStack,
  createEditStack,
  getDirtyCount,
  pushAction,
  redoAction,
  undoAction,
  type CellEditAction,
  type EditStackState,
  type MultiColumnRuleDefinition,
  type RuleCreateAction,
} from './utils/editStack';
import { redactValue } from './utils/rulesEngine/piiRedactor';
import { computeDatasetDiff } from './utils/cellDiffEngine';
import {
  createDemoDatasetFile,
  DEMO_DATASETS,
  type DemoDatasetId,
  getDemoDatasetById,
  isDemoDatasetFileName,
} from './utils/demoDatasets';
import { parseBufferSheet, parseSampleCsv } from './utils/fileParser';
import type { RowDensity } from './utils/gridFilterEngine';
import { computeSha256FromText } from './utils/hash';
import {
  buildDefaultRuleConfig,
  clearSavedRuns,
  deleteRulePreset,
  inferSchemaRules,
  ISSUE_CODE_LABEL,
  loadRulePresets,
  loadSavedRuns,
  performBulkReviewAction,
  performRestoreRow,
  performReviewAction,
  profileDataset,
  runCleaningPipeline,
  savePipelineRun,
  saveRulePreset,
} from './utils/pipelineEngine';
import { preserveUploadedFile } from './utils/preserveUploadedFile';
import { validateUploadedFile } from './utils/fileValidation';
import {
  getPipelineWorkerClient,
  isPipelineCancelledError,
  type PipelineProgressEvent,
} from './utils/pipelineWorkerClient';
import { runStartupReconciliation } from './utils/reconcileStorage';
import {
  addSnapshot,
  createSnapshot,
  restoreSnapshot,
  type SnapshotRecord,
} from './utils/snapshotTimeline';
import { buildPipelineVisualizationPayload } from './utils/visualizationSelector';

const NAV_TABS: Array<{ id: WorkspaceTab; label: string }> = [
  { id: 'upload', label: 'Upload' },
  { id: 'profile', label: 'Profile' },
  { id: 'rules', label: 'Rules' },
  { id: 'data', label: 'Data' },
  { id: 'audit', label: 'Audit' },
  { id: 'export', label: 'Export' },
];

export default function App() {
  const { t, formatNumber } = useI18n();
  const [theme, setThemeState] = useState<ThemeMode>(() => getStoredTheme());
  const [isInspectorOpen, setIsInspectorOpen] = useState(false);

  useEffect(() => {
    setTheme(theme);
  }, [theme]);
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('home');
  const [dataset, setDataset] = useState<PreservedDataset | null>(null);
  const [schema, setSchema] = useState<ColumnSchemaRule[]>([]);
  const [rules, setRules] = useState<CleaningRuleConfig | null>(null);
  const [beforeProfile, setBeforeProfile] = useState<DatasetProfile | null>(null);
  const [afterProfile, setAfterProfile] = useState<DatasetProfile | null>(null);
  const [processedRows, setProcessedRows] = useState<ProcessedRow[]>([]);
  const [auditEvents, setAuditEvents] = useState<AuditEvent[]>([]);
  const [currentRun, setCurrentRun] = useState<PipelineRunSummary | null>(null);
  const [savedRuns, setSavedRuns] = useState<PipelineRunSummary[]>(() => loadSavedRuns());
  const [presets, setPresets] = useState<RuleRecipePreset[]>(() => loadRulePresets());
  const [lineageRow, setLineageRow] = useState<ProcessedRow | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [progressEvent, setProgressEvent] = useState<PipelineProgressEvent | null>(null);
  const [activeUploadSizeBytes, setActiveUploadSizeBytes] = useState<number | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [preservationWarning, setPreservationWarning] = useState<string | null>(null);
  const [preservedListVersion, setPreservedListVersion] = useState(0);
  const [toast, setToast] = useState<string | null>(null);
  const activeRunSeqRef = useRef(0);
  const workerClientRef = useRef(getPipelineWorkerClient());
  const [reviewHistory, setReviewHistory] = useState<
    Array<{
      label: string;
      rows: ProcessedRow[];
      auditEvents: AuditEvent[];
      afterProfile: DatasetProfile | null;
      summary: PipelineRunSummary;
    }>
  >([]);
  const [editStack, setEditStack] = useState<EditStackState>(() => createEditStack(50));
  const [rowNotes, setRowNotes] = useState<Record<number, string>>({});
  const [hiddenColumns, setHiddenColumns] = useState<string[]>([]);
  const [rowDensity, setRowDensity] = useState<RowDensity>('comfortable');
  const [snapshots, setSnapshots] = useState<SnapshotRecord[]>([]);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [sessionManagerOpen, setSessionManagerOpen] = useState(false);
  const [tourOpen, setTourOpen] = useState<boolean>(() => !isTourDismissed());
  const [tourStep, setTourStep] = useState(0);
  const [requestedSubTab, setRequestedSubTab] = useState<{
    tab: 'quarantined' | 'cleaned' | 'excluded' | 'original';
    token: number;
  } | null>(null);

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
    setThemeState((prev) => {
      const next: ThemeMode = prev === 'light' ? 'dark' : prev === 'dark' ? 'high-contrast' : 'light';
      setTheme(next);
      return next;
    });
  };

  const executePipeline = useCallback(
    async (
      ds: PreservedDataset,
      activeSchema: ColumnSchemaRule[],
      activeRules: CleaningRuleConfig,
      options?: { saveSnapshot?: boolean; captureBaseline?: boolean; notifyText?: string }
    ) => {
      const result = await runCleaningPipeline(ds, activeSchema, activeRules);
      setBeforeProfile(result.beforeProfile);
      setAfterProfile(result.afterProfile);
      setProcessedRows(result.processedRows);
      setAuditEvents(result.auditEvents);
      setCurrentRun(result.summary);
      setReviewHistory([]);
      setEditStack(createEditStack(50));
      if (options?.captureBaseline) {
        const diff = computeDatasetDiff(ds.rows, result.processedRows, ds.headers, {
          idColumn: activeRules.primaryKeyColumn,
        });
        const changedCellCount =
          diff.totalModifiedCells + diff.totalClearedCells + diff.totalFilledCells;
        const baseline = createSnapshot({
          label: `Baseline (${ds.sheetName || ds.fileName})`,
          rules: activeRules,
          schema: activeSchema,
          processedRows: result.processedRows,
          auditEvents: result.auditEvents,
          afterProfile: result.afterProfile,
          summary: result.summary,
          changedCellCount,
          rowNotes: {},
        });
        setSnapshots([baseline]);
        setRowNotes({});
        setHiddenColumns([]);
      }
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
      await executePipeline(ds, inferred, defaultRules, {
        saveSnapshot: false,
        captureBaseline: true,
      });
      void runStartupReconciliation();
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
        captureBaseline: true,
        notifyText: `Loaded "${sample.title}" (${ds.rows.length} rows) with SHA-256 hash.`,
      });
    } finally {
      setIsProcessing(false);
    }
  };

  const handlePasteCsv = async (csvText: string, fileName: string) => {
    setUploadError(null);
    setIsProcessing(true);
    workbookBufferRef.current = null;
    try {
      const ds = await parseSampleCsv(csvText, fileName, 'Pasted CSV');
      if (!ds.validation.valid) {
        setUploadError(
          ds.validation.checks
            .filter((c) => !c.passed)
            .map((c) => `${c.name}: ${c.detail}`)
            .join(' · ')
        );
        return;
      }
      const inferred = inferSchemaRules(ds.headers, ds.rows);
      const defaultRules = buildDefaultRuleConfig(inferred);
      setDataset(ds);
      setSchema(inferred);
      setRules(defaultRules);
      await executePipeline(ds, inferred, defaultRules, {
        saveSnapshot: true,
        captureBaseline: true,
        notifyText: `Loaded pasted dataset "${fileName}" (${ds.rows.length} rows).`,
      });
    } finally {
      setIsProcessing(false);
    }
  };

  const handleCancelProcessing = useCallback(() => {
    activeRunSeqRef.current += 1;
    const cancelled = workerClientRef.current.cancelActiveRun();
    setIsProcessing(false);
    setActiveUploadSizeBytes(null);
    if (!cancelled) {
      setProgressEvent({
        runId: `cancel-${Date.now()}`,
        stage: 'cancelled',
        percent: 0,
        processedRows: 0,
        totalRows: 0,
        elapsedMs: 0,
        message: 'Processing cancelled. Previous dataset remains intact.',
      });
    }
    notify('Processing cancelled. Previous dataset remains intact.');
  }, [notify]);

  const handleUploadFile = async (file: File) => {
    const seq = ++activeRunSeqRef.current;
    const startedAt = performance.now();
    const isStale = () => activeRunSeqRef.current !== seq;

    setUploadError(null);
    setPreservationWarning(null);
    setIsProcessing(true);
    setActiveUploadSizeBytes(file.size);
    setProgressEvent({
      runId: `upload-${seq}`,
      stage: 'validating',
      percent: 5,
      processedRows: 0,
      totalRows: 0,
      elapsedMs: 0,
      message: `Validating ${file.name}…`,
    });

    try {
      // Short-circuit invalid/oversized files (> 25 MB) before transferring to worker
      const preflight = await validateUploadedFile(file);
      if (isStale()) return;

      if (!preflight.outcome.valid || !preflight.buffer) {
        setUploadError(
          preflight.outcome.checks
            .filter((c) => !c.passed)
            .map((c) => `${c.name}: ${c.detail}`)
            .join(' · ')
        );
        setProgressEvent(null);
        return;
      }

      const client = workerClientRef.current;
      const parsed = await client.parseFileBuffer(
        preflight.buffer,
        { name: file.name, size: file.size, type: file.type },
        {
          onProgress: (evt) => {
            if (!isStale()) setProgressEvent(evt);
          },
        }
      );
      if (isStale()) return;

      if (!parsed.validation.valid) {
        setUploadError(
          parsed.validation.checks
            .filter((c) => !c.passed)
            .map((c) => `${c.name}: ${c.detail}`)
            .join(' · ')
        );
        setProgressEvent(null);
        return;
      }

      // Preserve the exact original Blob in IndexedDB ONLY after validation passes
      setProgressEvent({
        runId: `preserve-${seq}`,
        stage: 'preserving',
        percent: 60,
        processedRows: parsed.rows.length,
        totalRows: parsed.rows.length,
        elapsedMs: Math.round(performance.now() - startedAt),
        message: 'Preserving unaltered original in browser storage…',
      });

      let preserveNote = 'original preserved in browser storage';
      let warningText: string | null = null;
      try {
        const preserved = await preserveUploadedFile(file, {
          sanitizedName: parsed.fileName,
          extension: parsed.extension,
          mimeType: file.type,
          checksumSha256: parsed.sha256,
        });
        if (isStale()) return;
        setPreservedListVersion((v) => v + 1);
        preserveNote = preserved.deduplicated
          ? 'identical original already preserved (no duplicate copy written)'
          : 'original preserved & checksum-verified in browser storage';
      } catch (err) {
        if (isStale()) return;
        warningText =
          err instanceof Error
            ? err.message
            : 'Browser storage is unavailable or full. Cleaning continued, but the original file was not saved.';
        setPreservationWarning(warningText);
        preserveNote = 'warning: original could not be saved locally';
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

      // Profile & execute cleaning rules off the main thread in the Web Worker (or fallback)
      const workerResult = await client.runPipeline(ds, {
        onProgress: (evt) => {
          if (!isStale()) setProgressEvent(evt);
        },
      });
      if (isStale()) return;

      // Commit state atomically ONLY after worker completes without cancellation
      if (parsed.workbookBuffer) {
        workbookBufferRef.current = {
          buffer: parsed.workbookBuffer,
          fileName: parsed.fileName,
          extension: parsed.extension,
          sizeBytes: parsed.sizeBytes,
          sha256: parsed.sha256,
        };
      }

      const diff = computeDatasetDiff(ds.rows, workerResult.output.processedRows, ds.headers, {
        idColumn: workerResult.rules.primaryKeyColumn,
      });
      const changedCellCount =
        diff.totalModifiedCells + diff.totalClearedCells + diff.totalFilledCells;
      const baseline = createSnapshot({
        label: `Baseline (${ds.sheetName || ds.fileName})`,
        rules: workerResult.rules,
        schema: workerResult.schema,
        processedRows: workerResult.output.processedRows,
        auditEvents: workerResult.output.auditEvents,
        afterProfile: workerResult.output.afterProfile,
        summary: workerResult.output.summary,
        changedCellCount,
        rowNotes: {},
      });

      setDataset(ds);
      setSchema(workerResult.schema);
      setRules(workerResult.rules);
      setBeforeProfile(workerResult.output.beforeProfile);
      setAfterProfile(workerResult.output.afterProfile);
      setProcessedRows(workerResult.output.processedRows);
      setAuditEvents(workerResult.output.auditEvents);
      setCurrentRun(workerResult.output.summary);
      setReviewHistory([]);
      setEditStack(createEditStack(50));
      setSnapshots([baseline]);
      setRowNotes({});
      setHiddenColumns([]);
      setSavedRuns(savePipelineRun(workerResult.output.summary));

      const warnSuffix =
        parsed.parseWarnings && parsed.parseWarnings.length > 0
          ? ` (${parsed.parseWarnings.join(' ')})`
          : '';
      notify(`Uploaded ${ds.fileName} (${ds.rows.length} rows) — ${preserveNote}.${warnSuffix}`);
    } catch (err) {
      if (isStale() || isPipelineCancelledError(err)) {
        return;
      }
      setProgressEvent(null);
      setUploadError(
        err instanceof Error
          ? `Could not parse file: ${err.message}`
          : 'Could not read this file. Please upload a valid CSV, XLSX, XLS, TSV, JSON, or NDJSON file.'
      );
    } finally {
      if (!isStale()) {
        setIsProcessing(false);
        setActiveUploadSizeBytes(null);
      }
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
        captureBaseline: true,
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

  const commitReviewState = async (
    nextRows: ProcessedRow[],
    nextEvents: AuditEvent[],
    undoLabel: string
  ) => {
    if (!dataset || !rules || !currentRun) return;

    setReviewHistory((prev) =>
      [
        ...prev,
        {
          label: undoLabel,
          rows: processedRows,
          auditEvents,
          afterProfile,
          summary: currentRun,
        },
      ].slice(-25)
    );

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
        rows: nextRows.map((r) => ({ s: r.sourceRow, st: r.status, cv: r.cleanedValues, rc: r.reasonCodes })),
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
  };

  const handleUndoReviewAction = useCallback(() => {
    if (reviewHistory.length === 0) return;
    const last = reviewHistory[reviewHistory.length - 1];
    setReviewHistory((prev) => prev.slice(0, -1));
    setProcessedRows(last.rows);
    setAuditEvents(last.auditEvents);
    setAfterProfile(last.afterProfile);
    setCurrentRun(last.summary);
    notify(`Undid: ${last.label}.`);
  }, [reviewHistory, notify]);

  const handleCellEdit = useCallback(
    (sourceRow: number, column: string, newValue: string, oldValue: string) => {
      if (newValue === oldValue) return;
      const targetRow = processedRows.find((r) => r.sourceRow === sourceRow);
      if (!targetRow) return;

      const timestamp = new Date().toISOString();
      const action: CellEditAction = {
        type: 'cell_edit',
        id: `edit-${Date.now()}-${sourceRow}-${column}`,
        timestamp,
        sourceRow,
        column,
        beforeValue: oldValue,
        afterValue: newValue,
        description: `Edit Row #${sourceRow} [${column}]`,
      };

      setEditStack((prev) => pushAction(prev, action));

      const nextRows = processedRows.map((r) => {
        if (r.sourceRow === sourceRow) {
          return {
            ...r,
            status: r.status === 'cleaned' ? ('approved_override' as const) : r.status,
            cleanedValues: {
              ...r.cleanedValues,
              [column]: newValue,
            },
            humanDecision: {
              action: 'correct' as const,
              note: `Inline edit: [${column}] changed from "${oldValue}" to "${newValue}"`,
              timestamp,
              previousValues: { ...r.cleanedValues },
            },
          };
        }
        return r;
      });

      const newAuditEvent: AuditEvent = {
        id: `AUDIT-EDIT-${Date.now()}-${sourceRow}-${column}`,
        timestamp,
        sourceRow,
        column,
        ruleId: 'INLINE_CELL_EDIT',
        ruleVersion: 'v1.0.0',
        actor: 'human-review',
        action: 'HUMAN_CORRECT',
        beforeValue: redactValue(oldValue, column).value,
        afterValue: redactValue(newValue, column).value,
        reason: `Inline cell edit: ${column}`,
        statusAfter: targetRow.status === 'cleaned' ? 'approved_override' : targetRow.status,
      };

      const nextEvents = [...auditEvents, newAuditEvent];
      setProcessedRows(nextRows);
      setAuditEvents(nextEvents);

      if (dataset && rules) {
        const cleanedActive = nextRows.filter(
          (r) => r.status === 'cleaned' || r.status === 'approved_override'
        );
        const nextAfterProfile = profileDataset(
          dataset.headers,
          cleanedActive.map((r) => r.cleanedValues),
          schema,
          rules
        );
        setAfterProfile(nextAfterProfile);
        if (currentRun) {
          setCurrentRun({
            ...currentRun,
            cleanedCount: nextRows.filter((r) => r.status === 'cleaned').length,
            overrideCount: nextRows.filter((r) => r.status === 'approved_override').length,
            auditEventCount: nextEvents.length,
            afterCompletenessPct: nextAfterProfile.completenessPct,
          });
        }
      }

      notify(`Updated Row #${sourceRow} [${column}].`);
    },
    [processedRows, auditEvents, dataset, rules, schema, currentRun, notify]
  );

  const handleApplyMultiColumnRule = useCallback(
    (rule: MultiColumnRuleDefinition) => {
      if (!dataset || !rules || processedRows.length === 0) return;

      const result = applyMultiColumnRule(processedRows, rule);
      if (result.affectedRowCount === 0) {
        notify(`Multi-column rule "${rule.name}" had no matches.`);
        return;
      }

      const action: RuleCreateAction = {
        type: 'rule_create',
        id: `rule-create-${Date.now()}-${rule.id}`,
        timestamp: new Date().toISOString(),
        rule,
        affectedRowCount: result.affectedRowCount,
        description: `Applied rule: ${rule.name}`,
        previousRows: processedRows,
        previousAuditEvents: auditEvents,
      };

      setEditStack((prev) => pushAction(prev, action));
      setProcessedRows(result.updatedRows);
      const nextEvents = [...auditEvents, ...result.auditEvents];
      setAuditEvents(nextEvents);

      const cleanedActive = result.updatedRows.filter(
        (r) => r.status === 'cleaned' || r.status === 'approved_override'
      );
      const nextAfterProfile = profileDataset(
        dataset.headers,
        cleanedActive.map((r) => r.cleanedValues),
        schema,
        rules
      );
      setAfterProfile(nextAfterProfile);

      if (currentRun) {
        setCurrentRun({
          ...currentRun,
          cleanedCount: result.updatedRows.filter((r) => r.status === 'cleaned').length,
          quarantinedCount: result.updatedRows.filter((r) => r.status === 'quarantined').length,
          overrideCount: result.updatedRows.filter((r) => r.status === 'approved_override').length,
          auditEventCount: nextEvents.length,
          afterCompletenessPct: nextAfterProfile.completenessPct,
        });
      }

      notify(`Applied rule "${rule.name}" (${result.affectedRowCount} rows affected).`);
    },
    [dataset, rules, processedRows, auditEvents, schema, currentRun, notify]
  );

  const handleUndo = useCallback(() => {
    if (canUndoEditStack(editStack)) {
      const { nextState, action } = undoAction(editStack);
      if (!action) return;
      setEditStack(nextState);

      if (action.type === 'cell_edit') {
        const nextRows = processedRows.map((r) => {
          if (r.sourceRow === action.sourceRow) {
            return {
              ...r,
              cleanedValues: {
                ...r.cleanedValues,
                [action.column]: action.beforeValue,
              },
            };
          }
          return r;
        });
        setProcessedRows(nextRows);

        if (dataset && rules) {
          const cleanedActive = nextRows.filter(
            (r) => r.status === 'cleaned' || r.status === 'approved_override'
          );
          const nextAfterProfile = profileDataset(
            dataset.headers,
            cleanedActive.map((r) => r.cleanedValues),
            schema,
            rules
          );
          setAfterProfile(nextAfterProfile);
        }
        notify(`Undid edit on Row #${action.sourceRow} [${action.column}].`);
      } else if (action.type === 'rule_create') {
        if (action.previousRows) {
          setProcessedRows(action.previousRows);
          if (action.previousAuditEvents) {
            setAuditEvents(action.previousAuditEvents);
          }
          if (dataset && rules) {
            const cleanedActive = action.previousRows.filter(
              (r) => r.status === 'cleaned' || r.status === 'approved_override'
            );
            const nextAfterProfile = profileDataset(
              dataset.headers,
              cleanedActive.map((r) => r.cleanedValues),
              schema,
              rules
            );
            setAfterProfile(nextAfterProfile);
          }
        }
        notify(`Undid rule "${action.rule.name}".`);
      }
      return;
    }

    if (reviewHistory.length > 0) {
      handleUndoReviewAction();
    }
  }, [editStack, processedRows, dataset, rules, schema, notify, reviewHistory, handleUndoReviewAction]);

  const handleRedo = useCallback(() => {
    if (!canRedoEditStack(editStack)) return;
    const { nextState, action } = redoAction(editStack);
    if (!action) return;
    setEditStack(nextState);

    if (action.type === 'cell_edit') {
      const nextRows = processedRows.map((r) => {
        if (r.sourceRow === action.sourceRow) {
          return {
            ...r,
            cleanedValues: {
              ...r.cleanedValues,
              [action.column]: action.afterValue,
            },
          };
        }
        return r;
      });
      setProcessedRows(nextRows);

      if (dataset && rules) {
        const cleanedActive = nextRows.filter(
          (r) => r.status === 'cleaned' || r.status === 'approved_override'
        );
        const nextAfterProfile = profileDataset(
          dataset.headers,
          cleanedActive.map((r) => r.cleanedValues),
          schema,
          rules
        );
        setAfterProfile(nextAfterProfile);
      }
      notify(`Redid edit on Row #${action.sourceRow} [${action.column}].`);
    } else if (action.type === 'rule_create') {
      const result = applyMultiColumnRule(processedRows, action.rule);
      setProcessedRows(result.updatedRows);
      setAuditEvents((prev) => [...prev, ...result.auditEvents]);

      if (dataset && rules) {
        const cleanedActive = result.updatedRows.filter(
          (r) => r.status === 'cleaned' || r.status === 'approved_override'
        );
        const nextAfterProfile = profileDataset(
          dataset.headers,
          cleanedActive.map((r) => r.cleanedValues),
          schema,
          rules
        );
        setAfterProfile(nextAfterProfile);
      }
      notify(`Redid rule "${action.rule.name}".`);
    }
  }, [editStack, processedRows, dataset, rules, schema, notify]);

  const handleHumanDecision = async (
    sourceRow: number,
    action: HumanActionType,
    note: string,
    editedValues: Record<string, string> | null
  ) => {
    if (!dataset || !rules || !currentRun) return;
    const result = performReviewAction(
      processedRows,
      sourceRow,
      action,
      note,
      editedValues,
      dataset.headers,
      schema,
      rules
    );

    if (result.rejected) {
      notify(`Keep blocked on Row #${sourceRow}: ${result.rejectionReason}`);
      return;
    }

    const undoLabel =
      action === 'correct'
        ? `Edit row #${sourceRow}`
        : action === 'keep_as_is'
        ? `Keep row #${sourceRow}`
        : `Exclude row #${sourceRow}`;

    await commitReviewState(result.rows, [...auditEvents, ...result.newEvents], undoLabel);

    const releasedNote =
      result.releasedDuplicateRows.length > 0
        ? ` Released duplicate row${result.releasedDuplicateRows.length === 1 ? '' : 's'} #${result.releasedDuplicateRows.join(', #')} to Cleaned.`
        : '';

    if (action === 'correct') {
      if (result.targetRowAfter.status === 'quarantined') {
        const remainingLabels = result.targetRowAfter.reasonCodes
          .map((c) => ISSUE_CODE_LABEL[c] || c)
          .join(', ');
        notify(`Row #${sourceRow} updated, stayed in Quarantine (${remainingLabels}).${releasedNote}`);
      } else {
        notify(`Row #${sourceRow} passed validation and moved to Cleaned.${releasedNote}`);
      }
    } else if (action === 'keep_as_is') {
      notify(`Row #${sourceRow} warning confirmed and moved to Cleaned.${releasedNote}`);
    } else {
      notify(`Row #${sourceRow} moved to Excluded with reason.${releasedNote}`);
    }
  };

  const handleBulkHumanDecision = async (
    sourceRows: number[],
    action: 'keep_as_is' | 'exclude' | 'apply_suggestions',
    note?: string
  ) => {
    if (!dataset || !rules || !currentRun || sourceRows.length === 0) return;
    const result = performBulkReviewAction(
      processedRows,
      sourceRows,
      action,
      dataset.headers,
      schema,
      rules,
      note
    );

    if (result.touchedCount === 0) {
      if (action === 'keep_as_is') {
        notify('No visible rows can be kept unchanged — fix blocking errors or choose ambiguous date formats first.');
      }
      return;
    }

    const undoLabel =
      action === 'apply_suggestions'
        ? `Apply fixes (${result.touchedCount} rows)`
        : action === 'keep_as_is'
        ? `Keep warnings (${result.touchedCount} rows)`
        : `Exclude (${result.touchedCount} rows)`;

    await commitReviewState(result.rows, [...auditEvents, ...result.newEvents], undoLabel);

    const skippedNote = result.skippedCount > 0 ? ` (${result.skippedCount} skipped)` : '';
    const releasedNote =
      result.releasedDuplicateRows.length > 0
        ? ` Released duplicate row${result.releasedDuplicateRows.length === 1 ? '' : 's'} #${result.releasedDuplicateRows.join(', #')}.`
        : '';
    notify(
      `Updated ${result.touchedCount} row${result.touchedCount === 1 ? '' : 's'}${skippedNote}.${releasedNote}`
    );
  };

  const handleRestoreRow = async (sourceRow: number) => {
    if (!dataset || !rules || !currentRun) return;
    const result = performRestoreRow(processedRows, sourceRow, dataset.headers, schema, rules);
    await commitReviewState(
      result.rows,
      [...auditEvents, ...result.newEvents],
      `Restore row #${sourceRow}`
    );
    notify(
      result.targetRowAfter.status === 'cleaned'
        ? `Restored row #${sourceRow} — passed validation and moved to Cleaned.`
        : `Restored row #${sourceRow} to Quarantine and re-checked all rows.`
    );
  };

  const handleSavePreset = (name: string) => {
    if (!rules) return;
    const preset: RuleRecipePreset = {
      id: `preset-${Date.now().toString(36)}`,
      name,
      savedAt: new Date().toISOString(),
      rules: { ...rules },
      schema: schema.map((s) => ({ ...s })),
    };
    setPresets(saveRulePreset(preset));
    notify(`Saved preset "${name}".`);
  };

  const handleLoadPreset = (preset: RuleRecipePreset) => {
    if (!dataset) return;
    const nextSchema =
      preset.schema && preset.schema.length > 0 && preset.schema.every((p) => dataset.headers.includes(p.column))
        ? preset.schema
        : schema;
    setRules(preset.rules);
    setSchema(nextSchema);
    void executePipeline(dataset, nextSchema, preset.rules, {
      saveSnapshot: true,
      notifyText: `Applied recipe "${preset.name}".`,
    });
  };

  const handleDeletePreset = (id: string) => {
    setPresets(deleteRulePreset(id));
    notify('Deleted saved preset.');
  };

  const handleImportRecipeJson = (preset: RuleRecipePreset) => {
    if (!dataset) return;
    setPresets(saveRulePreset(preset));
    setRules(preset.rules);
    void executePipeline(dataset, schema, preset.rules, {
      saveSnapshot: true,
      notifyText: `Imported & applied recipe "${preset.name}".`,
    });
  };

  const handleClearHistory = () => {
    clearSavedRuns();
    setSavedRuns([]);
    notify('Cleared saved snapshot history.');
  };

  const datasetDiff = useMemo(
    () =>
      computeDatasetDiff(dataset?.rows, processedRows, dataset?.headers, {
        idColumn: rules?.primaryKeyColumn,
      }),
    [dataset?.rows, dataset?.headers, processedRows, rules?.primaryKeyColumn]
  );

  const totalChangedCells =
    datasetDiff.totalModifiedCells + datasetDiff.totalClearedCells + datasetDiff.totalFilledCells;

  const handleSaveRowNote = useCallback((sourceRow: number, text: string) => {
    const trimmed = text.trim();
    setRowNotes((prev) => {
      if (!trimmed) {
        const next = { ...prev };
        delete next[sourceRow];
        return next;
      }
      return { ...prev, [sourceRow]: trimmed };
    });
  }, []);

  const handleDeleteRowNote = useCallback((sourceRow: number) => {
    setRowNotes((prev) => {
      if (!(sourceRow in prev)) return prev;
      const next = { ...prev };
      delete next[sourceRow];
      return next;
    });
  }, []);

  const handleToggleColumnVisibility = useCallback((column: string) => {
    setHiddenColumns((prev) =>
      prev.includes(column) ? prev.filter((c) => c !== column) : [...prev, column]
    );
  }, []);

  const handleShowAllColumns = useCallback(() => {
    setHiddenColumns([]);
  }, []);

  const handleSaveCheckpoint = useCallback(
    (label: string) => {
      if (!rules) return;
      const snapshot = createSnapshot({
        label,
        rules,
        schema,
        processedRows,
        auditEvents,
        afterProfile,
        summary: currentRun,
        changedCellCount: totalChangedCells,
        rowNotes,
      });
      setSnapshots((prev) => addSnapshot(prev, snapshot));
      notify(`Saved checkpoint "${snapshot.label}".`);
    },
    [rules, schema, processedRows, auditEvents, afterProfile, currentRun, totalChangedCells, rowNotes, notify]
  );

  const handleRestoreSnapshot = useCallback(
    (id: string) => {
      const restored = restoreSnapshot(snapshots, id);
      if (!restored) {
        notify('Checkpoint could not be restored.');
        return;
      }
      setRules(restored.rules);
      setSchema(restored.schema);
      setProcessedRows(restored.processedRows);
      setAuditEvents(restored.auditEvents);
      setAfterProfile(restored.afterProfile);
      setCurrentRun(restored.summary);
      setRowNotes(restored.rowNotes);
      setReviewHistory([]);
      setEditStack(createEditStack(50));
      notify(`Restored checkpoint "${restored.label}".`);
    },
    [snapshots, notify]
  );

  const rowSplitCounts = useMemo(
    () => ({
      cleaned: processedRows.filter((r) => r.status === 'cleaned').length,
      override: processedRows.filter((r) => r.status === 'approved_override').length,
      quarantined: processedRows.filter((r) => r.status === 'quarantined').length,
      excluded: processedRows.filter((r) => r.status === 'excluded').length,
    }),
    [processedRows]
  );

  const visualizationPayload = useMemo(() => {
    const previousRun =
      currentRun
        ? savedRuns.find((r) => r.runId !== currentRun.runId) ?? null
        : savedRuns[1] ?? null;
    return buildPipelineVisualizationPayload({
      rawRows: dataset?.rows,
      processedRows,
      activeRules: rules,
      beforeProfile,
      afterProfile,
      checksumSha256: dataset?.sha256,
      latestRun: currentRun ?? savedRuns[0] ?? null,
      previousRun,
      isLoading: isProcessing,
      headers: dataset?.headers,
    });
  }, [dataset, processedRows, rules, beforeProfile, afterProfile, currentRun, savedRuns, isProcessing]);

  const quarantineCount = rowSplitCounts.quarantined;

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

  const handleLoadDemoDataset = useCallback(
    (id: DemoDatasetId) => {
      const def = getDemoDatasetById(id);
      if (!def) return;
      const file = createDemoDatasetFile(def);
      setActiveTab('upload');
      void handleUploadFile(file);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const handleStartTour = useCallback(() => {
    setTourDismissed(false);
    setTourStep(0);
    setTourOpen(true);
    setActiveTab('upload');
  }, []);

  const handleCloseTour = useCallback((markDismissed: boolean) => {
    setTourOpen(false);
    if (markDismissed) {
      setTourDismissed(true);
    }
  }, []);

  const handleSwitchScope = useCallback(
    (tab: 'original' | 'cleaned' | 'quarantined') => {
      setActiveTab('data');
      setRequestedSubTab({ tab, token: Date.now() });
    },
    []
  );

  const handleUndoRef = useRef(handleUndo);
  handleUndoRef.current = handleUndo;
  const handleRedoRef = useRef(handleRedo);
  handleRedoRef.current = handleRedo;

  useEffect(() => {
    const onGlobalKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setShortcutsOpen(false);
        setSessionManagerOpen(false);
        setPaletteOpen((prev) => !prev);
        return;
      }

      if (
        e.key === '?' &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !isEditableEventTarget(e.target)
      ) {
        e.preventDefault();
        setPaletteOpen(false);
        setShortcutsOpen((prev) => !prev);
        return;
      }

      if (!isEditableEventTarget(e.target)) {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
          if (e.shiftKey) {
            e.preventDefault();
            handleRedoRef.current();
          } else {
            e.preventDefault();
            handleUndoRef.current();
          }
          return;
        }
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
          e.preventDefault();
          handleRedoRef.current();
          return;
        }
      }
    };
    window.addEventListener('keydown', onGlobalKeyDown);
    return () => window.removeEventListener('keydown', onGlobalKeyDown);
  }, []);

  const paletteCommands = useMemo<PaletteCommand[]>(() => {
    const hasDataset = Boolean(dataset);
    const hasRun = Boolean(dataset && currentRun);
    return [
      {
        id: 'nav-home',
        title: 'Go to Home Overview',
        description: 'View live before-and-after summary and pillars',
        category: 'Navigate',
        onExecute: () => setActiveTab('home'),
      },
      {
        id: 'nav-upload',
        title: 'Go to Upload & Preserve',
        description: 'Upload files, paste CSV, or pick a demo dataset',
        category: 'Navigate',
        onExecute: () => setActiveTab('upload'),
      },
      {
        id: 'nav-profile',
        title: 'Go to Profile & Schema',
        description: 'Inspect column health, types, and schema rules',
        category: 'Navigate',
        disabled: !hasDataset,
        disabledReason: 'Load a dataset first',
        onExecute: () => setActiveTab('profile'),
      },
      {
        id: 'nav-rules',
        title: 'Go to Rules & Recipes',
        description: 'Edit cleaning rules and import/export recipe bundles',
        category: 'Navigate',
        disabled: !hasDataset,
        disabledReason: 'Load a dataset first',
        onExecute: () => setActiveTab('rules'),
      },
      {
        id: 'nav-data',
        title: 'Go to Data Tables',
        description: 'Inspect cleaned, quarantined, excluded, and original rows',
        category: 'Navigate',
        disabled: !hasDataset,
        disabledReason: 'Load a dataset first',
        onExecute: () => setActiveTab('data'),
      },
      {
        id: 'nav-audit',
        title: 'Go to Audit & Compare',
        description: 'Review event log, snapshots, and run history',
        category: 'Navigate',
        onExecute: () => setActiveTab('audit'),
      },
      {
        id: 'nav-export',
        title: 'Jump to Exports & Verification',
        description: 'Download formula-safe outputs, manifest, and HTML report',
        category: 'Navigate',
        disabled: !hasRun,
        disabledReason: 'Run the cleaning pipeline first',
        onExecute: () => setActiveTab('export'),
      },
      {
        id: 'scope-original',
        title: 'View Original Preserved Rows',
        description: 'Switch data table to unaltered source rows',
        category: 'Dataset Scope',
        keywords: ['raw', 'source', 'immutable'],
        disabled: !hasDataset,
        disabledReason: 'Load a dataset first',
        onExecute: () => handleSwitchScope('original'),
      },
      {
        id: 'scope-cleaned',
        title: 'View Cleaned Rows',
        description: 'Switch data table to cleaned output rows',
        category: 'Dataset Scope',
        keywords: ['clean', 'valid', 'output'],
        disabled: !hasDataset,
        disabledReason: 'Load a dataset first',
        onExecute: () => handleSwitchScope('cleaned'),
      },
      {
        id: 'scope-quarantined',
        title: 'View Quarantined Rows',
        description: `Review flagged rows (${quarantineCount} active)`,
        category: 'Dataset Scope',
        keywords: ['issues', 'errors', 'review', 'flagged'],
        disabled: !hasDataset,
        disabledReason: 'Load a dataset first',
        onExecute: () => handleSwitchScope('quarantined'),
      },
      ...DEMO_DATASETS.map((demo) => ({
        id: `demo-${demo.id}`,
        title: `Load Demo: ${demo.title}`,
        description: `${demo.expectedRows} synthetic rows · ${demo.badgeText}`,
        category: 'Demo Data' as const,
        keywords: ['synthetic', 'sample', 'demo', demo.shortLabel],
        onExecute: () => handleLoadDemoDataset(demo.id),
      })),
      {
        id: 'action-run-clean',
        title: 'Run Safe Cleaning',
        description: 'Re-run cleaning rules and save a new snapshot',
        category: 'Actions',
        keywords: ['execute', 'pipeline', 'snapshot'],
        disabled: !hasDataset || !rules || isProcessing,
        disabledReason: isProcessing ? 'Processing already running' : 'Load a dataset first',
        onExecute: handleRunAndSaveSnapshot,
      },
      {
        id: 'action-undo',
        title: 'Undo last edit or rule',
        description: canUndoEditStack(editStack)
          ? `Revert: ${editStack.past[editStack.past.length - 1]?.description || 'last edit'}`
          : reviewHistory.length > 0
          ? `Revert: ${reviewHistory[reviewHistory.length - 1]?.label}`
          : 'No actions to undo',
        category: 'Actions',
        shortcut: 'Ctrl+Z',
        keywords: ['undo', 'revert', 'history', 'rollback'],
        disabled: !canUndoEditStack(editStack) && reviewHistory.length === 0,
        disabledReason: 'No actions to undo yet',
        onExecute: handleUndo,
      },
      {
        id: 'action-redo',
        title: 'Redo undone action',
        description: canRedoEditStack(editStack)
          ? `Re-apply: ${editStack.future[0]?.description || 'next action'}`
          : 'No actions to redo',
        category: 'Actions',
        shortcut: 'Ctrl+Y',
        keywords: ['redo', 'repeat', 'history'],
        disabled: !canRedoEditStack(editStack),
        disabledReason: 'No actions to redo yet',
        onExecute: handleRedo,
      },
      {
        id: 'workspace-sessions',
        title: 'Open Local Session Manager',
        description: 'Resume or delete preserved IndexedDB files and manage cache',
        category: 'Workspace',
        keywords: ['storage', 'indexeddb', 'cache', 'resume', 'reconcile'],
        onExecute: () => setSessionManagerOpen(true),
      },
      {
        id: 'workspace-tour',
        title: 'Start Guided Walkthrough',
        description: '5-step interactive overview of the cleaning pipeline',
        category: 'Workspace',
        keywords: ['help', 'onboarding', 'guide', 'walkthrough'],
        onExecute: handleStartTour,
      },
      {
        id: 'workspace-shortcuts',
        title: 'Keyboard Shortcuts Cheat Sheet',
        description: 'View global, palette, and table navigation shortcuts',
        category: 'Workspace',
        shortcut: '?',
        keywords: ['keys', 'hotkeys', 'help'],
        onExecute: () => setShortcutsOpen(true),
      },
    ];
  }, [
    dataset,
    currentRun,
    rules,
    isProcessing,
    quarantineCount,
    reviewHistory,
    editStack,
    handleSwitchScope,
    handleLoadDemoDataset,
    handleRunAndSaveSnapshot,
    handleUndo,
    handleRedo,
    handleStartTour,
  ]);

  const isActiveDemoDataset = isDemoDatasetFileName(dataset?.fileName);

  return (
    <div className="ambient-canvas isolate min-h-screen flex flex-col">
      {/* WCAG AA Skip Link */}
      <a href="#main-content" className="skip-link no-print">
        {t('a11y.skipToMain')}
      </a>

      {/* Sticky Single-Row Top Bar */}
      <header className="sticky top-0 z-40 px-4 sm:px-6 pt-3 sm:pt-4 no-print">
        <div className="glass-nav mx-auto max-w-[1380px] rounded-2xl px-4 sm:px-6 py-3 flex items-center justify-between gap-3 sm:gap-6">
          {/* Zone 1: Brand Wordmark (single element) */}
          <button
            type="button"
            onClick={() => setActiveTab('home')}
            className="font-display text-2xl sm:text-[1.75rem] font-extrabold tracking-tight text-text cursor-pointer whitespace-nowrap shrink-0 rounded-md"
          >
            Clean<span className="prism-text">Data</span>
          </button>

          {/* Zone 2: Concise single-line navigation links */}
          <nav
            aria-label={t('a11y.primaryNav')}
            className="hidden md:flex items-center gap-1 lg:gap-1.5 overflow-visible"
          >
            {NAV_TABS.map((tab) => {
              const active = activeTab === tab.id;
              const localizedLabel = t(`nav.${tab.id}` as const);
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  aria-current={active ? 'page' : undefined}
                  className={`rounded-xl px-3.5 py-2 text-sm font-bold transition-all duration-150 cursor-pointer whitespace-nowrap shrink-0 tabular-nums ${
                    active
                      ? 'bg-primary text-on-primary shadow-sm'
                      : 'text-text-muted hover:text-text hover:bg-surface'
                  }`}
                >
                  {localizedLabel}
                  {tab.id === 'data' && quarantineCount > 0 ? ` (${formatNumber(quarantineCount)})` : ''}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: Language, Quick Power-User Actions & Theme Toggle */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <LanguageToggle />
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              aria-label={t('header.commandsAria')}
              title={`${t('header.commands')} (Ctrl+K / Cmd+K)`}
              className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-surface hover:bg-surface-strong px-2.5 sm:px-3 py-2 text-xs font-bold text-text-muted hover:text-text transition-colors cursor-pointer whitespace-nowrap"
            >
              <Search className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="hidden lg:inline">{t('header.commands')}</span>
              <kbd className="hidden xl:inline rounded border border-border px-1 py-0.5 text-[10px] font-mono">
                ⌘K
              </kbd>
            </button>
            <button
              type="button"
              onClick={() => setSessionManagerOpen(true)}
              aria-label={t('header.sessionsAria')}
              title={t('header.sessions')}
              className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-surface hover:bg-surface-strong px-2.5 py-2 text-xs font-bold text-text-muted hover:text-text transition-colors cursor-pointer whitespace-nowrap"
            >
              <Database className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="hidden xl:inline">{t('header.sessions')}</span>
            </button>
            <button
              type="button"
              onClick={handleStartTour}
              aria-label={t('header.tourAria')}
              title={t('header.tour')}
              className="hidden sm:inline-flex items-center gap-1.5 rounded-xl border border-border bg-surface hover:bg-surface-strong px-2.5 py-2 text-xs font-bold text-text-muted hover:text-text transition-colors cursor-pointer whitespace-nowrap"
            >
              <Compass className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="hidden xl:inline">{t('header.tour')}</span>
            </button>
            <button
              type="button"
              onClick={() => setShortcutsOpen(true)}
              aria-label={t('header.shortcutsAria')}
              title={`${t('header.shortcutsAria')} (?)`}
              className="hidden sm:inline-flex items-center justify-center rounded-xl border border-border bg-surface hover:bg-surface-strong px-2.5 py-2 text-xs font-mono font-bold text-text-muted hover:text-text transition-colors cursor-pointer"
            >
              <Keyboard className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => setIsInspectorOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-surface hover:bg-surface-raised px-2.5 py-2 text-xs font-bold text-text-muted hover:text-text transition-colors cursor-pointer whitespace-nowrap"
              title="Open Live Pipeline Inspector"
            >
              <Activity className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
              <span className="hidden xl:inline">Inspector</span>
            </button>
            <ThemeToggle
              currentTheme={theme}
              onChangeTheme={(t) => setThemeState(t)}
            />
          </div>
        </div>

        {/* Compact mobile navigation row */}
        <nav
          aria-label={t('a11y.mobileNav')}
          className="md:hidden glass-nav mx-auto mt-2 max-w-[1380px] rounded-xl p-1.5 flex items-center gap-1 overflow-x-auto"
        >
          {NAV_TABS.map((tab) => {
            const active = activeTab === tab.id;
            const localizedLabel = t(`nav.${tab.id}` as const);
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                aria-current={active ? 'page' : undefined}
                className={`rounded-lg px-3 py-1.5 text-xs font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-primary text-on-primary'
                    : 'text-text-muted hover:text-text'
                }`}
              >
                {localizedLabel}
                {tab.id === 'data' && quarantineCount > 0 ? ` (${formatNumber(quarantineCount)})` : ''}
              </button>
            );
          })}
        </nav>
      </header>

      {/* Main Content Container */}
      <main
        id="main-content"
        tabIndex={-1}
        className="relative z-10 flex-1 mx-auto w-full max-w-[1380px] px-4 sm:px-6 py-6 sm:py-8 space-y-6 focus:outline-none"
      >
        {activeTab !== 'home' && (
          <div className="no-print">
            <PipelineStepper
              stages={stages}
              activeTab={activeTab}
              onSelectTab={setActiveTab}
            />
          </div>
        )}

        {activeTab !== 'home' && isActiveDemoDataset && (
          <div
            role="note"
            className="no-print flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-amber-400/45 bg-amber-100/70 dark:bg-amber-950/35 dark:border-amber-500/35 px-4 py-2 text-xs font-bold text-amber-900 dark:text-amber-200"
          >
            <span className="inline-flex items-center gap-2">
              <FlaskConical className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{t('status.syntheticDemo')} · {dataset?.fileName}</span>
            </span>
            <span className="font-medium opacity-85">
              {t('state.demoBannerNote')}
            </span>
          </div>
        )}

        {activeTab === 'home' && (
          <HeroOverviewPage
            beforeProfile={beforeProfile}
            afterProfile={afterProfile}
            rowSplitCounts={rowSplitCounts}
            processedRows={processedRows}
            isLoading={isProcessing || !beforeProfile || !afterProfile}
            onNavigate={setActiveTab}
            onLoadDemoDataset={handleLoadDemoDataset}
            onStartTour={handleStartTour}
          />
        )}

        {activeTab === 'upload' && (
          <UploadStage
            dataset={dataset}
            availableSheets={dataset?.availableSheets || []}
            onUploadFile={handleUploadFile}
            onPasteCsv={(csv, name) => {
              void handlePasteCsv(csv, name);
            }}
            onSelectSheet={handleSelectSheet}
            onLoadSample={handleLoadSample}
            onLoadDemoDataset={handleLoadDemoDataset}
            onProceedToProfile={() => setActiveTab('profile')}
            isProcessing={isProcessing}
            progressEvent={progressEvent}
            workerMode={workerClientRef.current.executionMode}
            activeUploadSizeBytes={activeUploadSizeBytes}
            onCancelProcessing={handleCancelProcessing}
            uploadError={uploadError}
            onUploadError={setUploadError}
            preservationWarning={preservationWarning}
          />
        )}

        {activeTab === 'profile' && dataset && beforeProfile && (
          <ProfileAndSchemaView
            dataset={dataset}
            beforeProfile={beforeProfile}
            schema={schema}
            visualizationPayload={visualizationPayload}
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
            schema={schema}
            latestRun={currentRun}
            presets={presets}
            onUpdateRules={handleUpdateRules}
            onResetSafeDefaults={handleResetSafeDefaults}
            onRunPipeline={handleRunAndSaveSnapshot}
            onProceedToData={() => setActiveTab('data')}
            onSavePreset={handleSavePreset}
            onLoadPreset={handleLoadPreset}
            onDeletePreset={handleDeletePreset}
            onImportRecipeJson={handleImportRecipeJson}
            onApplyMultiColumnRule={handleApplyMultiColumnRule}
            processedRows={processedRows}
          />
        )}

        {activeTab === 'data' && dataset && rules && (
          <DataTablesView
            dataset={dataset}
            processedRows={processedRows}
            schema={schema}
            rules={rules}
            datasetDiff={datasetDiff}
            rowNotes={rowNotes}
            onSaveRowNote={handleSaveRowNote}
            onDeleteRowNote={handleDeleteRowNote}
            hiddenColumns={hiddenColumns}
            onToggleColumnVisibility={handleToggleColumnVisibility}
            onShowAllColumns={handleShowAllColumns}
            rowDensity={rowDensity}
            onChangeRowDensity={setRowDensity}
            canUndo={canUndoEditStack(editStack) || reviewHistory.length > 0}
            undoCount={editStack.past.length + reviewHistory.length}
            lastUndoLabel={
              canUndoEditStack(editStack)
                ? editStack.past[editStack.past.length - 1]?.description || 'Undo last edit'
                : reviewHistory[reviewHistory.length - 1]?.label
            }
            onUndo={handleUndo}
            canRedo={canRedoEditStack(editStack)}
            redoCount={editStack.future.length}
            onRedo={handleRedo}
            dirtyCount={getDirtyCount(editStack)}
            onCellEdit={handleCellEdit}
            onHumanDecision={(rowNum, action, note, edited) => {
              void handleHumanDecision(rowNum, action, note, edited);
            }}
            onBulkHumanDecision={(rowNums, action, note) => {
              void handleBulkHumanDecision(rowNums, action, note);
            }}
            onRestoreRow={(rowNum) => {
              void handleRestoreRow(rowNum);
            }}
            onInspectLineage={(row) => setLineageRow(row)}
            requestedSubTab={requestedSubTab}
          />
        )}

        {activeTab === 'audit' && (
          <AuditAndCompareView
            auditEvents={auditEvents}
            savedRuns={savedRuns}
            currentRun={currentRun}
            snapshots={snapshots}
            dataset={dataset}
            processedRows={processedRows}
            datasetDiff={datasetDiff}
            onSaveCheckpoint={handleSaveCheckpoint}
            onRestoreSnapshot={handleRestoreSnapshot}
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
            preservedListVersion={preservedListVersion}
            preservationWarning={preservationWarning}
            onNotify={notify}
          />
        )}
      </main>

      {/* Quiet Editorial Footer */}
      <footer className="relative z-10 px-4 sm:px-6 pb-8 pt-2 no-print">
        <div className="mx-auto max-w-[1380px] border-t border-border pt-5 flex flex-wrap items-center justify-between gap-3 text-xs text-text-muted">
          <p className="font-semibold text-text">
            {t('footer.tagline')}
          </p>
          <p>
            {t('footer.localNote')}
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

      {/* Command Palette (Ctrl+K / Cmd+K) */}
      <CommandPalette
        isOpen={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        commands={paletteCommands}
      />

      {/* Keyboard Shortcuts Cheat Sheet (?) */}
      <KeyboardShortcutsModal
        isOpen={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
      />

      {/* Local Session & Storage Manager */}
      <SessionManagerModal
        isOpen={sessionManagerOpen}
        onClose={() => setSessionManagerOpen(false)}
        activeFileName={dataset?.fileName}
        preservedListVersion={preservedListVersion}
        onResumeFile={async (file) => {
          setActiveTab('upload');
          await handleUploadFile(file);
        }}
        onSessionsChanged={() => setPreservedListVersion((v) => v + 1)}
        onNotify={notify}
      />

      {/* Live Pipeline Inspector Drawer */}
      <PipelineInspectorDrawer
        isOpen={isInspectorOpen}
        onClose={() => setIsInspectorOpen(false)}
        dataset={dataset}
        processedRows={processedRows}
        rules={rules}
        currentRun={currentRun}
        auditEvents={auditEvents}
        onSelectTab={(tab) => {
          setActiveTab('data');
          setRequestedSubTab({ tab, token: Date.now() });
        }}
        onResetFilters={() => {
          setActiveTab('data');
        }}
      />

      {/* 5-Step Guided Walkthrough */}
      <GuidedTour
        isOpen={tourOpen}
        stepIndex={tourStep}
        onStepChange={(nextIdx, targetTab) => {
          setTourStep(nextIdx);
          setActiveTab(targetTab);
        }}
        onClose={handleCloseTour}
      />

      {/* Non-Blocking Toast Feedback */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed left-5 sm:left-auto ${
            tourOpen ? 'bottom-64 right-5' : 'bottom-5 right-5'
          } z-50 glass-nav rounded-2xl px-4 py-3 flex items-center gap-2.5 text-sm font-semibold text-text max-w-md no-print`}
        >
          <CheckCircle2 className="h-4 w-4 text-success shrink-0" aria-hidden="true" />
          <span>{toast}</span>
        </div>
      )}
    </div>
  );
}
