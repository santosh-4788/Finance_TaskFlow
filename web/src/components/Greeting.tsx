import type { ReactNode } from 'react';
import { useAuth } from '../lib/auth';
import { getTz } from '../lib/format';

/** "WEDNESDAY, 25 NOVEMBER" eyebrow + "Good afternoon, Priya" headline, in the organisation timezone. */
export function Greeting({ children, sub }: { children?: ReactNode; sub?: ReactNode }) {
  const { user } = useAuth();
  const now = new Date();
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: getTz(), hour: '2-digit', hourCycle: 'h23' }).format(now));
  const part = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  const date = new Intl.DateTimeFormat('en-GB', { timeZone: getTz(), weekday: 'long', day: 'numeric', month: 'long' }).format(now).replace(',', '');
  const first = user?.name.split(/\s+/)[0] ?? '';
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <p className="eyebrow">{date.replace(/^(\w+) /, '$1, ')}</p>
        <h1 className="mt-0.5 text-[28px] font-bold leading-tight tracking-[-.025em] sm:text-[34px]">{part}, {first} <span className="wave" aria-hidden>👋</span></h1>
        {sub && <p className="mt-1 text-sm text-muted">{sub}</p>}
      </div>
      {children}
    </div>
  );
}
