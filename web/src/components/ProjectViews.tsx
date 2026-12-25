/**
 * Calendar, Timeline (Gantt) and Eisenhower-matrix views over the Projects & Tasks rows.
 * All three are read from the same `/projects/tasks` rows as the table and board views, so filters apply to them too.
 */
import { useMutation, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { AlertTriangle, Ban, ChevronLeft, ChevronRight } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { api, ApiError } from '../lib/api';
import { addDays, dateKey, fmtDate, PRIORITY, timeKey, todayKey } from '../lib/format';
import { GROUP, ProjectIcon } from '../lib/projects';
import type { ProjectTask } from '../lib/types';
import { Avatar, Button, Select, useUi } from './ui';
import { ViewDownload } from './ViewDownload';

type ViewProps = { items: ProjectTask[]; selected: number | null; onSelect: (id: number) => void; exportParams?: Record<string, unknown> };

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const dayDiff = (a: string, b: string) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5);
/** Monday on/before a YYYY-MM-DD key. */
const mondayOf = (k: string) => addDays(k, -((new Date(k + 'T00:00:00Z').getUTCDay() + 6) % 7));
const isWeekend = (k: string) => [0, 6].includes(new Date(k + 'T00:00:00Z').getUTCDay());

/** Moves a work item to another day, keeping its times and duration (assigner only - server checks too). */
function useReschedule() {
  const qc = useQueryClient();
  const { toast } = useUi();
  return useMutation({
    mutationFn: ({ t, toDue }: { t: ProjectTask; toDue: string }) => {
      const delta = dayDiff(dateKey(t.dueAt), toDue);
      return api(`/instances/${t.id}`, { method: 'PATCH', body: { scope: 'THIS', startDate: addDays(dateKey(t.startAt), delta), startTime: timeKey(t.startAt), dueDate: toDue, dueTime: timeKey(t.dueAt) } });
    },
    onSuccess: (_d, v) => { qc.invalidateQueries(); toast.success(`“${v.t.title}” moved to ${fmtDate(v.toDue + 'T12:00:00Z')}`); },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Could not reschedule'),
  });
}

// ---- Calendar ------------------------------------------------------------------------------------------------

