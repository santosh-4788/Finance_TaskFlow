/**
 * Reports → Time & hours: who spent how long on which task, working hours per person per day (timesheet),
 * utilisation against a standard working day, estimate vs actual, per project, per day, and the raw log.
 */
import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { AlertTriangle, CalendarDays, Clock, FileSpreadsheet, Gauge, ListChecks, Timer, Users } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, API_BASE, qs } from '../lib/api';
import { addDays, fmtDay, todayKey } from '../lib/format';
import type { Department, OrgUser, Project } from '../lib/types';
import { CountUp } from './Motion';
import { Avatar, Button, Card, Empty, ErrorBox, Input, Select, Spinner } from './ui';

interface TimeData {
  range: { from: string; to: string; days: number; workdays: number; hoursPerDay: number };
  summary: { totalHours: number; people: number; tasks: number; entries: number; avgHoursPerPersonDay: number; utilisation: number; overEstimateTasks: number };
  people: { user: { id: number; name: string; email: string; employeeCode: string | null; designation: string | null }; department: string; hours: number; daysWorked: number; avgHoursPerDay: number; longestDayHours: number; tasks: number; entries: number; expectedHours: number; utilisation: number; overtimeDays: number }[];
  timesheet: { user: { id: number; name: string }; days: number[]; total: number }[];
  days: string[];
  tasks: { instanceId: number; code: string; title: string; project: string | null; assignee: string; assignedBy: string; status: string; hours: number; estimateHours: number | null; varianceHours: number | null; overEstimate: boolean; people: number; lastLogged: string }[];
  projects: { project: string; hours: number; people: number; tasks: number }[];
  perDay: { date: string; workday: boolean; minutes: number }[];
  entries: { id: number; date: string; user: string; userId: number; hours: number; note: string; task: string; code: string; instanceId: number; project: string | null }[];
}

type Preset = 'this-week' | 'last-week' | 'this-month' | 'last-month' | 'last-30' | 'custom';
function range(p: Preset): { from: string; to: string } {
  const t = todayKey();
  const dow = (new Date(t + 'T00:00:00Z').getUTCDay() + 6) % 7; // Monday = 0
  const monday = addDays(t, -dow);
  const [y, m] = t.split('-').map(Number);
  const firstOf = (yy: number, mm: number) => `${yy}-${String(mm).padStart(2, '0')}-01`;
  switch (p) {
    case 'this-week': return { from: monday, to: t };
    case 'last-week': return { from: addDays(monday, -7), to: addDays(monday, -1) };
    case 'last-month': { const ly = m === 1 ? y - 1 : y, lm = m === 1 ? 12 : m - 1; return { from: firstOf(ly, lm), to: addDays(firstOf(y, m), -1) }; }
    case 'last-30': return { from: addDays(t, -29), to: t };
    default: return { from: firstOf(y, m), to: t };
  }
}
const hrs = (n: number) => (n >= 10 ? n.toFixed(1) : n.toFixed(2)).replace(/\.?0+$/, '') || '0';
const fmtH = (n: number) => `${hrs(n)} h`;
const VIEWS = [['people', 'By person'], ['timesheet', 'Timesheet'], ['tasks', 'By task'], ['projects', 'By project'], ['daily', 'Daily'], ['log', 'Log entries']] as const;
type View = (typeof VIEWS)[number][0];

