import { useEffect, useRef, useState } from 'react';
import { StickyNote, Trash2, X } from 'lucide-react';

interface RowNotePopoverProps {
  sourceRow: number;
  note: string;
  onSave: (sourceRow: number, text: string) => void;
  onDelete: (sourceRow: number) => void;
}

export function RowNotePopover({
  sourceRow,
  note,
  onSave,
  onDelete,
}: RowNotePopoverProps) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(note);
  const containerRef = useRef<HTMLDivElement>(null);
  const hasNote = note.trim().length > 0;

  useEffect(() => {
    if (open) setDraft(note);
  }, [open, note]);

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

  const handleSave = () => {
    const trimmed = draft.trim();
    if (!trimmed) {
      onDelete(sourceRow);
    } else {
      onSave(sourceRow, trimmed);
    }
    setOpen(false);
  };

  return (
    <div ref={containerRef} className="relative inline-flex items-center">
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setOpen((prev) => !prev);
        }}
        title={hasNote ? `Note: ${note}` : `Add note to row #${sourceRow}`}
        aria-label={hasNote ? `Edit note for row ${sourceRow}` : `Add note for row ${sourceRow}`}
        aria-expanded={open}
        className={`inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
          hasNote
            ? 'bg-attention/15 text-attention border border-attention/35 hover:bg-attention/25'
            : 'text-text-muted hover:text-text hover:bg-surface'
        }`}
      >
        <StickyNote className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        {hasNote && <span>Note</span>}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label={`Row #${sourceRow} note`}
          onClick={(e) => e.stopPropagation()}
          className="absolute left-0 top-full mt-1.5 z-50 w-64 rounded-2xl border border-border bg-surface-raised p-3 shadow-lg space-y-2.5 text-left font-sans"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-text">Note · Row #{sourceRow}</span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close note popover"
              className="rounded p-0.5 text-text-muted hover:text-text cursor-pointer"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
          <textarea
            rows={3}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Record review context or follow-up…"
            className="w-full rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs text-text placeholder:text-text-muted focus:outline-2 focus:outline-focus-ring resize-none"
          />
          <div className="flex items-center justify-between gap-2">
            {hasNote ? (
              <button
                type="button"
                onClick={() => {
                  onDelete(sourceRow);
                  setOpen(false);
                }}
                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-danger hover:bg-danger/10 cursor-pointer"
              >
                <Trash2 className="h-3 w-3" aria-hidden="true" />
                Delete
              </button>
            ) : (
              <span />
            )}
            <button
              type="button"
              onClick={handleSave}
              className="rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-on-primary hover:opacity-90 cursor-pointer"
            >
              Save note
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
