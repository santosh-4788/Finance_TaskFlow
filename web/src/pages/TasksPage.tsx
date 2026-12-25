import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { ArrowDownAZ, ArrowUpAZ, Archive, CalendarDays, CheckCircle2, ClipboardCheck, Filter, Inbox, ListChecks, PlayCircle, Plus, Search, Send, Star, Sun, Users, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Navigate, useParams, useSearchParams } from 'react-router-dom';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fmtDay, PRIORITY, STATUS_LABEL, todayKey } from '../lib/format';
import type { Department, OrgUser } from '../lib/types';
import { openNewTask } from '../components/Layout';
import { Greeting } from '../components/Greeting';
import { TodayGlance, type TodayCounts } from '../components/TodayGlance';
import { TaskDetail } from '../components/TaskDetail';
import { TaskListView, type ListParams } from '../components/TaskList';
import { Button, Empty, Input, Select } from '../components/ui';

interface ViewMeta { title: string; sub?: (n: string) => string; icon: typeof Sun; empty: { title: string; hint: string }; showAssignee: boolean; scopeToggle?: boolean; quickAdd?: boolean }

const VIEWS: Record<string, ViewMeta> = {
  'my-day': { title: 'My Day', sub: () => fmtDay(todayKey()), icon: Sun, showAssignee: false, quickAdd: true, empty: { title: 'Nothing on your plate today', hint: 'Tasks that start today or are overdue show up here. Enjoy the calm.' } },
  important: { title: 'Important', icon: Star, showAssignee: false, empty: { title: 'No important tasks', hint: 'High and critical priority tasks assigned to you appear here.' } },
  planned: { title: 'Planned', sub: () => 'Everything with a due date ahead', icon: CalendarDays, showAssignee: false, empty: { title: 'Nothing planned', hint: 'Upcoming tasks, including future recurring occurrences, appear here.' } },
  'assigned-to-me': { title: 'Assigned to Me', icon: Inbox, showAssignee: false, empty: { title: 'No tasks assigned to you', hint: 'When someone assigns you a task it will land here instantly.' } },
  'assigned-by-me': { title: 'Assigned by Me', icon: Send, showAssignee: true, quickAdd: true, empty: { title: 'You haven’t assigned anything yet', hint: 'Create a task and assign it to someone on your team.' } },
  'in-progress': { title: 'In Progress', icon: PlayCircle, showAssignee: false, empty: { title: 'Nothing in progress', hint: 'Start a task and it will show up here.' } },
  'pending-review': { title: 'Pending My Review', sub: () => 'Submissions waiting for your approval', icon: ClipboardCheck, showAssignee: true, empty: { title: 'No submissions to review', hint: 'When your team marks work complete, it will wait here for you.' } },
  completed: { title: 'Completed', icon: CheckCircle2, showAssignee: true, scopeToggle: true, empty: { title: 'No completed tasks yet', hint: 'Finished work that hasn’t been closed yet appears here.' } },
  disposed: { title: 'Disposed / Archive', sub: () => 'Closed tasks are read-only', icon: Archive, showAssignee: true, scopeToggle: true, empty: { title: 'The archive is empty', hint: 'Tasks that have been approved and disposed are kept here for reference.' } },
  team: { title: 'Team Tasks', sub: () => 'Open work across your reporting line', icon: Users, showAssignee: true, empty: { title: 'No open team tasks', hint: 'Open tasks assigned to people who report to you appear here.' } },
  all: { title: 'All tasks', sub: () => 'Everything you can see', icon: ListChecks, showAssignee: true, empty: { title: 'No tasks found', hint: 'Try different search words or clear the filters.' } },
};

const SORTS = [['dueAt', 'Due date'], ['priority', 'Priority'], ['createdAt', 'Created'], ['status', 'Status'], ['title', 'Title']] as const;
const STATUSES = ['ASSIGNED', 'IN_PROGRESS', 'PENDING_REVIEW', 'COMPLETED', 'APPROVED', 'RETURNED', 'REOPENED', 'DISPOSED', 'CANCELLED', 'SKIPPED'] as const;

