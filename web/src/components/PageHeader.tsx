import type { ReactNode } from 'react';

/** Shared page header (glass style): spaced-out eyebrow line, large bold title, subtitle, actions on the right. */
export function PageHeader({ eyebrow, title, sub, actions, className = '' }: { eyebrow?: ReactNode; title: ReactNode; sub?: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <div className={`flex flex-wrap items-end justify-between gap-3 ${className}`}>
      <div className="min-w-0">
        {eyebrow && <p className="eyebrow">{eyebrow}</p>}
        <h1 className="mt-0.5 text-[28px] font-bold leading-tight tracking-[-.025em] sm:text-[34px]">{title}</h1>
        {sub && <p className="mt-1.5 text-sm text-muted">{sub}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
