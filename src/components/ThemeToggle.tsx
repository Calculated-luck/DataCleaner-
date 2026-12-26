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
      aria-label={isDark ? 'Switch to light mode' : 'Switch to night mode'}
      title={isDark ? 'Switch to light mode' : 'Switch to night mode'}
      className="glass-subtle inline-flex items-center gap-2 rounded-full px-3.5 py-2 text-sm font-semibold text-slate-900 dark:text-slate-100 hover:bg-white/70 dark:hover:bg-slate-800/80 transition-all duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-500 cursor-pointer whitespace-nowrap shrink-0"
    >
      {isDark ? (
        <>
          <Sun className="h-4 w-4 text-amber-300" aria-hidden="true" />
          <span>Light</span>
        </>
      ) : (
        <>
          <Moon className="h-4 w-4 text-slate-700" aria-hidden="true" />
          <span>Night</span>
        </>
      )}
    </button>
  );
}
