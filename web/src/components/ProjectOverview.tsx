/**
 * Project-wise and user-wise visibility: the overview shown when a project is opened, the People view
 * (who is doing what), and the Excel export menu.
 */
import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { AlertTriangle, CalendarRange, ChevronDown, Download, FileSpreadsheet, Pencil, UserRound, Users, X } from 'lucide-react';
import { useMemo } from 'react';
import { api, API_BASE, qs } from '../lib/api';
import { addDays, dateKey, fmtDate, todayKey } from '../lib/format';
import { GROUP, PROJECT_COLORS, PROJECT_STATUS, ProjectIcon } from '../lib/projects';
import type { Project, ProjectTask, StatusGroup } from '../lib/types';
import { MenuItem, MenuLabel, MenuSep, Popover } from './Popover';
import { DueCell, PriorityMenu, StatusMenu } from './TaskCells';
import { CountUp } from './Motion';
import { Avatar, Button, IconButton } from './ui';

const OPEN: StatusGroup[] = ['TODO', 'IN_PROGRESS', 'REVIEW'];

/** Per-person counts from task rows (cancelled work is ignored). */
export function byPerson(items: ProjectTask[]) {
  const m = new Map<number, { user: ProjectTask['assignee']; rows: ProjectTask[]; total: number; done: number; open: number; overdue: number; review: number; urgent: number }>();
  for (const t of items) {
    if (t.group === 'CLOSED') continue;
    const s = m.get(t.assignee.id) ?? { user: t.assignee, rows: [], total: 0, done: 0, open: 0, overdue: 0, review: 0, urgent: 0 };
    s.rows.push(t);
    s.total++;
    if (t.group === 'DONE') s.done++;
    else s.open++;
    if (t.group === 'REVIEW') s.review++;
    if (t.overdue) s.overdue++;
    if (t.group !== 'DONE' && (t.priority === 'HIGH' || t.priority === 'CRITICAL')) s.urgent++;
    m.set(t.assignee.id, s);
  }
  return [...m.values()].sort((a, b) => b.open - a.open || a.user.name.localeCompare(b.user.name));
}

const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : 0);

// ---- Project overview ------------------------------------------------------------------------------------------

