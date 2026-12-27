import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Command,
  CornerDownLeft,
  Keyboard,
  Search,
  X,
} from 'lucide-react';
import { AccessibleModal } from './workspace/WorkspacePrimitives';

export type CommandCategory =
  | 'Navigate'
  | 'Dataset Scope'
  | 'Demo Data'
  | 'Actions'
  | 'Workspace';

export interface PaletteCommand {
  id: string;
  title: string;
  description?: string;
  category: CommandCategory;
  shortcut?: string;
  keywords?: readonly string[];
  disabled?: boolean;
  disabledReason?: string;
  onExecute: () => void;
}

/**
 * Returns true if the event target is a text input, textarea, select, or contentEditable region
 * so global single-key shortcuts never interfere while typing.
 */
export function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as {
    tagName?: string;
    isContentEditable?: boolean;
    getAttribute?: (name: string) => string | null;
    closest?: (selector: string) => unknown;
  };

  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable === true) return true;
  if (typeof el.getAttribute === 'function') {
    const ce = el.getAttribute('contenteditable');
    if (ce === '' || ce === 'true' || ce === 'plaintext-only') return true;
  }
  if (typeof el.closest === 'function') {
    try {
      if (el.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]')) {
        return true;
      }
    } catch {
      // Ignore selector errors in lightweight test environments
    }
  }
  return false;
}

function fuzzyScore(text: string, query: string): number {
  const hay = text.toLowerCase();
  const needle = query.toLowerCase();
  if (!needle) return 1;

  const exactIdx = hay.indexOf(needle);
  if (exactIdx !== -1) {
    // Stronger score for exact prefix or word-boundary matches
    const boundaryBonus = exactIdx === 0 || /[\s\-_/]/.test(hay[exactIdx - 1]) ? 40 : 15;
    return 100 + boundaryBonus - Math.min(exactIdx, 40);
  }

  let score = 0;
  let hayIdx = 0;
  let consecutive = 0;
  for (let i = 0; i < needle.length; i++) {
    const ch = needle[i];
    const found = hay.indexOf(ch, hayIdx);
    if (found === -1) return 0;
    if (found === hayIdx) {
      consecutive += 1;
      score += 8 + consecutive * 2;
    } else {
      consecutive = 0;
      score += 3;
    }
    hayIdx = found + 1;
  }
  return score;
}

/**
 * Deterministically fuzzy-filters and ranks command palette actions.
 */
export function filterCommands(
  commands: readonly PaletteCommand[],
  query: string
): PaletteCommand[] {
  const trimmed = query.trim();
  if (!trimmed) return [...commands];

  const scored: Array<{ cmd: PaletteCommand; score: number; index: number }> = [];
  commands.forEach((cmd, index) => {
    const titleScore = fuzzyScore(cmd.title, trimmed) * 2;
    const catScore = fuzzyScore(cmd.category, trimmed);
    const descScore = cmd.description ? fuzzyScore(cmd.description, trimmed) * 0.8 : 0;
    const kwScore = cmd.keywords
      ? Math.max(0, ...cmd.keywords.map((kw) => fuzzyScore(kw, trimmed) * 1.3))
      : 0;

    const total = Math.max(titleScore, catScore, descScore, kwScore);
    if (total > 0) {
      scored.push({ cmd, score: total, index });
    }
  });

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.index - b.index;
  });

  return scored.map((entry) => entry.cmd);
}

export interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  commands: readonly PaletteCommand[];
}