export function TimeReport() {
  const [preset, setPreset] = useState<Preset>('this-month');
  const [custom, setCustom] = useState(range('this-month'));
  const [f, setF] = useState({ userId: '', projectId: '', departmentId: '', hoursPerDay: '8' });
  const [view, setView] = useState<View>('people');
  const r = preset === 'custom' ? custom : range(preset);
  const params = { from: r.from, to: r.to, userId: f.userId || undefined, projectId: f.projectId || undefined, departmentId: f.departmentId || undefined, hoursPerDay: f.hoursPerDay || undefined };
  const q = useQuery({ queryKey: ['time-report', params], queryFn: () => api<TimeData>(`/reports/time${qs(params)}`), placeholderData: (p) => p });
  const people = useQuery({ queryKey: ['team-users'], queryFn: () => api<{ users: OrgUser[] }>('/users'), staleTime: 120_000 });
  const projects = useQuery({ queryKey: ['projects', 'explorer'], queryFn: () => api<{ projects: Project[] }>('/projects?includeArchived=true'), staleTime: 60_000 });
  const depts = useQuery({ queryKey: ['departments'], queryFn: () => api<{ departments: Department[] }>('/org/departments'), staleTime: 300_000 });
  const d = q.data;

  const download = () => { const a = document.createElement('a'); a.href = `${API_BASE}/reports/time.xlsx${qs(params)}`; document.body.appendChild(a); a.click(); a.remove(); };

  return (
    <div className="space-y-4 anim-in">
      <Card>
        <div className="flex flex-wrap items-end gap-2 p-4">
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">Period
            <Select className="!h-9 !w-auto" value={preset} onChange={(e) => { const p = e.target.value as Preset; setPreset(p); if (p !== 'custom') setCustom(range(p)); }}>
              <option value="this-week">This week</option><option value="last-week">Last week</option><option value="this-month">This month</option>
              <option value="last-month">Last month</option><option value="last-30">Last 30 days</option><option value="custom">Custom…</option>
            </Select>
          </label>
          {preset === 'custom' && <>
            <label className="flex flex-col gap-1 text-xs font-medium text-muted">From<Input type="date" className="!h-9 !w-auto" value={custom.from} max={custom.to} onChange={(e) => setCustom({ ...custom, from: e.target.value })} /></label>
            <label className="flex flex-col gap-1 text-xs font-medium text-muted">To<Input type="date" className="!h-9 !w-auto" value={custom.to} min={custom.from} onChange={(e) => setCustom({ ...custom, to: e.target.value })} /></label>
          </>}
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">Person<Select className="!h-9 !w-auto" value={f.userId} onChange={(e) => setF({ ...f, userId: e.target.value })}><option value="">Everyone</option>{people.data?.users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select></label>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">Project<Select className="!h-9 !w-auto" value={f.projectId} onChange={(e) => setF({ ...f, projectId: e.target.value })}><option value="">All work</option>{projects.data?.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></label>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">Department<Select className="!h-9 !w-auto" value={f.departmentId} onChange={(e) => setF({ ...f, departmentId: e.target.value })}><option value="">All</option>{depts.data?.departments.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select></label>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted">Working day<span className="flex items-center gap-1"><Input type="number" min={1} max={24} step={0.5} className="!h-9 !w-20" value={f.hoursPerDay} onChange={(e) => setF({ ...f, hoursPerDay: e.target.value })} /><span className="text-sm">h</span></span></label>
          <Button variant="primary" className="ml-auto" onClick={download}><FileSpreadsheet className="size-4" />Download Excel</Button>
        </div>
        {d && <p className="border-t border-line px-4 py-2 text-xs text-muted">{fmtDay(d.range.from)} – {fmtDay(d.range.to)} · {d.range.workdays} working days (Mon–Fri) × {d.range.hoursPerDay} h = <b className="text-ink">{d.range.workdays * d.range.hoursPerDay} h expected per person</b>. Hours come from the time people log on their tasks.</p>}
      </Card>

      {q.isLoading ? <div className="flex justify-center py-16"><Spinner /></div> : q.isError ? <ErrorBox error={q.error} retry={() => q.refetch()} /> : d && (
        <>
          <div className="stagger grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
            {[
              { l: 'Hours logged', v: d.summary.totalHours, icon: Clock, suffix: 'h', dec: true },
              { l: 'People', v: d.summary.people, icon: Users },
              { l: 'Avg h / person / working day', v: d.summary.avgHoursPerPersonDay, icon: Timer, suffix: 'h', dec: true },
              { l: 'Utilisation', v: d.summary.utilisation, icon: Gauge, suffix: '%' },
              { l: 'Tasks worked on', v: d.summary.tasks, icon: ListChecks },
              { l: 'Over estimate', v: d.summary.overEstimateTasks, icon: AlertTriangle, warn: d.summary.overEstimateTasks > 0 },
            ].map((k) => (
              <div key={k.l} className="relative rounded-[22px] border border-line bg-surface p-4 shadow-card">
                <span className="icon-badge absolute right-3 top-3 size-8"><k.icon className="size-4" /></span>
                <div className="pr-9 text-xs font-medium text-muted">{k.l}</div>
                <div className={clsx('mt-1 text-3xl font-bold tabular-nums', k.warn && 'text-warn')}>{k.dec ? hrs(k.v) : <CountUp value={Math.round(k.v)} />}{k.suffix && <span className="ml-0.5 text-lg font-semibold text-muted">{k.suffix}</span>}</div>
              </div>
            ))}
          </div>

          <div role="tablist" className="seg-track inline-flex max-w-full gap-0.5 overflow-x-auto rounded-full p-[3px]">
            {VIEWS.map(([id, label]) => (
              <button key={id} role="tab" aria-selected={view === id} onClick={() => setView(id)}
                className={clsx('whitespace-nowrap rounded-full px-4 py-1.5 text-sm font-medium transition-colors', view === id ? 'seg-on' : 'text-muted hover:text-ink')}>{label}</button>
            ))}
          </div>

          {!d.entries.length ? (
            <Card><Empty icon={<Clock className="size-6" />} title="No time logged in this period" hint="People log time from a task's details panel (Time tracking → Log time). Try a wider period or clear the filters." /></Card>
          ) : (
            <div key={view} className="anim-in">
              {view === 'people' && <PeopleTime d={d} onPick={(id) => setF({ ...f, userId: String(id) })} />}
              {view === 'timesheet' && <Timesheet d={d} />}
              {view === 'tasks' && <TasksTime d={d} />}
              {view === 'projects' && <ProjectsTime d={d} />}
              {view === 'daily' && <DailyTime d={d} />}
              {view === 'log' && <LogTime d={d} />}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function UtilBar({ pct }: { pct: number }) {
  const tone = pct > 110 ? 'bg-danger' : pct >= 80 ? 'bg-ok' : pct >= 50 ? 'bg-accent' : 'bg-warn';
  return <span className="flex h-2 w-full overflow-hidden rounded-full bg-surface-2"><span className={clsx('grow-bar', tone)} style={{ width: `${Math.min(100, pct)}%` }} /></span>;
}

function PeopleTime({ d, onPick }: { d: TimeData; onPick: (id: number) => void }) {
  return (
    <Card>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[900px] text-sm">
          <thead><tr className="border-b border-line text-left text-xs text-muted">
            <th className="px-4 py-2.5 font-medium">Person</th><th className="px-2 font-medium">Hours logged</th><th className="px-2 font-medium">Utilisation</th>
            <th className="px-2 text-right font-medium">Days worked</th><th className="px-2 text-right font-medium">Avg / day</th><th className="px-2 text-right font-medium">Longest day</th>
            <th className="px-2 text-right font-medium">Days over {d.range.hoursPerDay}h</th><th className="px-4 text-right font-medium">Tasks</th>
          </tr></thead>
          <tbody className="stagger">
            {d.people.map((p) => (
              <tr key={p.user.id} onClick={() => onPick(p.user.id)} title="Show only this person" className="cursor-pointer border-b border-line last:border-0 hover:bg-surface-2/60">
                <td className="px-4 py-2.5"><span className="flex items-center gap-2.5"><Avatar name={p.user.name} size={30} /><span className="min-w-0"><span className="block truncate font-medium">{p.user.name}</span><span className="block truncate text-xs text-muted">{[p.user.designation, p.user.employeeCode, p.department !== '—' ? p.department : null].filter(Boolean).join(' · ')}</span></span></span></td>
                <td className="px-2"><span className="text-base font-bold tabular-nums">{fmtH(p.hours)}</span><span className="text-xs text-muted"> / {fmtH(p.expectedHours)}</span></td>
                <td className="w-44 px-2"><div className="mb-1 text-xs font-medium tabular-nums">{p.utilisation}%</div><UtilBar pct={p.utilisation} /></td>
                <td className="px-2 text-right tabular-nums">{p.daysWorked}</td>
                <td className="px-2 text-right tabular-nums">{fmtH(p.avgHoursPerDay)}</td>
                <td className="px-2 text-right tabular-nums">{fmtH(p.longestDayHours)}</td>
                <td className={clsx('px-2 text-right tabular-nums', p.overtimeDays && 'font-semibold text-warn')}>{p.overtimeDays}</td>
                <td className="px-4 text-right tabular-nums">{p.tasks}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="border-t border-line px-4 py-2 text-[11px] text-muted">Utilisation = hours logged ÷ expected hours. Green 80–110%, blue 50–80%, amber under 50%, red over 110%. Click a person to see only their time.</p>
    </Card>
  );
}

function Timesheet({ d: full }: { d: TimeData }) {
  const [onlyWorked, setOnlyWorked] = useState(full.days.length > 14);
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => { scroller.current?.scrollTo({ left: scroller.current.scrollWidth }); }, [onlyWorked]);
  // Optionally drop days nobody logged time on (long ranges are otherwise mostly empty columns).
  const keep = full.days.map((_, i) => !onlyWorked || full.timesheet.some((t) => t.days[i] > 0));
  const d = { ...full, days: full.days.filter((_, i) => keep[i]), timesheet: full.timesheet.map((t) => ({ ...t, days: t.days.filter((_, i) => keep[i]) })) };
  const max = Math.max(1, ...d.timesheet.flatMap((t) => t.days));
  const dayTotals = d.days.map((_, i) => d.timesheet.reduce((s, t) => s + t.days[i], 0));
  const cell = (m: number) => (m ? hrs(m / 60) : '');
  return (
    <Card>
      <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-2 text-xs text-muted">
        <span>{d.days.length} day{d.days.length === 1 ? '' : 's'} shown{onlyWorked ? ' (days with logged time)' : ''}</span>
        <label className="flex items-center gap-1.5"><input type="checkbox" checked={onlyWorked} onChange={(e) => setOnlyWorked(e.target.checked)} />Only days with time</label>
      </div>
      <div ref={scroller} className="overflow-x-auto">
        <table className="text-sm">
          <thead><tr className="border-b border-line text-xs text-muted">
            <th className="sticky left-0 z-[1] min-w-[12rem] bg-solid px-4 py-2 text-left font-medium">Person</th>
            {d.days.map((k) => { const wd = new Date(k + 'T00:00:00Z').getUTCDay(); return <th key={k} className={clsx('min-w-[3.4rem] px-1 py-2 text-center font-medium', (wd === 0 || wd === 6) && 'bg-surface-2/60')}><div>{fmtDay(k).split(' ')[0]}</div><div className="text-ink">{Number(k.slice(8))}</div></th>; })}
            <th className="px-3 py-2 text-right font-medium">Total</th>
          </tr></thead>
          <tbody>
            {d.timesheet.map((t) => (
              <tr key={t.user.id} className="border-b border-line">
                <td className="sticky left-0 z-[1] bg-solid px-4 py-1.5 font-medium">{t.user.name}</td>
                {t.days.map((m, i) => {
                  const over = m > d.range.hoursPerDay * 60;
                  return <td key={i} title={m ? `${t.user.name} · ${fmtDay(d.days[i])}: ${fmtH(m / 60)}` : undefined} className="px-0.5 py-0.5">
                    <span className={clsx('flex h-8 items-center justify-center rounded-md text-xs font-semibold tabular-nums', over ? 'bg-warn-soft text-warn ring-1 ring-warn/40' : 'text-ink')}
                      style={!over && m ? { background: `color-mix(in srgb, var(--accent) ${12 + Math.round((m / max) * 50)}%, transparent)` } : undefined}>{cell(m)}</span>
                  </td>;
                })}
                <td className="px-3 text-right font-bold tabular-nums">{hrs(t.total / 60)}</td>
              </tr>
            ))}
            <tr className="text-xs text-muted"><td className="sticky left-0 bg-solid px-4 py-2 font-semibold">All people</td>{dayTotals.map((m, i) => <td key={i} className="text-center font-semibold tabular-nums">{cell(m)}</td>)}<td className="px-3 text-right font-bold text-ink tabular-nums">{hrs(dayTotals.reduce((a, b) => a + b, 0) / 60)}</td></tr>
          </tbody>
        </table>
      </div>
      <p className="border-t border-line px-4 py-2 text-[11px] text-muted">Hours per day. Darker = more hours. Amber cells are days over {d.range.hoursPerDay} h. Weekends are shaded.</p>
    </Card>
  );
}

function TasksTime({ d }: { d: TimeData }) {
  return (
    <Card>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[960px] text-sm">
          <thead><tr className="border-b border-line text-left text-xs text-muted">
            <th className="px-4 py-2.5 font-medium">Task</th><th className="px-2 font-medium">Assignee</th><th className="px-2 font-medium">Status</th>
            <th className="px-2 font-medium">Logged vs estimate</th><th className="px-2 text-right font-medium">Variance</th><th className="px-4 text-right font-medium">Last logged</th>
          </tr></thead>
          <tbody className="stagger">
            {d.tasks.map((t) => {
              const pct = t.estimateHours ? Math.round((t.hours / t.estimateHours) * 100) : null;
              return (
                <tr key={t.instanceId} className={clsx('border-b border-line last:border-0', t.overEstimate && 'bg-warn-soft/30')}>
                  <td className="px-4 py-2.5"><Link to={`/tasks/all?task=${t.instanceId}`} className="block max-w-[22rem] truncate font-medium hover:text-accent">{t.title}</Link><span className="text-[11px] text-muted">{t.code}{t.project ? ` · ${t.project}` : ''} · by {t.assignedBy}</span></td>
                  <td className="whitespace-nowrap px-2"><span className="inline-flex items-center gap-1.5"><Avatar name={t.assignee} size={20} />{t.assignee}</span></td>
                  <td className="px-2 text-xs">{t.status}</td>
                  <td className="w-56 px-2">
                    <div className="mb-1 text-xs tabular-nums"><b>{fmtH(t.hours)}</b>{t.estimateHours != null ? <span className="text-muted"> of {fmtH(t.estimateHours)} ({pct}%)</span> : <span className="text-muted"> · no estimate</span>}</div>
                    {pct != null && <span className="flex h-2 overflow-hidden rounded-full bg-surface-2"><span className={clsx('grow-bar', pct > 100 ? 'bg-danger' : 'bg-accent')} style={{ width: `${Math.min(100, pct)}%` }} /></span>}
                  </td>
                  <td className={clsx('px-2 text-right tabular-nums', t.varianceHours != null && t.varianceHours > 0 ? 'font-semibold text-danger' : 'text-ok')}>{t.varianceHours == null ? '—' : `${t.varianceHours > 0 ? '+' : ''}${hrs(t.varianceHours)} h`}</td>
                  <td className="px-4 text-right text-xs text-muted">{fmtDay(t.lastLogged)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function ProjectsTime({ d }: { d: TimeData }) {
  const max = Math.max(1, ...d.projects.map((p) => p.hours));
  return (
    <Card>
      <ul className="stagger space-y-3 p-4">
        {d.projects.map((p) => (
          <li key={p.project} className="grid grid-cols-[minmax(0,12rem)_1fr_auto] items-center gap-3 text-sm">
            <span className="truncate font-medium">{p.project}</span>
            <span className="h-3 rounded-r-[4px] bg-surface-2"><span className="grow-bar block h-full rounded-r-[4px] bg-accent" style={{ width: `${(p.hours / max) * 100}%` }} /></span>
            <span className="w-44 text-right tabular-nums"><b>{fmtH(p.hours)}</b> <span className="text-xs text-muted">· {p.people} people · {p.tasks} tasks</span></span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function DailyTime({ d }: { d: TimeData }) {
  const max = Math.max(1, ...d.perDay.map((x) => x.minutes));
  const expected = d.range.hoursPerDay * 60 * Math.max(1, d.summary.people);
  const top = Math.max(max, expected);
  return (
    <Card>
      <div className="overflow-x-auto p-4">
        <div className="relative flex h-56 min-w-[600px] items-end gap-1 border-b border-line">
          <div className="pointer-events-none absolute inset-x-0 border-t border-dashed border-muted/60" style={{ bottom: `${(expected / top) * 100}%` }}>
            <span className="absolute -top-4 right-0 text-[10px] text-muted">expected {hrs(expected / 60)} h/day</span>
          </div>
          {d.perDay.map((x) => (
            <div key={x.date} className="group flex flex-1 flex-col items-center justify-end" title={`${fmtDay(x.date)}: ${fmtH(x.minutes / 60)}`} style={{ height: '100%' }}>
              <span className="mb-1 text-[10px] tabular-nums text-muted opacity-0 group-hover:opacity-100">{hrs(x.minutes / 60)}</span>
              <span className={clsx('grow-bar w-full max-w-8 rounded-t-[4px] [transform-origin:bottom]', x.workday ? 'bg-accent' : 'bg-muted/40')} style={{ height: `${(x.minutes / top) * 100}%`, minHeight: x.minutes ? 3 : 0 }} />
            </div>
          ))}
        </div>
        <div className="mt-1 flex min-w-[600px] gap-1 text-center text-[10px] text-muted">{d.perDay.map((x) => <span key={x.date} className="flex-1">{Number(x.date.slice(8))}</span>)}</div>
        <p className="mt-2 text-[11px] text-muted"><CalendarDays className="mr-1 inline size-3" />Total hours logged by everyone per day. Grey bars are weekends.</p>
      </div>
    </Card>
  );
}

function LogTime({ d }: { d: TimeData }) {
  const [q, setQ] = useState('');
  const list = useMemo(() => d.entries.filter((e) => !q || (e.user + e.task + e.note + (e.project ?? '')).toLowerCase().includes(q.toLowerCase())), [d.entries, q]);
  return (
    <Card>
      <div className="border-b border-line p-3"><Input aria-label="Search entries" placeholder="Search person, task, note…" className="!h-9 sm:max-w-xs" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      <ul className="stagger divide-y divide-line">
        {list.slice(0, 300).map((e) => (
          <li key={e.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
            <span className="w-20 shrink-0 text-xs text-muted">{fmtDay(e.date)}</span>
            <Avatar name={e.user} size={24} />
            <span className="min-w-0 flex-1"><span className="font-medium">{e.user}</span> <span className="text-muted">on</span> <Link to={`/tasks/all?task=${e.instanceId}`} className="font-medium hover:text-accent">{e.task}</Link>
              {e.note && <span className="block truncate text-xs text-muted">“{e.note}”</span>}</span>
            <span className="shrink-0 rounded-full bg-accent-soft px-2.5 py-0.5 text-xs font-bold tabular-nums text-accent">{fmtH(e.hours)}</span>
          </li>
        ))}
      </ul>
      {list.length > 300 && <p className="px-4 py-2 text-xs text-muted">Showing 300 of {list.length}. Download Excel for all entries.</p>}
    </Card>
  );
}
