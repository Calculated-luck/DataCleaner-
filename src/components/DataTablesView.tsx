import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  CheckCheck,
  Columns3,
  Copy,
  Edit3,
  GitCompareArrows,
  History,
  Lock,
  Redo2,
  RotateCcw,
  Search,
  ShieldAlert,
  StickyNote,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import { validateEditedCell } from '../utils/editStack';
import { type AriaSortValue, usePagedSort } from '../hooks/usePagedSort';
import type {
  CleaningRuleConfig,
  ColumnSchemaRule,
  HumanActionType,
  PreservedDataset,
  ProcessedRow,
  RawRow,
} from '../types/pipeline';
import type { ChartDrillDownToken } from '../utils/dataWorkspace';
import type { CellDiffStatus, DatasetDiffResult } from '../utils/cellDiffEngine';
import {
  type ColumnFilter,
  createEmptyGridFilterState,
  filterGridRows,
  getActiveFilterChips,
  type GridFilterState,
  removeFilterChip,
  type RowDensity,
  type SelectionFormat,
  serializeFilterStateKey,
  serializeSelection,
} from '../utils/gridFilterEngine';
import {
  evaluateKeepEligibility,
  getAmbiguousDateOptions,
  ISSUE_CODE_LABEL,
  validateSingleRowValues,
} from '../utils/pipelineEngine';
import { ColumnFilterPopover } from './ColumnFilterPopover';
import { RowDiffDrawer } from './RowDiffDrawer';
import { RowNotePopover } from './RowNotePopover';
import { Button, PageHeader, Pagination } from './ui';

interface DataTablesViewProps {
  dataset: PreservedDataset;
  processedRows: ProcessedRow[];
  schema: ColumnSchemaRule[];
  rules: CleaningRuleConfig;
  datasetDiff: DatasetDiffResult;
  rowNotes: Record<number, string>;
  onSaveRowNote: (sourceRow: number, text: string) => void;
  onDeleteRowNote: (sourceRow: number) => void;
  hiddenColumns: string[];
  onToggleColumnVisibility: (column: string) => void;
  onShowAllColumns: () => void;
  rowDensity: RowDensity;
  onChangeRowDensity: (density: RowDensity) => void;
  canUndo: boolean;
  undoCount: number;
  lastUndoLabel?: string;
  onUndo: () => void;
  canRedo?: boolean;
  redoCount?: number;
  onRedo?: () => void;
  dirtyCount?: number;
  onCellEdit?: (sourceRow: number, column: string, newValue: string, oldValue: string) => void;
  onHumanDecision: (
    sourceRow: number,
    action: HumanActionType,
    note: string,
    editedValues: Record<string, string> | null
  ) => void;
  onBulkHumanDecision: (
    sourceRows: number[],
    action: 'keep_as_is' | 'exclude' | 'apply_suggestions',
    note?: string
  ) => void;
  onRestoreRow: (sourceRow: number) => void;
  onInspectLineage: (row: ProcessedRow) => void;
  activeDrillDownToken?: ChartDrillDownToken | null;
  onClearDrillDown?: () => void;
  requestedSubTab?: { tab: 'quarantined' | 'cleaned' | 'excluded' | 'original'; token: number } | null;
}

type TableSubTab = 'quarantined' | 'cleaned' | 'excluded' | 'original';

const DENSITY_CELL_CLASS: Record<RowDensity, string> = {
  compact: 'py-1.5 px-2.5',
  comfortable: 'py-2.5 px-3',
  spacious: 'py-4 px-3.5',
};

const DENSITY_ROW_NUM_CLASS: Record<RowDensity, string> = {
  compact: 'py-1.5 px-3',
  comfortable: 'py-2.5 px-3.5',
  spacious: 'py-4 px-4',
};

const DIFF_CELL_CLASS: Record<CellDiffStatus, string> = {
  unchanged: 'text-slate-900 dark:text-slate-100',
  modified: 'bg-primary/12 text-slate-950 dark:text-slate-100 font-semibold',
  filled: 'bg-success/12 text-slate-950 dark:text-slate-100 font-semibold',
  cleared: 'bg-attention/14 text-slate-950 dark:text-slate-100 font-semibold',
};

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below
    }
  }
  if (typeof document !== 'undefined') {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    try {
      return document.execCommand('copy');
    } catch {
      return false;
    } finally {
      document.body.removeChild(textarea);
    }
  }
  return false;
}

interface SortableThProps {
  label: string;
  sortKey: string;
  ariaSort: AriaSortValue;
  onSort: (key: string) => void;
  className?: string;
  mono?: boolean;
  filterProps?: {
    column: string;
    dataType: 'text' | 'number';
    activeFilter: ColumnFilter | undefined;
    onApply: (column: string, filter: ColumnFilter | undefined) => void;
  };
}

function SortableTh({
  label,
  sortKey,
  ariaSort,
  onSort,
  className = '',
  mono = false,
  filterProps,
}: SortableThProps) {
  const Icon =
    ariaSort === 'ascending' ? ArrowUp : ariaSort === 'descending' ? ArrowDown : ArrowUpDown;

  return (
    <th scope="col" aria-sort={ariaSort} className={className}>
      <div className="flex items-center justify-between gap-1">
        <button
          type="button"
          onClick={() => onSort(sortKey)}
          className={`group inline-flex items-center gap-1.5 text-left cursor-pointer rounded-sm text-white hover:text-white/90 focus-visible:outline-2 focus-visible:outline-white/80 ${
            mono ? 'font-mono' : ''
          }`}
          aria-label={`Sort by ${label}${
            ariaSort === 'ascending'
              ? ' (currently ascending)'
              : ariaSort === 'descending'
              ? ' (currently descending)'
              : ''
          }`}
        >
          <span>{label}</span>
          <Icon
            className={`h-3.5 w-3.5 shrink-0 transition-opacity ${
              ariaSort === 'none' ? 'opacity-45 group-hover:opacity-90' : 'opacity-100'
            }`}
            aria-hidden="true"
          />
        </button>
        {filterProps && (
          <ColumnFilterPopover
            column={filterProps.column}
            dataType={filterProps.dataType}
            activeFilter={filterProps.activeFilter}
            onApply={filterProps.onApply}
          />
        )}
      </div>
    </th>
  );
}