export default function TasksPage() {
  const { view = 'my-day' } = useParams();
  const meta = VIEWS[view];
  const [sp, setSp] = useSearchParams();
  const { isSupervisor, canCreate } = useAuth();
  const [showFilters, setShowFilters] = useState(false);
  const [text, setText] = useState(sp.get('q') ?? '');

  const get = (k: string) => sp.get(k) ?? '';
  const set = (patch: Record<string, string | null>, resetPage = true) => {
    const n = new URLSearchParams(sp);
    for (const [k, v] of Object.entries(patch)) v ? n.set(k, v) : n.delete(k);
    if (resetPage) n.delete('page');
    setSp(n, { replace: true });
  };
  // debounce the search box into the URL
  useEffect(() => { const t = setTimeout(() => { if (text !== get('q')) set({ q: text || null }); }, 350); return () => clearTimeout(t); /* eslint-disable-next-line */ }, [text]);
  useEffect(() => setText(sp.get('q') ?? ''), [view]); // eslint-disable-line

  const counts = useQuery({ queryKey: ['counts'], queryFn: () => api<TodayCounts>('/instances/counts'), enabled: view === 'my-day' }).data;
  const depts = useQuery({ queryKey: ['departments'], queryFn: () => api<{ departments: Department[] }>('/org/departments'), staleTime: 300_000, enabled: showFilters });
  const people = useQuery({ queryKey: ['team-users'], queryFn: () => api<{ users: OrgUser[] }>('/users'), staleTime: 120_000, enabled: showFilters && isSupervisor });

  if (!meta) return <Navigate to="/tasks/my-day" replace />;

  const params: ListParams = {
    view, scope: get('scope') || undefined, q: get('q') || undefined, status: get('status') || undefined, priority: get('priority') || undefined, departmentId: get('departmentId') || undefined,
    createdById: get('createdById') || undefined, assigneeId: get('assigneeId') || undefined, from: get('from') || undefined, to: get('to') || undefined, overdue: get('overdue') === 'true' || undefined, doneOn: get('doneOn') || undefined,
    sort: get('sort') || undefined, order: get('order') || undefined,
  };
  const activeFilters = ['status', 'priority', 'departmentId', 'createdById', 'assigneeId', 'from', 'to', 'overdue', 'doneOn'].filter((k) => get(k)).length;
  const selected = Number(get('task')) || null;
  const page = Number(get('page')) || 1;
  const Icon = meta.icon;
  const filtered = !!(params.q || activeFilters);

  return (
    <div className="split-view grid h-full lg:grid-cols-[minmax(0,1fr)_minmax(380px,460px)]">
      <section className={clsx('flex min-h-0 flex-col', selected && 'max-lg:hidden')} aria-label={meta.title}>
        <div className="border-b border-line bg-surface px-4 pb-3 pt-4 sm:px-6">
          <div className="flex items-start gap-3">
            {view === 'my-day' ? (
              <div className="min-w-0 flex-1 pb-1"><Greeting sub={counts ? `${counts.myDay} task${counts.myDay === 1 ? '' : 's'} on your plate today${counts.overdue ? ` · ${counts.overdue} overdue` : ''}` : undefined} /></div>
            ) : (<>
            <span className="icon-badge mt-1 size-12 shrink-0"><Icon className="size-5" /></span>
            <div className="min-w-0 flex-1">
              <p className="eyebrow">Tasks</p>
              <h1 className="mt-0.5 text-3xl font-bold leading-tight tracking-tight">{meta.title}</h1>
              {meta.sub && <p className="text-sm text-muted">{meta.sub('')}</p>}
            </div>
            </>)}
            {meta.scopeToggle && isSupervisor && (
              <div className="inline-flex rounded-lg border border-line p-0.5 text-xs font-medium" role="group" aria-label="Scope">
                {[['', 'Mine'], ['all', 'Everyone I manage']].map(([v, l]) => (
                  <button key={v} aria-pressed={get('scope') === v} onClick={() => set({ scope: v || null })} className={clsx('rounded-md px-2.5 py-1', get('scope') === v ? 'bg-accent text-accent-ink' : 'text-muted')}>{l}</button>
                ))}
              </div>
            )}
          </div>

          {view === 'my-day' && counts && <TodayGlance c={counts} />}

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <div className="relative min-w-[11rem] flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
              <Input aria-label="Filter this list" placeholder="Search title, ID, description, person…" value={text} onChange={(e) => setText(e.target.value)} className="!h-9 pl-9" />
            </div>
            <Select aria-label="Sort by" className="!h-9 !w-auto" value={get('sort') || 'dueAt'} onChange={(e) => set({ sort: e.target.value })}>
              {SORTS.map(([v, l]) => <option key={v} value={v}>Sort: {l}</option>)}
            </Select>
            <Button size="sm" className="!h-9" aria-label={`Sort order: ${get('order') === 'desc' ? 'descending' : 'ascending'}`} onClick={() => set({ order: get('order') === 'desc' ? 'asc' : 'desc' })}>
              {get('order') === 'desc' ? <ArrowDownAZ className="size-4" /> : <ArrowUpAZ className="size-4" />}
            </Button>
            <Button size="sm" className="!h-9" aria-expanded={showFilters} onClick={() => setShowFilters(!showFilters)}>
              <Filter className="size-4" />Filters{activeFilters > 0 && <span className="rounded-full bg-accent px-1.5 text-[11px] text-accent-ink">{activeFilters}</span>}
            </Button>
          </div>

          {showFilters && (
            <div className="mt-3 grid grid-cols-2 gap-2 rounded-xl border border-line bg-surface-2/50 p-3 anim-in sm:grid-cols-3 xl:grid-cols-4">
              <Select aria-label="Status" value={get('status')} onChange={(e) => set({ status: e.target.value })}><option value="">Any status</option>{STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}</Select>
              <Select aria-label="Priority" value={get('priority')} onChange={(e) => set({ priority: e.target.value })}><option value="">Any priority</option>{(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const).map((s) => <option key={s} value={s}>{PRIORITY[s].label}</option>)}</Select>
              <Select aria-label="Department" value={get('departmentId')} onChange={(e) => set({ departmentId: e.target.value })}><option value="">Any department</option>{depts.data?.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Select>
              {isSupervisor && <Select aria-label="Assigned to" value={get('assigneeId')} onChange={(e) => set({ assigneeId: e.target.value })}><option value="">Anyone assigned</option>{people.data?.users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select>}
              {isSupervisor && <Select aria-label="Assigned by" value={get('createdById')} onChange={(e) => set({ createdById: e.target.value })}><option value="">Anyone assigned by</option>{people.data?.users.filter((u) => u.role !== 'EMPLOYEE' || u.canAssign).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select>}
              {/* Due-date range on its own full-width row: "Due from [date] to [date]  [ ] Overdue only" (never squeezed into one grid cell). */}
              <div className="col-span-full flex flex-wrap items-center gap-x-2 gap-y-2">
                <span className="whitespace-nowrap text-xs text-muted">Due from</span>
                <Input type="date" aria-label="Due from" className="!h-10 !w-[10.5rem] shrink-0" value={get('from')} max={get('to') || undefined} onChange={(e) => set({ from: e.target.value })} />
                <span className="whitespace-nowrap text-xs text-muted">to</span>
                <Input type="date" aria-label="Due to" className="!h-10 !w-[10.5rem] shrink-0" value={get('to')} min={get('from') || undefined} onChange={(e) => set({ to: e.target.value })} />
                <label className="ml-1 inline-flex cursor-pointer items-center gap-2 whitespace-nowrap text-sm"><input type="checkbox" className="size-4 shrink-0" checked={get('overdue') === 'true'} onChange={(e) => set({ overdue: e.target.checked ? 'true' : null })} />Overdue only</label>
              </div>
              {activeFilters > 0 && <Button size="sm" variant="ghost" onClick={() => set({ status: null, priority: null, departmentId: null, createdById: null, assigneeId: null, from: null, to: null, overdue: null, doneOn: null })}><X className="size-4" />Clear filters</Button>}
            </div>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto bg-surface">
          {meta.quickAdd && canCreate && !filtered && <QuickAdd />}
          <TaskListView
            sections={view === 'my-day' && !filtered}
            params={params} page={page} onPage={(p) => set({ page: String(p) }, false)} selected={selected} onSelect={(id) => set({ task: String(id) }, false)} showAssignee={meta.showAssignee}
            empty={filtered
              ? <Empty icon={<Search className="size-6" />} title="No tasks match" hint="Try different words or clear the filters." action={<Button onClick={() => { setText(''); setSp(new URLSearchParams(), { replace: true }); }}>Clear search & filters</Button>} />
              : <Empty icon={<Icon className="size-6" />} title={meta.empty.title} hint={meta.empty.hint} action={canCreate && (view === 'assigned-by-me' || view === 'my-day') ? <Button variant="primary" onClick={() => openNewTask()}><Plus className="size-4" />New task</Button> : undefined} />}
          />
        </div>
      </section>

      <aside className={clsx('min-h-0 border-l border-line', selected ? 'max-lg:fixed max-lg:inset-0 max-lg:z-30 panel-safe max-lg:bg-solid' : 'max-lg:hidden')} aria-label="Task details">
        {selected ? <div className="h-full anim-slide bg-surface"><TaskDetail key={selected} id={selected} onClose={() => set({ task: null }, false)} /></div> : (
          <div className="flex h-full items-center justify-center bg-surface-2/40 p-8"><Empty icon={<ListChecks className="size-6" />} title="Select a task" hint="Its details, activity and actions appear here." /></div>
        )}
      </aside>
    </div>
  );
}

function QuickAdd(): ReactNode {
  const [v, setV] = useState('');
  return (
    <form className="border-b border-line px-4 py-2.5 sm:px-6" onSubmit={(e) => { e.preventDefault(); openNewTask(v.trim()); setV(''); }}>
      <label className="flex items-center gap-3 text-sm">
        <Plus className="size-5 text-accent" aria-hidden />
        <input aria-label="Quick add a task" value={v} onChange={(e) => setV(e.target.value)} placeholder="Add a task and press Enter…" className="h-9 flex-1 bg-transparent outline-none placeholder:text-accent/80" />
      </label>
    </form>
  );
}
