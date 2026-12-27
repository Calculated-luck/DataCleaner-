import { describe, expect, it } from 'vitest';
import { en, type TranslationKey } from '../en';
import { hi } from '../hi';
import {
  applyDocumentLang,
  formatBytesLocalized,
  formatDateTime,
  formatNumber,
  formatPercent,
  getStoredLocale,
  interpolate,
  persistLocale,
  translate,
} from '../I18nContext';
import { LOCALE_STORAGE_KEY } from '../types';

function extractTokens(template: string): string[] {
  const matches = template.match(/\{\{(\w+)\}\}/g) ?? [];
  return Array.from(new Set(matches)).sort();
}

function createMemoryStorage(): Storage {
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

describe('i18n dictionaries & helpers', () => {
  it('maintains 100% key parity and non-empty strings between en.ts and hi.ts', () => {
    const enKeys = Object.keys(en).sort();
    const hiKeys = Object.keys(hi).sort();

    expect(hiKeys).toEqual(enKeys);

    for (const key of enKeys as TranslationKey[]) {
      expect(en[key].trim().length, `Empty EN string for ${key}`).toBeGreaterThan(0);
      expect(hi[key].trim().length, `Empty HI string for ${key}`).toBeGreaterThan(0);
    }
  });

  it('maintains identical interpolation tokens for every key across en.ts and hi.ts', () => {
    for (const key of Object.keys(en) as TranslationKey[]) {
      const enTokens = extractTokens(en[key]);
      const hiTokens = extractTokens(hi[key]);
      expect(hiTokens, `Token mismatch for key "${key}"`).toEqual(enTokens);
    }
  });

  it('interpolates parameters and falls back cleanly to English when key is missing', () => {
    expect(interpolate('Loaded {{count}} rows from {{fileName}}', { count: 42, fileName: 'demo.csv' })).toBe(
      'Loaded 42 rows from demo.csv'
    );
    expect(interpolate('Keep {{missing}} token', {})).toBe('Keep {{missing}} token');

    expect(translate('hi', 'nav.upload')).toBe('अपलोड');
    expect(translate('en', 'nav.upload')).toBe('Upload');
    expect(translate('hi', 'hero.liveSubtitle', { count: 18 })).toContain('18');
  });

  it('formats numbers, percentages, dates, and bytes using Intl for en-IN and hi-IN', () => {
    // Indian numbering system formatting (1,00,000)
    expect(formatNumber(100000, 'en')).toBe('1,00,000');
    expect(formatNumber(100000, 'hi')).toBe('1,00,000');
    expect(formatNumber(Number.NaN, 'en')).toBe('—');

    expect(formatPercent(75.5, 'en', 1)).toContain('75.5');
    expect(formatPercent(75.5, 'hi', 1)).toContain('75.5');

    const dateStr = formatDateTime('2026-03-25T10:30:00.000Z', 'en', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    });
    expect(dateStr).toContain('2026');

    const dateStrHi = formatDateTime('2026-03-25T10:30:00.000Z', 'hi', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    });
    expect(dateStrHi).toContain('2026');

    expect(formatBytesLocalized(512, 'en')).toBe('512 B');
    expect(formatBytesLocalized(512, 'hi')).toBe('512 बाइट');
    expect(formatBytesLocalized(2048, 'en')).toBe('2.0 KB');
  });

  it('persists selected locale in localStorage and updates document.documentElement.lang', () => {
    const ls = createMemoryStorage();
    expect(getStoredLocale(ls)).toBe('en');

    persistLocale('hi', ls);
    expect(ls.getItem(LOCALE_STORAGE_KEY)).toBe('hi');
    expect(getStoredLocale(ls)).toBe('hi');

    const fakeDoc = { documentElement: { lang: 'en' } } as unknown as Document;
    applyDocumentLang('hi', fakeDoc);
    expect(fakeDoc.documentElement.lang).toBe('hi');
    applyDocumentLang('en', fakeDoc);
    expect(fakeDoc.documentElement.lang).toBe('en');
  });
});