export function CalendarView({ items, selected, onSelect, exportParams = {} }: ViewProps) {
  const [month, setMonth] = useState(todayKey().slice(0, 7)); // YYYY-MM
  const [expanded, setExpanded] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const drag = useRef<ProjectTask | null>(null);
  const move = useReschedule();
  const { toast } = useUi();
  const today = todayKey();

  const byDay = useMemo(() => {
    const m = new Map<string, ProjectTask[]>();
    for (const t of items) { const k = dateKey(t.dueAt); m.set(k, [...(m.get(k) ?? []), t]); }
    for (const list of m.values()) list.sort((a, b) => PRIORITY[b.priority].rank - PRIORITY[a.priority].rank || a.dueAt.localeCompare(b.dueAt));
    return m;
  }, [items]);
  const first = `${month}-01`;
  const start = mondayOf(first);
  const days = Array.from({ length: 42 }, (_, i) => addDays(start, i));
  const shift = (n: number) => { const [y, m] = month.split('-').map(Number); const d = new Date(Date.UTC(y, m - 1 + n, 1)); setMonth(d.toISOString().slice(0, 7)); };
  const [y, mo] = month.split('-').map(Number);
  const inMonth = items.filter((t) => dateKey(t.dueAt).startsWith(month)).length;

  const drop = (day: string) => {
    const t = drag.current;
    drag.current = null;
    setOver(null);
    if (!t || dateKey(t.dueAt) === day) return;
    if (!t.actions.includes('edit')) return toast.error(`Only the person who assigned “${t.title}” can reschedule it`);
    move.mutate({ t, toDue: day });
  };

  return (
    <div className="px-4 pb-4 sm:px-6">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h3 className="mr-auto text-lg font-semibold">{MONTHS[mo - 1]} {y} <span className="text-sm font-normal text-muted">· {inMonth} due</span></h3>
        <ViewDownload view="calendar" params={{ ...exportParams, month }} label={`Download ${MONTHS[mo - 1].slice(0, 3)}`} />
        <Button size="sm" onClick={() => setMonth(todayKey().slice(0, 7))}>Today</Button>
        <Button size="sm" aria-label="Previous month" onClick={() => shift(-1)}><ChevronLeft className="size-4" /></Button>
        <Button size="sm" aria-label="Next month" onClick={() => shift(1)}><ChevronRight className="size-4" /></Button>
      </div>
      <div className="overflow-x-auto">
        <div className="grid min-w-[760px] grid-cols-7 ot-panel overflow-hidden rounded-xl border border-line" role="grid" aria-label={`${MONTHS[mo - 1]} ${y}`}>
          {DOW.map((d) => <div key={d} role="columnheader" className="border-b border-line bg-surface-2/60 px-2 py-1.5 text-xs font-medium text-muted">{d}</div>)}
          {days.map((d, i) => {
            const list = byDay.get(d) ?? [];
            const showAll = expanded === d;
            const shown = showAll ? list : list.slice(0, 3);
            return (
              <div key={d} role="gridcell" aria-label={`${fmtDate(d + 'T12:00:00Z')}, ${list.length} task${list.length === 1 ? '' : 's'} due`}
                onDragOver={(e) => { e.preventDefault(); setOver(d); }} onDragLeave={() => setOver((o) => (o === d ? null : o))} onDrop={(e) => { e.preventDefault(); drop(d); }}
                className={clsx('min-h-[7.5rem] border-line p-1.5', i % 7 !== 6 && 'border-r', i < 35 && 'border-b', !d.startsWith(month) && 'bg-surface-2/40', isWeekend(d) && d.startsWith(month) && 'bg-surface-2/20', over === d && '!bg-accent-soft')}>
                <div className={clsx('mb-1 flex size-6 items-center justify-center rounded-full text-xs', d === today ? 'bg-accent font-semibold text-accent-ink' : d.startsWith(month) ? 'text-ink' : 'text-muted')}>{Number(d.slice(8))}</div>
                <ul className="space-y-1">
                  {shown.map((t) => (
                    <li key={t.id} draggable={t.actions.includes('edit')} onDragStart={(e) => { drag.current = t; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(t.id)); }}>
                      <div role="button" tabIndex={0} title={`${t.title} · ${t.assignee.name} · ${GROUP[t.group].label}`} onClick={() => onSelect(t.id)} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onSelect(t.id))}
                        className={clsx('flex items-center gap-1 truncate rounded px-1.5 py-0.5 text-xs', selected === t.id ? 'ring-2 ring-accent' : '', t.group === 'DONE' ? 'bg-ok-soft text-muted line-through' : t.overdue ? 'bg-danger-soft text-danger' : 'bg-surface-2 text-ink hover:bg-line', t.actions.includes('edit') && 'cursor-grab')}>
                        <span className={clsx('size-1.5 shrink-0 rounded-full', GROUP[t.group].dot)} aria-hidden />
                        {t.blocked && <Ban className="size-3 shrink-0 text-danger" aria-label="Blocked" />}
                        <span className="truncate">{t.title}</span>
                      </div>
                    </li>
                  ))}
                </ul>
                {list.length > 3 && <button className="mt-1 text-[11px] font-medium text-accent hover:underline" onClick={() => setExpanded(showAll ? null : d)}>{showAll ? 'Show less' : `+${list.length - 3} more`}</button>}
              </div>
            );
          })}
        </div>
      </div>
      <p className="mt-2 text-xs text-muted">Tasks appear on their due date. Drag a task you assigned to another day to reschedule it (start and due move together).</p>
    </div>
  );
}

// ---- Timeline (Gantt) ----------------------------------------------------------------------------------------

