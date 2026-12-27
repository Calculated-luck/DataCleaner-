import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  clampTourStep,
  GUIDED_TOUR_STEPS,
  GUIDED_TOUR_STORAGE_KEY,
  GuidedTour,
  isTourDismissed,
  setTourDismissed,
} from '../../components/GuidedTour';

function createMockStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(k: string) {
      return map.get(k) ?? null;
    },
    key(i: number) {
      return Array.from(map.keys())[i] ?? null;
    },
    removeItem(k: string) {
      map.delete(k);
    },
    setItem(k: string, v: string) {
      map.set(k, v);
    },
  };
}

describe('GuidedTour', () => {
  it('defines the 5 pipeline walkthrough steps and clamps out-of-range indices', () => {
    expect(GUIDED_TOUR_STEPS).toHaveLength(5);
    expect(GUIDED_TOUR_STEPS.map((s) => s.targetTab)).toEqual([
      'upload',
      'profile',
      'rules',
      'data',
      'export',
    ]);
    expect(clampTourStep(-3)).toBe(0);
    expect(clampTourStep(2)).toBe(2);
    expect(clampTourStep(99)).toBe(4);
    expect(clampTourStep(Number.NaN)).toBe(0);
  });

  it('persists dismissal state in localStorage', () => {
    const ls = createMockStorage();
    expect(isTourDismissed(ls)).toBe(false);

    setTourDismissed(true, ls);
    expect(ls.getItem(GUIDED_TOUR_STORAGE_KEY)).toBe('true');
    expect(isTourDismissed(ls)).toBe(true);

    setTourDismissed(false, ls);
    expect(isTourDismissed(ls)).toBe(false);
  });

  it('renders accessible progressbar, navigation buttons, and Finish on final step', () => {
    expect(
      renderToStaticMarkup(
        createElement(GuidedTour, {
          isOpen: false,
          stepIndex: 0,
          onStepChange: () => {},
          onClose: () => {},
        })
      )
    ).toBe('');

    const step1 = renderToStaticMarkup(
      createElement(GuidedTour, {
        isOpen: true,
        stepIndex: 0,
        onStepChange: () => {},
        onClose: () => {},
      })
    );
    expect(step1).toContain('role="dialog"');
    expect(step1).toContain('Step 1 of 5');
    expect(step1).toContain('Next');
    expect(step1).toContain('Skip tour');

    const lastStep = renderToStaticMarkup(
      createElement(GuidedTour, {
        isOpen: true,
        stepIndex: 4,
        onStepChange: () => {},
        onClose: () => {},
      })
    );
    expect(lastStep).toContain('Step 5 of 5');
    expect(lastStep).toContain('Finish');
  });
});
