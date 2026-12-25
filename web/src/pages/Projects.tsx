import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import {
  AlertTriangle, CalendarDays, GanttChartSquare as GanttChart, Grid2x2, ArrowDown, ArrowUp, ArrowUpRight, Ban, BarChart3, ChevronDown, ChevronRight, Columns3, FolderKanban, Gauge, LineChart, ListChecks, ListTree,
  Flag, MoreHorizontal, Pencil, Plus, Search, Target, Trash2, Archive, Users, X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { HBars, Stat } from '../components/Charts';
import { openNewTask } from '../components/Layout';
import { CalendarView, MatrixView, TimelineView } from '../components/ProjectViews';
import { ExportMenu, PeopleView, ProjectOverview } from '../components/ProjectOverview';
import { ViewDownload } from '../components/ViewDownload';
import { AssigneeMenu, DueMenu, PriorityMenu, ReminderButton, StatusMenu, useRename } from '../components/TaskCells';
import { CompleteModal, useInstanceActions } from '../components/instance-actions';
import { TaskDetail } from '../components/TaskDetail';
import { Avatar, Badge, Button, Empty, ErrorBox, Field, IconButton, Input, Modal, Select, Spinner, Textarea, useUi } from '../components/ui';
import { UserPicker } from '../components/UserPicker';
import { api, ApiError, qs } from '../lib/api';
import { useAuth } from '../lib/auth';
import { addDays, dateKey, fmtDate, fmtDay, fmtMinutes, PRIORITY, STATUS_LABEL, todayKey } from '../lib/format';
import { CHART_SLOTS, GROUP, GROUPS, PROJECT_COLORS, PICKER_ICONS, iconLabel, PROJECT_STATUS, ProjectIcon, tagCls, type ProjectIconKey } from '../lib/projects';
import type { Instance, Priority, Project, ProjectInsights, ProjectStatus, ProjectTask, StatusGroup, TaskRef } from '../lib/types';

type ViewId = 'by-project' | 'board' | 'all' | 'people' | 'calendar' | 'timeline' | 'matrix' | 'throughput' | 'delay' | 'load';
type TaskViewId = 'by-project' | 'board' | 'all' | 'people' | 'calendar' | 'timeline' | 'matrix';
const TASK_VIEWS: string[] = ['by-project', 'board', 'all', 'people', 'calendar', 'timeline', 'matrix'];
const VIEWS: { id: ViewId; label: string; icon: typeof Target }[] = [
  { id: 'by-project', label: 'By project', icon: Target },
  { id: 'board', label: 'Board', icon: Columns3 },
  { id: 'all', label: 'All', icon: ListChecks },
  { id: 'people', label: 'People', icon: Users },
  { id: 'calendar', label: 'Calendar', icon: CalendarDays },
  { id: 'timeline', label: 'Timeline', icon: GanttChart },
  { id: 'matrix', label: 'Priority matrix', icon: Grid2x2 },
  { id: 'throughput', label: 'Weekly Team Throughput', icon: LineChart },
  { id: 'delay', label: 'Average Delay by Team', icon: Gauge },
  { id: 'load', label: 'Load per person', icon: BarChart3 },
];
const PRIORITIES: Priority[] = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];

