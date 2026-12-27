import { Sun, Moon, Eye } from 'lucide-react';
import type { ThemeMode } from '../utils/themeEngine';
import { useI18n } from '../i18n/I18nContext';

interface ThemeToggleProps {
  currentTheme?: ThemeMode;
  onChangeTheme?: (theme: ThemeMode) => void;
  isDark?: boolean;
  onToggle?: () => void;
}

export function ThemeToggle({ currentTheme, onChangeTheme, isDark, onToggle }: ThemeToggleProps) {
  const { t } = useI18n();

  // Legacy isDark / onToggle support
  if (isDark !== undefined && onToggle) {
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

  const themes: Array<{ id: ThemeMode; label: string; icon: typeof Sun }> = [
    { id: 'light', label: 'Light', icon: Sun },
    { id: 'dark', label: 'Dark', icon: Moon },
    { id: 'high-contrast', label: 'Contrast', icon: Eye },
  ];

  const activeTheme = currentTheme ?? 'light';

  return (
    <div
      role="radiogroup"
      aria-label="Theme switcher"
      className="inline-flex items-center rounded-2xl border border-border bg-surface p-1 shadow-xs"
    >
      {themes.map((item) => {
        const Icon = item.icon;
        const isActive = activeTheme === item.id;
        return (
          <button
            key={item.id}
            type="button"
            role="radio"
            aria-checked={isActive}
            onClick={() => onChangeTheme?.(item.id)}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
              isActive
                ? 'bg-primary text-on-primary shadow-sm'
                : 'text-text-muted hover:text-text hover:bg-surface-raised'
            }`}
          >
            <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="hidden md:inline">{item.label}</span>
          </button>
        );
      })}
    </div>
  );
}
