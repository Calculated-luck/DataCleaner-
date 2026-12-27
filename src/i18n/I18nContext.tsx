import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { en, type TranslationKey } from './en';
import { hi } from './hi';
import {
  INTL_LOCALE_TAG,
  type Locale,
  LOCALE_STORAGE_KEY,
  type TranslationParams,
} from './types';

const DICTIONARIES: Record<Locale, Partial<Record<TranslationKey, string>>> = {
  en,
  hi,
};

export function interpolate(template: string, params?: TranslationParams): string {
  if (!params) return template;
  return template.replace(/\{\{(\w+)\}\}/g, (match, token: string) => {
    const val = params[token];
    return val === undefined || val === null ? match : String(val);
  });
}

export function translate(
  locale: Locale,
  key: TranslationKey,
  params?: TranslationParams
): string {
  const dict = DICTIONARIES[locale];
  const raw = dict?.[key] ?? en[key] ?? key;
  return interpolate(raw, params);
}

export function isSupportedLocale(value: unknown): value is Locale {
  return value === 'en' || value === 'hi';
}

export function getStoredLocale(storage?: Storage | null): Locale {
  const ls = storage !== undefined ? storage : typeof localStorage !== 'undefined' ? localStorage : null;
  if (!ls) return 'en';
  try {
    const stored = ls.getItem(LOCALE_STORAGE_KEY);
    return isSupportedLocale(stored) ? stored : 'en';
  } catch {
    return 'en';
  }
}

export function persistLocale(locale: Locale, storage?: Storage | null): void {
  const ls = storage !== undefined ? storage : typeof localStorage !== 'undefined' ? localStorage : null;
  if (!ls) return;
  try {
    ls.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // Ignore storage quota/privacy mode errors
  }
}

export function applyDocumentLang(locale: Locale, doc?: Document | null): void {
  const targetDoc = doc !== undefined ? doc : typeof document !== 'undefined' ? document : null;
  if (!targetDoc?.documentElement) return;
  targetDoc.documentElement.lang = locale;
}

export function formatNumber(
  value: number,
  locale: Locale,
  options?: Intl.NumberFormatOptions
): string {
  if (!Number.isFinite(value)) return '—';
  const tag = INTL_LOCALE_TAG[locale];
  try {
    return new Intl.NumberFormat(tag, options).format(value);
  } catch {
    return String(value);
  }
}

export function formatPercent(
  value: number,
  locale: Locale,
  fractionDigits = 1
): string {
  if (!Number.isFinite(value)) return '—';
  const tag = INTL_LOCALE_TAG[locale];
  try {
    return new Intl.NumberFormat(tag, {
      style: 'percent',
      minimumFractionDigits: fractionDigits,
      maximumFractionDigits: fractionDigits,
    }).format(value / 100);
  } catch {
    return `${value.toFixed(fractionDigits)}%`;
  }
}

export function formatDateTime(
  value: string | number | Date,
  locale: Locale,
  options?: Intl.DateTimeFormatOptions
): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return typeof value === 'string' ? value : '—';
  const tag = INTL_LOCALE_TAG[locale];
  const defaultOpts: Intl.DateTimeFormatOptions = options ?? {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  };
  try {
    return new Intl.DateTimeFormat(tag, defaultOpts).format(date);
  } catch {
    return date.toISOString();
  }
}

export function formatBytesLocalized(bytes: number, locale: Locale): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  const unitsEn = ['B', 'KB', 'MB', 'GB'];
  const unitsHi = ['बाइट', 'KB', 'MB', 'GB'];
  const units = locale === 'hi' ? unitsHi : unitsEn;

  if (bytes < 1024) {
    return `${formatNumber(Math.round(bytes), locale)} ${units[0]}`;
  }
  let value = bytes;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx += 1;
  }
  const formatted = formatNumber(value, locale, {
    minimumFractionDigits: value < 10 ? 1 : 0,
    maximumFractionDigits: value < 10 ? 1 : 0,
  });
  return `${formatted} ${units[unitIdx]}`;
}

export interface I18nContextValue {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  toggleLocale: () => void;
  t: (key: TranslationKey, params?: TranslationParams) => string;
  formatNumber: (value: number, options?: Intl.NumberFormatOptions) => string;
  formatPercent: (value: number, fractionDigits?: number) => string;
  formatDateTime: (value: string | number | Date, options?: Intl.DateTimeFormatOptions) => string;
  formatBytes: (bytes: number) => string;
}

const DEFAULT_CONTEXT: I18nContextValue = {
  locale: 'en',
  setLocale: () => {},
  toggleLocale: () => {},
  t: (key, params) => translate('en', key, params),
  formatNumber: (value, options) => formatNumber(value, 'en', options),
  formatPercent: (value, digits) => formatPercent(value, 'en', digits),
  formatDateTime: (value, options) => formatDateTime(value, 'en', options),
  formatBytes: (bytes) => formatBytesLocalized(bytes, 'en'),
};

const I18nContext = createContext<I18nContextValue>(DEFAULT_CONTEXT);

export interface I18nProviderProps {
  children: ReactNode;
  initialLocale?: Locale;
}

export function I18nProvider({ children, initialLocale }: I18nProviderProps) {
  const [locale, setLocaleState] = useState<Locale>(() =>
    initialLocale !== undefined ? initialLocale : getStoredLocale()
  );

  useEffect(() => {
    applyDocumentLang(locale);
    persistLocale(locale);
  }, [locale]);

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    applyDocumentLang(next);
    persistLocale(next);
  }, []);

  const toggleLocale = useCallback(() => {
    setLocaleState((prev) => {
      const next: Locale = prev === 'en' ? 'hi' : 'en';
      applyDocumentLang(next);
      persistLocale(next);
      return next;
    });
  }, []);

  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      setLocale,
      toggleLocale,
      t: (key, params) => translate(locale, key, params),
      formatNumber: (v, opts) => formatNumber(v, locale, opts),
      formatPercent: (v, digits) => formatPercent(v, locale, digits),
      formatDateTime: (v, opts) => formatDateTime(v, locale, opts),
      formatBytes: (b) => formatBytesLocalized(b, locale),
    }),
    [locale, setLocale, toggleLocale]
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