export function CommandPalette({ isOpen, onClose, commands }: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const previousActiveRef = useRef<HTMLElement | null>(null);

  const filtered = useMemo(() => filterCommands(commands, query), [commands, query]);

  useEffect(() => {
    if (isOpen) {
      previousActiveRef.current = document.activeElement as HTMLElement | null;
      setQuery('');
      setActiveIndex(0);
      const timer = window.setTimeout(() => {
        inputRef.current?.focus();
      }, 20);
      return () => window.clearTimeout(timer);
    }

    if (previousActiveRef.current && typeof previousActiveRef.current.focus === 'function') {
      previousActiveRef.current.focus();
      previousActiveRef.current = null;
    }
  }, [isOpen]);

  useEffect(() => {
    if (activeIndex >= filtered.length) {
      setActiveIndex(0);
    }
  }, [filtered.length, activeIndex]);

  useEffect(() => {
    if (!isOpen || !listRef.current) return;
    const item = listRef.current.querySelector<HTMLElement>(`[data-cmd-index="${activeIndex}"]`);
    if (item && typeof item.scrollIntoView === 'function') {
      item.scrollIntoView({ block: 'nearest' });
    }
  }, [isOpen, activeIndex]);

  if (!isOpen) return null;

  const executeItem = (cmd: PaletteCommand | undefined) => {
    if (!cmd || cmd.disabled) return;
    onClose();
    cmd.onExecute();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (filtered.length === 0) return;
      setActiveIndex((prev) => (prev + 1) % filtered.length);
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (filtered.length === 0) return;
      setActiveIndex((prev) => (prev - 1 + filtered.length) % filtered.length);
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      executeItem(filtered[activeIndex]);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
      onKeyDown={handleKeyDown}
      className="fixed inset-0 z-50 flex items-start justify-center pt-[12vh] px-4 sm:px-6"
    >
      <div
        className="fixed inset-0 bg-slate-950/65 backdrop-blur-sm"
        onClick={onClose}
        aria-hidden="true"
      />
      <div className="relative w-full max-w-2xl rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden animate-glass-in">
        {/* Search Input */}
        <div className="flex items-center gap-3 px-4 py-3.5 border-b border-slate-200 dark:border-slate-800">
          <Search className="h-5 w-5 text-slate-400 shrink-0" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            placeholder="Type a command or jump to a stage…"
            aria-label="Search commands"
            aria-autocomplete="list"
            aria-controls="command-palette-list"
            aria-activedescendant={filtered[activeIndex] ? `cmd-opt-${filtered[activeIndex].id}` : undefined}
            className="flex-1 bg-transparent text-sm sm:text-base font-medium text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none"
          />
          <kbd className="hidden sm:inline-flex items-center rounded-md border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 text-[11px] font-mono font-semibold text-slate-500 dark:text-slate-400">
            Esc
          </kbd>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close command palette"
            className="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Results */}
        <ul
          ref={listRef}
          id="command-palette-list"
          role="listbox"
          aria-label="Available commands"
          className="max-h-[55vh] overflow-y-auto p-2 space-y-1"
        >
          {filtered.length === 0 ? (
            <li className="px-4 py-8 text-center text-sm text-slate-500 dark:text-slate-400">
              No commands match <span className="font-mono font-semibold">&ldquo;{query}&rdquo;</span>.
            </li>
          ) : (
            filtered.map((cmd, idx) => {
              const isSelected = idx === activeIndex;
              return (
                <li
                  key={cmd.id}
                  id={`cmd-opt-${cmd.id}`}
                  role="option"
                  aria-selected={isSelected}
                  aria-disabled={cmd.disabled || undefined}
                  data-cmd-index={idx}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => executeItem(cmd)}
                  className={`flex items-center justify-between gap-3 rounded-xl px-3.5 py-2.5 transition-colors ${
                    cmd.disabled
                      ? 'opacity-50 cursor-not-allowed'
                      : 'cursor-pointer'
                  } ${
                    isSelected
                      ? 'bg-[#1a73e8]/12 dark:bg-[#4285F4]/20 text-slate-950 dark:text-white'
                      : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800/70'
                  }`}
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-bold truncate">{cmd.title}</span>
                      <span className="text-[10px] uppercase tracking-wider font-bold px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 shrink-0">
                        {cmd.category}
                      </span>
                    </div>
                    {(cmd.description || cmd.disabledReason) && (
                      <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                        {cmd.disabled && cmd.disabledReason ? cmd.disabledReason : cmd.description}
                      </p>
                    )}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {cmd.shortcut && (
                      <kbd className="rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-1.5 py-0.5 text-[11px] font-mono font-semibold text-slate-500 dark:text-slate-400">
                        {cmd.shortcut}
                      </kbd>
                    )}
                    {isSelected && !cmd.disabled && (
                      <CornerDownLeft className="h-3.5 w-3.5 text-[#1a73e8] dark:text-[#8ab4f8]" aria-hidden="true" />
                    )}
                  </div>
                </li>
              );
            })
          )}
        </ul>

        {/* Footer Hints */}
        <div className="px-4 py-2.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/70 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1">
              <kbd className="font-mono px-1 rounded border border-slate-300 dark:border-slate-700">↑↓</kbd>
              Navigate
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="font-mono px-1 rounded border border-slate-300 dark:border-slate-700">Enter</kbd>
              Execute
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="font-mono px-1 rounded border border-slate-300 dark:border-slate-700">Esc</kbd>
              Close
            </span>
          </div>
          <span className="inline-flex items-center gap-1 font-medium">
            <Command className="h-3 w-3" aria-hidden="true" />
            {filtered.length} action{filtered.length === 1 ? '' : 's'}
          </span>
        </div>
      </div>
    </div>
  );
}