export function DataTablesView({
  dataset,
  processedRows,
  schema,
  rules,
  datasetDiff,
  rowNotes,
  onSaveRowNote,
  onDeleteRowNote,
  hiddenColumns,
  onToggleColumnVisibility,
  onShowAllColumns,
  rowDensity,
  onChangeRowDensity,
  canUndo,
  undoCount,
  lastUndoLabel,
  onUndo,
  canRedo = false,
  redoCount = 0,
  onRedo,
  dirtyCount = 0,
  onCellEdit,
  onHumanDecision,
  onBulkHumanDecision,
  onRestoreRow,
  onInspectLineage,
  activeDrillDownToken = null,
  onClearDrillDown,
  requestedSubTab = null,
}: DataTablesViewProps) {
  const [subTab, setSubTab] = useState<TableSubTab>(() => {
    if (activeDrillDownToken?.scopeView === 'quarantined') return 'quarantined';
    if (activeDrillDownToken?.scopeView === 'original_preserved') return 'original';
    return processedRows.some((r) => r.status === 'quarantined') ? 'quarantined' : 'cleaned';
  });

  useEffect(() => {
    if (!activeDrillDownToken) return;
    if (activeDrillDownToken.scopeView === 'quarantined') {
      setSubTab('quarantined');
    } else if (activeDrillDownToken.scopeView === 'original_preserved') {
      setSubTab('original');
    } else if (activeDrillDownToken.scopeView === 'current_cleaned') {
      setSubTab('cleaned');
    }
  }, [activeDrillDownToken]);

  useEffect(() => {
    if (!requestedSubTab) return;
    setSubTab(requestedSubTab.tab);
  }, [requestedSubTab]);
  const [search, setSearch] = useState('');
  const [reasonFilter, setReasonFilter] = useState('ALL');
  const [filterState, setFilterState] = useState<GridFilterState>(() =>
    createEmptyGridFilterState()
  );
  const [columnsMenuOpen, setColumnsMenuOpen] = useState(false);
  const columnsMenuRef = useRef<HTMLDivElement>(null);
  const [selectedRowsByTab, setSelectedRowsByTab] = useState<Record<TableSubTab, number[]>>({
    quarantined: [],
    cleaned: [],
    excluded: [],
    original: [],
  });
  const [copyFeedback, setCopyFeedback] = useState<string | null>(null);
  const [diffDrawerRow, setDiffDrawerRow] = useState<ProcessedRow | null>(null);
  const [editingRow, setEditingRow] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState<Record<string, string>>({});
  const [editingCell, setEditingCell] = useState<{ sourceRow: number; column: string } | null>(null);
  const [editCellValue, setEditCellValue] = useState('');
  const [reviewNote, setReviewNote] = useState('');
  const [actionRowNoteId, setActionRowNoteId] = useState<{ row: number; action: 'keep_as_is' | 'exclude' } | null>(null);
  const [bulkExcludePrompt, setBulkExcludePrompt] = useState(false);
  const [bulkExcludeNote, setBulkExcludeNote] = useState('');

  const handleStartInlineEdit = (sourceRow: number, column: string, initialValue: string) => {
    setEditingCell({ sourceRow, column });
    setEditCellValue(initialValue);
  };

  const handleCancelInlineEdit = () => {
    setEditingCell(null);
    setEditCellValue('');
  };

  const handleCommitInlineEdit = (sourceRow: number, column: string, originalValue: string) => {
    if (editCellValue !== originalValue) {
      if (onCellEdit) {
        onCellEdit(sourceRow, column, editCellValue, originalValue);
      } else {
        const row = processedRows.find((r) => r.sourceRow === sourceRow);
        const updated = { ...row?.cleanedValues, [column]: editCellValue };
        onHumanDecision(sourceRow, 'correct', `Inline cell edit on "${column}"`, updated);
      }
    }
    setEditingCell(null);
    setEditCellValue('');
  };

  // Clear local selections & facet filters when switching datasets
  useEffect(() => {
    setSelectedRowsByTab({ quarantined: [], cleaned: [], excluded: [], original: [] });
    setFilterState(createEmptyGridFilterState());
    setDiffDrawerRow(null);
  }, [dataset.id]);

  // Close column visibility popover on outside click / Escape
  useEffect(() => {
    if (!columnsMenuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (columnsMenuRef.current && !columnsMenuRef.current.contains(e.target as Node)) {
        setColumnsMenuOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setColumnsMenuOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [columnsMenuOpen]);

  useEffect(() => {
    if (!copyFeedback) return;
    const timer = window.setTimeout(() => setCopyFeedback(null), 2400);
    return () => window.clearTimeout(timer);
  }, [copyFeedback]);

  const hiddenSet = useMemo(() => new Set(hiddenColumns), [hiddenColumns]);
  const visibleHeaders = useMemo(
    () => dataset.headers.filter((h) => !hiddenSet.has(h)),
    [dataset.headers, hiddenSet]
  );

  const columnFilterTypes = useMemo(() => {
    const map: Record<string, 'text' | 'number'> = {};
    for (const col of dataset.headers) {
      const rule = schema.find((s) => s.column === col);
      map[col] = rule?.expectedType === 'number' || rule?.expectedType === 'integer' ? 'number' : 'text';
    }
    return map;
  }, [dataset.headers, schema]);

  const handleApplyColumnFilter = useCallback((column: string, filter: ColumnFilter | undefined) => {
    setFilterState((prev) => {
      const nextCols = { ...prev.columnFilters };
      if (!filter) delete nextCols[column];
      else nextCols[column] = filter;
      return { ...prev, columnFilters: nextCols };
    });
  }, []);

  const activeFilterChips = useMemo(
    () => getActiveFilterChips(filterState, dataset.headers),
    [filterState, dataset.headers]
  );

  const filterKey = useMemo(() => serializeFilterStateKey(filterState), [filterState]);
  const cellPad = DENSITY_CELL_CLASS[rowDensity];
  const rowNumPad = DENSITY_ROW_NUM_CLASS[rowDensity];

  const quarantinedRows = useMemo(
    () => processedRows.filter((r) => r.status === 'quarantined'),
    [processedRows]
  );
  const cleanedRows = useMemo(
    () => processedRows.filter((r) => r.status === 'cleaned' || r.status === 'approved_override'),
    [processedRows]
  );
  const excludedRows = useMemo(
    () => processedRows.filter((r) => r.status === 'excluded'),
    [processedRows]
  );

  const allReasonCodes = useMemo(() => {
    const set = new Set<string>();
    quarantinedRows.forEach((r) => r.reasonCodes.forEach((c) => set.add(c)));
    return Array.from(set).sort();
  }, [quarantinedRows]);

  const visibleQuarantined = useMemo(() => {
    const byReason =
      reasonFilter === 'ALL'
        ? quarantinedRows
        : quarantinedRows.filter((r) => r.reasonCodes.includes(reasonFilter as never));
    return filterGridRows(byReason, {
      state: filterState,
      search,
      getSourceRow: (r) => r.sourceRow,
      getCellValue: (r, col) => r.cleanedValues[col] ?? '',
      getSearchExtra: (r) =>
        `${r.sourceRow} ${r.reasonCodes.join(' ')} ${Object.values(r.cleanedValues).join(' ')} ${rowNotes[r.sourceRow] ?? ''}`,
      diffBySourceRow: datasetDiff.rowsBySourceRow,
      rowNotes,
    });
  }, [quarantinedRows, reasonFilter, filterState, search, datasetDiff.rowsBySourceRow, rowNotes]);

  const visibleCleaned = useMemo(
    () =>
      filterGridRows(cleanedRows, {
        state: filterState,
        search,
        getSourceRow: (r) => r.sourceRow,
        getCellValue: (r, col) => r.cleanedValues[col] ?? '',
        getSearchExtra: (r) =>
          `${r.sourceRow} ${Object.values(r.cleanedValues).join(' ')} ${rowNotes[r.sourceRow] ?? ''}`,
        diffBySourceRow: datasetDiff.rowsBySourceRow,
        rowNotes,
      }),
    [cleanedRows, filterState, search, datasetDiff.rowsBySourceRow, rowNotes]
  );

  const visibleExcluded = useMemo(
    () =>
      filterGridRows(excludedRows, {
        state: filterState,
        search,
        getSourceRow: (r) => r.sourceRow,
        getCellValue: (r, col) => r.originalValues[col] ?? '',
        getSearchExtra: (r) =>
          `${r.sourceRow} ${r.reasonCodes.join(' ')} ${r.humanDecision?.note || ''} ${Object.values(r.originalValues).join(' ')} ${rowNotes[r.sourceRow] ?? ''}`,
        diffBySourceRow: datasetDiff.rowsBySourceRow,
        rowNotes,
      }),
    [excludedRows, filterState, search, datasetDiff.rowsBySourceRow, rowNotes]
  );

  const visibleOriginal = useMemo(
    () =>
      filterGridRows(dataset.rows, {
        state: filterState,
        search,
        getSourceRow: (r) => r.sourceRow,
        getCellValue: (r, col) => r.values[col] ?? '',
        getSearchExtra: (r) =>
          `${r.sourceRow} ${Object.values(r.values).join(' ')} ${rowNotes[r.sourceRow] ?? ''}`,
        diffBySourceRow: datasetDiff.rowsBySourceRow,
        rowNotes,
      }),
    [dataset.rows, filterState, search, datasetDiff.rowsBySourceRow, rowNotes]
  );

  const getQuarantinedSortValue = useCallback((row: ProcessedRow, key: string) => {
    if (key === '__row') return row.sourceRow;
    if (key === '__reasons') return row.reasonCodes.join(', ');
    return row.cleanedValues[key] ?? '';
  }, []);

  const getCleanedSortValue = useCallback(
    (row: ProcessedRow, key: string) => {
      if (key === '__row') return row.sourceRow;
      if (key === '__status') {
        if (row.status === 'approved_override') return 'Kept (warning confirmed)';
        const fixed = datasetDiff.rowsBySourceRow[row.sourceRow]?.totalChangedCells ?? 0;
        return fixed > 0 ? `Cleaned (${fixed} fixed)` : 'Clean';
      }
      return row.cleanedValues[key] ?? '';
    },
    [datasetDiff.rowsBySourceRow]
  );

  const getExcludedSortValue = useCallback((row: ProcessedRow, key: string) => {
    if (key === '__row') return row.sourceRow;
    if (key === '__reason') return row.humanDecision?.note || row.reasonCodes.join(', ');
    return row.originalValues[key] ?? '';
  }, []);

  const getOriginalSortValue = useCallback((row: RawRow, key: string) => {
    if (key === '__row') return row.sourceRow;
    return row.values[key] ?? '';
  }, []);

  const quarantinedSort = usePagedSort(visibleQuarantined, {
    getSortValue: getQuarantinedSortValue,
    resetKey: `${dataset.id}|${search}|${reasonFilter}|${filterKey}`,
  });

  const cleanedSort = usePagedSort(visibleCleaned, {
    getSortValue: getCleanedSortValue,
    resetKey: `${dataset.id}|${search}|${filterKey}`,
  });

  const excludedSort = usePagedSort(visibleExcluded, {
    getSortValue: getExcludedSortValue,
    resetKey: `${dataset.id}|${search}|${filterKey}`,
  });

  const originalSort = usePagedSort(visibleOriginal, {
    getSortValue: getOriginalSortValue,
    resetKey: `${dataset.id}|${search}|${filterKey}`,
  });

  const selectedSet = useMemo(
    () => new Set(selectedRowsByTab[subTab]),
    [selectedRowsByTab, subTab]
  );

  const toggleSelectRow = useCallback((tab: TableSubTab, sourceRow: number) => {
    setSelectedRowsByTab((prev) => {
      const current = new Set(prev[tab]);
      if (current.has(sourceRow)) current.delete(sourceRow);
      else current.add(sourceRow);
      return { ...prev, [tab]: Array.from(current) };
    });
  }, []);

  const toggleSelectAllOnPage = useCallback((tab: TableSubTab, pageSourceRows: number[]) => {
    setSelectedRowsByTab((prev) => {
      const current = new Set(prev[tab]);
      const allSelected = pageSourceRows.length > 0 && pageSourceRows.every((n) => current.has(n));
      if (allSelected) {
        pageSourceRows.forEach((n) => current.delete(n));
      } else {
        pageSourceRows.forEach((n) => current.add(n));
      }
      return { ...prev, [tab]: Array.from(current) };
    });
  }, []);

  const handleCopySelected = useCallback(
    async (format: SelectionFormat) => {
      const exportCols = visibleHeaders.length > 0 ? visibleHeaders : dataset.headers;
      let text = '';
      let count = 0;

      if (subTab === 'original') {
        const picked = selectedSet.size > 0
          ? visibleOriginal.filter((r) => selectedSet.has(r.sourceRow))
          : originalSort.pagedItems;
        count = picked.length;
        text = serializeSelection(picked, exportCols, format, (r, col) => r.values[col] ?? '');
      } else if (subTab === 'quarantined') {
        const picked = selectedSet.size > 0
          ? visibleQuarantined.filter((r) => selectedSet.has(r.sourceRow))
          : quarantinedSort.pagedItems;
        count = picked.length;
        text = serializeSelection(picked, exportCols, format, (r, col) => r.cleanedValues[col] ?? '');
      } else if (subTab === 'cleaned') {
        const picked = selectedSet.size > 0
          ? visibleCleaned.filter((r) => selectedSet.has(r.sourceRow))
          : cleanedSort.pagedItems;
        count = picked.length;
        text = serializeSelection(picked, exportCols, format, (r, col) => r.cleanedValues[col] ?? '');
      } else {
        const picked = selectedSet.size > 0
          ? visibleExcluded.filter((r) => selectedSet.has(r.sourceRow))
          : excludedSort.pagedItems;
        count = picked.length;
        text = serializeSelection(picked, exportCols, format, (r, col) => r.originalValues[col] ?? '');
      }

      if (count === 0) {
        setCopyFeedback('No rows to copy');
        return;
      }

      const ok = await copyTextToClipboard(text);
      setCopyFeedback(
        ok
          ? `Copied ${count} row${count === 1 ? '' : 's'} (${format.toUpperCase()})`
          : 'Clipboard unavailable'
      );
    },
    [
      subTab,
      visibleHeaders,
      dataset.headers,
      selectedSet,
      visibleOriginal,
      originalSort.pagedItems,
      visibleQuarantined,
      quarantinedSort.pagedItems,
      visibleCleaned,
      cleanedSort.pagedItems,
      visibleExcluded,
      excludedSort.pagedItems,
    ]
  );

  const startEdit = (row: ProcessedRow) => {
    setActionRowNoteId(null);
    setEditingRow(row.sourceRow);
    setEditDraft({ ...row.cleanedValues });
    setReviewNote('');
  };

  const cancelEdit = () => {
    setEditingRow(null);
    setEditDraft({});
    setReviewNote('');
  };

  const saveEdit = (sourceRow: number) => {
    onHumanDecision(sourceRow, 'correct', reviewNote, editDraft);
    cancelEdit();
  };

  const editValidationIssues = useMemo(() => {
    if (editingRow === null) return [];
    const issues = validateSingleRowValues(dataset.headers, editDraft, schema, rules);
    const pkCol = rules.primaryKeyColumn;
    if (pkCol && rules.quarantineDuplicateKeys && dataset.headers.includes(pkCol)) {
      const draftKey = (editDraft[pkCol] ?? '').trim();
      if (draftKey) {
        const others = processedRows
          .filter(
            (r) =>
              r.sourceRow !== editingRow &&
              r.status !== 'excluded' &&
              (r.cleanedValues[pkCol] ?? '').trim() === draftKey
          )
          .map((r) => r.sourceRow);
        if (others.length > 0) {
          issues.push({
            column: pkCol,
            code: 'DUPLICATE_KEY',
            severity: 'invalid',
            rawValue: draftKey,
            message: `Duplicate key "${draftKey}" conflicts with row(s) ${others.join(', ')}.`,
            autoFixable: false,
          });
        }
      }
    }
    return issues;
  }, [editingRow, editDraft, dataset.headers, schema, rules, processedRows]);

  const totalUploaded = dataset.rows.length;
  const accountedTotal = cleanedRows.length + quarantinedRows.length + excludedRows.length;
  const isReconciled = accountedTotal === totalUploaded;

  const eligibleBulkKeepRows = useMemo(
    () => visibleQuarantined.filter((r) => evaluateKeepEligibility(r).canKeep),
    [visibleQuarantined]
  );

  return (
    <div className="space-y-6 animate-glass-in">
      <PageHeader
        title="Review data & quarantine queue"
        description="Doubtful records are never silently deleted. Failing edits stay in Quarantine, duplicate IDs re-check automatically, and every action supports undo."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {dirtyCount > 0 && (
              <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold bg-primary/15 text-primary border border-primary/30 tabular-nums">
                <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{dirtyCount} dirty edit{dirtyCount === 1 ? '' : 's'}</span>
              </span>
            )}
            {canUndo && (
              <Button
                variant="secondary"
                onClick={onUndo}
                title={lastUndoLabel ? `Undo: ${lastUndoLabel}` : 'Undo last edit or review action'}
              >
                <Undo2 className="h-4 w-4 text-primary" aria-hidden="true" />
                <span>Undo</span>
                <span className="font-mono text-xs opacity-70">({undoCount})</span>
              </Button>
            )}
            {canRedo && onRedo && (
              <Button
                variant="secondary"
                onClick={onRedo}
                title="Redo last reverted action"
              >
                <Redo2 className="h-4 w-4 text-primary" aria-hidden="true" />
                <span>Redo</span>
                {redoCount > 0 && (
                  <span className="font-mono text-xs opacity-70">({redoCount})</span>
                )}
              </Button>
            )}
          </div>
        }
      />

      {/* Live Reconciliation Count Bar: Clean + Quarantined + Excluded = Total */}
      <div className="glass-subtle rounded-2xl px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs sm:text-sm">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 tabular-nums font-semibold">
          <span className="text-emerald-700 dark:text-emerald-300">
            Clean <strong className="font-mono text-base">{cleanedRows.length}</strong>
          </span>
          <span className="text-slate-400">+</span>
          <span className="text-rose-700 dark:text-rose-300">
            Quarantined <strong className="font-mono text-base">{quarantinedRows.length}</strong>
          </span>
          <span className="text-slate-400">+</span>
          <span className="text-slate-700 dark:text-slate-300">
            Excluded <strong className="font-mono text-base">{excludedRows.length}</strong>
          </span>
          <span className="text-slate-400">=</span>
          <span className="text-slate-950 dark:text-white">
            Total <strong className="font-mono text-base">{totalUploaded}</strong>
          </span>
        </div>
        <span
          className={`font-semibold text-xs ${
            isReconciled
              ? 'text-emerald-700 dark:text-emerald-300'
              : 'text-rose-700 dark:text-rose-300'
          }`}
        >
          {isReconciled
            ? 'All uploaded rows accounted for · raw file unaltered'
            : `Count mismatch (${accountedTotal} vs ${totalUploaded})`}
        </span>
      </div>

      {/* Sub-navigation Segmented Tabs + Search Bar + Interactive Grid Toolbar */}
      <div className="glass-panel rounded-2xl p-3 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'quarantined', label: 'Quarantine', count: quarantinedRows.length },
                { id: 'cleaned', label: 'Cleaned', count: cleanedRows.length },
                { id: 'excluded', label: 'Excluded', count: excludedRows.length },
                { id: 'original', label: 'Original', count: dataset.rows.length },
              ] as const
            ).map((tab) => {
              const active = subTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setSubTab(tab.id)}
                  className={`g-hover-ring g-hover-ring-sm inline-flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold transition-all cursor-pointer whitespace-nowrap tabular-nums ${
                    active
                      ? tab.id === 'quarantined' && tab.count > 0
                        ? 'bg-[#EA4335] text-white'
                        : 'bg-[#1a73e8] text-white dark:bg-[#4285F4]'
                      : 'text-slate-700 dark:text-slate-300 hover:bg-white/60 dark:hover:bg-white/10'
                  }`}
                >
                  <span>{tab.label}</span>
                  <span className="font-mono text-xs opacity-90">{tab.count}</span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2 flex-1 sm:flex-none justify-end">
            {subTab === 'quarantined' && allReasonCodes.length > 0 && (
              <select
                aria-label="Filter quarantine by reason code"
                value={reasonFilter}
                onChange={(e) => setReasonFilter(e.target.value)}
                className="glass-subtle rounded-xl px-3 py-2 text-xs font-semibold text-slate-900 dark:text-white"
              >
                <option value="ALL" className="bg-white dark:bg-slate-900">
                  All reason codes
                </option>
                {allReasonCodes.map((code) => (
                  <option key={code} value={code} className="bg-white dark:bg-slate-900">
                    {ISSUE_CODE_LABEL[code] || code}
                  </option>
                ))}
              </select>
            )}
            <div className="relative min-w-[200px] flex-1 sm:flex-none">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-500"
                aria-hidden="true"
              />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search rows…"
                className="glass-subtle w-full rounded-xl pl-9 pr-3 py-2 text-sm text-slate-900 dark:text-white placeholder:text-slate-500 dark:placeholder:text-slate-400 focus:outline-2 focus:outline-teal-500"
              />
            </div>
          </div>
        </div>

        {/* Interactive Grid Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-border pt-2.5">
          <div className="flex flex-wrap items-center gap-2">
            {/* Column visibility toggle popover */}
            <div ref={columnsMenuRef} className="relative">
              <button
                type="button"
                onClick={() => setColumnsMenuOpen((prev) => !prev)}
                aria-expanded={columnsMenuOpen}
                className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-surface px-3 py-1.5 text-xs font-semibold text-text hover:bg-surface-raised cursor-pointer"
              >
                <Columns3 className="h-3.5 w-3.5 text-text-muted" aria-hidden="true" />
                <span>
                  Columns ({visibleHeaders.length}/{dataset.headers.length})
                </span>
              </button>
              {columnsMenuOpen && (
                <div
                  role="dialog"
                  aria-label="Toggle visible columns"
                  className="absolute left-0 top-full mt-1.5 z-50 w-60 rounded-2xl border border-border bg-surface-raised p-3 shadow-lg space-y-2"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-text">Visible columns</span>
                    <button
                      type="button"
                      onClick={onShowAllColumns}
                      className="text-[11px] font-semibold text-primary hover:underline cursor-pointer"
                    >
                      Show All
                    </button>
                  </div>
                  <div className="max-h-56 overflow-y-auto space-y-1">
                    {dataset.headers.map((col) => {
                      const isVisible = !hiddenSet.has(col);
                      return (
                        <label
                          key={col}
                          className="flex items-center gap-2 rounded-lg px-2 py-1 text-xs text-text hover:bg-surface cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={isVisible}
                            disabled={isVisible && visibleHeaders.length === 1}
                            onChange={() => onToggleColumnVisibility(col)}
                            className="rounded border-border accent-primary"
                          />
                          <span className="font-mono truncate">{col}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* Row Density selector */}
            <div
              role="group"
              aria-label="Row density"
              className="inline-flex items-center rounded-xl border border-border bg-surface p-0.5 text-[11px] font-semibold"
            >
              {(['compact', 'comfortable', 'spacious'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => onChangeRowDensity(mode)}
                  aria-pressed={rowDensity === mode}
                  className={`rounded-lg px-2.5 py-1 capitalize transition-colors cursor-pointer ${
                    rowDensity === mode
                      ? 'bg-primary text-on-primary'
                      : 'text-text-muted hover:text-text'
                  }`}
                >
                  {mode}
                </button>
              ))}
            </div>

            {/* Changed Cells Only filter toggle */}
            <button
              type="button"
              onClick={() =>
                setFilterState((prev) => ({ ...prev, changedOnly: !prev.changedOnly }))
              }
              aria-pressed={filterState.changedOnly}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                filterState.changedOnly
                  ? 'border-primary bg-primary text-on-primary'
                  : 'border-border bg-surface text-text-muted hover:text-text'
              }`}
            >
              <GitCompareArrows className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Changed only</span>
            </button>

            {/* Has Note filter toggle */}
            <button
              type="button"
              onClick={() =>
                setFilterState((prev) => ({ ...prev, hasNoteOnly: !prev.hasNoteOnly }))
              }
              aria-pressed={filterState.hasNoteOnly}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                filterState.hasNoteOnly
                  ? 'border-attention bg-attention/15 text-attention'
                  : 'border-border bg-surface text-text-muted hover:text-text'
              }`}
            >
              <StickyNote className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Has note</span>
            </button>
          </div>

          {/* Copy Selected (TSV / CSV) actions */}
          <div className="flex flex-wrap items-center gap-1.5">
            {copyFeedback && (
              <span
                role="status"
                aria-live="polite"
                className="text-xs font-semibold text-success mr-1"
              >
                {copyFeedback}
              </span>
            )}
            <button
              type="button"
              onClick={() => void handleCopySelected('tsv')}
              className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-surface px-3 py-1.5 text-xs font-semibold text-text hover:bg-surface-raised cursor-pointer whitespace-nowrap"
            >
              <Copy className="h-3.5 w-3.5 text-text-muted" aria-hidden="true" />
              <span>
                Copy {selectedSet.size > 0 ? `(${selectedSet.size})` : 'page'} TSV
              </span>
            </button>
            <button
              type="button"
              onClick={() => void handleCopySelected('csv')}
              className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-surface px-3 py-1.5 text-xs font-semibold text-text hover:bg-surface-raised cursor-pointer whitespace-nowrap"
            >
              <span>CSV</span>
            </button>
          </div>
        </div>

        {/* Removable active filter chips & Chart Drill-Down */}
        {(activeFilterChips.length > 0 || activeDrillDownToken) && (
          <div className="flex flex-wrap items-center gap-1.5 pt-1">
            {activeDrillDownToken && (
              <span className="inline-flex items-center gap-1.5 rounded-lg border border-teal-500/40 bg-teal-50 dark:bg-teal-950/60 px-2.5 py-1 text-[11px] font-bold text-teal-900 dark:text-teal-200">
                <span>Chart Filter: {activeDrillDownToken.bucketLabel}</span>
                {onClearDrillDown && (
                  <button
                    type="button"
                    onClick={onClearDrillDown}
                    aria-label={`Remove chart filter ${activeDrillDownToken.bucketLabel}`}
                    className="rounded hover:bg-teal-200/60 dark:hover:bg-teal-800/60 p-0.5 cursor-pointer"
                  >
                    <X className="h-3 w-3" aria-hidden="true" />
                  </button>
                )}
              </span>
            )}
            {activeFilterChips.map((chip) => (
              <span
                key={chip.id}
                className="inline-flex items-center gap-1.5 rounded-lg border border-primary/30 bg-primary/10 px-2.5 py-1 text-[11px] font-semibold text-text"
              >
                <span>{chip.label}</span>
                <button
                  type="button"
                  onClick={() => setFilterState((prev) => removeFilterChip(prev, chip))}
                  aria-label={`Remove filter ${chip.label}`}
                  className="rounded hover:bg-primary/20 p-0.5 cursor-pointer"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              </span>
            ))}
            <button
              type="button"
              onClick={() => {
                setFilterState(createEmptyGridFilterState());
                if (onClearDrillDown) onClearDrillDown();
              }}
              className="text-[11px] font-semibold text-text-muted hover:text-text underline-offset-2 hover:underline px-1 cursor-pointer"
            >
              Clear all
            </button>
          </div>
        )}
      </div>

      {/* QUARANTINE TABLE WITH INLINE HUMAN-IN-THE-LOOP REVIEW */}
      {subTab === 'quarantined' && (
        <section className="glass-panel rounded-3xl overflow-hidden">
          {visibleQuarantined.length > 0 && (
            <div className="px-5 py-3.5 border-b border-slate-900/10 dark:border-white/10 flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs sm:text-sm font-semibold text-slate-700 dark:text-slate-200 tabular-nums">
                Bulk actions for {visibleQuarantined.length} visible row{visibleQuarantined.length === 1 ? '' : 's'}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                {visibleQuarantined.some((r) => r.issues.some((i) => i.suggestedValue)) && (
                  <button
                    type="button"
                    onClick={() =>
                      onBulkHumanDecision(
                        visibleQuarantined.map((r) => r.sourceRow),
                        'apply_suggestions'
                      )
                    }
                    className="g-hover-ring g-hover-ring-sm inline-flex items-center gap-1.5 rounded-xl bg-[#34A853] hover:bg-[#2d9249] px-3 py-1.5 text-xs font-bold text-white cursor-pointer whitespace-nowrap"
                  >
                    <CheckCheck className="h-3.5 w-3.5" aria-hidden="true" />
                    Apply suggested fixes
                  </button>
                )}
                <button
                  type="button"
                  disabled={eligibleBulkKeepRows.length === 0}
                  title={
                    eligibleBulkKeepRows.length === 0
                      ? 'Keep is blocked on rows with missing required fields, out-of-range values, duplicate IDs, or ambiguous dates.'
                      : `Confirm warnings on ${eligibleBulkKeepRows.length} eligible row(s)`
                  }
                  onClick={() =>
                    onBulkHumanDecision(
                      eligibleBulkKeepRows.map((r) => r.sourceRow),
                      'keep_as_is'
                    )
                  }
                  className="g-hover-ring g-hover-ring-sm glass-subtle rounded-xl px-3 py-1.5 text-xs font-bold text-slate-900 dark:text-white hover:bg-white/80 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap disabled:opacity-45 disabled:cursor-not-allowed"
                >
                  Keep warnings ({eligibleBulkKeepRows.length})
                </button>
                {bulkExcludePrompt ? (
                  <div className="inline-flex flex-wrap items-center gap-1.5">
                    <input
                      type="text"
                      value={bulkExcludeNote}
                      onChange={(e) => setBulkExcludeNote(e.target.value)}
                      placeholder="Exclusion reason…"
                      className="rounded-lg px-2.5 py-1 text-xs bg-white dark:bg-slate-900 border border-slate-900/20 dark:border-white/20 text-slate-900 dark:text-white w-44"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        onBulkHumanDecision(
                          visibleQuarantined.map((r) => r.sourceRow),
                          'exclude',
                          bulkExcludeNote
                        );
                        setBulkExcludePrompt(false);
                        setBulkExcludeNote('');
                      }}
                      className="rounded-lg bg-rose-600 hover:bg-rose-700 px-2.5 py-1 text-xs font-bold text-white cursor-pointer"
                    >
                      Confirm
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setBulkExcludePrompt(false);
                        setBulkExcludeNote('');
                      }}
                      className="rounded-lg px-2 py-1 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-900/10 cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setBulkExcludePrompt(true)}
                    className="g-hover-ring g-hover-ring-sm rounded-xl border border-[#EA4335]/40 px-3 py-1.5 text-xs font-bold text-[#c5221f] dark:text-[#f28b82] hover:bg-[#EA4335]/12 cursor-pointer whitespace-nowrap"
                  >
                    Exclude all visible
                  </button>
                )}
              </div>
            </div>
          )}
          {visibleQuarantined.length === 0 ? (
            <div className="p-12 text-center space-y-2">
              <ShieldAlert className="h-10 w-10 mx-auto text-teal-600 dark:text-teal-400" aria-hidden="true" />
              <h3 className="font-display text-xl font-bold text-slate-950 dark:text-white">
                {quarantinedRows.length === 0 ? 'Quarantine queue is clear' : 'No matching rows'}
              </h3>
              <p className="text-sm text-slate-600 dark:text-slate-300">
                {quarantinedRows.length === 0
                  ? 'All records passed validation or were resolved during review.'
                  : 'Try clearing your search or reason filter.'}
              </p>
            </div>
          ) : (
            <>
              <div className="overflow-auto max-h-[65vh]">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="text-white text-xs font-semibold">
                      <th
                        scope="col"
                        className="sticky top-0 left-0 z-30 bg-slate-950 dark:bg-slate-900 border-r border-white/10 py-3 px-3 whitespace-nowrap"
                      >
                        <div className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            aria-label="Select all visible quarantine rows on this page"
                            checked={
                              quarantinedSort.pagedItems.length > 0 &&
                              quarantinedSort.pagedItems.every((r) => selectedSet.has(r.sourceRow))
                            }
                            onChange={() =>
                              toggleSelectAllOnPage(
                                'quarantined',
                                quarantinedSort.pagedItems.map((r) => r.sourceRow)
                              )
                            }
                            className="accent-primary cursor-pointer"
                          />
                          <button
                            type="button"
                            onClick={() => quarantinedSort.toggleSort('__row')}
                            className="inline-flex items-center gap-1 cursor-pointer hover:text-white/90"
                          >
                            Row
                          </button>
                        </div>
                      </th>
                      {visibleHeaders.map((h) => (
                        <SortableTh
                          key={h}
                          label={h}
                          sortKey={h}
                          ariaSort={quarantinedSort.getAriaSort(h)}
                          onSort={quarantinedSort.toggleSort}
                          mono
                          className="sticky top-0 z-20 bg-slate-950 dark:bg-slate-900 py-3.5 px-3 whitespace-nowrap"
                          filterProps={{
                            column: h,
                            dataType: columnFilterTypes[h] ?? 'text',
                            activeFilter: filterState.columnFilters[h],
                            onApply: handleApplyColumnFilter,
                          }}
                        />
                      ))}
                      <SortableTh
                        label="Reason codes"
                        sortKey="__reasons"
                        ariaSort={quarantinedSort.getAriaSort('__reasons')}
                        onSort={quarantinedSort.toggleSort}
                        className="sticky top-0 z-20 bg-slate-950 dark:bg-slate-900 py-3.5 px-3 whitespace-nowrap"
                      />
                      <th
                        scope="col"
                        className="sticky top-0 z-20 bg-slate-950 dark:bg-slate-900 py-3.5 px-4 text-right whitespace-nowrap"
                      >
                        Human review
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-900/10 dark:divide-white/10">
                    {quarantinedSort.pagedItems.map((row) => {
                      const isEditing = editingRow === row.sourceRow;
                      const notePrompt =
                        actionRowNoteId?.row === row.sourceRow ? actionRowNoteId : null;
                      const keepInfo = evaluateKeepEligibility(row);
                      const rowDiff = datasetDiff.rowsBySourceRow[row.sourceRow];
                      return (
                        <tr key={row.sourceRow} className="align-top">
                          <td
                            className={`sticky left-0 z-10 bg-surface-raised border-r border-border ${rowNumPad} font-mono font-semibold text-slate-700 dark:text-slate-300 tabular-nums whitespace-nowrap`}
                          >
                            <div className="flex items-center gap-2">
                              <input
                                type="checkbox"
                                aria-label={`Select row ${row.sourceRow}`}
                                checked={selectedSet.has(row.sourceRow)}
                                onChange={() => toggleSelectRow('quarantined', row.sourceRow)}
                                className="accent-primary cursor-pointer"
                              />
                              <span>#{row.sourceRow}</span>
                              <RowNotePopover
                                sourceRow={row.sourceRow}
                                note={rowNotes[row.sourceRow] ?? ''}
                                onSave={onSaveRowNote}
                                onDelete={onDeleteRowNote}
                              />
                            </div>
                          </td>
                        {visibleHeaders.map((h) => {
                          const cellIssues = row.issues.filter((i) => i.column === h);
                          const hasInvalid = cellIssues.some((i) => i.severity === 'invalid');
                          const hasWarn = cellIssues.some((i) => i.severity === 'warning');
                          const val = row.cleanedValues[h] ?? '';
                          const suggestion = cellIssues.find((i) => i.suggestedValue)?.suggestedValue;
                          const isAmbiguousDate = cellIssues.some((i) => i.code === 'AMBIGUOUS_DATE');
                          const dateChoices = isAmbiguousDate
                            ? getAmbiguousDateOptions(isEditing ? editDraft[h] ?? val : val)
                            : null;

                          if (isEditing) {
                            const draftIssue = editValidationIssues.find((i) => i.column === h);
                            const editDateChoices =
                              draftIssue?.code === 'AMBIGUOUS_DATE'
                                ? getAmbiguousDateOptions(editDraft[h] ?? '')
                                : dateChoices;
                            return (
                              <td key={h} className="py-3 px-2 min-w-[160px]">
                                <input
                                  type="text"
                                  value={editDraft[h] ?? ''}
                                  onChange={(e) =>
                                    setEditDraft((prev) => ({ ...prev, [h]: e.target.value }))
                                  }
                                  className={`w-full rounded-lg px-2.5 py-1.5 font-mono text-xs border bg-white dark:bg-slate-900 text-slate-950 dark:text-white ${
                                    draftIssue
                                      ? 'border-rose-500'
                                      : 'border-slate-900/20 dark:border-white/20'
                                  }`}
                                />
                                {editDateChoices && (
                                  <div className="mt-1.5 flex flex-col gap-1">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setEditDraft((prev) => ({ ...prev, [h]: editDateChoices.dmyIso }))
                                      }
                                      className="text-left rounded-md px-2 py-0.5 text-[11px] font-semibold bg-amber-500/15 text-amber-900 dark:text-amber-200 hover:bg-amber-500/25 cursor-pointer"
                                    >
                                      DD/MM → {editDateChoices.dmyIso}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setEditDraft((prev) => ({ ...prev, [h]: editDateChoices.mdyIso }))
                                      }
                                      className="text-left rounded-md px-2 py-0.5 text-[11px] font-semibold bg-amber-500/15 text-amber-900 dark:text-amber-200 hover:bg-amber-500/25 cursor-pointer"
                                    >
                                      MM/DD → {editDateChoices.mdyIso}
                                    </button>
                                  </div>
                                )}
                                {suggestion && editDraft[h] !== suggestion && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setEditDraft((prev) => ({ ...prev, [h]: suggestion }))
                                    }
                                    className="mt-1 text-[11px] font-semibold text-[#1a73e8] dark:text-[#8ab4f8] hover:underline cursor-pointer"
                                  >
                                    Use {suggestion}
                                  </button>
                                )}
                                {draftIssue && (
                                  <p className="mt-1 text-[11px] text-rose-700 dark:text-rose-300 leading-snug">
                                    {draftIssue.message}
                                  </p>
                                )}
                              </td>
                            );
                          }

                          const cellDiff = rowDiff?.cells[h];
                          const isModified = cellDiff && cellDiff.status !== 'unchanged';
                          return (
                            <td
                              key={h}
                              title={
                                [
                                  isModified ? `${cellDiff.before || '(empty)'} → ${cellDiff.after || '(empty)'}` : '',
                                  ...cellIssues.map((i) => i.message),
                                ]
                                  .filter(Boolean)
                                  .join(' | ') || undefined
                              }
                              onClick={() => {
                                if (!isEditing && isModified) setDiffDrawerRow(row);
                              }}
                              className={`group relative ${cellPad} font-mono text-xs whitespace-nowrap ${
                                hasInvalid
                                  ? 'bg-rose-500/14 text-rose-900 dark:text-rose-200 font-semibold'
                                  : hasWarn
                                  ? 'bg-amber-500/14 text-amber-900 dark:text-amber-200 font-semibold'
                                  : isModified
                                  ? DIFF_CELL_CLASS[cellDiff.status]
                                  : 'text-slate-900 dark:text-slate-100'
                              } ${isModified ? 'cursor-pointer' : ''}`}
                            >
                              {val === '' ? (
                                <span className="italic opacity-80">(missing)</span>
                              ) : (
                                val
                              )}
                              {isModified && (
                                <span className="pointer-events-none hidden group-hover:block absolute left-2 bottom-full mb-1 z-30 rounded-lg border border-border bg-surface-raised px-2 py-1 text-[11px] font-mono text-text shadow-md whitespace-nowrap">
                                  <span className="text-text-muted">{cellDiff.before || '∅'}</span> →{' '}
                                  <span className="text-primary font-semibold">{cellDiff.after || '∅'}</span>
                                </span>
                              )}
                              {cellIssues.length > 0 && (
                                <span className="block font-sans text-[11px] font-medium opacity-90 mt-0.5 max-w-[200px] truncate">
                                  {cellIssues.map((i) => ISSUE_CODE_LABEL[i.code] || i.code).join(', ')}
                                </span>
                              )}
                              {dateChoices && (
                                <div className="mt-1.5 flex flex-col gap-1 font-sans">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onHumanDecision(
                                        row.sourceRow,
                                        'correct',
                                        `Selected DD/MM/YYYY format (${val} → ${dateChoices.dmyIso})`,
                                        { ...row.cleanedValues, [h]: dateChoices.dmyIso }
                                      )
                                    }
                                    className="text-left rounded-md px-2 py-0.5 text-[11px] font-semibold bg-white/80 dark:bg-slate-900/70 border border-amber-500/40 text-amber-900 dark:text-amber-200 hover:bg-amber-500/20 cursor-pointer whitespace-nowrap"
                                  >
                                    DD/MM → {dateChoices.dmyIso}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onHumanDecision(
                                        row.sourceRow,
                                        'correct',
                                        `Selected MM/DD/YYYY format (${val} → ${dateChoices.mdyIso})`,
                                        { ...row.cleanedValues, [h]: dateChoices.mdyIso }
                                      )
                                    }
                                    className="text-left rounded-md px-2 py-0.5 text-[11px] font-semibold bg-white/80 dark:bg-slate-900/70 border border-amber-500/40 text-amber-900 dark:text-amber-200 hover:bg-amber-500/20 cursor-pointer whitespace-nowrap"
                                  >
                                    MM/DD → {dateChoices.mdyIso}
                                  </button>
                                </div>
                              )}
                            </td>
                          );
                        })}

                        <td className="py-3.5 px-3 min-w-[210px]">
                          <p className="text-xs font-mono font-semibold text-rose-800 dark:text-rose-200">
                            {row.reasonCodes.join(' · ')}
                          </p>
                          <p className="mt-1 text-xs text-slate-600 dark:text-slate-300 leading-snug">
                            {row.issues.map((i) => i.message).join(' ')}
                          </p>
                        </td>

                        <td className="py-3.5 px-4 text-right min-w-[230px]">
                          {isEditing ? (
                            <div className="space-y-2 text-left">
                              <input
                                type="text"
                                placeholder="Audit note (optional)…"
                                value={reviewNote}
                                onChange={(e) => setReviewNote(e.target.value)}
                                className="w-full rounded-lg px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-900/20 dark:border-white/20 text-slate-900 dark:text-white"
                              />
                              <p
                                className={`text-[11px] font-medium ${
                                  editValidationIssues.length === 0
                                    ? 'text-emerald-700 dark:text-emerald-300'
                                    : 'text-amber-800 dark:text-amber-300'
                                }`}
                              >
                                {editValidationIssues.length === 0
                                  ? 'Ready — saving will move this row to Cleaned.'
                                  : `${editValidationIssues.length} issue(s) remain — saving keeps this row in Quarantine.`}
                              </p>
                              <div className="flex items-center justify-end gap-2">
                                <button
                                  type="button"
                                  onClick={cancelEdit}
                                  className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-900/10 dark:hover:bg-white/10 cursor-pointer"
                                >
                                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  onClick={() => saveEdit(row.sourceRow)}
                                  className="inline-flex items-center gap-1 rounded-lg bg-[#1a73e8] hover:bg-[#1558b0] dark:bg-[#4285F4] dark:hover:bg-[#5c98f6] px-3 py-1.5 text-xs font-bold text-white cursor-pointer"
                                >
                                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                                  Save &amp; recheck
                                </button>
                              </div>
                            </div>
                          ) : notePrompt ? (
                            <div className="space-y-2 text-left">
                              <input
                                type="text"
                                placeholder={
                                  notePrompt.action === 'keep_as_is'
                                    ? 'Confirm why this warning is valid…'
                                    : 'Reason to exclude…'
                                }
                                value={reviewNote}
                                onChange={(e) => setReviewNote(e.target.value)}
                                className="w-full rounded-lg px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-900/20 dark:border-white/20 text-slate-900 dark:text-white"
                              />
                              <div className="flex items-center justify-end gap-2">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setActionRowNoteId(null);
                                    setReviewNote('');
                                  }}
                                  className="rounded-lg px-2.5 py-1 text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-900/10 cursor-pointer"
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    onHumanDecision(row.sourceRow, notePrompt.action, reviewNote, null);
                                    setActionRowNoteId(null);
                                    setReviewNote('');
                                  }}
                                  className={`rounded-lg px-3 py-1 text-xs font-bold text-white cursor-pointer ${
                                    notePrompt.action === 'exclude'
                                      ? 'bg-rose-600 hover:bg-rose-700'
                                      : 'bg-[#1a73e8] hover:bg-[#1558b0]'
                                  }`}
                                >
                                  Confirm
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="space-y-1.5">
                              <div className="flex flex-wrap items-center justify-end gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => startEdit(row)}
                                  className="inline-flex items-center gap-1 rounded-lg bg-[#1a73e8] hover:bg-[#1558b0] dark:bg-[#4285F4] dark:hover:bg-[#5c98f6] px-2.5 py-1.5 text-xs font-bold text-white cursor-pointer whitespace-nowrap"
                                >
                                  <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                                  Correct
                                </button>
                                <button
                                  type="button"
                                  disabled={!keepInfo.canKeep}
                                  title={keepInfo.summaryReason}
                                  onClick={() => {
                                    cancelEdit();
                                    setActionRowNoteId({ row: row.sourceRow, action: 'keep_as_is' });
                                  }}
                                  className="glass-subtle inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-slate-900 dark:text-white hover:bg-white/80 dark:hover:bg-slate-700/70 cursor-pointer whitespace-nowrap disabled:opacity-45 disabled:cursor-not-allowed"
                                >
                                  {!keepInfo.canKeep && (
                                    <Lock className="h-3 w-3 opacity-80" aria-hidden="true" />
                                  )}
                                  Keep
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    cancelEdit();
                                    setActionRowNoteId({ row: row.sourceRow, action: 'exclude' });
                                  }}
                                  className="rounded-lg border border-rose-500/35 px-2.5 py-1.5 text-xs font-semibold text-rose-700 dark:text-rose-300 hover:bg-rose-500/12 cursor-pointer whitespace-nowrap"
                                >
                                  Exclude
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setDiffDrawerRow(row)}
                                  aria-label={`Compare raw and cleaned values for row ${row.sourceRow}`}
                                  title="Compare before vs after"
                                  className="rounded-lg p-1.5 text-slate-600 dark:text-slate-300 hover:bg-slate-900/10 dark:hover:bg-white/10 cursor-pointer"
                                >
                                  <GitCompareArrows className="h-4 w-4" aria-hidden="true" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => onInspectLineage(row)}
                                  aria-label={`Inspect lineage for row ${row.sourceRow}`}
                                  className="rounded-lg p-1.5 text-slate-600 dark:text-slate-300 hover:bg-slate-900/10 dark:hover:bg-white/10 cursor-pointer"
                                >
                                  <History className="h-4 w-4" aria-hidden="true" />
                                </button>
                              </div>
                              {!keepInfo.canKeep && (
                                <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
                                  Keep blocked — {keepInfo.summaryReason}
                                </p>
                              )}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <Pagination
              label="Quarantine table pagination"
              page={quarantinedSort.page}
              totalPages={quarantinedSort.totalPages}
              pageSize={quarantinedSort.pageSize}
              totalItems={quarantinedSort.totalItems}
              startIndex={quarantinedSort.startIndex}
              endIndex={quarantinedSort.endIndex}
              onPageChange={quarantinedSort.setPage}
              onPageSizeChange={quarantinedSort.setPageSize}
            />
            </>
          )}
        </section>
      )}

      {/* CLEANED OUTPUT TABLE */}
      {subTab === 'cleaned' && (
        <section className="glass-panel rounded-3xl overflow-hidden">
          {visibleCleaned.length === 0 ? (
            <div className="p-12 text-center space-y-2">
              <p className="font-display text-xl font-bold text-slate-950 dark:text-white">
                No cleaned rows yet
              </p>
              <p className="text-sm text-slate-600 dark:text-slate-300">
                Review quarantined rows or relax strict schema rules to populate cleaned output.
              </p>
            </div>
          ) : (
            <>
              <div className="overflow-auto max-h-[65vh]">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="text-white text-xs font-semibold">
                      <th
                        scope="col"
                        className="sticky top-0 left-0 z-30 bg-slate-950 dark:bg-slate-900 border-r border-white/10 py-3 px-3 whitespace-nowrap"
                      >
                        <div className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            aria-label="Select all visible cleaned rows on this page"
                            checked={
                              cleanedSort.pagedItems.length > 0 &&
                              cleanedSort.pagedItems.every((r) => selectedSet.has(r.sourceRow))
                            }
                            onChange={() =>
                              toggleSelectAllOnPage(
                                'cleaned',
                                cleanedSort.pagedItems.map((r) => r.sourceRow)
                              )
                            }
                            className="accent-primary cursor-pointer"
                          />
                          <button
                            type="button"
                            onClick={() => cleanedSort.toggleSort('__row')}
                            className="inline-flex items-center gap-1 cursor-pointer hover:text-white/90"
                          >
                            Source row
                          </button>
                        </div>
                      </th>
                      {visibleHeaders.map((h) => (
                        <SortableTh
                          key={h}
                          label={h}
                          sortKey={h}
                          ariaSort={cleanedSort.getAriaSort(h)}
                          onSort={cleanedSort.toggleSort}
                          mono
                          className="sticky top-0 z-20 bg-slate-950 dark:bg-slate-900 py-3.5 px-3 whitespace-nowrap"
                          filterProps={{
                            column: h,
                            dataType: columnFilterTypes[h] ?? 'text',
                            activeFilter: filterState.columnFilters[h],
                            onApply: handleApplyColumnFilter,
                          }}
                        />
                      ))}
                      <SortableTh
                        label="Status"
                        sortKey="__status"
                        ariaSort={cleanedSort.getAriaSort('__status')}
                        onSort={cleanedSort.toggleSort}
                        className="sticky top-0 z-20 bg-slate-950 dark:bg-slate-900 py-3.5 px-3 whitespace-nowrap"
                      />
                      <th
                        scope="col"
                        className="sticky top-0 z-20 bg-slate-950 dark:bg-slate-900 py-3.5 px-4 text-right whitespace-nowrap"
                      >
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-900/8 dark:divide-white/8">
                    {cleanedSort.pagedItems.map((row) => {
                      const rowDiff = datasetDiff.rowsBySourceRow[row.sourceRow];
                      const changedCount = rowDiff?.totalChangedCells ?? 0;
                      return (
                        <tr key={row.sourceRow} className="hover:bg-white/35 dark:hover:bg-white/5">
                          <td
                            className={`sticky left-0 z-10 bg-surface-raised border-r border-border ${rowNumPad} font-mono text-xs font-semibold tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap`}
                          >
                            <div className="flex items-center gap-2">
                              <input
                                type="checkbox"
                                aria-label={`Select row ${row.sourceRow}`}
                                checked={selectedSet.has(row.sourceRow)}
                                onChange={() => toggleSelectRow('cleaned', row.sourceRow)}
                                className="accent-primary cursor-pointer"
                              />
                              <span>#{row.sourceRow}</span>
                              <RowNotePopover
                                sourceRow={row.sourceRow}
                                note={rowNotes[row.sourceRow] ?? ''}
                                onSave={onSaveRowNote}
                                onDelete={onDeleteRowNote}
                              />
                            </div>
                          </td>
                        {visibleHeaders.map((h) => {
                          const isEditing = editingCell?.sourceRow === row.sourceRow && editingCell?.column === h;
                          if (isEditing) {
                            const colRule = schema.find((s) => s.column === h);
                            const cellValidation = validateEditedCell(editCellValue, colRule?.expectedType);

                            return (
                              <td key={h} className="p-1 font-mono text-xs bg-primary/10 relative z-30 min-w-[140px]">
                                <div className="flex items-center gap-1">
                                  <input
                                    type="text"
                                    autoFocus
                                    value={editCellValue}
                                    onChange={(e) => setEditCellValue(e.target.value)}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter') {
                                        handleCommitInlineEdit(row.sourceRow, h, row.cleanedValues[h] ?? '');
                                      } else if (e.key === 'Escape') {
                                        handleCancelInlineEdit();
                                      }
                                    }}
                                    className="glass-subtle w-full rounded-md px-2 py-1 text-xs font-mono font-bold text-text border border-primary focus:outline-none"
                                  />
                                  <button
                                    type="button"
                                    title="Save edit (Enter)"
                                    onClick={() => handleCommitInlineEdit(row.sourceRow, h, row.cleanedValues[h] ?? '')}
                                    className="p-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer shrink-0"
                                  >
                                    <Check className="h-3 w-3" aria-hidden="true" />
                                  </button>
                                  <button
                                    type="button"
                                    title="Cancel edit (Esc)"
                                    onClick={handleCancelInlineEdit}
                                    className="p-1 rounded bg-slate-200 dark:bg-slate-700 text-text cursor-pointer hover:bg-slate-300 shrink-0"
                                  >
                                    <X className="h-3 w-3" aria-hidden="true" />
                                  </button>
                                </div>
                                {(cellValidation.hasFormulaWarning || !cellValidation.isValid) && (
                                  <div className="absolute left-0 top-full mt-1 z-40 rounded-xl border border-border bg-surface-raised p-2 text-[11px] shadow-lg min-w-[180px] max-w-xs space-y-1 font-sans">
                                    {cellValidation.hasFormulaWarning && (
                                      <p className="text-amber-700 dark:text-amber-400 font-bold flex items-center gap-1">
                                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                        <span>{cellValidation.formulaWarningMessage}</span>
                                      </p>
                                    )}
                                    {!cellValidation.isValid && (
                                      <p className="text-rose-700 dark:text-rose-400 font-bold flex items-center gap-1">
                                        <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                        <span>{cellValidation.typeError}</span>
                                      </p>
                                    )}
                                  </div>
                                )}
                              </td>
                            );
                          }

                          const cellDiff = rowDiff?.cells[h];
                          const status = cellDiff?.status ?? 'unchanged';
                          const isChanged = status !== 'unchanged';
                          return (
                            <td
                              key={h}
                              onDoubleClick={() => handleStartInlineEdit(row.sourceRow, h, row.cleanedValues[h] ?? '')}
                              title={
                                isChanged
                                  ? `${cellDiff.before || '(empty)'} → ${cellDiff.after || '(empty)'} · Double-click to edit`
                                  : 'Double-click to edit cell'
                              }
                              className={`group relative ${cellPad} font-mono text-xs whitespace-nowrap cursor-pointer ${DIFF_CELL_CLASS[status]}`}
                            >
                              <div className="flex items-center justify-between gap-1.5">
                                {isChanged ? (
                                  <button
                                    type="button"
                                    onClick={() => setDiffDrawerRow(row)}
                                    className="inline-flex items-center gap-1 rounded-sm text-left cursor-pointer focus-visible:outline-2 focus-visible:outline-focus-ring"
                                  >
                                    <span>
                                      {row.cleanedValues[h] === '' ? (
                                        <span className="italic opacity-60">(empty)</span>
                                      ) : (
                                        row.cleanedValues[h]
                                      )}
                                    </span>
                                    <span className="pointer-events-none hidden group-hover:block group-focus-within:block absolute left-2 bottom-full mb-1 z-30 rounded-lg border border-border bg-surface-raised px-2 py-1 text-[11px] font-mono text-text shadow-md whitespace-nowrap">
                                      <span className="text-text-muted">{cellDiff.before || '∅'}</span>{' '}
                                      →{' '}
                                      <span className="text-primary font-semibold">
                                        {cellDiff.after || '∅'}
                                      </span>
                                    </span>
                                  </button>
                                ) : row.cleanedValues[h] === '' ? (
                                  <span className="italic opacity-60">(empty)</span>
                                ) : (
                                  row.cleanedValues[h]
                                )}
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleStartInlineEdit(row.sourceRow, h, row.cleanedValues[h] ?? '');
                                  }}
                                  title="Edit cell (Double-click)"
                                  className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-black/10 dark:hover:bg-white/10 text-text-muted hover:text-text cursor-pointer transition-opacity"
                                >
                                  <Edit3 className="h-3 w-3" aria-hidden="true" />
                                </button>
                              </div>
                            </td>
                          );
                        })}
                        <td className={`${cellPad} text-xs font-semibold whitespace-nowrap`}>
                          {row.status === 'approved_override' ? (
                            <span className="text-amber-700 dark:text-amber-300">
                              Kept (warning confirmed)
                            </span>
                          ) : changedCount > 0 ? (
                            <span className="text-emerald-700 dark:text-emerald-300">
                              Cleaned ({changedCount} fixed)
                            </span>
                          ) : (
                            <span className="text-slate-600 dark:text-slate-400">Clean</span>
                          )}
                        </td>
                        <td className={`${cellPad} text-right whitespace-nowrap`}>
                          <div className="inline-flex items-center gap-3">
                            {row.humanDecision && (
                              <button
                                type="button"
                                onClick={() => onRestoreRow(row.sourceRow)}
                                className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700 dark:text-amber-300 hover:underline cursor-pointer whitespace-nowrap"
                              >
                                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                                Restore
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setDiffDrawerRow(row)}
                              className="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline cursor-pointer whitespace-nowrap"
                            >
                              <GitCompareArrows className="h-3.5 w-3.5" aria-hidden="true" />
                              Diff
                            </button>
                            <button
                              type="button"
                              onClick={() => onInspectLineage(row)}
                              className="inline-flex items-center gap-1.5 text-xs font-semibold text-teal-700 dark:text-teal-300 hover:underline cursor-pointer whitespace-nowrap"
                            >
                              <History className="h-3.5 w-3.5" aria-hidden="true" />
                              Trace
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <Pagination
              label="Cleaned table pagination"
              page={cleanedSort.page}
              totalPages={cleanedSort.totalPages}
              pageSize={cleanedSort.pageSize}
              totalItems={cleanedSort.totalItems}
              startIndex={cleanedSort.startIndex}
              endIndex={cleanedSort.endIndex}
              onPageChange={cleanedSort.setPage}
              onPageSizeChange={cleanedSort.setPageSize}
            />
            </>
          )}
        </section>
      )}

      {/* EXCLUDED TABLE */}
      {subTab === 'excluded' && (
        <section className="glass-panel rounded-3xl overflow-hidden">
          {visibleExcluded.length === 0 ? (
            <div className="p-12 text-center space-y-2">
              <Trash2 className="h-9 w-9 mx-auto text-slate-400" aria-hidden="true" />
              <p className="font-display text-xl font-bold text-slate-950 dark:text-white">
                No excluded records
              </p>
              <p className="text-sm text-slate-600 dark:text-slate-300">
                Exact duplicates and rows excluded during human review appear here with full provenance.
              </p>
            </div>
          ) : (
            <>
              <div className="overflow-auto max-h-[65vh]">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="text-white text-xs font-semibold">
                      <th
                        scope="col"
                        className="sticky top-0 left-0 z-30 bg-slate-950 dark:bg-slate-900 border-r border-white/10 py-3 px-3 whitespace-nowrap"
                      >
                        <div className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            aria-label="Select all visible excluded rows on this page"
                            checked={
                              excludedSort.pagedItems.length > 0 &&
                              excludedSort.pagedItems.every((r) => selectedSet.has(r.sourceRow))
                            }
                            onChange={() =>
                              toggleSelectAllOnPage(
                                'excluded',
                                excludedSort.pagedItems.map((r) => r.sourceRow)
                              )
                            }
                            className="accent-primary cursor-pointer"
                          />
                          <button
                            type="button"
                            onClick={() => excludedSort.toggleSort('__row')}
                            className="inline-flex items-center gap-1 cursor-pointer hover:text-white/90"
                          >
                            Source row
                          </button>
                        </div>
                      </th>
                      {visibleHeaders.map((h) => (
                        <SortableTh
                          key={h}
                          label={h}
                          sortKey={h}
                          ariaSort={excludedSort.getAriaSort(h)}
                          onSort={excludedSort.toggleSort}
                          mono
                          className="sticky top-0 z-20 bg-slate-950 dark:bg-slate-900 py-3.5 px-3 whitespace-nowrap"
                          filterProps={{
                            column: h,
                            dataType: columnFilterTypes[h] ?? 'text',
                            activeFilter: filterState.columnFilters[h],
                            onApply: handleApplyColumnFilter,
                          }}
                        />
                      ))}
                      <SortableTh
                        label="Exclusion reason"
                        sortKey="__reason"
                        ariaSort={excludedSort.getAriaSort('__reason')}
                        onSort={excludedSort.toggleSort}
                        className="sticky top-0 z-20 bg-slate-950 dark:bg-slate-900 py-3.5 px-3 whitespace-nowrap"
                      />
                      <th
                        scope="col"
                        className="sticky top-0 z-20 bg-slate-950 dark:bg-slate-900 py-3.5 px-4 text-right whitespace-nowrap"
                      >
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-900/8 dark:divide-white/8">
                    {excludedSort.pagedItems.map((row) => (
                      <tr key={row.sourceRow} className="opacity-90 hover:opacity-100">
                        <td
                          className={`sticky left-0 z-10 bg-surface-raised border-r border-border ${rowNumPad} font-mono text-xs font-semibold tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap`}
                        >
                          <div className="flex items-center gap-2">
                            <input
                              type="checkbox"
                              aria-label={`Select row ${row.sourceRow}`}
                              checked={selectedSet.has(row.sourceRow)}
                              onChange={() => toggleSelectRow('excluded', row.sourceRow)}
                              className="accent-primary cursor-pointer"
                            />
                            <span>#{row.sourceRow}</span>
                          </div>
                        </td>
                      {visibleHeaders.map((h) => (
                        <td key={h} className={`${cellPad} font-mono text-xs text-slate-700 dark:text-slate-300 whitespace-nowrap`}>
                          {row.originalValues[h] || '—'}
                        </td>
                      ))}
                      <td className={`${cellPad} text-xs text-rose-700 dark:text-rose-300`}>
                        {row.humanDecision?.note || row.reasonCodes.join(', ')}
                      </td>
                      <td className={`${cellPad} text-right whitespace-nowrap`}>
                        <div className="inline-flex items-center gap-3">
                          <button
                            type="button"
                            onClick={() => onRestoreRow(row.sourceRow)}
                            className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700 dark:text-amber-300 hover:underline cursor-pointer whitespace-nowrap"
                          >
                            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                            Restore
                          </button>
                          <button
                            type="button"
                            onClick={() => setDiffDrawerRow(row)}
                            className="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline cursor-pointer whitespace-nowrap"
                          >
                            <GitCompareArrows className="h-3.5 w-3.5" aria-hidden="true" />
                            Diff
                          </button>
                          <button
                            type="button"
                            onClick={() => onInspectLineage(row)}
                            className="inline-flex items-center gap-1.5 text-xs font-semibold text-teal-700 dark:text-teal-300 hover:underline cursor-pointer whitespace-nowrap"
                          >
                            <History className="h-3.5 w-3.5" aria-hidden="true" />
                            Trace
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination
              label="Excluded table pagination"
              page={excludedSort.page}
              totalPages={excludedSort.totalPages}
              pageSize={excludedSort.pageSize}
              totalItems={excludedSort.totalItems}
              startIndex={excludedSort.startIndex}
              endIndex={excludedSort.endIndex}
              onPageChange={excludedSort.setPage}
              onPageSizeChange={excludedSort.setPageSize}
            />
            </>
          )}
        </section>
      )}

      {/* ORIGINAL PRESERVED RAW DATA */}
      {subTab === 'original' && (
        <section className="glass-panel rounded-3xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-900/10 dark:border-white/10 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-slate-800 dark:text-slate-200">
              Read-only snapshot of uploaded file ({dataset.fileName})
            </span>
            <span className="font-mono text-slate-600 dark:text-slate-400">
              SHA-256: {dataset.sha256.slice(0, 20)}…
            </span>
          </div>
          <div className="overflow-auto max-h-[65vh]">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="text-white text-xs font-semibold">
                  <th
                    scope="col"
                    className="sticky top-0 left-0 z-30 bg-slate-950 dark:bg-slate-900 border-r border-white/10 py-3 px-3 whitespace-nowrap"
                  >
                    <div className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        aria-label="Select all visible original rows on this page"
                        checked={
                          originalSort.pagedItems.length > 0 &&
                          originalSort.pagedItems.every((r) => selectedSet.has(r.sourceRow))
                        }
                        onChange={() =>
                          toggleSelectAllOnPage(
                            'original',
                            originalSort.pagedItems.map((r) => r.sourceRow)
                          )
                        }
                        className="accent-primary cursor-pointer"
                      />
                      <button
                        type="button"
                        onClick={() => originalSort.toggleSort('__row')}
                        className="inline-flex items-center gap-1 cursor-pointer hover:text-white/90"
                      >
                        Source row
                      </button>
                    </div>
                  </th>
                  {visibleHeaders.map((h) => (
                    <SortableTh
                      key={h}
                      label={h}
                      sortKey={h}
                      ariaSort={originalSort.getAriaSort(h)}
                      onSort={originalSort.toggleSort}
                      mono
                      className="sticky top-0 z-20 bg-slate-950 dark:bg-slate-900 py-3.5 px-3 whitespace-nowrap"
                      filterProps={{
                        column: h,
                        dataType: columnFilterTypes[h] ?? 'text',
                        activeFilter: filterState.columnFilters[h],
                        onApply: handleApplyColumnFilter,
                      }}
                    />
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-900/8 dark:divide-white/8">
                {originalSort.pagedItems.map((r) => (
                  <tr key={r.sourceRow} className="hover:bg-white/30 dark:hover:bg-white/5">
                    <td
                      className={`sticky left-0 z-10 bg-surface-raised border-r border-border ${rowNumPad} font-mono text-xs font-semibold tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap`}
                    >
                      <div className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          aria-label={`Select row ${r.sourceRow}`}
                          checked={selectedSet.has(r.sourceRow)}
                          onChange={() => toggleSelectRow('original', r.sourceRow)}
                          className="accent-primary cursor-pointer"
                        />
                        <span>#{r.sourceRow}</span>
                      </div>
                    </td>
                    {visibleHeaders.map((h) => (
                      <td key={h} className={`${cellPad} font-mono text-xs text-slate-900 dark:text-slate-100 whitespace-nowrap`}>
                        {r.values[h] === '' ? (
                          <span className="italic text-amber-700 dark:text-amber-300">(missing)</span>
                        ) : (
                          r.values[h]
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pagination
            label="Original table pagination"
            page={originalSort.page}
            totalPages={originalSort.totalPages}
            pageSize={originalSort.pageSize}
            totalItems={originalSort.totalItems}
            startIndex={originalSort.startIndex}
            endIndex={originalSort.endIndex}
            onPageChange={originalSort.setPage}
            onPageSizeChange={originalSort.setPageSize}
          />
        </section>
      )}
      {/* Slide-over Row Diff Drawer */}
      <RowDiffDrawer
        row={diffDrawerRow}
        diff={diffDrawerRow ? datasetDiff.rowsBySourceRow[diffDrawerRow.sourceRow] ?? null : null}
        headers={dataset.headers}
        note={diffDrawerRow ? rowNotes[diffDrawerRow.sourceRow] ?? '' : ''}
        onSaveNote={onSaveRowNote}
        onDeleteNote={onDeleteRowNote}
        onClose={() => setDiffDrawerRow(null)}
      />
    </div>
  );
}
