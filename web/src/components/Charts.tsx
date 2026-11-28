import clsx from 'clsx';
import { useMemo, useState, type ReactNode } from 'react';
import { AlertTriangle, Archive, CalendarDays, CheckCircle2, ChevronRight, ClipboardCheck, Clock, Gauge, ListChecks, PlayCircle, Repeat, Send, Users } from 'lucide-react';
import { Link } from 'react-router-dom';
import { fmtDay } from '../lib/format';
import { CountUp } from './Motion';

/** Round icon badge for a stat, picked from its label (matches the dashboard reference design). */
function statIcon(label: string) {
  const l = label.toLowerCase();
  if (l.includes('overdue')) return AlertTriangle;
  if (l.includes('review') || l.includes('approval')) return ClipboardCheck;
  if (l.includes('progress')) return PlayCircle;
  if (l.includes('recurring')) return Repeat;
  if (l.includes('rate')) return Gauge;
  if (l.includes('upcoming') || l.includes('week')) return Clock;
  if (l.includes('due')) return CalendarDays;
  if (l.includes('users')) return Users;
  if (l.includes('completed')) return CheckCircle2;
  if (l.includes('disposed')) return Archive;
  if (l.includes('assigned')) return Send;
  return ListChecks;
}

// Validated categorical slots (blue, orange) + status palette; dark variants are separate steps, not an automatic flip.
export const SERIES = { a: 'var(--chart-1)', b: 'var(--chart-2)' };

/** Apple system colour for a stat, picked from its label (Reminders-style smart-list tiles). */
export type SysColor = 'red' | 'orange' | 'yellow' | 'green' | 'teal' | 'blue' | 'indigo' | 'purple' | 'pink' | 'gray';
function statColor(label: string): SysColor {
  const l = label.toLowerCase();
  if (l.includes('overdue') || l.includes('late')) return 'red';
  if (l.includes('review') || l.includes('approv')) return 'indigo';
  if (l.includes('progress')) return 'blue';
  if (l.includes('recurring')) return 'purple';
  if (l.includes('rate') || l.includes('completed') || l.includes('done') || l.includes('finished')) return 'green';
  if (l.includes('upcoming') || l.includes('week')) return 'teal';
  if (l.includes('due')) return 'orange';
  if (l.includes('users') || l.includes('teams')) return 'pink';
  if (l.includes('assigned')) return 'blue';
  return 'gray';
}

/** KPI tile in the style of the Reminders app: coloured round glyph, big count, label. Clickable when `to` or `onClick` is given. */
export function Stat({ label, value, hint, tone, onClick, to, icon, color }: { label: string; value: ReactNode; hint?: ReactNode; tone?: 'danger' | 'warn' | 'ok' | 'accent'; onClick?: () => void; to?: string; icon?: ReactNode; color?: SysColor }) {
  const I = statIcon(label);
  const c = color ?? statColor(label);
  const body = (
    <>
      <div className="flex items-start justify-between gap-2">
        <span className="sys-icon size-[30px] [&>svg]:size-[16px]" style={{ ['--c' as string]: `var(--sys-${c})` }} aria-hidden>{icon ?? <I strokeWidth={2.4} />}</span>
        <span className={clsx('text-[28px] font-bold leading-none tabular-nums tracking-[-.02em]', tone === 'danger' && 'text-danger', tone === 'warn' && 'text-warn', tone === 'ok' && 'text-ok', tone === 'accent' && 'text-accent')}>{typeof value === 'number' ? <CountUp value={value} /> : value}</span>
      </div>
      <div className="mt-3 flex items-center gap-1 text-[13px] font-semibold text-muted">
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {(to || onClick) && <ChevronRight className="size-3.5 shrink-0 opacity-0 transition group-hover:opacity-70" aria-hidden />}
      </div>
      {hint && <div className="mt-0.5 truncate text-[11.5px] text-muted/90">{hint}</div>}
    </>
  );
  const cls = 'mac-tile group block w-full rounded-[16px] p-3.5 text-left';
  if (to) return <Link to={to} className={cls} title={`Open: ${label}`}>{body}</Link>;
  if (onClick) return <button type="button" onClick={onClick} className={cls} title={`Open: ${label}`}>{body}</button>;
  return <div className={clsx(cls, 'is-static')}>{body}</div>;
}

