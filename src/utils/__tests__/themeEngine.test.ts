import { describe, it, expect, beforeEach } from 'vitest';
import { getStoredTheme, setTheme, getChartPalette } from '../themeEngine';

function createMemoryStorage(initial: Record<string, string> = {}): Storage {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    get length() { return store.size; },
    clear() { store.clear(); },
    getItem(key: string) { return store.get(key) ?? null; },
    key(index: number) { return Array.from(store.keys())[index] ?? null; },
    removeItem(key: string) { store.delete(key); },
    setItem(key: string, value: string) { store.set(key, value); },
  };
}

describe('Theme Engine', () => {
  let memoryStorage: Storage;

  beforeEach(() => {
    memoryStorage = createMemoryStorage();
  });

  it('defaults to light when storage is empty', () => {
    const theme = getStoredTheme(memoryStorage);
    expect(theme).toBe('light');
  });

  it('persists and retrieves theme from storage', () => {
    setTheme('high-contrast', memoryStorage);
    expect(memoryStorage.getItem('cleandata_theme')).toBe('high-contrast');
    expect(getStoredTheme(memoryStorage)).toBe('high-contrast');
  });

  it('handles corrupt storage gracefully and falls back to light', () => {
    memoryStorage.setItem('cleandata_theme', 'invalid_theme_xyz');
    const theme = getStoredTheme(memoryStorage);
    expect(theme).toBe('light');
  });

  it('returns contrast-safe chart palettes for each theme mode', () => {
    const lightPalette = getChartPalette('light');
    expect(lightPalette.primary).toBe('#1a73e8');

    const darkPalette = getChartPalette('dark');
    expect(darkPalette.primary).toBe('#4285f4');

    const hcPalette = getChartPalette('high-contrast');
    expect(hcPalette.primary).toBe('#0055ff');
  });
});
