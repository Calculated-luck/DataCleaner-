import { Moon, Sun } from 'lucide-react';

interface ThemeToggleProps {
  isDark: boolean;
  onToggle: () => void;
}

export function ThemeToggle({ isDark, onToggle }: ThemeToggleProps) {
  return (
    <button
      type="button"
      onClick={onToggle}
      role="switch"
      aria-checked={isDark}
      aria-label={isDark ? 'Night mode active. Switch to light mode' : 'Light mode active. Switch to night mode'}
      title={isDark ? 'Switch to light mode' : 'Switch to night mode'}
      className="g-hover-ring g-hover-ring-sm glass-subtle inline-flex items-center gap-2.5 rounded-full pl-2 pr-3.5 py-1.5 text-sm font-bold text-slate-950 dark:text-white hover:bg-white/80 dark:hover:bg-slate-800/85 transition-all duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#4285F4] cursor-pointer whitespace-nowrap shrink-0"
    >
      <span
        className={`relative flex h-7 w-13 items-center rounded-full p-0.5 transition-colors duration-200 ${
          isDark ? 'bg-slate-900 border border-white/18' : 'bg-blue-50 border border-slate-900/12'
        }`}
      >
        <span
          className={`flex h-6 w-6 items-center justify-center rounded-full shadow-sm transition-transform duration-200 ${
            isDark
              ? 'translate-x-5.5 bg-[#4285F4] text-white'
              : 'translate-x-0 bg-[#FBBC05] text-slate-950'
          }`}
        >
          {isDark ? (
            <Moon className="h-3.5 w-3.5 stroke-[2.5]" aria-hidden="true" />
          ) : (
            <Sun className="h-3.5 w-3.5 stroke-[2.5]" aria-hidden="true" />
          )}
        </span>
      </span>
      <span className="tracking-tight">{isDark ? 'Night' : 'Light'}</span>
    </button>
  );
}