export default function ProjectsPage() {
  const [sp, setSp] = useSearchParams();
  const { canCreateProject: canCreate } = useAuth();
  const get = (k: string) => sp.get(k) ?? '';
  const set = (patch: Record<string, string | null>) => {
    const n = new URLSearchParams(sp);
    for (const [k, v] of Object.entries(patch)) v ? n.set(k, v) : n.delete(k);
    setSp(n, { replace: true });
  };
  const view = (VIEWS.some((v) => v.id === get('view')) ? get('view') : 'by-project') as ViewId;
  const projectId = Number(get('project')) || undefined;
  const selected = Number(get('task')) || null;
  const [showArchived, setShowArchived] = useState(false);
  // ?new=1 (e.g. from the New task form) opens the New project form straight away.
  const [editing, setEditing] = useState<Project | 'new' | null>(() => (sp.get('new') && canCreate ? 'new' : null));

  const projects = useQuery({ queryKey: ['projects', showArchived], queryFn: () => api<{ projects: Project[] }>(`/projects${qs({ includeArchived: showArchived || undefined })}`) });
  const list = projects.data?.projects ?? [];
  const current = list.find((p) => p.id === projectId);

  return (
    <div className="grid h-full lg:grid-cols-[minmax(0,1fr)_minmax(380px,460px)]" style={selected ? undefined : { gridTemplateColumns: 'minmax(0,1fr)' }}>
      <section className={clsx('flex min-h-0 flex-col', selected && 'max-lg:hidden')} aria-label="Projects & Tasks">
        <div className="min-h-0 flex-1 overflow-y-auto page-pane">
          <header className="px-4 pt-5 sm:px-6">
            <div className="flex items-start gap-3">
              <span className="icon-badge mt-1 size-12 shrink-0"><Target className="size-6" /></span>
              <div className="min-w-0 flex-1">
                <p className="eyebrow">Workspace</p>
                <h1 className="mt-0.5 text-3xl font-bold leading-tight tracking-tight sm:text-[36px]">Projects &amp; <span className="text-brand">Tasks</span></h1>
                <ul className="mt-1 space-y-0.5 text-sm text-muted">
                  <li className="flex items-start gap-1.5"><FolderKanban className="mt-0.5 size-4 shrink-0" /><span><b className="font-medium text-ink">Projects:</b> your overview of every project in the pipeline</span></li>
                  <li className="flex items-start gap-1.5"><ListTree className="mt-0.5 size-4 shrink-0" /><span><b className="font-medium text-ink">Tasks:</b> the detailed breakdown of every task under your projects</span></li>
                </ul>
              </div>
              <ExportMenu projectId={projectId} projectName={current?.name} />
            </div>
          </header>

          <ProjectStrip projects={list} loading={projects.isLoading} error={projects.error} retry={() => projects.refetch()} selectedId={projectId}
            onSelect={(id) => set({ project: id ? String(id) : null, task: null })} onEdit={setEditing} canCreate={canCreate}
            showArchived={showArchived} setShowArchived={setShowArchived} />

          {current && <ProjectOverview p={current} onClear={() => set({ project: null, assigneeId: null })} onEdit={() => setEditing(current)} onPerson={(uid) => set({ assigneeId: String(uid), view: TASK_VIEWS.includes(view) ? (view === 'by-project' ? null : view) : null })} />}

          <nav role="tablist" aria-label="Views" className="bg-solid sticky top-0 z-10 mt-5 flex gap-1 overflow-x-auto border-y border-line px-4 py-2 shadow-[0_1px_0_var(--line)] sm:px-6">
            {VIEWS.map((v) => (
              <button key={v.id} role="tab" aria-selected={view === v.id} onClick={() => set({ view: v.id === 'by-project' ? null : v.id })}
                className={clsx('inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 py-2 text-sm font-medium transition-colors', view === v.id ? 'seg-on' : 'text-muted hover:bg-surface-2 hover:text-ink')}>
                <v.icon className="size-4" />{v.label}
              </button>
            ))}
          </nav>


          <div key={view} className="anim-in">
            {TASK_VIEWS.includes(view)
              ? <TaskViews view={view as TaskViewId} projectId={projectId} projects={list} get={get} set={set} selected={selected} />
              : <InsightViews view={view as 'throughput' | 'delay' | 'load'} projectId={projectId} />}
          </div>
        </div>
      </section>

      {selected && (
        <aside className="page-side min-h-0 border-l border-line max-lg:fixed max-lg:inset-0 max-lg:z-30 panel-safe max-lg:bg-solid" aria-label="Task details">
          <div className="h-full anim-slide bg-surface"><TaskDetail key={selected} id={selected} onClose={() => set({ task: null })} /></div>
        </aside>
      )}
      {editing && <ProjectForm project={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={(id) => { setEditing(null); if (editing === 'new') set({ project: String(id) }); }} />}
    </div>
  );
}

// ---- Projects strip ------------------------------------------------------------------------------------------

function ProjectStrip({ projects, loading, error, retry, selectedId, onSelect, onEdit, canCreate, showArchived, setShowArchived }: {
  projects: Project[]; loading: boolean; error: unknown; retry: () => void; selectedId?: number; onSelect: (id: number | null) => void; onEdit: (p: Project | 'new') => void;
  canCreate: boolean; showArchived: boolean; setShowArchived: (v: boolean) => void;
}) {
  return (
    <section aria-label="Projects" className="@container px-4 pt-5 sm:px-6">
      <div className="mb-2 flex items-center gap-2">
        <h2 className="text-sm font-semibold">Projects</h2>
        <span className="text-xs text-muted">{projects.length}</span>
        <label className="ml-auto flex items-center gap-1.5 text-xs text-muted"><input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />Show archived</label>
      </div>
      {loading ? <div className="py-6"><Spinner /></div> : error ? <ErrorBox error={error} retry={retry} /> : (
        <ul className="stagger grid grid-cols-1 gap-3 @xl:grid-cols-2 @4xl:grid-cols-3 @7xl:grid-cols-4">
          {projects.map((p) => <ProjectCard key={p.id} p={p} active={selectedId === p.id} onSelect={() => onSelect(selectedId === p.id ? null : p.id)} onEdit={() => onEdit(p)} />)}
          {canCreate && (
            <li>
              <button onClick={() => onEdit('new')} className="flex h-full min-h-[8.5rem] w-full flex-col items-center justify-center gap-1 rounded-2xl border-2 border-dashed border-line text-sm font-medium text-muted hover:border-accent hover:text-accent">
                <Plus className="size-5" />New project
              </button>
            </li>
          )}
          {!projects.length && !canCreate && <li className="col-span-full"><Empty icon={<FolderKanban className="size-6" />} title="No projects yet" hint="Projects you own, are a member of, or have tasks in appear here." /></li>}
        </ul>
      )}
    </section>
  );
}

const ROLE_BADGE: Record<'OWNER' | 'LEAD' | 'MEMBER', { label: string; cls: string }> = {
  OWNER: { label: 'You: T1 · Team Manager', cls: 'bg-accent-soft text-accent' },
  LEAD: { label: 'You: T2 · Team Leader', cls: 'bg-warn-soft text-warn' },
  MEMBER: { label: 'You: T3 · Team Member', cls: 'bg-surface-2 text-muted' },
};

function ProjectCard({ p, active, onSelect, onEdit }: { p: Project; active: boolean; onSelect: () => void; onEdit: () => void }) {
  const pct = p.stats.total ? Math.round((p.stats.done / p.stats.total) * 100) : 0;
  return (
    <li className={clsx('group relative rounded-[18px] border bg-surface p-5 shadow-card transition hover:-translate-y-0.5 hover:shadow-pop', active ? 'border-accent ring-2 ring-accent/25' : 'border-line', p.archived && 'opacity-70')}>
      <button onClick={onSelect} aria-pressed={active} className="absolute inset-0 rounded-2xl" aria-label={`${active ? 'Stop filtering by' : 'Filter by'} project ${p.name}`} />
      <div className="pointer-events-none relative flex items-start gap-3 pr-7">
        <ProjectIcon p={p} className="size-9" />
        <div className="min-w-0 flex-1">
          <div className="truncate font-semibold">{p.name}</div>
          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted">
            <Badge className={PROJECT_STATUS[p.status].cls}>{PROJECT_STATUS[p.status].label}</Badge>
            {p.archived && <Badge className="bg-surface-2 text-muted">Archived</Badge>}
            {p.myRole && <Badge className={ROLE_BADGE[p.myRole].cls}>{ROLE_BADGE[p.myRole].label}</Badge>}
          </div>
        </div>
      </div>
      {p.canManage && <IconButton label={`Edit project ${p.name}`} className="!absolute right-2 top-2 opacity-60 group-hover:opacity-100 focus:opacity-100" onClick={onEdit}><Pencil className="size-4" /></IconButton>}
      {p.members.some((m) => m.role === 'LEAD') && <p className="pointer-events-none relative mt-2 truncate text-xs text-muted">Team Leader{p.members.filter((m) => m.role === 'LEAD').length > 1 ? 's' : ''}: <span className="text-ink">{p.members.filter((m) => m.role === 'LEAD').map((m) => m.name).join(', ')}</span></p>}
      <div className="pointer-events-none relative mt-3">
        <div className="flex items-center justify-between text-xs"><span className="text-muted">{p.stats.done}/{p.stats.total} tasks done</span><span className="font-medium tabular-nums">{pct}%</span></div>
        <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={`${p.name} progress`}>
          <div className={clsx('grow-bar h-full rounded-full', PROJECT_COLORS[p.color]?.bar ?? 'pc-blue pc-bar')} style={{ width: `${pct}%` }} />
        </div>
        <div className="mt-2 flex items-center gap-2 text-xs text-muted">
          <Avatar name={p.owner.name} size={20} /><span className="truncate">{p.owner.name}</span>
          {p.members.length > 0 && <span className="inline-flex items-center gap-0.5"><Users className="size-3" />{p.members.length}</span>}
          {p.stats.overdue > 0 && <span className="ml-auto inline-flex items-center gap-1 font-medium text-danger"><AlertTriangle className="size-3" />{p.stats.overdue} overdue</span>}
        </div>
      </div>
    </li>
  );
}

function ProjectForm({ project, onClose, onSaved }: { project: Project | null; onClose: () => void; onSaved: (id: number) => void }) {
  const qc = useQueryClient();
  const { toast, confirm } = useUi();
  const [f, setF] = useState({
    name: project?.name ?? '', icon: project?.icon ?? 'ledger', color: project?.color ?? 'blue', status: project?.status ?? ('ACTIVE' as ProjectStatus),
    memberIds: project?.members.map((m) => m.id) ?? [], leadIds: project?.members.filter((m) => m.role === 'LEAD').map((m) => m.id) ?? [],
  });
  const [err, setErr] = useState<string | null>(null);
  const people = useQuery({ queryKey: ['assignable'], queryFn: () => api<{ users: { id: number; name: string }[] }>('/users/assignable'), staleTime: 60_000 });
  const nameOf = (id: number) => people.data?.users.find((u) => u.id === id)?.name ?? project?.members.find((m) => m.id === id)?.name ?? `User ${id}`;
  const body = () => ({ name: f.name.trim(), icon: f.icon, color: f.color, status: f.status, memberIds: f.memberIds, leadIds: f.leadIds.filter((x) => f.memberIds.includes(x)) });
  const toggleLead = (id: number) => setF({ ...f, leadIds: f.leadIds.includes(id) ? f.leadIds.filter((x) => x !== id) : [...f.leadIds, id] });
  const done = (msg: string) => { qc.invalidateQueries(); toast.success(msg); };
  const save = useMutation({
    mutationFn: () => (project ? api(`/projects/${project.id}`, { method: 'PATCH', body: body() }).then(() => ({ projectId: project.id })) : api<{ projectId: number }>('/projects', { body: body() })),
    onSuccess: (r) => { done(project ? 'Project updated' : 'Project created'); onSaved(r.projectId); },
    onError: (e) => setErr(e instanceof ApiError ? e.message : 'Could not save the project'),
  });
  const archive = useMutation({
    mutationFn: () => api(`/projects/${project!.id}`, { method: 'PATCH', body: { archived: !project!.archived } }),
    onSuccess: () => { done(project!.archived ? 'Project restored' : 'Project archived'); onClose(); },
    onError: (e) => setErr(e instanceof ApiError ? e.message : 'Failed'),
  });
  const del = useMutation({
    mutationFn: () => api(`/projects/${project!.id}`, { method: 'DELETE' }),
    onSuccess: () => { done('Project deleted. Its tasks were kept.'); onClose(); },
    onError: (e) => setErr(e instanceof ApiError ? e.message : 'Failed'),
  });
  return (
    <Modal title={project ? 'Edit project' : 'New project'} onClose={onClose}
      footer={<>
        {project?.canDelete && <Button variant="ghost" className="mr-auto text-danger" onClick={async () => { if (await confirm({ title: `Delete “${project.name}”?`, message: 'The project is removed. Its tasks are kept and become “no project”.', confirmLabel: 'Delete project', danger: true })) del.mutate(); }}><Trash2 className="size-4" />Delete</Button>}
        {project && <Button onClick={() => archive.mutate()} loading={archive.isPending}><Archive className="size-4" />{project.archived ? 'Restore' : 'Archive'}</Button>}
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" loading={save.isPending} disabled={!f.name.trim()} onClick={() => { setErr(null); save.mutate(); }}>{project ? 'Save' : 'Create project'}</Button>
      </>}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (f.name.trim()) save.mutate(); }}>
        {err && <div role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{err}</div>}
        <Field label="Project name">{(id) => <Input id={id} data-autofocus value={f.name} maxLength={120} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Product launch" />}</Field>
        <div>
          <div className="mb-1 text-[13px] font-medium">Icon &amp; colour</div>
          <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Icon">
            {[...PICKER_ICONS, ...(PICKER_ICONS.includes(f.icon as ProjectIconKey) ? [] : [f.icon as ProjectIconKey])].map((k) => (
              <button type="button" key={k} role="radio" aria-checked={f.icon === k} aria-label={iconLabel(k)} title={iconLabel(k)} onClick={() => setF({ ...f, icon: k })} className={clsx('rounded-lg p-0.5', f.icon === k ? 'ring-2 ring-accent' : 'hover:bg-surface-2')}>
                <ProjectIcon p={{ icon: k, color: f.color }} className="size-8" />
              </button>
            ))}
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5" role="radiogroup" aria-label="Colour">
            {Object.entries(PROJECT_COLORS).map(([k, c]) => (
              <button type="button" key={k} role="radio" aria-checked={f.color === k} aria-label={c.label} title={c.label} onClick={() => setF({ ...f, color: k })}
                className={clsx('size-6 rounded-full ring-offset-2 ring-offset-surface', c.bar, f.color === k && 'ring-2 ring-ink')} />
            ))}
          </div>
        </div>
        {project && (
          <Field label="Status">{(id) => <Select id={id} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value as ProjectStatus })}>{Object.entries(PROJECT_STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</Select>}</Field>
        )}
        <Field label="Team" hint="You are the Team Manager (owner). Mark co-owners as Team Leader: they can create, assign and review their team’s tasks. Team Members only see their own tasks.">
          {(id) => <UserPicker id={id} value={f.memberIds} onChange={(ids) => setF({ ...f, memberIds: ids, leadIds: f.leadIds.filter((x) => ids.includes(x)) })} placeholder="Search people to add…" inline />}
        </Field>
        {f.memberIds.length > 0 && (
          <ul className="divide-y divide-line rounded-xl border border-line" aria-label="Roles">
            {f.memberIds.map((id) => {
              const lead = f.leadIds.includes(id);
              return (
                <li key={id} className="flex items-center gap-2.5 px-3 py-2">
                  <Avatar name={nameOf(id)} size={24} />
                  <span className="min-w-0 flex-1 truncate text-sm">{nameOf(id)}</span>
                  <div className="inline-flex rounded-full border border-line bg-surface p-0.5 text-[11px] font-semibold" role="radiogroup" aria-label={`Role of ${nameOf(id)}`}>
                    <button type="button" role="radio" aria-checked={lead} onClick={() => !lead && toggleLead(id)} className={clsx('rounded-full px-2.5 py-1', lead ? 'bg-accent text-accent-ink' : 'text-muted hover:text-ink')}>Team Leader</button>
                    <button type="button" role="radio" aria-checked={!lead} onClick={() => lead && toggleLead(id)} className={clsx('rounded-full px-2.5 py-1', !lead ? 'bg-surface-2 text-ink' : 'text-muted hover:text-ink')}>Member</button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </form>
    </Modal>
  );
}

// ---- Task views ----------------------------------------------------------------------------------------------

function useProjectTasks(projectId: number | undefined, params: Record<string, unknown>) {
  return useQuery({
    queryKey: ['project-tasks', projectId, params],
    queryFn: () => api<{ items: ProjectTask[]; truncated: boolean }>(`/projects/tasks${qs({ projectId, ...params })}`),
    placeholderData: (p) => p,
    refetchInterval: 60_000,
  });
}

function TaskViews({ view, projectId, projects, get, set, selected }: {
  view: TaskViewId; projectId?: number; projects: Project[]; get: (k: string) => string; set: (p: Record<string, string | null>) => void; selected: number | null;
}) {
  const [text, setText] = useState(get('q'));
  useEffect(() => { const t = setTimeout(() => { if (text !== get('q')) set({ q: text || null }); }, 300); return () => clearTimeout(t); /* eslint-disable-next-line */ }, [text]);
  const params = { q: get('q') || undefined, assigneeId: get('assigneeId') || undefined, priority: get('priority') || undefined, tag: get('tag') || undefined, includeClosed: get('closed') === '1' || undefined };
  const q = useProjectTasks(projectId, params);
  const exportParams = { projectId, ...params };
  const all = useProjectTasks(projectId, {}); // unfiltered - feeds the filter dropdowns
  const people = useMemo(() => [...new Map((all.data?.items ?? []).map((i) => [i.assignee.id, i.assignee])).values()].sort((a, b) => a.name.localeCompare(b.name)), [all.data]);
  const tags = useMemo(() => [...new Set((all.data?.items ?? []).flatMap((i) => i.task.tags))].sort(), [all.data]);
  const filtered = !!(params.q || params.assigneeId || params.priority || params.tag);
  const contributable = projects.filter((p) => p.canContribute);
  const onSelect = (id: number) => set({ task: String(id) });
  const newTask = (pid?: number, parentId?: number, title = '') => openNewTask(title, undefined, { projectId: pid ?? projectId ?? contributable[0]?.id, parentId });

  return (
    <div className="pb-10">
      <div className="flex flex-wrap items-center gap-2 px-4 py-3 sm:px-6">
        <div className="relative min-w-[10rem] flex-1 sm:max-w-xs">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
          <Input aria-label="Search project tasks" placeholder="Search tasks, people, tags…" value={text} onChange={(e) => setText(e.target.value)} className="!h-9 pl-9" />
        </div>
        <Select aria-label="Assignee" className="!h-9 !w-auto" value={get('assigneeId')} onChange={(e) => set({ assigneeId: e.target.value || null })}><option value="">Anyone</option>{people.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select>
        <Select aria-label="Priority" className="!h-9 !w-auto" value={get('priority')} onChange={(e) => set({ priority: e.target.value || null })}><option value="">Any priority</option>{PRIORITIES.map((p) => <option key={p} value={p}>{PRIORITY[p].label}</option>)}</Select>
        <Select aria-label="Tag" className="!h-9 !w-auto" value={get('tag')} onChange={(e) => set({ tag: e.target.value || null })}><option value="">Any tag</option>{tags.map((t) => <option key={t} value={t}>{t}</option>)}</Select>
        <label className="flex items-center gap-1.5 text-sm text-muted"><input type="checkbox" checked={get('closed') === '1'} onChange={(e) => set({ closed: e.target.checked ? '1' : null })} />Show cancelled</label>
        {view === 'all' && (
          <Select aria-label="Group by" className="!h-9 !w-auto" value={get('group') || 'none'} onChange={(e) => set({ group: e.target.value === 'none' ? null : e.target.value })}>
            <option value="none">No grouping</option><option value="status">Group: Status</option><option value="assignee">Group: Assignee</option><option value="priority">Group: Priority</option><option value="project">Group: Project</option><option value="due">Group: Due date</option>
          </Select>
        )}
        {filtered && <Button size="sm" variant="ghost" onClick={() => { setText(''); set({ q: null, assigneeId: null, priority: null, tag: null }); }}><X className="size-4" />Clear</Button>}
        <span className="ml-auto flex items-center gap-2">
          {['by-project', 'board', 'all', 'people'].includes(view) && <ViewDownload view={view} params={exportParams} className="!h-9" />}
          {view !== 'by-project' && contributable.length > 0 && <Button size="sm" variant="primary" className="!h-9" onClick={() => newTask()}><Plus className="size-4" />New task</Button>}
        </span>
      </div>

      {q.isLoading ? <div className="flex justify-center py-16"><Spinner /></div> : q.isError ? <ErrorBox error={q.error} retry={() => q.refetch()} /> : (
        <div className={clsx('transition-opacity', q.isFetching && 'opacity-70')}>
          {q.data!.truncated && <p className="mx-4 mb-2 rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn sm:mx-6">Showing the first 1,000 tasks. Narrow the list with a project or filter.</p>}
          {view === 'by-project' && <ByProject items={q.data!.items} projects={projects.filter((p) => !projectId || p.id === projectId)} filtered={filtered} selected={selected} onSelect={onSelect} onNew={newTask} />}
          {view === 'board' && <Board items={q.data!.items} selected={selected} onSelect={onSelect} showClosed={get('closed') === '1'} />}
          {view === 'all' && (q.data!.items.length ? <GroupedAll items={q.data!.items} groupBy={(get('group') || 'none') as GroupBy} selected={selected} onSelect={onSelect} />
            : <Empty icon={<ListChecks className="size-6" />} title={filtered ? 'No tasks match' : 'No project tasks yet'} hint={filtered ? 'Try clearing the filters.' : 'Create a task and pick a project for it.'} />)}
          {view === 'calendar' && <CalendarView items={q.data!.items} selected={selected} onSelect={onSelect} exportParams={exportParams} />}
          {view === 'timeline' && <TimelineView items={q.data!.items} selected={selected} onSelect={onSelect} exportParams={exportParams} />}
          {view === 'people' && <PeopleView items={q.data!.items} selected={selected} onSelect={onSelect} />}
          {view === 'matrix' && <MatrixView items={q.data!.items} selected={selected} onSelect={onSelect} exportParams={exportParams} />}
        </div>
      )}
    </div>
  );
}

// -- By project (grouped tables with completion counts) --

function ByProject({ items, projects, filtered, selected, onSelect, onNew }: { items: ProjectTask[]; projects: Project[]; filtered: boolean; selected: number | null; onSelect: (id: number) => void; onNew: (pid?: number, parentId?: number, title?: string) => void }) {
  const [collapsed, setCollapsed] = useState<Set<number>>(new Set());
  const byProject = useMemo(() => {
    const m = new Map<number, ProjectTask[]>();
    for (const i of items) if (i.project) m.set(i.project.id, [...(m.get(i.project.id) ?? []), i]);
    return m;
  }, [items]);
  const shown = projects.filter((p) => !filtered || byProject.has(p.id));
  if (!shown.length) return <Empty icon={<FolderKanban className="size-6" />} title={filtered ? 'No tasks match' : 'No projects yet'} hint={filtered ? 'Try clearing the filters.' : 'Create a project to start grouping tasks.'} />;
  return (
    <div className="stagger space-y-6 px-4 sm:px-6">
      {shown.map((p) => {
        const rows = byProject.get(p.id) ?? [];
        const counted = rows.filter((r) => r.group !== 'CLOSED');
        const done = counted.filter((r) => r.group === 'DONE').length;
        const open = !collapsed.has(p.id);
        return (
          <section key={p.id} aria-label={p.name}>
            <h3 className="flex items-center gap-2">
              <button aria-expanded={open} aria-label={`${open ? 'Collapse' : 'Expand'} ${p.name}`} onClick={() => { const n = new Set(collapsed); open ? n.add(p.id) : n.delete(p.id); setCollapsed(n); }} className="rounded p-0.5 text-muted hover:bg-surface-2">
                {open ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
              </button>
              <ProjectIcon p={p} className="size-6" />
              <span className="font-semibold underline decoration-line underline-offset-4">{p.name}</span>
              <span className="text-sm text-muted">{rows.length}</span>
              <Badge className={PROJECT_STATUS[p.status].cls}>{PROJECT_STATUS[p.status].label}</Badge>
            </h3>
            {open && (
              <div className="mt-2">
                {rows.length ? <TaskTable rows={rows} selected={selected} onSelect={onSelect} onAddSub={p.canContribute ? (parentId) => onNew(p.id, parentId) : undefined} />
                  : <p className="rounded-lg border border-dashed border-line px-4 py-5 text-sm text-muted">No tasks in this project yet.</p>}
                <div className="mt-1.5 flex flex-wrap items-center gap-3 pl-2 text-xs">
                  {p.canContribute && (
                    <form className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg border border-dashed border-line px-1.5 py-1 focus-within:border-accent hover:border-accent/50" onSubmit={(e) => { e.preventDefault(); const f = e.currentTarget.elements.namedItem('t') as HTMLInputElement; onNew(p.id, undefined, f.value.trim()); f.value = ''; }}>
                      <button type="submit" className="inline-flex shrink-0 items-center gap-1 rounded-md bg-accent-soft px-2 py-1 font-semibold text-accent hover:bg-accent hover:text-accent-ink"><Plus className="size-3.5" aria-hidden />New task</button>
                      <input name="t" aria-label={`New task in ${p.name}`} placeholder={`Type a name (optional) and press Enter — it goes into ${p.name}`} className="h-7 min-w-0 flex-1 rounded-md bg-transparent px-1 text-xs outline-none placeholder:text-muted" />
                    </form>
                  )}
                  <span className="ml-auto font-semibold uppercase tracking-wider text-muted">Complete <span className="tabular-nums text-ink">{done}/{counted.length}</span></span>
                </div>
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}

// -- Table (shared by "By project" and "All") --

type SortKey = 'title' | 'status' | 'assignee' | 'due' | 'priority' | 'project';
const GROUP_RANK: Record<StatusGroup, number> = { TODO: 0, IN_PROGRESS: 1, REVIEW: 2, DONE: 3, CLOSED: 4 };

function TaskTable({ rows, selected, onSelect, showProject, sortable, onAddSub }: { rows: ProjectTask[]; selected: number | null; onSelect: (id: number) => void; showProject?: boolean; sortable?: boolean; onAddSub?: (parentTaskId: number) => void }) {
  const [sort, setSort] = useState<{ k: SortKey; dir: 1 | -1 }>({ k: 'due', dir: 1 });
  const [expanded, setExpanded] = useState<Set<number>>(new Set());

  // Sub-tasks nest under their parent (when the parent is in the list); everything else is top level.
  const { top, children } = useMemo(() => {
    const parentFirst = new Map<number, number>();
    for (const r of rows) if (!parentFirst.has(r.taskId)) parentFirst.set(r.taskId, r.id);
    const children = new Map<number, ProjectTask[]>();
    const top: ProjectTask[] = [];
    for (const r of rows) {
      const host = r.parentTaskId != null ? parentFirst.get(r.parentTaskId) : undefined;
      if (host != null && !sortable) children.set(host, [...(children.get(host) ?? []), r]);
      else top.push(r);
    }
    if (sortable) {
      const v = (r: ProjectTask): string | number => sort.k === 'title' ? r.title.toLowerCase() : sort.k === 'status' ? GROUP_RANK[r.group] : sort.k === 'assignee' ? r.assignee.name : sort.k === 'priority' ? PRIORITY[r.priority].rank : sort.k === 'project' ? r.project?.name ?? '' : r.dueAt;
      top.sort((a, b) => (v(a) < v(b) ? -1 : v(a) > v(b) ? 1 : a.id - b.id) * sort.dir);
    }
    return { top, children };
  }, [rows, sort, sortable]);

  const Th = ({ k, children: c, className }: { k?: SortKey; children: ReactNode; className?: string }) => (
    <th scope="col" className={clsx('whitespace-nowrap border-b border-line px-2.5 py-2 text-left text-xs font-medium text-muted', className)} aria-sort={sortable && k && sort.k === k ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined}>
      {sortable && k ? (
        <button className="inline-flex items-center gap-1 hover:text-ink" onClick={() => setSort((s) => ({ k, dir: s.k === k ? (-s.dir as 1 | -1) : 1 }))}>
          {c}{sort.k === k && (sort.dir === 1 ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />)}
        </button>
      ) : c}
    </th>
  );
  const render = (r: ProjectTask, depth: number): ReactNode => {
    const kids = children.get(r.id) ?? [];
    const isOpen = expanded.has(r.id);
    return [
      <Row key={r.id} r={r} depth={depth} selected={selected === r.id} onSelect={() => onSelect(r.id)} showProject={showProject}
        expander={kids.length ? { open: isOpen, count: kids.length, toggle: () => { const n = new Set(expanded); isOpen ? n.delete(r.id) : n.add(r.id); setExpanded(n); } } : undefined}
        onAddSub={onAddSub && r.parentTaskId == null && r.actions.includes('edit') ? () => onAddSub(r.taskId) : undefined} />,
      ...(isOpen ? kids.map((k) => render(k, depth + 1)) : []),
    ];
  };
  return (
    <div className="overflow-x-auto rounded-[20px] border border-line bg-surface shadow-card">
      <table className="w-full min-w-[860px] border-collapse text-sm">
        <thead className="bg-surface-2/50">
          <tr>
            <Th k="title" className="w-[38%]">Task name</Th>
            <Th k="status">Status</Th>
            <Th k="assignee">Assignee</Th>
            <Th k="due">Due</Th>
            <Th k="priority">Priority</Th>
            <Th className="w-[1%] text-center">Reminder</Th>
            {showProject && <Th k="project">Project</Th>}
          </tr>
        </thead>
        <tbody className="stagger">{top.map((r) => render(r, 0))}</tbody>
      </table>
    </div>
  );
}

function Row({ r, depth, selected, onSelect, showProject, expander, onAddSub }: {
  r: ProjectTask; depth: number; selected: boolean; onSelect: () => void; showProject?: boolean; expander?: { open: boolean; count: number; toggle: () => void }; onAddSub?: () => void;
}) {
  const done = r.group === 'DONE' || r.group === 'CLOSED';
  const rename = useRename(r);
  return (
    <tr className={clsx('group border-b border-line last:border-b-0 hover:bg-surface-2/60', r.overdue && 'bg-danger-soft/40', selected && '!bg-accent-soft/60')}>
      <td className="px-2.5 py-1.5">
        <div className="flex items-center gap-1" style={{ paddingLeft: depth * 20 }}>
          {expander ? (
            <button aria-expanded={expander.open} aria-label={`${expander.open ? 'Hide' : 'Show'} ${expander.count} sub-task${expander.count === 1 ? '' : 's'} of ${r.title}`} onClick={expander.toggle} className="rounded p-0.5 text-muted hover:bg-surface-2">
              {expander.open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
            </button>
          ) : <span className="w-[18px]" />}
          {r.blocked && <span title="Blocked by an unfinished task"><Ban className="size-3.5 shrink-0 text-danger" aria-label="Blocked" /></span>}
          {rename.input ?? <>
            <button onClick={onSelect} onDoubleClick={rename.start} className={clsx('min-w-0 truncate text-left font-medium hover:text-accent', done && 'text-muted line-through decoration-muted/50')} title={rename.can ? `${r.title} (double-click to rename)` : r.title}>{r.title}</button>
            {rename.can && <button onClick={rename.start} className="shrink-0 rounded p-0.5 text-muted opacity-0 hover:bg-surface-2 hover:text-accent focus:opacity-100 group-hover:opacity-100" aria-label={`Rename ${r.title}`} title="Rename"><Pencil className="size-3" /></button>}
          </>}
          {expander && <span className="shrink-0 text-xs text-muted" title="Sub-tasks">{expander.count}</span>}
          {onAddSub && <button onClick={onAddSub} className="ml-auto shrink-0 rounded p-0.5 text-muted opacity-0 hover:bg-surface-2 hover:text-accent focus:opacity-100 group-hover:opacity-100" aria-label={`Add a sub-task to ${r.title}`} title="Add sub-task"><Plus className="size-3.5" /></button>}
        </div>
      </td>
      <td className="px-2.5 py-1.5"><StatusMenu t={r} /></td>
      <td className="max-w-[12rem] px-2.5 py-1.5"><AssigneeMenu t={r} /></td>
      <td className="px-2.5 py-1.5"><DueMenu t={r} /></td>
      <td className="px-2.5 py-1.5"><PriorityMenu t={r} /></td>
      <td className="px-2.5 py-1.5"><div className="flex justify-center"><ReminderButton t={r} /></div></td>
      {showProject && <td className="px-2.5 py-1.5">{r.project && <span className="inline-flex items-center gap-1.5 whitespace-nowrap"><ProjectIcon p={r.project} className="size-5" />{r.project.name}</span>}</td>}
    </tr>
  );
}

/** Checklist progress + time logged vs estimate. */
function ProgressCell({ r }: { r: ProjectTask }) {
  const est = r.task.estimatedMinutes;
  const { done, total } = r.checklist;
  if (!total && !r.timeSpentMinutes && !est) return null;
  return (
    <div className="flex min-w-[7rem] flex-col gap-1 text-xs">
      {total > 0 && (
        <span className="flex items-center gap-1.5" title={`Checklist: ${done} of ${total} done`}>
          <span className="h-1.5 w-12 overflow-hidden rounded-full bg-surface-2"><span className="block h-full rounded-full bg-ok" style={{ width: `${(done / total) * 100}%` }} /></span>
          <span className="tabular-nums text-muted">{done}/{total}</span>
        </span>
      )}
      {(r.timeSpentMinutes > 0 || !!est) && (
        <span className={clsx('tabular-nums', est && r.timeSpentMinutes > est ? 'font-medium text-danger' : 'text-muted')} title="Time logged / estimate">
          {fmtMinutes(r.timeSpentMinutes)}{est ? ` / ${fmtMinutes(est)}` : ''}
        </span>
      )}
    </div>
  );
}

function RefList({ refs }: { refs: TaskRef[] }) {
  if (!refs.length) return null;
  return (
    <ul className="flex max-w-[13rem] flex-col gap-0.5">
      {refs.map((b) => (
        <li key={b.taskId} className={clsx('flex items-center gap-1 truncate text-xs', b.done ? 'text-muted line-through' : b.restricted ? 'italic text-muted' : '')} title={`${b.code} ${b.title}${b.done ? ' (done)' : ''}`}>
          <ArrowUpRight className="size-3 shrink-0" />{b.title}
        </li>
      ))}
    </ul>
  );
}

// -- Board (drag a card to move it through the workflow) --

const GROUP_TARGET: Record<StatusGroup, string> = { TODO: 'TODO', IN_PROGRESS: 'IN_PROGRESS', REVIEW: 'REVIEW', DONE: 'DONE', CLOSED: 'CANCELLED' };
const TARGET_GROUP: Record<string, StatusGroup> = { TODO: 'TODO', IN_PROGRESS: 'IN_PROGRESS', REVIEW: 'REVIEW', DONE: 'DONE', ARCHIVED: 'DONE', CANCELLED: 'CLOSED' };

function Board({ items, selected, onSelect, showClosed }: { items: ProjectTask[]; selected: number | null; onSelect: (id: number) => void; showClosed: boolean }) {
  const [completing, setCompleting] = useState<Instance | null>(null);
  const [over, setOver] = useState<StatusGroup | null>(null);
  const drag = useRef<ProjectTask | null>(null);
  const { toast, prompt } = useUi();
  const qc = useQueryClient();
  const { run } = useInstanceActions({ onComplete: (i) => setCompleting(i as Instance) });
  const cols = GROUPS.filter((g) => g.id !== 'CLOSED' || showClosed);
  // Direct status change (the assigner / Team Manager / Team Leader may move work to any column).
  const setStatus = useMutation({
    mutationFn: ({ t, to, remarks }: { t: ProjectTask; to: string; remarks?: string }) => api(`/instances/${t.id}/status`, { body: { to, remarks } }),
    onSuccess: (_d, v) => { qc.invalidateQueries(); toast.success(`“${v.t.title}” moved to ${GROUP[TARGET_GROUP[v.to]].label}`); },
    onError: (e) => { qc.invalidateQueries(); toast.error(e instanceof ApiError ? e.message : 'Could not move the task'); },
  });

  /** Which workflow action a drop means, and whether this user may perform it. */
  const actionFor = (t: ProjectTask, to: StatusGroup): string | null => {
    const from = t.group;
    if (from === to) return null;
    if (from === 'TODO' && to === 'IN_PROGRESS') return 'start';
    if ((from === 'TODO' || from === 'IN_PROGRESS') && (to === 'REVIEW' || to === 'DONE')) return 'complete';
    if (from === 'REVIEW' && to === 'DONE') return 'approve';
    if (from === 'REVIEW' && (to === 'TODO' || to === 'IN_PROGRESS')) return 'return';
    if (from === 'DONE' && (to === 'TODO' || to === 'IN_PROGRESS')) return 'reopen';
    return 'invalid';
  };
  const drop = async (to: StatusGroup, droppedId?: number) => {
    // Fall back to the id carried by the drag data in case the ref was lost (e.g. the list re-rendered mid-drag).
    const t = drag.current ?? items.find((i) => i.id === droppedId) ?? null;
    drag.current = null;
    setOver(null);
    if (!t || t.group === to) return;
    // 1. The natural workflow step (assignee starts / completes, reviewer approves / returns, reopen) keeps the full audit trail.
    const a = actionFor(t, to);
    if (a && a !== 'invalid' && t.actions.includes(a)) return run(a, t);
    // 2. Otherwise a direct status change, if this person has authority over the task.
    const target = GROUP_TARGET[to];
    if (t.actions.includes(`to:${target}`)) {
      if (target === 'CANCELLED' || (target === 'TODO' && t.group === 'REVIEW')) {
        const why = await prompt({ title: target === 'CANCELLED' ? `Cancel “${t.title}”?` : `Send “${t.title}” back`, label: target === 'CANCELLED' ? 'Reason (optional)' : 'What needs to change? (optional)', confirmLabel: target === 'CANCELLED' ? 'Cancel task' : 'Send back', danger: target === 'CANCELLED' });
        if (why === null) return;
        return setStatus.mutate({ t, to: target, remarks: why || undefined });
      }
      return setStatus.mutate({ t, to: target });
    }
    if ((to === 'REVIEW' || to === 'DONE') && t.actions.includes('complete')) return run('complete', t);
    toast.error(a === 'invalid' && !t.actions.some((x) => x.startsWith('to:')) ? `A task can’t move from ${GROUP[t.group].label} to ${GROUP[to].label}` : `You don’t have permission to move “${t.title}” to ${GROUP[to].label}.`);
  };

  return (
    <div className="overflow-x-auto px-4 pb-4 sm:px-6">
      <div className="grid min-w-[880px] gap-3" style={{ gridTemplateColumns: `repeat(${cols.length}, minmax(0, 1fr))` }}>
        {cols.map((c) => {
          const cards = items.filter((i) => i.group === c.id);
          return (
            <section key={c.id} aria-label={`${c.label}, ${cards.length} tasks`}
              onDragOver={(e) => { e.preventDefault(); setOver(c.id); }} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver((o) => (o === c.id ? null : o)); }}
              onDrop={(e) => { e.preventDefault(); void drop(c.id, Number(e.dataTransfer.getData('text/plain')) || undefined); }}
              className={clsx('ot-lane flex min-h-[16rem] flex-col rounded-xl bg-surface-2/60 p-2 transition-colors', over === c.id && 'bg-accent-soft ring-2 ring-accent/40')}>
              <h3 className="flex items-center gap-2 px-1.5 pb-2 pt-1 text-sm font-semibold"><span className={clsx('size-2 rounded-full', c.dot)} />{c.label}<span className="font-normal text-muted">{cards.length}</span></h3>
              <ul className="stagger flex flex-col gap-2">
                {cards.map((t) => (
                  <li key={t.id} draggable onDragStart={(e) => { drag.current = t; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(t.id)); }} onDragEnd={() => setOver(null)}
                    className={clsx('cursor-grab rounded-lg border bg-surface p-2.5 shadow-sm active:cursor-grabbing', selected === t.id ? 'border-accent' : 'border-line hover:border-muted/50')}>
                    {/* A div, not a <button>: Chrome won't start a drag from inside a button. */}
                    <div role="button" tabIndex={0} aria-label={`Open ${t.title}`} onClick={() => onSelect(t.id)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(t.id); } }} className="block w-full rounded text-left outline-offset-2">
                      <div className="flex items-start gap-1.5">
                        {t.blocked && <Ban className="mt-0.5 size-3.5 shrink-0 text-danger" aria-label="Blocked" />}
                        <span className={clsx('text-sm font-medium', t.group === 'DONE' && 'text-muted line-through')}>{t.title}</span>
                      </div>
                      {t.project && <div className="mt-1.5 flex items-center gap-1 text-xs text-muted"><ProjectIcon p={t.project} className="size-4" />{t.project.name}</div>}
                      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
                        <span className={clsx('rounded px-1.5 py-0.5 font-medium', PRIORITY[t.priority].cls)}>{PRIORITY[t.priority].label}</span>
                        <span className={clsx(t.overdue ? 'font-medium text-danger' : 'text-muted')}>{fmtDate(t.dueAt)}</span>
                        {t.subtaskCount > 0 && <span className="inline-flex items-center gap-0.5 text-muted" title="Sub-tasks"><ListTree className="size-3" />{t.subtaskCount}</span>}
                        <span className="ml-auto" title={t.assignee.name}><Avatar name={t.assignee.name} size={20} /></span>
                      </div>
                      {t.task.tags.length > 0 && <div className="mt-1.5 flex flex-wrap gap-1">{t.task.tags.map((x) => <span key={x} className={clsx('rounded px-1.5 py-0.5 text-[11px]', tagCls(x))}>{x}</span>)}</div>}
                    </div>
                    {/* Keyboard / touch alternative to dragging */}
                    <CardActions t={t} run={(a) => run(a, t)} />
                  </li>
                ))}
                {!cards.length && <li className="rounded-lg border border-dashed border-line px-3 py-6 text-center text-xs text-muted">Drop tasks here</li>}
              </ul>
            </section>
          );
        })}
      </div>
      <p className="mt-2 text-xs text-muted">Drag a card to another column to start, complete, approve, return or reopen it. Only moves you’re allowed to make are accepted.</p>
      {completing && <CompleteModal inst={completing} onClose={() => setCompleting(null)} />}
    </div>
  );
}

function CardActions({ t, run }: { t: ProjectTask; run: (a: string) => void }) {
  const [open, setOpen] = useState(false);
  const opts = ([['start', 'Start'], ['complete', 'Mark complete'], ['approve', 'Approve'], ['return', 'Return'], ['reopen', 'Reopen']] as const).filter(([a]) => t.actions.includes(a));
  if (!opts.length) return null;
  return (
    <div className="relative mt-1 flex justify-end">
      <IconButton label={`Actions for ${t.title}`} aria-expanded={open} className="!size-7" onClick={() => setOpen(!open)}><MoreHorizontal className="size-4" /></IconButton>
      {open && (
        <div role="menu" className="absolute right-0 top-8 z-20 w-40 rounded-lg border border-line bg-surface p-1 shadow-lg" onMouseLeave={() => setOpen(false)}>
          {opts.map(([a, l]) => <button key={a} role="menuitem" className="block w-full rounded px-2.5 py-1.5 text-left text-sm hover:bg-surface-2" onClick={() => { setOpen(false); run(a); }}>{l}</button>)}
        </div>
      )}
    </div>
  );
}

// ---- Insight views -------------------------------------------------------------------------------------------

function InsightViews({ view, projectId }: { view: 'throughput' | 'delay' | 'load'; projectId?: number }) {
  const [weeks, setWeeks] = useState(8);
  const q = useQuery({ queryKey: ['project-insights', projectId, weeks], queryFn: () => api<ProjectInsights>(`/projects/insights${qs({ projectId, weeks })}`), placeholderData: (p) => p });
  if (q.isLoading) return <div className="flex justify-center py-16"><Spinner /></div>;
  if (q.isError) return <ErrorBox error={q.error} retry={() => q.refetch()} />;
  const d = q.data!;
  return (
    <div className={clsx('space-y-4 px-4 py-4 sm:px-6', q.isFetching && 'opacity-70')}>
      <div className="flex justify-end"><ViewDownload view={view} params={{ projectId, weeks: view === 'throughput' ? weeks : undefined }} label="Download data" /></div>
      {view === 'throughput' && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <p className="flex-1 text-sm text-muted">Tasks finished per week, by team (the assignee’s department).</p>
            <Select aria-label="Time range" className="!h-9 !w-auto" value={weeks} onChange={(e) => setWeeks(Number(e.target.value))}>
              {[4, 8, 12, 26].map((w) => <option key={w} value={w}>Last {w} weeks</option>)}
            </Select>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Stat label={`Finished in ${weeks} weeks`} value={d.throughput.reduce((s, t) => s + t.total, 0)} />
            <Stat label="This week" value={d.throughput.reduce((s, t) => s + t.counts[t.counts.length - 1], 0)} />
            <Stat label="Teams contributing" value={d.throughput.length} />
          </div>
          <div className="ot-panel rounded-2xl border border-line"><ThroughputChart weeks={d.weeks} series={d.throughput} /></div>
        </>
      )}
      {view === 'delay' && (
        <>
          <p className="text-sm text-muted">Average days past the due date, by team. Work finished on time counts as 0; unfinished overdue work counts its delay so far.</p>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Stat label="Overall average delay" value={`${avgAll(d.delay)} d`} />
            <Stat label="Late tasks" value={d.delay.reduce((s, t) => s + t.late, 0)} tone={d.delay.some((t) => t.late) ? 'warn' : undefined} />
            <Stat label="Tasks measured" value={d.delay.reduce((s, t) => s + t.total, 0)} />
          </div>
          <div className="ot-panel rounded-2xl border border-line">
            <h3 className="px-4 pt-3 text-sm font-semibold">Average delay (days)</h3>
            <HBars rows={d.delay.map((t) => ({ label: t.team, value: t.avgDelayDays, sub: `${t.late} of ${t.total} late` }))} format={(n) => `${n.toFixed(1)} d`} empty="No finished or overdue work yet" />
            {d.delay.length > 0 && (
              <table className="mx-4 mb-4 w-[calc(100%-2rem)] text-sm"><caption className="sr-only">Delay by team</caption>
                <thead><tr className="text-left text-xs text-muted"><th className="py-1 font-medium">Team</th><th className="py-1 text-right font-medium">Avg delay</th><th className="py-1 text-right font-medium">Late</th><th className="py-1 text-right font-medium">Measured</th></tr></thead>
                <tbody>{d.delay.map((t) => <tr key={t.team} className="border-t border-line"><td className="py-1">{t.team}</td><td className="text-right tabular-nums">{t.avgDelayDays.toFixed(1)} d</td><td className="text-right tabular-nums">{t.late}</td><td className="text-right tabular-nums">{t.total}</td></tr>)}</tbody>
              </table>
            )}
          </div>
        </>
      )}
      {view === 'load' && (
        <>
          <p className="text-sm text-muted">Unfinished work per person: to do, in progress and waiting for review.</p>
          <div className="ot-panel rounded-2xl border border-line"><LoadChart rows={d.load} /></div>
        </>
      )}
    </div>
  );
}
const avgAll = (rows: ProjectInsights['delay']) => {
  const n = rows.reduce((s, r) => s + r.total, 0);
  return n ? (rows.reduce((s, r) => s + r.avgDelayDays * r.total, 0) / n).toFixed(1) : '0.0';
};

/** Multi-series weekly line chart: fixed-order categorical colours, legend, direct end labels (<= 4 series), crosshair tooltip, table view. */
function ThroughputChart({ weeks, series: raw }: { weeks: string[]; series: ProjectInsights['throughput'] }) {
  const [table, setTable] = useState(false);
  const [hover, setHover] = useState<number | null>(null);
  // Colour follows the team (alphabetical order), never its rank; past 7 teams the rest fold into "Other".
  const series = useMemo(() => {
    const byName = [...raw].sort((a, b) => a.team.localeCompare(b.team));
    const keep = byName.length > 8 ? byName.slice(0, 7) : byName;
    const rest = byName.length > 8 ? byName.slice(7) : [];
    const out = keep.map((s, i) => ({ ...s, color: CHART_SLOTS[i] }));
    if (rest.length) out.push({ team: 'Other', counts: weeks.map((_, i) => rest.reduce((s, r) => s + r.counts[i], 0)), total: rest.reduce((s, r) => s + r.total, 0), color: CHART_SLOTS[7] });
    return out;
  }, [raw, weeks]);
  const wk = (k: string) => `Wk of ${fmtDay(k).replace(/^\w+,?\s*/, '')}`;
  if (!series.length) return <p className="px-4 py-10 text-center text-sm text-muted">No tasks were finished in this period.</p>;

  const W = 720, H = 260, P = { l: 34, r: series.length <= 4 ? 110 : 16, t: 14, b: 28 };
  const max = Math.max(1, ...series.flatMap((s) => s.counts));
  const x = (i: number) => P.l + (weeks.length === 1 ? 0 : (i / (weeks.length - 1)) * (W - P.l - P.r));
  const y = (v: number) => P.t + (1 - v / max) * (H - P.t - P.b);
  const ticks = [...new Set([0, Math.ceil(max / 2), max])];
  // Direct end labels (<= 4 series), nudged apart so equal end values don't overprint.
  const endLabels = series.length > 4 ? [] : series.map((s) => ({ team: s.team, y: y(s.counts[s.counts.length - 1]) })).sort((a, b) => a.y - b.y);
  for (let i = 1; i < endLabels.length; i++) if (endLabels[i].y - endLabels[i - 1].y < 13) endLabels[i].y = endLabels[i - 1].y + 13;
  const overflow = endLabels.length ? endLabels[endLabels.length - 1].y - (H - P.b) : 0;
  if (overflow > 0) endLabels.forEach((l) => (l.y -= overflow));
  const Legend = (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 pt-3 text-xs text-muted">
      <h3 className="mr-2 text-sm font-semibold text-ink">Tasks finished per week</h3>
      {series.length > 1 && series.map((s) => <span key={s.team} className="inline-flex items-center gap-1.5"><span className="h-0.5 w-4 rounded" style={{ background: s.color }} />{s.team}</span>)}
      <button className="ml-auto text-accent hover:underline" onClick={() => setTable(!table)}>{table ? 'Show chart' : 'View as table'}</button>
    </div>
  );
  if (table)
    return (
      <div>{Legend}
        <div className="overflow-x-auto p-4"><table className="w-full text-sm"><thead><tr className="text-left text-xs text-muted"><th className="pb-1 font-medium">Week</th>{series.map((s) => <th key={s.team} className="pb-1 text-right font-medium">{s.team}</th>)}</tr></thead>
          <tbody>{weeks.map((w, i) => <tr key={w} className="border-t border-line"><td className="py-1">{wk(w)}</td>{series.map((s) => <td key={s.team} className="text-right tabular-nums">{s.counts[i]}</td>)}</tr>)}</tbody></table></div>
      </div>
    );
  return (
    <div>{Legend}
      <div className="relative px-2 pb-3">
        <svg viewBox={`0 0 ${W} ${H}`} className="h-64 w-full" role="img" aria-label={`Tasks finished per week by team: ${series.map((s) => `${s.team} ${s.total}`).join(', ')}`}
          onMouseMove={(e) => { const r = e.currentTarget.getBoundingClientRect(); const px = ((e.clientX - r.left) / r.width) * W; setHover(Math.max(0, Math.min(weeks.length - 1, Math.round(((px - P.l) / (W - P.l - P.r)) * (weeks.length - 1))))); }}
          onMouseLeave={() => setHover(null)}>
          {ticks.map((t) => <g key={t}><line x1={P.l} x2={W - P.r} y1={y(t)} y2={y(t)} stroke="var(--chart-grid)" strokeWidth={1} /><text x={P.l - 6} y={y(t) + 4} textAnchor="end" fontSize={10} fill="var(--muted)">{t}</text></g>)}
          {weeks.map((w, i) => (i === 0 || i === weeks.length - 1 || (weeks.length <= 8) || i % Math.ceil(weeks.length / 6) === 0) && (
            <text key={w} x={x(i)} y={H - 8} textAnchor={i === 0 ? 'start' : i === weeks.length - 1 ? 'end' : 'middle'} fontSize={10} fill="var(--muted)">{fmtDay(w).replace(/^\w+,?\s*/, '')}</text>
          ))}
          {series.map((s) => (
            <g key={s.team}>
              <path d={s.counts.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ')} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
            </g>
          ))}
          {endLabels.map((l) => <text key={l.team} x={x(weeks.length - 1) + 8} y={l.y + 4} fontSize={11} fill="var(--text)">{l.team.length > 14 ? l.team.slice(0, 13) + '…' : l.team}</text>)}
          {hover !== null && (
            <g>
              <line x1={x(hover)} x2={x(hover)} y1={P.t} y2={H - P.b} stroke="var(--muted)" strokeWidth={1} strokeDasharray="3 3" />
              {series.map((s) => <circle key={s.team} cx={x(hover)} cy={y(s.counts[hover])} r={4} fill={s.color} stroke="var(--surface)" strokeWidth={2} />)}
            </g>
          )}
        </svg>
        {hover !== null && (
          <div className="pointer-events-none absolute left-14 top-1 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs shadow-md">
            <div className="font-medium">{wk(weeks[hover])}</div>
            {series.map((s) => <div key={s.team} className="flex items-center gap-1.5 tabular-nums"><span className="size-2 rounded-full" style={{ background: s.color }} /><span className="text-muted">{s.team}</span><span className="ml-auto pl-3">{s.counts[hover]}</span></div>)}
          </div>
        )}
      </div>
    </div>
  );
}

/** Stacked horizontal bars per person (to do / in progress / in review), 2px gaps, legend + hover titles, table view. */
function LoadChart({ rows }: { rows: ProjectInsights['load'] }) {
  const [table, setTable] = useState(false);
  const parts = [
    { key: 'todo', label: 'To do', color: CHART_SLOTS[0], v: (r: ProjectInsights['load'][number]) => r.open - r.inProgress - r.review },
    { key: 'prog', label: 'In progress', color: CHART_SLOTS[1], v: (r: ProjectInsights['load'][number]) => r.inProgress },
    { key: 'rev', label: 'In review', color: CHART_SLOTS[2], v: (r: ProjectInsights['load'][number]) => r.review },
  ];
  if (!rows.length) return <p className="px-4 py-10 text-center text-sm text-muted">Nobody has unfinished work in these projects.</p>;
  const max = Math.max(1, ...rows.map((r) => r.open));
  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 pt-3 text-xs text-muted">
        <h3 className="mr-2 text-sm font-semibold text-ink">Open tasks per person</h3>
        {parts.map((p) => <span key={p.key} className="inline-flex items-center gap-1.5"><span className="size-2.5 rounded-[3px]" style={{ background: p.color }} />{p.label}</span>)}
        <button className="ml-auto text-accent hover:underline" onClick={() => setTable(!table)}>{table ? 'Show chart' : 'View as table'}</button>
      </div>
      {table ? (
        <div className="overflow-x-auto p-4"><table className="w-full text-sm"><thead><tr className="text-left text-xs text-muted"><th className="pb-1 font-medium">Person</th><th className="pb-1 font-medium">Team</th>{parts.map((p) => <th key={p.key} className="pb-1 text-right font-medium">{p.label}</th>)}<th className="pb-1 text-right font-medium">Overdue</th><th className="pb-1 text-right font-medium">High priority</th><th className="pb-1 text-right font-medium">Total</th></tr></thead>
          <tbody>{rows.map((r) => <tr key={r.user.id} className="border-t border-line"><td className="py-1">{r.user.name}</td><td className="text-muted">{r.team}</td>{parts.map((p) => <td key={p.key} className="text-right tabular-nums">{p.v(r)}</td>)}<td className="text-right tabular-nums">{r.overdue}</td><td className="text-right tabular-nums">{r.high}</td><td className="text-right font-medium tabular-nums">{r.open}</td></tr>)}</tbody></table></div>
      ) : (
        <ul className="space-y-3 p-4">
          {rows.map((r) => (
            <li key={r.user.id} className="grid grid-cols-[minmax(0,9rem)_1fr_auto] items-center gap-3 text-sm sm:grid-cols-[minmax(0,13rem)_1fr_auto]">
              <span className="flex min-w-0 items-center gap-2"><Avatar name={r.user.name} size={22} /><span className="truncate">{r.user.name}</span></span>
              <span className="flex h-3 gap-0.5" style={{ width: `${(r.open / max) * 100}%`, minWidth: 6 }} role="img" aria-label={`${r.user.name}: ${parts.map((p) => `${p.label} ${p.v(r)}`).join(', ')}`}>
                {parts.filter((p) => p.v(r) > 0).map((p, i, arr) => (
                  <span key={p.key} title={`${r.user.name} · ${p.label}: ${p.v(r)}`} className={clsx('h-full', i === arr.length - 1 && 'rounded-r-[4px]')} style={{ flexGrow: p.v(r), background: p.color }} />
                ))}
              </span>
              <span className="flex items-center gap-2 whitespace-nowrap tabular-nums">
                <b>{r.open}</b>
                {r.overdue > 0 && <span className="inline-flex items-center gap-0.5 text-xs font-medium text-danger" title={`${r.overdue} overdue`}><AlertTriangle className="size-3" />{r.overdue}</span>}
                {r.high > 0 && <span className="inline-flex items-center gap-0.5 text-xs text-muted" title={`${r.high} high or critical priority`}><Flag className="size-3" />{r.high}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// -- "All" view with optional grouping (Notion-style "Group by") --

type GroupBy = 'none' | 'status' | 'assignee' | 'priority' | 'project' | 'due';
function GroupedAll({ items, groupBy, selected, onSelect }: { items: ProjectTask[]; groupBy: GroupBy; selected: number | null; onSelect: (id: number) => void }) {
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const groups = useMemo(() => {
    if (groupBy === 'none') return [{ key: 'all', label: '', rows: items }];
    const today = todayKey();
    const dueBucket = (t: ProjectTask) => (t.overdue ? '0|Overdue' : t.group === 'DONE' || t.group === 'CLOSED' ? '5|Finished' : dateKey(t.dueAt) === today ? '1|Today' : dateKey(t.dueAt) <= addDays(today, 7) ? '2|Next 7 days' : '3|Later');
    const keyOf = (t: ProjectTask): string =>
      groupBy === 'status' ? `${['TODO', 'IN_PROGRESS', 'REVIEW', 'DONE', 'CLOSED'].indexOf(t.group)}|${GROUP[t.group].label}`
        : groupBy === 'assignee' ? `${t.assignee.name}|${t.assignee.name}`
          : groupBy === 'priority' ? `${3 - PRIORITY[t.priority].rank}|${PRIORITY[t.priority].label}`
            : groupBy === 'project' ? `${t.project?.name ?? 'zzz'}|${t.project?.name ?? 'No project'}` : dueBucket(t);
    const m = new Map<string, ProjectTask[]>();
    for (const t of items) m.set(keyOf(t), [...(m.get(keyOf(t)) ?? []), t]);
    return [...m.entries()].sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true })).map(([k, rows]) => ({ key: k, label: k.split('|')[1], rows }));
  }, [items, groupBy]);
  if (groupBy === 'none') return <div className="px-4 sm:px-6"><TaskTable rows={items} showProject selected={selected} onSelect={onSelect} sortable /></div>;
  return (
    <div className="space-y-5 px-4 sm:px-6">
      {groups.map((g) => {
        const open = !closed.has(g.key);
        const done = g.rows.filter((r) => r.group === 'DONE').length;
        return (
          <section key={g.key} aria-label={g.label}>
            <h3 className="mb-2 flex items-center gap-2">
              <button aria-expanded={open} aria-label={`${open ? 'Collapse' : 'Expand'} ${g.label}`} onClick={() => { const n = new Set(closed); if (open) n.add(g.key); else n.delete(g.key); setClosed(n); }} className="rounded p-0.5 text-muted hover:bg-surface-2">
                {open ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
              </button>
              {groupBy === 'assignee' && <Avatar name={g.label} size={22} />}
              <span className="font-semibold">{g.label}</span>
              <span className="rounded-full bg-surface-2 px-2 text-xs text-muted">{g.rows.length}</span>
              <span className="text-xs text-muted">· {done} done</span>
            </h3>
            {open && <TaskTable rows={g.rows} showProject selected={selected} onSelect={onSelect} sortable />}
          </section>
        );
      })}
    </div>
  );
}
