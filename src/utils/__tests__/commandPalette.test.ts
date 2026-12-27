import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  CommandPalette,
  filterCommands,
  isEditableEventTarget,
  KeyboardShortcutsModal,
  type PaletteCommand,
} from '../../components/CommandPalette';

const SAMPLE_COMMANDS: PaletteCommand[] = [
  {
    id: 'nav-upload',
    title: 'Go to Upload & Preserve',
    category: 'Navigate',
    description: 'Upload files or try a demo dataset',
    onExecute: vi.fn(),
  },
  {
    id: 'scope-quarantined',
    title: 'View Quarantined Rows',
    category: 'Dataset Scope',
    keywords: ['issues', 'flagged'],
    onExecute: vi.fn(),
  },
  {
    id: 'demo-orders',
    title: 'Load Demo: E-Commerce Orders (Messy)',
    category: 'Demo Data',
    onExecute: vi.fn(),
  },
  {
    id: 'workspace-sessions',
    title: 'Open Local Session Manager',
    category: 'Workspace',
    keywords: ['storage', 'indexeddb'],
    onExecute: vi.fn(),
  },
  {
    id: 'action-undo',
    title: 'Undo Last Review Action',
    category: 'Actions',
    disabled: true,
    disabledReason: 'No review actions to undo yet',
    onExecute: vi.fn(),
  },
];

describe('CommandPalette', () => {
  it('returns all commands for empty query and fuzzy-filters accurately', () => {
    expect(filterCommands(SAMPLE_COMMANDS, '')).toHaveLength(SAMPLE_COMMANDS.length);
    expect(filterCommands(SAMPLE_COMMANDS, '   ')).toHaveLength(SAMPLE_COMMANDS.length);

    const byKeyword = filterCommands(SAMPLE_COMMANDS, 'indexeddb');
    expect(byKeyword[0]?.id).toBe('workspace-sessions');

    const bySubsequence = filterCommands(SAMPLE_COMMANDS, 'vqr');
    expect(bySubsequence.some((c) => c.id === 'scope-quarantined')).toBe(true);

    const byTitle = filterCommands(SAMPLE_COMMANDS, 'e-commerce');
    expect(byTitle[0]?.id).toBe('demo-orders');

    expect(filterCommands(SAMPLE_COMMANDS, 'zzzz-no-match')).toHaveLength(0);
  });

  it('suppresses shortcuts when focused inside editable elements', () => {
    expect(isEditableEventTarget({ tagName: 'INPUT' } as unknown as EventTarget)).toBe(true);
    expect(isEditableEventTarget({ tagName: 'textarea' } as unknown as EventTarget)).toBe(true);
    expect(isEditableEventTarget({ tagName: 'SELECT' } as unknown as EventTarget)).toBe(true);
    expect(
      isEditableEventTarget({ tagName: 'DIV', isContentEditable: true } as unknown as EventTarget)
    ).toBe(true);
    expect(
      isEditableEventTarget({
        tagName: 'SPAN',
        getAttribute: (n: string) => (n === 'contenteditable' ? 'true' : null),
      } as unknown as EventTarget)
    ).toBe(true);

    // Non-editable elements should NOT suppress shortcuts
    expect(isEditableEventTarget({ tagName: 'BUTTON' } as unknown as EventTarget)).toBe(false);
    expect(isEditableEventTarget({ tagName: 'DIV' } as unknown as EventTarget)).toBe(false);
    expect(isEditableEventTarget(null)).toBe(false);
  });

  it('renders accessible dialog and listbox markup only when open', () => {
    const closed = renderToStaticMarkup(
      createElement(CommandPalette, {
        isOpen: false,
        onClose: () => {},
        commands: SAMPLE_COMMANDS,
      })
    );
    expect(closed).toBe('');

    const open = renderToStaticMarkup(
      createElement(CommandPalette, {
        isOpen: true,
        onClose: () => {},
        commands: SAMPLE_COMMANDS,
      })
    );
    expect(open).toContain('role="dialog"');
    expect(open).toContain('role="listbox"');
    expect(open).toContain('aria-activedescendant="cmd-opt-nav-upload"');
    expect(open).toContain('Open Local Session Manager');
    expect(open).toContain('No review actions to undo yet');
  });

  it('renders keyboard shortcuts modal with global and palette sections', () => {
    const html = renderToStaticMarkup(
      createElement(KeyboardShortcutsModal, {
        isOpen: true,
        onClose: () => {},
      })
    );
    expect(html).toContain('Keyboard shortcuts');
    expect(html).toContain('Ctrl+K / Cmd+K');
    expect(html).toContain('disabled while typing inside form inputs');
  });
});
