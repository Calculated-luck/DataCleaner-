export type Locale = 'en' | 'hi';

export const SUPPORTED_LOCALES: readonly Locale[] = ['en', 'hi'] as const;

export const LOCALE_STORAGE_KEY = 'cleandata-locale-v1';

export const INTL_LOCALE_TAG: Record<Locale, string> = {
  en: 'en-IN',
  hi: 'hi-IN',
};

export type TranslationParams = Record<string, string | number>;