export function ProjectOverview({ p, onClear, onEdit, onPerson }: { p: Project; onClear: () => void; onEdit: () => void; onPerson: (userId: number) => void }) {
  const q = useQuery({ queryKey: ['project-tasks', p.id, {}], queryFn: () => api<{ items: ProjectTask[] }>(`/projects/tasks${qs({ projectId: p.id })}`) });
  const items = q.data?.items ?? [];
  const counted = items.filter((t) => t.group !== 'CLOSED');
  const count = (g: StatusGroup) => counted.filter((t) => t.group === g).length;
  const overdue = counted.filter((t) => t.overdue).length;
  const dueSoon = counted.filter((t) => OPEN.includes(t.group) && !t.overdue && dateKey(t.dueAt) <= addDays(todayKey(), 2)).length;
  const urgent = counted.filter((t) => OPEN.includes(t.group) && t.priority === 'CRITICAL').length;
  const done = count('DONE');
  const people = useMemo(() => byPerson(items), [items]);
  const daysLeft = p.endDate ? Math.round((Date.parse(p.endDate + 'T00:00:00Z') - Date.parse(todayKey() + 'T00:00:00Z')) / 864e5) : null;
  const progress = pct(done, counted.length);

  return (
    <section aria-label={`${p.name} overview`} className="mx-4 mt-5 overflow-hidden rounded-[22px] border border-line bg-surface shadow-card sm:mx-6">
      <div className="flex flex-wrap items-start gap-3 border-b border-line bg-brand-soft p-4">
        <ProjectIcon p={p} className="size-11" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-semibold">{p.name}</h2>
            <span className={clsx('rounded-md px-1.5 py-0.5 text-xs font-medium', PROJECT_STATUS[p.status].cls)}>{PROJECT_STATUS[p.status].label}</span>
            {p.archived && <span className="rounded-md bg-surface-2 px-1.5 py-0.5 text-xs text-muted">Archived</span>}
          </div>
          {p.description && <p className="mt-0.5 text-sm text-muted">{p.description}</p>}
          <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
            <span className="inline-flex items-center gap-1"><UserRound className="size-3.5" />Owner: <b className="font-medium text-ink">{p.owner.name}</b></span>
            {(p.startDate || p.endDate) && <span className="inline-flex items-center gap-1"><CalendarRange className="size-3.5" />{p.startDate ? fmtDate(p.startDate + 'T12:00:00Z') : '…'} – {p.endDate ? fmtDate(p.endDate + 'T12:00:00Z') : '…'}</span>}
            {daysLeft !== null && p.status !== 'COMPLETED' && <span className={clsx('font-medium', daysLeft < 0 ? 'text-danger' : daysLeft <= 7 ? 'text-warn' : 'text-ink')}>{daysLeft < 0 ? `${-daysLeft} days past end date` : daysLeft === 0 ? 'Ends today' : `${daysLeft} days left`}</span>}
          </div>
        </div>
        <div className="flex items-center gap-1">
          {p.canManage && <Button size="sm" onClick={onEdit}><Pencil className="size-3.5" />Edit</Button>}
          <IconButton label="Close project overview" onClick={onClear}><X className="size-4" /></IconButton>
        </div>
      </div>

      <div className="grid gap-4 p-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
        <div>
          <div className="flex items-end justify-between">
            <span className="text-sm font-medium">Progress</span>
            <span className="text-2xl font-semibold tabular-nums"><CountUp value={progress} />%</span>
          </div>
          <div className="mt-1.5 h-2.5 overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100} aria-label="Project progress">
            <div className={clsx('grow-bar h-full rounded-full', PROJECT_COLORS[p.color]?.bar ?? 'pc-blue pc-bar')} style={{ width: `${progress}%` }} />
          </div>
          <p className="mt-1 text-xs text-muted">{done} of {counted.length} tasks completed</p>
          <ul className="stagger mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
            {(['TODO', 'IN_PROGRESS', 'REVIEW', 'DONE'] as StatusGroup[]).map((g) => (
              <li key={g} className="rounded-xl border border-line px-3 py-2">
                <div className="flex items-center gap-1.5 text-xs text-muted"><span className={clsx('size-2 rounded-full', GROUP[g].dot)} />{g === 'REVIEW' ? 'Under review' : GROUP[g].label}</div>
                <div className="text-xl font-semibold tabular-nums"><CountUp value={count(g)} /></div>
              </li>
            ))}
            <li className={clsx('rounded-xl border px-3 py-2', overdue ? 'border-danger/40 bg-danger-soft/50' : 'border-line')}>
              <div className="flex items-center gap-1 text-xs text-danger"><AlertTriangle className="size-3" />Overdue</div>
              <div className={clsx('text-xl font-semibold tabular-nums', overdue && 'text-danger')}>{overdue}</div>
            </li>
            <li className={clsx('rounded-xl border px-3 py-2', dueSoon ? 'border-warn/40 bg-warn-soft/50' : 'border-line')}>
              <div className="text-xs text-warn">Due in 2 days{urgent > 0 && <span className="text-danger"> · {urgent} urgent</span>}</div>
              <div className="text-xl font-semibold tabular-nums">{dueSoon}</div>
            </li>
          </ul>
        </div>

        <div>
          <div className="mb-1.5 flex items-center gap-1.5 text-sm font-medium"><Users className="size-4" />Team members <span className="font-normal text-muted">({new Set([p.owner.id, ...p.members.map((m) => m.id), ...people.map((x) => x.user.id)]).size})</span></div>
          {people.length ? (
            <ul className="stagger divide-y divide-line rounded-xl border border-line">
              {people.map((x) => (
                <li key={x.user.id}>
                  <button onClick={() => onPerson(x.user.id)} className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-sm hover:bg-surface-2" title={`Show ${x.user.name}'s tasks`}>
                    <Avatar name={x.user.name} size={26} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{x.user.name}</span>
                      <span className="mt-1 flex h-1.5 overflow-hidden rounded-full bg-surface-2"><span className="grow-bar bg-ok" style={{ width: `${pct(x.done, x.total)}%` }} /></span>
                    </span>
                    <span className="w-24 shrink-0 text-right text-xs tabular-nums text-muted"><b className="text-ink">{x.done}</b>/{x.total} done</span>
                    {x.overdue > 0 ? <span className="inline-flex w-14 shrink-0 items-center justify-end gap-0.5 text-xs font-medium text-danger"><AlertTriangle className="size-3" />{x.overdue}</span> : <span className="w-14 shrink-0" />}
                  </button>
                </li>
              ))}
            </ul>
          ) : <p className="rounded-xl border border-dashed border-line px-3 py-4 text-sm text-muted">{q.isLoading ? 'Loading…' : 'No tasks assigned yet.'}</p>}
          {p.members.length > 0 && (
            <div className="mt-2 flex flex-wrap items-center gap-1 text-xs text-muted">Members:
              {p.members.map((m) => <span key={m.id} className="inline-flex items-center gap-1 rounded-full bg-surface-2 py-0.5 pl-0.5 pr-2"><Avatar name={m.name} size={16} />{m.name}</span>)}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

// ---- People view (user-wise task assignment) -------------------------------------------------------------------

export function PeopleView({ items, selected, onSelect }: { items: ProjectTask[]; selected: number | null; onSelect: (id: number) => void }) {
  const people = useMemo(() => byPerson(items), [items]);
  if (!people.length) return <p className="px-6 py-12 text-center text-sm text-muted">No assigned tasks to show.</p>;
  return (
    <div className="stagger grid gap-4 px-4 pb-4 sm:px-6 xl:grid-cols-2">
      {people.map((x) => (
        <section key={x.user.id} aria-label={`${x.user.name}: ${x.open} open, ${x.done} done`} className="overflow-hidden rounded-2xl border border-line bg-surface shadow-card">
          <header className="flex items-center gap-3 border-b border-line bg-brand-soft px-4 py-3">
            <Avatar name={x.user.name} size={34} />
            <div className="min-w-0 flex-1">
              <h3 className="truncate font-semibold">{x.user.name}</h3>
              <div className="mt-1 flex items-center gap-2">
                <span className="flex h-1.5 w-32 overflow-hidden rounded-full bg-surface-2"><span className="bg-ok" style={{ width: `${pct(x.done, x.total)}%` }} /></span>
                <span className="text-xs tabular-nums text-muted">{pct(x.done, x.total)}% · {x.done}/{x.total} done</span>
              </div>
            </div>
            <div className="flex flex-wrap justify-end gap-1 text-[11px] font-medium">
              <span className="rounded-full bg-accent-soft px-2 py-0.5 text-accent">{x.open} open</span>
              {x.review > 0 && <span className="rounded-full bg-warn-soft px-2 py-0.5 text-warn">{x.review} in review</span>}
              {x.overdue > 0 && <span className="inline-flex items-center gap-0.5 rounded-full bg-danger-soft px-2 py-0.5 text-danger"><AlertTriangle className="size-3" />{x.overdue} overdue</span>}
              {x.urgent > 0 && <span className="rounded-full bg-danger-soft px-2 py-0.5 text-danger">{x.urgent} high/urgent</span>}
            </div>
          </header>
          <ul className="divide-y divide-line">
            {[...x.rows].sort((a, b) => Number(a.group === 'DONE') - Number(b.group === 'DONE') || a.dueAt.localeCompare(b.dueAt)).map((t) => (
              <li key={t.id} className={clsx('px-4 py-2 text-sm', t.overdue && 'bg-danger-soft/30', selected === t.id && '!bg-accent-soft/60')}>
                <div className="flex items-start gap-3">
                  <button onClick={() => onSelect(t.id)} className={clsx('min-w-0 flex-1 text-left font-medium hover:underline', t.group === 'DONE' && 'text-muted line-through')}>{t.title}</button>
                  <span className="shrink-0 text-right text-xs"><DueCell t={t} /></span>
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  <StatusMenu t={t} />
                  <PriorityMenu t={t} />
                  {t.project && <span className="inline-flex items-center gap-1 text-xs text-muted"><ProjectIcon p={t.project} className="size-4" />{t.project.name}</span>}
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

// ---- Excel export ----------------------------------------------------------------------------------------------

const REPORTS = [
  { id: 'all', label: 'Everything (one workbook)', hint: 'All reports below as separate sheets' },
  { id: 'projects', label: 'Project-wise report', hint: 'Status, progress, owner, members, dates' },
  { id: 'tasks', label: 'Task-wise report', hint: 'Every task with all its details' },
  { id: 'people', label: 'User-wise assignment report', hint: 'Workload per person + their tasks' },
  { id: 'pending', label: 'Pending tasks', hint: 'To do, in progress and under review' },
  { id: 'completed', label: 'Completed tasks' },
  { id: 'overdue', label: 'Overdue tasks', hint: 'With days overdue' },
] as const;

export function ExportMenu({ projectId, projectName }: { projectId?: number; projectName?: string }) {
  const download = (report: string) => {
    const a = document.createElement('a');
    a.href = `${API_BASE}/projects/export.xlsx${qs({ report, projectId })}`;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
  };
  return (
    <Popover label="Export to Excel" width={290} trigger={({ toggle, ref, open }) => (
      <Button ref={ref as any} size="sm" onClick={toggle} aria-haspopup="menu" aria-expanded={open}><FileSpreadsheet className="size-4" />Export<ChevronDown className="size-3.5" /></Button>
    )}>
      {(close) => (
        <>
          <MenuLabel>Excel (.xlsx) · {projectName ?? 'all projects'}</MenuLabel>
          {REPORTS.map((r, i) => (
            <div key={r.id}>
              {i === 1 && <MenuSep />}
              <MenuItem hint={'hint' in r ? r.hint : undefined} onClick={() => { close(); download(r.id); }}>
                <span className="inline-flex items-center gap-1.5"><Download className="size-3.5 text-muted" />{r.label}</span>
              </MenuItem>
            </div>
          ))}
        </>
      )}
    </Popover>
  );
}
