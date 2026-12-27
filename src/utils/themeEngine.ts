/**
 * Semantic Theme & Chart Palette Engine for CleanData.
 * Supports light, dark, and high-contrast live themes, persistence,
 * system preference detection, and contrast-safe chart/badge palettes.
 */

export type ThemeMode = 'light' | 'dark' | 'high-contrast';

export interface ChartPalette {
  primary: string;
  secondary: string;
  success: string;
  warning: string;
  danger: string;
  muted: string;
  grid: string;
}

export function getStoredTheme(storage?: Storage | null): ThemeMode {
  const ls = storage !== undefined ? storage : typeof localStorage !== 'undefined' ? localStorage : null;
  if (!ls) return 'light';
  try {
    const val = ls.getItem('cleandata_theme');
    if (val === 'light' || val === 'dark' || val === 'high-contrast') {
      return val;
    }
    if (typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
      return 'dark';
    }
  } catch {
    // fallback on storage failure
  }
  return 'light';
}

export function setTheme(theme: ThemeMode, storage?: Storage | null): void {
  const ls = storage !== undefined ? storage : typeof localStorage !== 'undefined' ? localStorage : null;
  if (ls) {
    try {
      ls.setItem('cleandata_theme', theme);
    } catch {
      // ignore
    }
  }
  if (typeof document !== 'undefined') {
    try {
      const root = document.documentElement;
      root.setAttribute('data-theme', theme);
      if (theme === 'dark' || theme === 'high-contrast') {
        root.classList.add('dark');
      } else {
        if (theme === 'light') {
          root.classList.remove('dark');
        }
      }
    } catch {
      // ignore
    }
  }
}

export function initTheme(storage?: Storage | null): ThemeMode {
  const current = getStoredTheme(storage);
  setTheme(current, storage);
  return current;
}

export function getChartPalette(theme: ThemeMode): ChartPalette {
  if (theme === 'high-contrast') {
    return {
      primary: '#0055ff',
      secondary: '#002266',
      success: '#006600',
      warning: '#806000',
      danger: '#cc0000',
      muted: '#222222',
      grid: '#000000',
    };
  }
  if (theme === 'dark') {
    return {
      primary: '#4285f4',
      secondary: '#8ab4f8',
      success: '#34a853',
      warning: '#fbbc05',
      danger: '#f28b82',
      muted: '#94a6c2',
      grid: '#263145',
    };
  }
  return {
    primary: '#1a73e8',
    secondary: '#4285f4',
    success: '#188038',
    warning: '#b45309',
    danger: '#c5221f',
    muted: '#475569',
    grid: '#dce3ee',
  };
}
