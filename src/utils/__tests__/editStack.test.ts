import { describe, it, expect } from 'vitest';
import {
  createEditStack,
  pushAction,
  undoAction,
  redoAction,
  canUndo,
  canRedo,
  getDirtyCount,
  getUniqueDirtyCellsCount,
  validateEditedCell,
  previewMultiColumnRule,
  applyMultiColumnRule,
  type CellEditAction,
  type RuleCreateAction,
} from '../editStack';
import type { ProcessedRow } from '../../types/pipeline';

describe('Edit & History Engine (editStack)', () => {
  it('initializes an empty edit stack', () => {
    const stack = createEditStack(10);
    expect(stack.past).toEqual([]);
    expect(stack.future).toEqual([]);
    expect(stack.maxHistory).toBe(10);
    expect(canUndo(stack)).toBe(false);
    expect(canRedo(stack)).toBe(false);
    expect(getDirtyCount(stack)).toBe(0);
  });

  it('pushes actions and maintains undo/redo transitions', () => {
    let stack = createEditStack(5);

    const action1: CellEditAction = {
      type: 'cell_edit',
      id: 'edit-1',
      timestamp: '2026-12-27T00:00:00Z',
      sourceRow: 1,
      column: 'email',
      beforeValue: 'TEST@EXAMPLE.COM',
      afterValue: 'test@example.com',
    };

    const action2: CellEditAction = {
      type: 'cell_edit',
      id: 'edit-2',
      timestamp: '2026-12-27T00:00:01Z',
      sourceRow: 2,
      column: 'city',
      beforeValue: 'mumbai',
      afterValue: 'Mumbai',
    };

    stack = pushAction(stack, action1);
    expect(canUndo(stack)).toBe(true);
    expect(canRedo(stack)).toBe(false);
    expect(stack.past.length).toBe(1);

    stack = pushAction(stack, action2);
    expect(stack.past.length).toBe(2);
    expect(getDirtyCount(stack)).toBe(2);

    // Undo action2
    const undoRes1 = undoAction(stack);
    expect(undoRes1.action).toEqual(action2);
    stack = undoRes1.nextState;
    expect(stack.past.length).toBe(1);
    expect(stack.future.length).toBe(1);
    expect(canUndo(stack)).toBe(true);
    expect(canRedo(stack)).toBe(true);

    // Redo action2
    const redoRes1 = redoAction(stack);
    expect(redoRes1.action).toEqual(action2);
    stack = redoRes1.nextState;
    expect(stack.past.length).toBe(2);
    expect(stack.future.length).toBe(0);
    expect(canRedo(stack)).toBe(false);

    // Undo both
    stack = undoAction(stack).nextState;
    stack = undoAction(stack).nextState;
    expect(canUndo(stack)).toBe(false);
    expect(stack.future.length).toBe(2);

    // New action clears future
    const action3: CellEditAction = {
      type: 'cell_edit',
      id: 'edit-3',
      timestamp: '2026-12-27T00:00:02Z',
      sourceRow: 3,
      column: 'status',
      beforeValue: 'pending',
      afterValue: 'active',
    };
    stack = pushAction(stack, action3);
    expect(stack.past.length).toBe(1);
    expect(stack.future.length).toBe(0);
    expect(canRedo(stack)).toBe(false);
  });

  it('enforces maxHistory stack bounds', () => {
    let stack = createEditStack(3);
    for (let i = 1; i <= 5; i++) {
      stack = pushAction(stack, {
        type: 'cell_edit',
        id: `edit-${i}`,
        timestamp: new Date().toISOString(),
        sourceRow: i,
        column: 'col',
        beforeValue: 'A',
        afterValue: 'B',
      });
    }

    expect(stack.past.length).toBe(3);
    expect(stack.past[0].id).toBe('edit-3');
    expect(stack.past[1].id).toBe('edit-4');
    expect(stack.past[2].id).toBe('edit-5');
  });

  it('calculates dirty edit counts accurately', () => {
    let stack = createEditStack();
    stack = pushAction(stack, {
      type: 'cell_edit',
      id: '1',
      timestamp: 't',
      sourceRow: 1,
      column: 'a',
      beforeValue: 'old',
      afterValue: 'new',
    });
    stack = pushAction(stack, {
      type: 'cell_edit',
      id: '2',
      timestamp: 't',
      sourceRow: 1,
      column: 'a',
      beforeValue: 'new',
      afterValue: 'new2',
    });
    stack = pushAction(stack, {
      type: 'rule_create',
      id: '3',
      timestamp: 't',
      rule: {
        id: 'r1',
        name: 'Trim cols',
        columns: ['a'],
        operator: 'trim',
        createdAt: 't',
      },
    });

    expect(getDirtyCount(stack)).toBe(2);
    expect(getUniqueDirtyCellsCount(stack)).toBe(1);
  });

  it('detects formula-injection prefixes with warnings', () => {
    // = prefix
    const eqRes = validateEditedCell('=SUM(A1:A10)', 'string');
    expect(eqRes.hasFormulaWarning).toBe(true);
    expect(eqRes.formulaWarningMessage).toContain('=');

    // + prefix
    const plusRes = validateEditedCell('+1234', 'string');
    expect(plusRes.hasFormulaWarning).toBe(true);

    // @ prefix
    const atRes = validateEditedCell('@SUM(B1:B2)', 'string');
    expect(atRes.hasFormulaWarning).toBe(true);

    // - prefix on formula string
    const minusRes = validateEditedCell('-cmd|calc', 'string');
    expect(minusRes.hasFormulaWarning).toBe(true);

    // legitimate negative numbers
    const validNegInt = validateEditedCell('-42', 'integer');
    expect(validNegInt.hasFormulaWarning).toBe(false);
    expect(validNegInt.isValid).toBe(true);

    const validNegNum = validateEditedCell('-12.50', 'number');
    expect(validNegNum.hasFormulaWarning).toBe(false);
    expect(validNegNum.isValid).toBe(true);
  });

  it('validates basic column types', () => {
    // integer
    expect(validateEditedCell('42', 'integer').isValid).toBe(true);
    expect(validateEditedCell('42.5', 'integer').isValid).toBe(false);
    expect(validateEditedCell('abc', 'integer').isValid).toBe(false);

    // number
    expect(validateEditedCell('42.75', 'number').isValid).toBe(true);
    expect(validateEditedCell('xyz', 'number').isValid).toBe(false);

    // boolean
    expect(validateEditedCell('true', 'boolean').isValid).toBe(true);
    expect(validateEditedCell('FALSE', 'boolean').isValid).toBe(true);
    expect(validateEditedCell('yes', 'boolean').isValid).toBe(true);
    expect(validateEditedCell('maybe', 'boolean').isValid).toBe(false);

    // email
    expect(validateEditedCell('user@example.com', 'email').isValid).toBe(true);
    expect(validateEditedCell('invalid-email', 'email').isValid).toBe(false);

    // date
    expect(validateEditedCell('2026-12-27', 'date').isValid).toBe(true);
    expect(validateEditedCell('27/12/2026', 'date').isValid).toBe(true);
    expect(validateEditedCell('not-a-date', 'date').isValid).toBe(false);
  });

  it('previews and applies multi-column rules', () => {
    const mockRows: ProcessedRow[] = [
      {
        sourceRow: 1,
        status: 'cleaned',
        originalValues: { city: '  Delhi ', country: 'INDIA' },
        cleanedValues: { city: '  Delhi ', country: 'INDIA' },
        issues: [],
        reasonCodes: [],
      },
      {
        sourceRow: 2,
        status: 'cleaned',
        originalValues: { city: 'Mumbai', country: 'INDIA' },
        cleanedValues: { city: 'Mumbai', country: 'INDIA' },
        issues: [],
        reasonCodes: [],
      },
    ];

    // Preview trim rule
    const previewTrim = previewMultiColumnRule(mockRows, {
      name: 'Trim city',
      columns: ['city'],
      operator: 'trim',
    });
    expect(previewTrim.affectedRowCount).toBe(1);
    expect(previewTrim.sampleTransformations[0].after).toBe('Delhi');

    // Apply lowercase rule
    const applyRes = applyMultiColumnRule(mockRows, {
      id: 'rule-lower',
      name: 'Lowercase country',
      columns: ['country'],
      operator: 'lowercase',
      createdAt: '2026-12-27T00:00:00Z',
    });

    expect(applyRes.affectedRowCount).toBe(2);
    expect(applyRes.updatedRows[0].cleanedValues.country).toBe('india');
    expect(applyRes.updatedRows[1].cleanedValues.country).toBe('india');
    expect(applyRes.auditEvents.length).toBe(2);
  });
});
