import { Moon, Sun } from 'lucide-react';
import { useI18n } from '../i18n/I18nContext';

interface ThemeToggleProps {
  isDark: boolean;
  onToggle: () => void;
}

export function ThemeToggle({ isDark, onToggle }: ThemeToggleProps) {
  const { t } = useI18n();
  const ariaLabel = isDark ? t('header.themeToLightAria') : t('header.themeToDarkAria');

  return (
    <button
      type="button"
      onClick={onToggle}
      role="switch"
      aria-checked={isDark}
      aria-label={ariaLabel}
      title={ariaLabel}
      className="g-hover-ring g-hover-ring-sm glass-subtle inline-flex items-center gap-2 rounded-full pl-2 pr-3 py-1.5 text-sm font-bold text-text hover:bg-surface-raised transition-all duration-150 cursor-pointer whitespace-nowrap shrink-0"
    >
      <span
        className={`relative flex h-6 w-11 items-center rounded-full p-0.5 transition-colors duration-200 border border-border ${
          isDark ? 'bg-surface' : 'bg-surface-raised'
        }`}
      >
        <span
          className={`flex h-5 w-5 items-center justify-center rounded-full shadow-sm transition-transform duration-200 ${
            isDark
              ? 'translate-x-5 bg-primary text-on-primary'
              : 'translate-x-0 bg-attention text-on-primary'
          }`}
        >
          {isDark ? (
            <Moon className="h-3 w-3 stroke-[2.5]" aria-hidden="true" />
          ) : (
            <Sun className="h-3 w-3 stroke-[2.5]" aria-hidden="true" />
          )}
        </span>
      </span>
      <span className="hidden sm:inline tracking-tight">
        {isDark ? t('header.themeDark') : t('header.themeLight')}
      </span>
    </button>
  );
}