const SHORTCUT_GROUPS = [
  {
    title: 'Global & Palette',
    items: [
      { keys: 'Ctrl+K / Cmd+K', label: 'Open Command Palette' },
      { keys: '?', label: 'Show Keyboard Shortcuts' },
      { keys: 'Esc', label: 'Close active palette, modal, or tour' },
    ],
  },
  {
    title: 'Command Palette',
    items: [
      { keys: '↑ / ↓', label: 'Move through matching actions' },
      { keys: 'Enter', label: 'Run highlighted command' },
    ],
  },
  {
    title: 'Workspace & Tables',
    items: [
      { keys: 'Ctrl+Z / Cmd+Z', label: 'Undo cell edit or recipe rule' },
      { keys: 'Ctrl+Y / Cmd+Shift+Z', label: 'Redo previously undone action' },
      { keys: 'Double-Click', label: 'Inline cell edit on Cleaned rows' },
      { keys: '← / →', label: 'Navigate between accessible tabs' },
      { keys: 'Home / End', label: 'Jump to first or last tab' },
      { keys: 'Tab / Shift+Tab', label: 'Cycle focus within dialogs and drawers' },
      { keys: 'Space / Enter', label: 'Activate focused buttons and toggles' },
    ],
  },
] as const;

export interface KeyboardShortcutsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function KeyboardShortcutsModal({ isOpen, onClose }: KeyboardShortcutsModalProps) {
  return (
    <AccessibleModal
      isOpen={isOpen}
      onClose={onClose}
      title="Keyboard shortcuts"
      description="Single-key shortcuts are automatically disabled while typing inside form inputs, search boxes, or editors."
      maxWidthClass="max-w-xl"
      footer={
        <button
          type="button"
          onClick={onClose}
          className="inline-flex items-center gap-2 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-white dark:hover:bg-slate-100 px-4 py-2 text-sm font-bold text-white dark:text-slate-950 transition-colors cursor-pointer"
        >
          Done
        </button>
      }
    >
      <div className="space-y-5">
        {SHORTCUT_GROUPS.map((group) => (
          <div key={group.title} className="space-y-2">
            <h3 className="flex items-center gap-2 text-xs uppercase tracking-wider font-bold text-slate-500 dark:text-slate-400">
              <Keyboard className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{group.title}</span>
            </h3>
            <ul className="divide-y divide-slate-200 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
              {group.items.map((item) => (
                <li
                  key={item.keys}
                  className="flex items-center justify-between gap-4 px-4 py-2.5 bg-slate-50/60 dark:bg-slate-800/40"
                >
                  <span className="text-sm font-medium text-slate-800 dark:text-slate-200">
                    {item.label}
                  </span>
                  <kbd className="rounded-md border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-2 py-0.5 text-xs font-mono font-bold text-slate-700 dark:text-slate-200 whitespace-nowrap">
                    {item.keys}
                  </kbd>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </AccessibleModal>
  );
}