/** Horizontal bars for one measure (single series -> one color, direct value labels, no legend needed). */
export function HBars({ rows, color = SERIES.a, format = (n: number) => String(n), empty = 'No data in this range' }: { rows: { label: string; value: number; sub?: string }[]; color?: string; format?: (n: number) => string; empty?: string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  if (!rows.length) return <p className="px-4 py-6 text-sm text-muted">{empty}</p>;
  return (
    <ul className="space-y-2.5 p-4">
      {rows.map((r) => (
        <li key={r.label} className="grid grid-cols-[minmax(0,9rem)_1fr_auto] items-center gap-3 text-sm sm:grid-cols-[minmax(0,12rem)_1fr_auto]" title={`${r.label}: ${format(r.value)}${r.sub ? ` (${r.sub})` : ''}`}>
          <span className="truncate">{r.label}</span>
          <span className="h-2 overflow-hidden rounded-full bg-surface-2"><span className="grow-bar block h-full rounded-full" style={{ width: `${(r.value / max) * 100}%`, background: color, minWidth: r.value ? 4 : 0 }} /></span>
          <span className="w-14 text-right tabular-nums text-muted">{format(r.value)}</span>
        </li>
      ))}
    </ul>
  );
}

/** Status mix as one stacked bar with a 2px surface gap between segments; legend carries label + count (never color alone). */
export function StackedStatus({ parts }: { parts: { label: string; value: number; color: string }[] }) {
  const total = parts.reduce((s, p) => s + p.value, 0);
  if (!total) return <p className="px-4 py-6 text-sm text-muted">No tasks in this range</p>;
  return (
    <div className="p-4">
      <div className="flex h-2.5 gap-0.5 overflow-hidden rounded-full" role="img" aria-label={parts.filter((p) => p.value).map((p) => `${p.label} ${p.value}`).join(', ')}>
        {parts.filter((p) => p.value).map((p) => <span key={p.label} title={`${p.label}: ${p.value}`} style={{ width: `${(p.value / total) * 100}%`, background: p.color }} />)}
      </div>
      <ul className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5 text-sm sm:grid-cols-3">
        {parts.map((p) => (
          <li key={p.label} className="flex items-center gap-2"><span className="size-2.5 shrink-0 rounded-[3px]" style={{ background: p.color }} aria-hidden /><span className="flex-1 truncate text-muted">{p.label}</span><span className="tabular-nums">{p.value}</span></li>
        ))}
      </ul>
    </div>
  );
}

/** Two-series daily trend: 2px lines, crosshair + tooltip on hover, legend, and a table view. */
export function TrendChart({ a, b, labelA, labelB }: { a: { date: string; count: number }[]; b: { date: string; count: number }[]; labelA: string; labelB: string }) {
  const [table, setTable] = useState(false);
  const [hover, setHover] = useState<number | null>(null);
  const days = useMemo(() => [...new Set([...a.map((x) => x.date), ...b.map((x) => x.date)])].sort(), [a, b]);
  const am = useMemo(() => new Map(a.map((x) => [x.date, x.count])), [a]);
  const bm = useMemo(() => new Map(b.map((x) => [x.date, x.count])), [b]);
  if (!days.length) return <p className="px-4 py-6 text-sm text-muted">No activity in this range</p>;

  const W = 640, H = 200, P = { l: 32, r: 12, t: 12, b: 24 };
  const max = Math.max(1, ...days.map((d) => Math.max(am.get(d) ?? 0, bm.get(d) ?? 0)));
  const x = (i: number) => P.l + (days.length === 1 ? (W - P.l - P.r) / 2 : (i / (days.length - 1)) * (W - P.l - P.r));
  const y = (v: number) => P.t + (1 - v / max) * (H - P.t - P.b);
  const path = (m: Map<string, number>) => days.map((d, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(m.get(d) ?? 0).toFixed(1)}`).join(' ');
  const ticks = [0, Math.ceil(max / 2), max];
  const Legend = () => (
    <div className="flex items-center gap-4 px-4 pt-3 text-xs text-muted">
      <span className="inline-flex items-center gap-1.5"><span className="h-0.5 w-4" style={{ background: SERIES.a }} />{labelA}</span>
      <span className="inline-flex items-center gap-1.5"><span className="h-0.5 w-4" style={{ background: SERIES.b }} />{labelB}</span>
      <button className="ml-auto text-accent hover:underline" onClick={() => setTable(!table)}>{table ? 'Show chart' : 'View as table'}</button>
    </div>
  );
  if (table)
    return (
      <div><Legend />
        <div className="max-h-64 overflow-auto p-4"><table className="w-full text-sm"><thead><tr className="text-left text-xs text-muted"><th className="pb-1">Date</th><th className="pb-1 text-right">{labelA}</th><th className="pb-1 text-right">{labelB}</th></tr></thead>
          <tbody>{days.map((d) => <tr key={d} className="border-t border-line"><td className="py-1">{fmtDay(d)}</td><td className="text-right tabular-nums">{am.get(d) ?? 0}</td><td className="text-right tabular-nums">{bm.get(d) ?? 0}</td></tr>)}</tbody></table></div>
      </div>
    );
  const hv = hover !== null ? days[hover] : null;
  return (
    <div><Legend />
      <div className="relative px-2 pb-3">
        <svg viewBox={`0 0 ${W} ${H}`} className="h-52 w-full" role="img" aria-label={`${labelA} and ${labelB} per day`}
          onMouseMove={(e) => { const r = e.currentTarget.getBoundingClientRect(); const px = ((e.clientX - r.left) / r.width) * W; setHover(Math.max(0, Math.min(days.length - 1, Math.round(((px - P.l) / (W - P.l - P.r)) * (days.length - 1))))); }}
          onMouseLeave={() => setHover(null)}>
          {ticks.map((t) => <g key={t}><line x1={P.l} x2={W - P.r} y1={y(t)} y2={y(t)} stroke="var(--chart-grid)" strokeWidth={1} /><text x={P.l - 6} y={y(t) + 4} textAnchor="end" fontSize={10} fill="var(--muted)">{t}</text></g>)}
          {[0, Math.floor((days.length - 1) / 2), days.length - 1].filter((v, i, s) => s.indexOf(v) === i).map((i) => <text key={i} x={x(i)} y={H - 6} textAnchor={i === 0 ? 'start' : i === days.length - 1 ? 'end' : 'middle'} fontSize={10} fill="var(--muted)">{fmtDay(days[i])}</text>)}
          <path d={path(am)} fill="none" stroke={SERIES.a} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          <path d={path(bm)} fill="none" stroke={SERIES.b} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          {hover !== null && <g><line x1={x(hover)} x2={x(hover)} y1={P.t} y2={H - P.b} stroke="var(--muted)" strokeWidth={1} strokeDasharray="3 3" />
            <circle cx={x(hover)} cy={y(am.get(hv!) ?? 0)} r={4} fill={SERIES.a} stroke="var(--surface)" strokeWidth={2} /><circle cx={x(hover)} cy={y(bm.get(hv!) ?? 0)} r={4} fill={SERIES.b} stroke="var(--surface)" strokeWidth={2} /></g>}
        </svg>
        {hv && <div className="mac-menu pointer-events-none absolute right-4 top-1 rounded-[10px] bg-solid px-2.5 py-1.5 text-xs shadow-md"><div className="font-medium">{fmtDay(hv)}</div><div className="tabular-nums"><span style={{ color: 'var(--muted)' }}>{labelA}</span> {am.get(hv) ?? 0}</div><div className="tabular-nums"><span style={{ color: 'var(--muted)' }}>{labelB}</span> {bm.get(hv) ?? 0}</div></div>}
      </div>
    </div>
  );
}
