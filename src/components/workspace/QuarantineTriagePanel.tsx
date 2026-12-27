import { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Edit3,
  Filter,
  RotateCcw,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import type { ProcessedRow, ColumnSchemaRule } from '../../types/pipeline';
import { groupQuarantinedRows, type QuarantineGroup } from '../../utils/quarantineTriageService';
import { StatusBadge } from './WorkspacePrimitives';

interface QuarantineTriagePanelProps {
  processedRows: readonly ProcessedRow[];
  headers: readonly string[];
  schema: readonly ColumnSchemaRule[];
  onTriageAction: (
    sourceRow: number,
    action: 'readmit' | 'drop' | 'repair_and_readmit',
    repairedValues?: Record<string, string>
  ) => { error?: string };
  onBulkTriageAction: (
    sourceRows: readonly number[],
    action: 'readmit' | 'drop'
  ) => void;
}

export function QuarantineTriagePanel({
  processedRows,
  headers,
  schema,
  onTriageAction,
  onBulkTriageAction,
}: QuarantineTriagePanelProps) {
  const [selectedReasonCode, setSelectedReasonCode] = useState<string | null>(null);
  const [repairingRowNumber, setRepairingRowNumber] = useState<number | null>(null);
  const [editValues, setEditValues] = useState<Record<string, string>>({});
  const [triageError, setTriageError] = useState<string | null>(null);
  const [selectedRows, setSelectedRows] = useState<number[]>([]);

  const groups = groupQuarantinedRows(processedRows);
  const quarantinedRows = processedRows.filter((r) => r.status === 'quarantined');

  const filteredRows = selectedReasonCode
    ? quarantinedRows.filter((r) => r.reasonCodes.includes(selectedReasonCode as any))
    : quarantinedRows;

  const handleToggleSelectRow = (rowNum: number) => {
    setSelectedRows((prev) =>
      prev.includes(rowNum) ? prev.filter((n) => n !== rowNum) : [...prev, rowNum]
    );
  };

  const handleSelectAllGroup = (group: QuarantineGroup) => {
    const allIds = group.sourceRows;
    const isAllSelected = allIds.every((id) => selectedRows.includes(id));
    if (isAllSelected) {
      setSelectedRows((prev) => prev.filter((id) => !allIds.includes(id)));
    } else {
      const union = Array.from(new Set([...selectedRows, ...allIds]));
      setSelectedRows(union);
    }
  };

  const startRepair = (row: ProcessedRow) => {
    setRepairingRowNumber(row.sourceRow);
    setEditValues({ ...row.cleanedValues });
    setTriageError(null);
  };

  const handleSaveRepair = (rowNum: number) => {
    setTriageError(null);
    const res = onTriageAction(rowNum, 'repair_and_readmit', editValues);
    if (res.error) {
      setTriageError(res.error);
    } else {
      setRepairingRowNumber(null);
      setEditValues({});
    }
  };

  return (
    <div className="space-y-6">
      {/* Header & Failure Group Cards */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-xl sm:text-2xl font-bold text-slate-900 dark:text-white">
            Quarantine Triage Workbench
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Grouped by failure reason. Inspect masked sample values, perform inline repairs with live validation, or re-admit rows to cleaned output.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <StatusBadge
            status={quarantinedRows.length > 0 ? 'warning' : 'success'}
            label={`${quarantinedRows.length} quarantined row${quarantinedRows.length === 1 ? '' : 's'}`}
          />
          {selectedRows.length > 0 && (
            <div className="flex items-center gap-1.5 ml-2">
              <button
                type="button"
                onClick={() => {
                  onBulkTriageAction(selectedRows, 'readmit');
                  setSelectedRows([]);
                }}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer"
              >
                Re-admit {selectedRows.length} selected
              </button>
              <button
                type="button"
                onClick={() => {
                  onBulkTriageAction(selectedRows, 'drop');
                  setSelectedRows([]);
                }}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer"
              >
                Drop {selectedRows.length} selected
              </button>
            </div>
          )}
        </div>
      </div>

      {triageError && (
        <div
          role="alert"
          className="rounded-2xl border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/50 p-4 text-sm font-semibold text-rose-900 dark:text-rose-200 flex items-center justify-between gap-3"
        >
          <span>{triageError}</span>
          <button type="button" onClick={() => setTriageError(null)} className="cursor-pointer">
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Failure Groups Filter Cards */}
      <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
        <button
          type="button"
          onClick={() => setSelectedReasonCode(null)}
          className={`text-left rounded-2xl border p-4 transition-all cursor-pointer ${
            selectedReasonCode === null
              ? 'border-teal-500 bg-teal-50/60 dark:bg-teal-950/40 shadow-sm'
              : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 hover:border-slate-300'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs uppercase font-bold tracking-wider text-slate-500">All Quarantined</span>
            <span className="font-mono text-xs font-bold px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
              {quarantinedRows.length}
            </span>
          </div>
          <p className="font-display text-lg font-bold text-slate-900 dark:text-white mt-1">
            Complete Quarantine Queue
          </p>
        </button>

        {groups.map((group) => {
          const isSelected = selectedReasonCode === group.reasonCode;
          return (
            <button
              key={group.reasonCode}
              type="button"
              onClick={() => setSelectedReasonCode(isSelected ? null : group.reasonCode)}
              className={`text-left rounded-2xl border p-4 transition-all cursor-pointer space-y-2 ${
                isSelected
                  ? 'border-amber-500 bg-amber-50/60 dark:bg-amber-950/40 shadow-sm'
                  : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 hover:border-slate-300'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-xs font-bold text-amber-700 dark:text-amber-400">
                  {group.reasonCode}
                </span>
                <span className="font-mono text-xs font-bold px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-900/60 text-amber-800 dark:text-amber-300">
                  {group.count}
                </span>
              </div>
              <div>
                <p className="font-display text-base font-bold text-slate-900 dark:text-white capitalize truncate">
                  {group.label}
                </p>
                <div className="mt-1 flex flex-wrap gap-1">
                  {group.sampleMaskedValues.slice(0, 3).map((s, idx) => (
                    <span
                      key={idx}
                      className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 truncate max-w-[140px]"
                      title={`${s.column}: ${s.rawValue}`}
                    >
                      {s.column}: {s.rawValue}
                    </span>
                  ))}
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {/* Filtered Rows Table */}
      <div className="glass-panel rounded-2xl overflow-hidden">
        <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
            <ShieldAlert className="h-4 w-4 text-amber-600 dark:text-amber-400" aria-hidden="true" />
            <span>
              {selectedReasonCode ? `Quarantined (${selectedReasonCode})` : 'All Quarantined Records'} ({filteredRows.length})
            </span>
          </div>
          {filteredRows.length > 0 && (
            <button
              type="button"
              onClick={() => {
                const groupObj: QuarantineGroup = {
                  reasonCode: selectedReasonCode ?? 'ALL',
                  label: 'all',
                  count: filteredRows.length,
                  sourceRows: filteredRows.map((r) => r.sourceRow),
                  sampleMaskedValues: [],
                };
                handleSelectAllGroup(groupObj);
              }}
              className="text-xs font-semibold text-teal-700 dark:text-teal-300 hover:underline cursor-pointer"
            >
              {filteredRows.every((r) => selectedRows.includes(r.sourceRow)) ? 'Deselect visible' : 'Select visible'}
            </button>
          )}
        </div>

        {filteredRows.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
            No quarantined rows match the selected filter.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs sm:text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/80 text-slate-700 dark:text-slate-300 font-semibold">
                  <th className="p-3 w-10 text-center">
                    <span className="sr-only">Select row</span>
                  </th>
                  <th className="p-3">Row #</th>
                  <th className="p-3">Reason Codes</th>
                  <th className="p-3">Original / Cleaned Values</th>
                  <th className="p-3 text-right">Triage Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {filteredRows.map((row) => {
                  const isSelected = selectedRows.includes(row.sourceRow);
                  const isRepairing = repairingRowNumber === row.sourceRow;

                  return (
                    <tr
                      key={row.sourceRow}
                      className={`transition-colors ${
                        isSelected ? 'bg-teal-50/50 dark:bg-teal-950/20' : 'hover:bg-slate-50/50 dark:hover:bg-slate-800/40'
                      }`}
                    >
                      <td className="p-3 text-center">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => handleToggleSelectRow(row.sourceRow)}
                          aria-label={`Select row ${row.sourceRow}`}
                          className="rounded border-slate-300 text-teal-600 focus:ring-teal-500"
                        />
                      </td>
                      <td className="p-3 font-mono font-bold text-slate-900 dark:text-white tabular-nums">
                        #{row.sourceRow}
                      </td>
                      <td className="p-3">
                        <div className="flex flex-wrap gap-1">
                          {row.reasonCodes.map((code) => (
                            <span
                              key={code}
                              className="font-mono text-[11px] font-bold px-2 py-0.5 rounded bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-800"
                            >
                              {code}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td className="p-3 font-mono text-xs">
                        {isRepairing ? (
                          <div className="space-y-2 py-1 max-w-lg">
                            <p className="text-[11px] font-bold text-teal-700 dark:text-teal-300 font-sans">
                              Edit cell values before re-admission:
                            </p>
                            <div className="grid sm:grid-cols-2 gap-2 max-h-48 overflow-y-auto p-1">
                              {headers.map((col) => (
                                <div key={col} className="space-y-0.5">
                                  <label htmlFor={`repair-${row.sourceRow}-${col}`} className="block text-[10px] font-semibold text-slate-500 truncate">
                                    {col}
                                  </label>
                                  <input
                                    id={`repair-${row.sourceRow}-${col}`}
                                    type="text"
                                    value={editValues[col] ?? row.cleanedValues[col] ?? ''}
                                    onChange={(e) =>
                                      setEditValues((prev) => ({ ...prev, [col]: e.target.value }))
                                    }
                                    className="w-full glass-subtle rounded-lg px-2.5 py-1 text-xs font-mono text-slate-900 dark:text-white"
                                  />
                                </div>
                              ))}
                            </div>
                            <div className="flex items-center gap-2 pt-1">
                              <button
                                type="button"
                                onClick={() => handleSaveRepair(row.sourceRow)}
                                className="px-3 py-1 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-xs font-bold cursor-pointer"
                              >
                                Validate &amp; Re-admit
                              </button>
                              <button
                                type="button"
                                onClick={() => setRepairingRowNumber(null)}
                                className="px-3 py-1 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold cursor-pointer"
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="space-y-1 max-w-xl">
                            {row.issues.map((issue, idx) => (
                              <div key={idx} className="text-rose-700 dark:text-rose-300">
                                <strong className="font-semibold">{issue.column}:</strong> {issue.message}
                              </div>
                            ))}
                            <div className="text-slate-500 truncate">
                              Values: {JSON.stringify(row.originalValues)}
                            </div>
                          </div>
                        )}
                      </td>
                      <td className="p-3 text-right">
                        {!isRepairing && (
                          <div className="flex items-center justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => startRepair(row)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 text-slate-700 dark:text-slate-200 text-xs font-bold cursor-pointer"
                            >
                              <Edit3 className="h-3 w-3" aria-hidden="true" />
                              <span>Repair</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => onTriageAction(row.sourceRow, 'readmit')}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300 text-xs font-bold cursor-pointer"
                            >
                              <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                              <span>Re-admit</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => onTriageAction(row.sourceRow, 'drop')}
                              aria-label={`Confirm drop for row ${row.sourceRow}`}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-300 text-xs font-bold cursor-pointer"
                            >
                              <Trash2 className="h-3 w-3" aria-hidden="true" />
                              <span>Drop</span>
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
