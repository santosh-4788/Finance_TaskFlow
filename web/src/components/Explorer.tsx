/**
 * Dashboard explorer tabs: People (user-wise), Projects (project-wise) and Tasks (task-wise).
 * Everything is scoped by the server to what the signed-in user may see, and every view can be downloaded as Excel.
 */
import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { AlertTriangle, ArrowUpRight, Download, FileSpreadsheet, Search, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, API_BASE, qs } from '../lib/api';
import { fmtDate, PRIORITY } from '../lib/format';
import { GROUP, groupOf, PROJECT_COLORS, PROJECT_STATUS, ProjectIcon } from '../lib/projects';
import type { Instance, Paged, Project, StatusGroup } from '../lib/types';
import { CountUp } from './Motion';
import { DueCell } from './TaskCells';
import { Avatar, Badge, Button, Card, Empty, ErrorBox, Input, Modal, Pagination, Select, Spinner } from './ui';

export interface Person {
  user: { id: number; name: string; email: string }; department: string; total: number; todo: number; inProgress: number; review: number; done: number;
  cancelled: number; overdue: number; urgent: number; completionRate: number; onTimeRate: number | null; avgDelayDays: number;
}

const GROUP_STATUSES: Record<StatusGroup, string> = {
  TODO: 'ASSIGNED,RETURNED,REOPENED', IN_PROGRESS: 'IN_PROGRESS', REVIEW: 'PENDING_REVIEW', DONE: 'COMPLETED,APPROVED,DISPOSED', CLOSED: 'CANCELLED,SKIPPED',
};

/** Starts a file download from an API URL (same-origin cookie auth). */
function download(url: string) {
  const a = document.createElement('a');
  a.href = url;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}
const exportUrl = (params: Record<string, unknown>) => `${API_BASE}/dashboard/export.xlsx${qs(params)}`;

function Bar({ pct, tone = 'bg-ok' }: { pct: number; tone?: string }) {
  return <span className="flex h-1.5 w-full overflow-hidden rounded-full bg-surface-2"><span className={clsx('grow-bar', tone)} style={{ width: `${Math.max(0, Math.min(100, pct))}%` }} /></span>;
}

function useProjects() {
  return useQuery({ queryKey: ['projects', 'explorer'], queryFn: () => api<{ projects: Project[] }>('/projects?includeArchived=true'), staleTime: 60_000 });
}

function DateRange({ from, to, onChange }: { from: string; to: string; onChange: (p: { from?: string; to?: string }) => void }) {
  return (
    <>
      <label className="flex items-center gap-1.5 text-xs text-muted">Due from<Input type="date" className="!h-9 !w-auto" value={from} onChange={(e) => onChange({ from: e.target.value })} /></label>
      <label className="flex items-center gap-1.5 text-xs text-muted">to<Input type="date" className="!h-9 !w-auto" min={from || undefined} value={to} onChange={(e) => onChange({ to: e.target.value })} /></label>
    </>
  );
}

// ---- People ------------------------------------------------------------------------------------------------------