const ZOOM = { week: { days: 42, px: 30, label: '6 weeks' }, month: { days: 120, px: 10, label: '4 months' } } as const;

export function TimelineView({ items, selected, onSelect, exportParams = {} }: ViewProps) {
  const [zoom, setZoom] = useState<keyof typeof ZOOM>('week');
  const [from, setFrom] = useState(() => mondayOf(addDays(todayKey(), -7)));
  const z = ZOOM[zoom];
  const to = addDays(from, z.days - 1);
  const today = todayKey();
  const days = Array.from({ length: z.days }, (_, i) => addDays(from, i));
  const width = z.days * z.px;

  // Grouped by project, sorted by start. Rows entirely outside the window are counted, not drawn.
  const groups = useMemo(() => {
    const m = new Map<string, { project: ProjectTask['project']; rows: ProjectTask[] }>();
    for (const t of items) {
      if (dateKey(t.dueAt) < from || dateKey(t.startAt) > to) continue; // outside the window: counted below, not drawn
      const key = String(t.project?.id ?? 0);
      if (!m.has(key)) m.set(key, { project: t.project, rows: [] });
      m.get(key)!.rows.push(t);
    }
    for (const g of m.values()) g.rows.sort((a, b) => a.startAt.localeCompare(b.startAt) || a.id - b.id);
    return [...m.values()].sort((a, b) => (a.project?.name ?? '').localeCompare(b.project?.name ?? ''));
  }, [items, from, to]);
  const hidden = items.filter((t) => dateKey(t.dueAt) < from || dateKey(t.startAt) > to).length;
  const months = days.reduce<{ key: string; start: number; len: number }[]>((acc, d, i) => {
    const k = d.slice(0, 7);
    if (acc.length && acc[acc.length - 1].key === k) acc[acc.length - 1].len++;
    else acc.push({ key: k, start: i, len: 1 });
    return acc;
  }, []);
  const todayX = dayDiff(from, today) * z.px + z.px / 2;

  return (
    <div className="px-4 pb-4 sm:px-6">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h3 className="mr-auto text-sm font-medium text-muted">{fmtDate(from + 'T12:00:00Z')} – {fmtDate(to + 'T12:00:00Z')}{hidden > 0 && ` · ${hidden} task${hidden === 1 ? '' : 's'} outside this range`}</h3>
        <Select aria-label="Zoom" className="!h-8 !w-auto" value={zoom} onChange={(e) => setZoom(e.target.value as keyof typeof ZOOM)}>
          {Object.entries(ZOOM).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </Select>
        <ViewDownload view="timeline" params={{ ...exportParams, from, to }} />
        <Button size="sm" onClick={() => setFrom(mondayOf(addDays(todayKey(), -7)))}>Today</Button>
        <Button size="sm" aria-label="Earlier" onClick={() => setFrom(addDays(from, -Math.round(z.days / 2)))}><ChevronLeft className="size-4" /></Button>
        <Button size="sm" aria-label="Later" onClick={() => setFrom(addDays(from, Math.round(z.days / 2)))}><ChevronRight className="size-4" /></Button>
      </div>
      <div className="ot-panel overflow-x-auto rounded-xl border border-line">
        <div className="relative" style={{ width: 240 + width }}>
          {/* header */}
          <div className="sticky top-0 z-10 flex border-b border-line bg-solid">
            <div className="sticky left-0 z-20 w-60 shrink-0 border-r border-line bg-solid px-3 py-1.5 text-xs font-medium text-muted">Task</div>
            <div className="relative" style={{ width }}>
              <div className="flex h-6">{months.map((m) => <div key={m.key} className="truncate border-l border-line px-1.5 text-[11px] font-medium leading-6" style={{ width: m.len * z.px }}>{MONTHS[Number(m.key.slice(5)) - 1].slice(0, 3)} {m.key.slice(0, 4)}</div>)}</div>
              {zoom === 'week' && <div className="flex h-5">{days.map((d) => <div key={d} className={clsx('text-center text-[10px] leading-5', d === today ? 'font-bold text-accent' : 'text-muted')} style={{ width: z.px }}>{Number(d.slice(8))}</div>)}</div>}
            </div>
          </div>
          {/* background: weekends + today line */}
          <div className="pointer-events-none absolute bottom-0 top-0" style={{ left: 240, width }} aria-hidden>
            {days.map((d, i) => isWeekend(d) && <div key={d} className="absolute bottom-0 top-0 bg-surface-2/60" style={{ left: i * z.px, width: z.px }} />)}
            {today >= from && today <= to && <div className="absolute bottom-0 top-0 w-0.5 bg-danger/70" style={{ left: todayX }} />}
          </div>
          {groups.map((g) => (
            <div key={g.project?.id ?? 0}>
              <div className="relative flex border-b border-line bg-surface-2/40">
                <div className="sticky left-0 z-[5] flex w-60 shrink-0 items-center gap-1.5 border-r border-line [background:color-mix(in_srgb,var(--surface-solid)_92%,var(--text))] px-3 py-1.5 text-xs font-semibold">
                  {g.project && <ProjectIcon p={g.project} className="size-4" />}{g.project?.name ?? 'No project'}<span className="font-normal text-muted">{g.rows.length}</span>
                </div>
              </div>
              {g.rows.map((t) => {
                const s = Math.max(0, dayDiff(from, dateKey(t.startAt)));
                const e = Math.min(z.days - 1, dayDiff(from, dateKey(t.dueAt)));
                const visible = e >= 0 && s <= z.days - 1 && s <= e;
                const clippedL = dayDiff(from, dateKey(t.startAt)) < 0, clippedR = dayDiff(from, dateKey(t.dueAt)) > z.days - 1;
                const g2 = GROUP[t.group];
                const barW = (e - s + 1) * z.px - 4;
                return (
                  <div key={t.id} className={clsx('relative flex border-b border-line last:border-b-0 hover:bg-surface-2/40', selected === t.id && 'bg-accent-soft/50')}>
                    <button onClick={() => onSelect(t.id)} className="sticky left-0 z-[5] flex w-60 shrink-0 items-center gap-1.5 truncate border-r border-line bg-solid px-3 py-2 text-left text-sm hover:underline">
                      <span className={clsx('size-2 shrink-0 rounded-full', g2.dot)} aria-hidden />
                      {t.blocked && <Ban className="size-3.5 shrink-0 text-danger" aria-label="Blocked" />}
                      <span className={clsx('truncate', t.group === 'DONE' && 'text-muted line-through')}>{t.title}</span>
                    </button>
                    <div className="relative" style={{ width }}>
                      {visible && (
                        <button onClick={() => onSelect(t.id)} title={`${t.title}\n${fmtDate(t.startAt)} → ${fmtDate(t.dueAt)} · ${t.assignee.name} · ${g2.label}`}
                          className={clsx('absolute top-1.5 flex h-6 items-center gap-1 overflow-hidden px-1.5 text-[11px] font-medium shadow-sm', g2.cls, clippedL ? 'rounded-l-none' : 'rounded-l-md', clippedR ? 'rounded-r-none' : 'rounded-r-md', t.overdue && 'ring-1 ring-danger', selected === t.id && 'ring-2 ring-accent')}
                          style={{ left: s * z.px + 2, width: Math.max(barW, 8) }}>
                          {barW > 60 && <><Avatar name={t.assignee.name} size={16} /><span className="truncate">{t.title}</span></>}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ))}
          {!groups.length && <p className="px-4 py-10 text-center text-sm text-muted">{items.length ? 'No tasks in this date range. Use the arrows or zoom out.' : 'No tasks to show.'}</p>}
        </div>
      </div>
      <p className="mt-2 text-xs text-muted">Each bar runs from the task’s start to its due date. The red line is today; red-outlined bars are overdue.</p>
    </div>
  );
}

// ---- Eisenhower matrix ---------------------------------------------------------------------------------------

const QUADS = [
  { id: 'do', title: 'Do first', hint: 'Urgent and important', urgent: true, important: true, cls: 'border-danger/40', head: 'text-danger' },
  { id: 'schedule', title: 'Schedule', hint: 'Important, not urgent', urgent: false, important: true, cls: 'border-accent/40', head: 'text-accent' },
  { id: 'delegate', title: 'Delegate', hint: 'Urgent, less important', urgent: true, important: false, cls: 'border-warn/40', head: 'text-warn' },
  { id: 'later', title: 'Do later', hint: 'Neither urgent nor important', urgent: false, important: false, cls: 'border-line', head: 'text-muted' },
] as const;

export function MatrixView({ items, selected, onSelect, exportParams = {} }: ViewProps) {
  const [within, setWithin] = useState(3);
  const open = items.filter((t) => t.group !== 'DONE' && t.group !== 'CLOSED');
  const limit = addDays(todayKey(), within);
  const isUrgent = (t: ProjectTask) => t.overdue || dateKey(t.dueAt) <= limit;
  const isImportant = (t: ProjectTask) => t.priority === 'HIGH' || t.priority === 'CRITICAL';
  return (
    <div className="px-4 pb-4 sm:px-6">
      <div className="mb-3 flex flex-wrap items-center gap-2 text-sm text-muted">
        <p className="mr-auto">Open work sorted by urgency and importance. <b className="font-medium text-ink">Important</b> = high or critical priority. <b className="font-medium text-ink">Urgent</b> = overdue or due within</p>
        <Select aria-label="Urgent means due within" className="!h-8 !w-auto" value={within} onChange={(e) => setWithin(Number(e.target.value))}>
          {[1, 3, 7, 14].map((d) => <option key={d} value={d}>{d} day{d === 1 ? '' : 's'}</option>)}
        </Select>
        <ViewDownload view="matrix" params={{ ...exportParams, within }} />
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        {QUADS.map((q) => {
          const list = open.filter((t) => isUrgent(t) === q.urgent && isImportant(t) === q.important).sort((a, b) => a.dueAt.localeCompare(b.dueAt));
          return (
            <section key={q.id} aria-label={`${q.title}: ${list.length} tasks`} className={clsx('rounded-2xl border-2 p-3', q.cls)}>
              <h3 className={clsx('flex items-baseline gap-2 font-semibold', q.head)}>{q.title}<span className="text-xs font-normal text-muted">{q.hint} · {list.length}</span></h3>
              <ul className="mt-2 space-y-1.5">
                {list.map((t) => (
                  <li key={t.id}>
                    <button onClick={() => onSelect(t.id)} className={clsx('flex w-full items-center gap-2 rounded-lg border bg-surface px-2.5 py-2 text-left text-sm hover:border-muted/50', selected === t.id ? 'border-accent' : 'border-line')}>
                      <span className={clsx('size-2 shrink-0 rounded-full', GROUP[t.group].dot)} title={GROUP[t.group].label} />
                      {t.blocked && <Ban className="size-3.5 shrink-0 text-danger" aria-label="Blocked" />}
                      <span className="min-w-0 flex-1 truncate font-medium">{t.title}</span>
                      <span className={clsx('shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium', PRIORITY[t.priority].cls)}>{PRIORITY[t.priority].label}</span>
                      <span className={clsx('shrink-0 text-xs', t.overdue ? 'font-medium text-danger' : 'text-muted')}>{t.overdue && <AlertTriangle className="mr-0.5 inline size-3" />}{fmtDate(t.dueAt)}</span>
                      <Avatar name={t.assignee.name} size={20} />
                    </button>
                  </li>
                ))}
                {!list.length && <li className="rounded-lg border border-dashed border-line px-3 py-4 text-center text-xs text-muted">Nothing here</li>}
              </ul>
            </section>
          );
        })}
      </div>
    </div>
  );
}
