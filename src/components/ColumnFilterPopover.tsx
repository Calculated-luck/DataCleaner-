import { useEffect, useRef, useState } from 'react';
import { Filter, X } from 'lucide-react';
import type {
  ColumnFilter,
  EmptyFilterMode,
  TextFilterOperator,
} from '../utils/gridFilterEngine';
import { isColumnFilterActive } from '../utils/gridFilterEngine';

interface ColumnFilterPopoverProps {
  column: string;
  dataType: 'text' | 'number';
  activeFilter: ColumnFilter | undefined;
  onApply: (column: string, filter: ColumnFilter | undefined) => void;
}

export function ColumnFilterPopover({
  column,
  dataType,
  activeFilter,
  onApply,
}: ColumnFilterPopoverProps) {
  const [open, setOpen] = useState(false);
  const [textOp, setTextOp] = useState<TextFilterOperator>(activeFilter?.textOp ?? 'contains');
  const [textValue, setTextValue] = useState(activeFilter?.textValue ?? '');
  const [minVal, setMinVal] = useState(
    activeFilter?.min !== undefined && Number.isFinite(activeFilter.min) ? String(activeFilter.min) : ''
  );
  const [maxVal, setMaxVal] = useState(
    activeFilter?.max !== undefined && Number.isFinite(activeFilter.max) ? String(activeFilter.max) : ''
  );
  const [emptyMode, setEmptyMode] = useState<EmptyFilterMode>(activeFilter?.emptyMode ?? 'any');

  const containerRef = useRef<HTMLDivElement>(null);
  const isActive = isColumnFilterActive(activeFilter);

  useEffect(() => {
    if (!open) return;
    setTextOp(activeFilter?.textOp ?? 'contains');
    setTextValue(activeFilter?.textValue ?? '');
    setMinVal(
      activeFilter?.min !== undefined && Number.isFinite(activeFilter.min) ? String(activeFilter.min) : ''
    );
    setMaxVal(
      activeFilter?.max !== undefined && Number.isFinite(activeFilter.max) ? String(activeFilter.max) : ''
    );
    setEmptyMode(activeFilter?.emptyMode ?? 'any');
  }, [open, activeFilter]);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [open]);

  const handleApply = () => {
    const parsedMin = minVal.trim() !== '' && Number.isFinite(Number(minVal)) ? Number(minVal) : undefined;
    const parsedMax = maxVal.trim() !== '' && Number.isFinite(Number(maxVal)) ? Number(maxVal) : undefined;

    const next: ColumnFilter =
      dataType === 'number'
        ? {
            type: 'number',
            min: parsedMin,
            max: parsedMax,
            emptyMode,
          }
        : {
            type: 'text',
            textOp,
            textValue: textValue.trim(),
            emptyMode,
          };

    onApply(column, isColumnFilterActive(next) ? next : undefined);
    setOpen(false);
  };

  const handleClear = () => {
    onApply(column, undefined);
    setTextValue('');
    setMinVal('');
    setMaxVal('');
    setEmptyMode('any');
    setOpen(false);
  };

  return (
    <div ref={containerRef} className="relative inline-flex items-center shrink-0">
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setOpen((prev) => !prev);
        }}
        aria-label={`Filter column ${column}${isActive ? ' (active)' : ''}`}
        aria-expanded={open}
        className={`rounded p-1 transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-white/80 ${
          isActive
            ? 'bg-primary text-on-primary'
            : 'text-white/55 hover:text-white hover:bg-white/15'
        }`}
      >
        <Filter className="h-3 w-3" aria-hidden="true" />
      </button>

      {open && (
        <div
          role="dialog"
          aria-label={`Filter ${column}`}
          onClick={(e) => e.stopPropagation()}
          className="absolute right-0 top-full mt-2 z-50 w-64 rounded-2xl border border-border bg-surface-raised text-text p-3.5 shadow-lg space-y-3 font-sans font-normal text-xs normal-case tracking-normal text-left"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-text truncate" title={column}>
              Filter <span className="font-mono">{column}</span>
            </span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close filter popover"
              className="rounded p-0.5 text-text-muted hover:text-text cursor-pointer"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          <label className="block space-y-1">
            <span className="text-[11px] font-medium text-text-muted">Presence</span>
            <select
              value={emptyMode}
              onChange={(e) => setEmptyMode(e.target.value as EmptyFilterMode)}
              className="w-full rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs text-text focus:outline-2 focus:outline-focus-ring"
            >
              <option value="any">Any value</option>
              <option value="empty">Empty only</option>
              <option value="not_empty">Non-empty only</option>
            </select>
          </label>

          {dataType === 'number' ? (
            <div className="grid grid-cols-2 gap-2">
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-text-muted">Min</span>
                <input
                  type="number"
                  value={minVal}
                  onChange={(e) => setMinVal(e.target.value)}
                  placeholder="Any"
                  className="w-full rounded-lg border border-border bg-surface px-2.5 py-1.5 font-mono text-xs text-text focus:outline-2 focus:outline-focus-ring"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-text-muted">Max</span>
                <input
                  type="number"
                  value={maxVal}
                  onChange={(e) => setMaxVal(e.target.value)}
                  placeholder="Any"
                  className="w-full rounded-lg border border-border bg-surface px-2.5 py-1.5 font-mono text-xs text-text focus:outline-2 focus:outline-focus-ring"
                />
              </label>
            </div>
          ) : (
            <div className="space-y-2">
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-text-muted">Match</span>
                <select
                  value={textOp}
                  onChange={(e) => setTextOp(e.target.value as TextFilterOperator)}
                  className="w-full rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs text-text focus:outline-2 focus:outline-focus-ring"
                >
                  <option value="contains">Contains</option>
                  <option value="equals">Equals</option>
                  <option value="startsWith">Starts with</option>
                </select>
              </label>
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-text-muted">Value</span>
                <input
                  type="text"
                  value={textValue}
                  onChange={(e) => setTextValue(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleApply();
                  }}
                  placeholder="Type to filter…"
                  className="w-full rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs text-text focus:outline-2 focus:outline-focus-ring"
                />
              </label>
            </div>
          )}

          <div className="flex items-center justify-between gap-2 pt-1 border-t border-border">
            <button
              type="button"
              onClick={handleClear}
              className="rounded-lg px-2 py-1 text-xs font-medium text-text-muted hover:text-text cursor-pointer"
            >
              Clear
            </button>
            <button
              type="button"
              onClick={handleApply}
              className="rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-on-primary hover:opacity-90 cursor-pointer"
            >
              Apply
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