export function PeopleExplorer() {
  const [f, setF] = useState({ from: '', to: '', projectId: '', q: '' });
  const [open, setOpen] = useState<Person | null>(null);
  const projects = useProjects();
  const params = { from: f.from || undefined, to: f.to || undefined, projectId: f.projectId || undefined };
  const q = useQuery({ queryKey: ['explorer-people', params], queryFn: () => api<{ people: Person[] }>(`/dashboard/people${qs(params)}`), placeholderData: (p) => p });
  const people = (q.data?.people ?? []).filter((p) => !f.q || (p.user.name + p.user.email + p.department).toLowerCase().includes(f.q.toLowerCase()));
  const totals = people.reduce((s, p) => ({ total: s.total + p.total, done: s.done + p.done, overdue: s.overdue + p.overdue, open: s.open + p.todo + p.inProgress + p.review }), { total: 0, done: 0, overdue: 0, open: 0 });

  return (
    <div className="space-y-4 anim-in">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[12rem] flex-1 sm:max-w-xs">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
          <Input aria-label="Search people" placeholder="Search people…" className="!h-9 pl-9" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} />
        </div>
        <Select aria-label="Project" className="!h-9 !w-auto" value={f.projectId} onChange={(e) => setF({ ...f, projectId: e.target.value })}>
          <option value="">All work</option>{projects.data?.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </Select>
        <DateRange from={f.from} to={f.to} onChange={(p) => setF({ ...f, ...p })} />
        <Button size="sm" variant="primary" className="ml-auto" onClick={() => download(exportUrl({ report: 'people', ...params }))}><FileSpreadsheet className="size-4" />Download people</Button>
      </div>

      <div className="stagger grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[['People', people.length], ['Tasks', totals.total], ['Open', totals.open], ['Overdue', totals.overdue]].map(([l, v]) => (
          <div key={l as string} className="rounded-[20px] border border-line bg-surface px-4 py-3 shadow-card">
            <div className="text-xs font-medium text-muted">{l}</div>
            <div className={clsx('text-2xl font-bold', l === 'Overdue' && Number(v) > 0 && 'text-danger')}><CountUp value={v as number} /></div>
          </div>
        ))}
      </div>

      <Card>
        {q.isLoading ? <div className="flex justify-center py-12"><Spinner /></div> : q.isError ? <ErrorBox error={q.error} /> : !people.length ? <Empty title="No people found" hint="Nobody has work in this range." /> : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[860px] text-sm">
              <thead><tr className="border-b border-line text-left text-xs text-muted">
                <th className="px-4 py-2.5 font-medium">Person</th><th className="px-2 py-2.5 font-medium">Progress</th><th className="px-2 py-2.5 text-right font-medium">To do</th>
                <th className="px-2 py-2.5 text-right font-medium">In progress</th><th className="px-2 py-2.5 text-right font-medium">Review</th><th className="px-2 py-2.5 text-right font-medium">Done</th>
                <th className="px-2 py-2.5 text-right font-medium">Overdue</th><th className="px-2 py-2.5 text-right font-medium">On time</th><th className="px-4 py-2.5" />
              </tr></thead>
              <tbody className="stagger">
                {people.map((p) => (
                  <tr key={p.user.id} className={clsx('cursor-pointer border-b border-line last:border-b-0 hover:bg-surface-2/60', p.overdue > 0 && 'bg-danger-soft/20')} onClick={() => setOpen(p)}>
                    <td className="px-4 py-2.5"><span className="flex items-center gap-2.5"><Avatar name={p.user.name} size={30} /><span className="min-w-0"><span className="block truncate font-medium">{p.user.name}</span><span className="block truncate text-xs text-muted">{p.department}</span></span></span></td>
                    <td className="w-48 px-2 py-2.5"><div className="mb-1 text-xs tabular-nums text-muted">{p.done}/{p.total} · {p.completionRate}%</div><Bar pct={p.completionRate} /></td>
                    <td className="px-2 text-right tabular-nums">{p.todo}</td>
                    <td className="px-2 text-right tabular-nums">{p.inProgress}</td>
                    <td className="px-2 text-right tabular-nums">{p.review}</td>
                    <td className="px-2 text-right tabular-nums text-ok">{p.done}</td>
                    <td className={clsx('px-2 text-right tabular-nums', p.overdue && 'font-bold text-danger')}>{p.overdue > 0 && <AlertTriangle className="mr-1 inline size-3" />}{p.overdue}</td>
                    <td className="px-2 text-right tabular-nums text-muted">{p.onTimeRate == null ? '—' : `${p.onTimeRate}%`}</td>
                    <td className="px-4 text-right"><span className="text-xs font-medium text-accent">Details →</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {open && <PersonPanel p={open} filters={params} onClose={() => setOpen(null)} />}
    </div>
  );
}

function PersonPanel({ p, filters, onClose }: { p: Person; filters: Record<string, string | undefined>; onClose: () => void }) {
  const nav = useNavigate();
  const [group, setGroup] = useState<StatusGroup | ''>('');
  const params = { view: 'all', assigneeId: p.user.id, status: group ? GROUP_STATUSES[group] : undefined, projectId: filters.projectId, from: filters.from, to: filters.to, pageSize: 100, sort: 'dueAt' };
  const q = useQuery({ queryKey: ['explorer-person', params], queryFn: () => api<Paged<Instance>>(`/instances${qs(params)}`) });
  return (
    <Modal side title={<span className="flex items-center gap-2.5"><Avatar name={p.user.name} size={30} />{p.user.name}</span>} onClose={onClose}
      footer={<>
        <Button onClick={() => { onClose(); nav(`/tasks/all?assigneeId=${p.user.id}`); }}><ArrowUpRight className="size-4" />Open in task list</Button>
        <Button variant="primary" onClick={() => download(exportUrl({ report: 'tasks', assigneeId: p.user.id, status: params.status, ...filters }))}><Download className="size-4" />Download Excel</Button>
      </>}>
      <p className="mb-3 text-sm text-muted">{p.user.email} · {p.department}</p>
      <div className="stagger mb-4 grid grid-cols-3 gap-2 sm:grid-cols-6">
        {([['Total', p.total, ''], ['To do', p.todo, 'TODO'], ['In progress', p.inProgress, 'IN_PROGRESS'], ['Review', p.review, 'REVIEW'], ['Done', p.done, 'DONE'], ['Overdue', p.overdue, '']] as const).map(([l, v, g]) => (
          <button key={l} disabled={!g && l !== 'Total'} onClick={() => setGroup(g as StatusGroup | '')}
            className={clsx('rounded-2xl border px-3 py-2 text-left transition-colors', (group === g && (g || l === 'Total')) ? 'border-accent bg-accent-soft' : 'border-line bg-surface hover:bg-surface-2', l === 'Overdue' && v > 0 && 'border-danger/40 text-danger')}>
            <div className="text-[11px] font-medium text-muted">{l}</div><div className="text-lg font-bold"><CountUp value={v} /></div>
          </button>
        ))}
      </div>
      <div className="mb-2 flex items-center gap-2 text-sm"><span className="font-semibold">Tasks</span>{group && <Badge className={GROUP[group].cls}>{GROUP[group].label}<button aria-label="Clear filter" onClick={() => setGroup('')}><X className="size-3" /></button></Badge>}</div>
      {q.isLoading ? <Spinner /> : !q.data?.items.length ? <p className="py-6 text-center text-sm text-muted">No tasks here.</p> : (
        <ul className="stagger divide-y divide-line rounded-2xl border border-line">
          {q.data.items.map((t) => {
            const g = groupOf(t.status);
            return (
              <li key={t.id}>
                <button onClick={() => { onClose(); nav(`/tasks/all?task=${t.id}`); }} className={clsx('flex w-full items-center gap-3 px-3 py-2.5 text-left text-sm hover:bg-surface-2', t.overdue && 'bg-danger-soft/25')}>
                  <span className={clsx('size-2 shrink-0 rounded-full', GROUP[g].dot)} title={GROUP[g].label} />
                  <span className="min-w-0 flex-1"><span className={clsx('block truncate font-medium', g === 'DONE' && 'text-muted line-through')}>{t.title}</span><span className="text-xs text-muted">{t.code} · from {t.task.createdBy.name}</span></span>
                  <span className={clsx('shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium', PRIORITY[t.priority].cls)}>{PRIORITY[t.priority].label}</span>
                  <span className="w-28 shrink-0 text-right text-xs"><DueCell t={{ dueAt: t.dueAt, overdue: t.overdue, group: g }} /></span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {q.data && q.data.total > q.data.items.length && <p className="mt-2 text-xs text-muted">Showing the first {q.data.items.length} of {q.data.total}. Download Excel for all of them.</p>}
    </Modal>
  );
}

// ---- Projects ----------------------------------------------------------------------------------------------------

export function ProjectsExplorer() {
  const nav = useNavigate();
  const q = useProjects();
  const [archived, setArchived] = useState(false);
  const list = (q.data?.projects ?? []).filter((p) => archived || !p.archived);
  return (
    <div className="space-y-4 anim-in">
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1.5 text-sm text-muted"><input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} />Include archived</label>
        <Button size="sm" variant="primary" className="ml-auto" onClick={() => download(exportUrl({ report: 'projects' }))}><FileSpreadsheet className="size-4" />Download projects</Button>
      </div>
      {q.isLoading ? <div className="flex justify-center py-12"><Spinner /></div> : !list.length ? <Card><Empty title="No projects yet" hint="Projects you own, belong to or have tasks in appear here." /></Card> : (
        <ul className="stagger grid gap-3 md:grid-cols-2">
          {list.map((p) => {
            const pct = p.stats.total ? Math.round((p.stats.done / p.stats.total) * 100) : 0;
            return (
              <li key={p.id} className="lift rounded-[18px] border border-line bg-surface p-5 shadow-card">
                <div className="flex items-start gap-3">
                  <ProjectIcon p={p} className="size-10" />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2"><span className="truncate font-semibold">{p.name}</span><Badge className={PROJECT_STATUS[p.status].cls}>{PROJECT_STATUS[p.status].label}</Badge>{p.archived && <Badge className="bg-surface-2 text-muted">Archived</Badge>}</div>
                    <div className="text-xs text-muted">Owner {p.owner.name} · {p.members.length} members{p.endDate ? ` · ends ${fmtDate(p.endDate + 'T12:00:00Z')}` : ''}</div>
                  </div>
                  <span className="text-2xl font-bold"><CountUp value={pct} />%</span>
                </div>
                <div className="mt-3"><span className="flex h-2 overflow-hidden rounded-full bg-surface-2"><span className={clsx('grow-bar', PROJECT_COLORS[p.color]?.bar ?? 'pc-blue pc-bar')} style={{ width: `${pct}%` }} /></span></div>
                <div className="mt-3 grid grid-cols-4 gap-2 text-center text-xs">
                  {[['Tasks', p.stats.total, ''], ['Done', p.stats.done, 'text-ok'], ['In progress', p.stats.inProgress, 'text-accent'], ['Overdue', p.stats.overdue, p.stats.overdue ? 'text-danger' : '']].map(([l, v, c]) => (
                    <div key={l as string} className="rounded-xl bg-surface-2 px-2 py-1.5"><div className={clsx('text-base font-bold', c)}>{v}</div><div className="text-muted">{l}</div></div>
                  ))}
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => nav(`/projects?project=${p.id}`)}><ArrowUpRight className="size-4" />Open project</Button>
                  <Button size="sm" onClick={() => nav(`/projects?project=${p.id}&view=people`)}>Who's doing what</Button>
                  <Button size="sm" variant="ghost" onClick={() => download(`${API_BASE}/projects/export.xlsx?report=all&projectId=${p.id}`)}><Download className="size-4" />Excel</Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

// ---- Tasks -------------------------------------------------------------------------------------------------------

export function TasksExplorer() {
  const nav = useNavigate();
  const projects = useProjects();
  const people = useQuery({ queryKey: ['explorer-people', {}], queryFn: () => api<{ people: Person[] }>('/dashboard/people') });
  const [f, setF] = useState({ q: '', group: '', priority: '', assigneeId: '', projectId: '', from: '', to: '', overdue: false });
  const [page, setPage] = useState(1);
  const set = (p: Partial<typeof f>) => { setF({ ...f, ...p }); setPage(1); };
  const params = useMemo(() => ({
    view: 'all', q: f.q || undefined, status: f.group ? GROUP_STATUSES[f.group as StatusGroup] : undefined, priority: f.priority || undefined, assigneeId: f.assigneeId || undefined,
    projectId: f.projectId || undefined, from: f.from || undefined, to: f.to || undefined, overdue: f.overdue || undefined, sort: 'dueAt',
  }), [f]);
  const q = useQuery({ queryKey: ['explorer-tasks', params, page], queryFn: () => api<Paged<Instance>>(`/instances${qs({ ...params, page, pageSize: 25 })}`), placeholderData: (p) => p });
  const active = Object.entries(f).filter(([k, v]) => k !== 'q' && v).length;

  return (
    <div className="space-y-4 anim-in">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[12rem] flex-1 sm:max-w-xs">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
          <Input aria-label="Search tasks" placeholder="Search title, ID, person…" className="!h-9 pl-9" value={f.q} onChange={(e) => set({ q: e.target.value })} />
        </div>
        <Select aria-label="Status" className="!h-9 !w-auto" value={f.group} onChange={(e) => set({ group: e.target.value })}><option value="">Any status</option>{(['TODO', 'IN_PROGRESS', 'REVIEW', 'DONE', 'CLOSED'] as StatusGroup[]).map((g) => <option key={g} value={g}>{GROUP[g].label}</option>)}</Select>
        <Select aria-label="Priority" className="!h-9 !w-auto" value={f.priority} onChange={(e) => set({ priority: e.target.value })}><option value="">Any priority</option>{(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const).map((p) => <option key={p} value={p}>{PRIORITY[p].label}</option>)}</Select>
        <Select aria-label="Person" className="!h-9 !w-auto" value={f.assigneeId} onChange={(e) => set({ assigneeId: e.target.value })}><option value="">Anyone</option>{people.data?.people.map((p) => <option key={p.user.id} value={p.user.id}>{p.user.name}</option>)}</Select>
        <Select aria-label="Project" className="!h-9 !w-auto" value={f.projectId} onChange={(e) => set({ projectId: e.target.value })}><option value="">Any project</option>{projects.data?.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select>
        <DateRange from={f.from} to={f.to} onChange={(p) => set(p)} />
        <label className="flex items-center gap-1.5 text-sm"><input type="checkbox" checked={f.overdue} onChange={(e) => set({ overdue: e.target.checked })} />Overdue only</label>
        {active > 0 && <Button size="sm" variant="ghost" onClick={() => set({ group: '', priority: '', assigneeId: '', projectId: '', from: '', to: '', overdue: false })}><X className="size-4" />Clear</Button>}
        <Button size="sm" variant="primary" className="ml-auto" onClick={() => download(exportUrl({ report: 'tasks', ...params, view: undefined, sort: undefined }))}><FileSpreadsheet className="size-4" />Download {q.data ? q.data.total : ''} tasks</Button>
      </div>
      <Card>
        {q.isLoading ? <div className="flex justify-center py-12"><Spinner /></div> : q.isError ? <ErrorBox error={q.error} /> : !q.data!.items.length ? <Empty title="No tasks match" hint="Try different filters." /> : (
          <div className={clsx('overflow-x-auto transition-opacity', q.isFetching && 'opacity-70')}>
            <table className="w-full min-w-[900px] text-sm">
              <thead><tr className="border-b border-line text-left text-xs text-muted">
                <th className="px-4 py-2.5 font-medium">Task</th><th className="px-2 py-2.5 font-medium">Status</th><th className="px-2 py-2.5 font-medium">Assigned to</th>
                <th className="px-2 py-2.5 font-medium">Assigned by</th><th className="px-2 py-2.5 font-medium">Priority</th><th className="px-2 py-2.5 font-medium">Due</th>
              </tr></thead>
              <tbody className="stagger">
                {q.data!.items.map((t) => {
                  const g = groupOf(t.status);
                  return (
                    <tr key={t.id} onClick={() => nav(`/tasks/all?task=${t.id}`)} className={clsx('cursor-pointer border-b border-line last:border-b-0 hover:bg-surface-2/60', t.overdue && 'bg-danger-soft/20')}>
                      <td className="px-4 py-2.5"><span className={clsx('block max-w-[22rem] truncate font-medium', g === 'DONE' && 'text-muted line-through')}>{t.title}</span><span className="font-mono text-[11px] text-muted">{t.code}</span></td>
                      <td className="px-2"><span className={clsx('inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium', GROUP[g].cls)}><span className={clsx('size-1.5 rounded-full', GROUP[g].dot)} />{GROUP[g].label}</span></td>
                      <td className="px-2"><span className="inline-flex items-center gap-1.5 whitespace-nowrap"><Avatar name={t.assignee.name} size={20} />{t.assignee.name}</span></td>
                      <td className="whitespace-nowrap px-2 text-muted">{t.task.createdBy.name}</td>
                      <td className="px-2"><span className={clsx('rounded-full px-2 py-0.5 text-xs font-medium', PRIORITY[t.priority].cls)}>{PRIORITY[t.priority].label}</span></td>
                      <td className="px-2 text-xs"><DueCell t={{ dueAt: t.dueAt, overdue: t.overdue, group: g }} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <Pagination page={q.data!.page} pages={q.data!.pages} total={q.data!.total} onPage={setPage} />
          </div>
        )}
      </Card>
    </div>
  );
}
