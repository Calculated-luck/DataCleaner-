import type { ReactNode } from 'react';

export interface EmptyStateProps {
  icon?: ReactNode;
  title: string;
  text?: ReactNode;
  action?: ReactNode;
  className?: string;
}

export function EmptyState({ icon, title, text, action, className = '' }: EmptyStateProps) {
  return (
    <div
      className={`p-10 sm:p-12 flex flex-col items-center justify-center text-center gap-3 ${className}`.trim()}
    >
      {icon && (
        <div className="text-text-muted flex items-center justify-center" aria-hidden="true">
          {icon}
        </div>
      )}
      <div className="space-y-1 max-w-md">
        <h3 className="font-display text-xl font-bold text-text">{title}</h3>
        {text && <p className="text-sm text-text-muted">{text}</p>}
      </div>
      {action && <div className="pt-1">{action}</div>}
    </div>
  );
}
