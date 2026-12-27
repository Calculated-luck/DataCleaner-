import { Languages } from 'lucide-react';
import { useI18n } from '../i18n/I18nContext';

export function LanguageToggle() {
  const { locale, setLocale, t } = useI18n();

  return (
    <div
      role="group"
      aria-label={t('a11y.languageSwitcher')}
      className="inline-flex items-center rounded-xl border border-border bg-surface p-0.5 shrink-0"
    >
      <span className="sr-only">{t('a11y.languageSwitcher')}</span>
      <Languages
        className="hidden sm:block h-3.5 w-3.5 text-text-muted ml-2 mr-1 shrink-0"
        aria-hidden="true"
      />
      <button
        type="button"
        onClick={() => setLocale('en')}
        aria-pressed={locale === 'en'}
        aria-label={t('a11y.switchToEnglish')}
        lang="en"
        className={`rounded-lg px-2 py-1 text-xs font-bold transition-colors cursor-pointer whitespace-nowrap ${
          locale === 'en'
            ? 'bg-primary text-on-primary shadow-sm'
            : 'text-text-muted hover:text-text'
        }`}
      >
        EN
      </button>
      <button
        type="button"
        onClick={() => setLocale('hi')}
        aria-pressed={locale === 'hi'}
        aria-label={t('a11y.switchToHindi')}
        lang="hi"
        className={`rounded-lg px-2 py-1 text-xs font-bold transition-colors cursor-pointer whitespace-nowrap ${
          locale === 'hi'
            ? 'bg-primary text-on-primary shadow-sm'
            : 'text-text-muted hover:text-text'
        }`}
      >
        हिंदी
      </button>
    </div>
  );
}
