import { useSearchParams } from 'react-router-dom';
import { PeopleExplorer, ProjectsExplorer, TasksExplorer } from '../components/Explorer';
import { Greeting } from '../components/Greeting';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { useState } from 'react';
import { HBars, Stat, StackedStatus, TrendChart } from '../components/Charts';
import { Card, ErrorBox, Input, Select, Spinner, Tabs } from '../components/ui';
import { api, qs } from '../lib/api';
import { useAuth } from '../lib/auth';
import { friendlyDue, getTz, STATUS_LABEL } from '../lib/format';

// Every tile opens the matching task list. Dates are in the organisation time zone.
const OPEN = 'ASSIGNED,IN_PROGRESS,RETURNED,REOPENED';
const DONE = 'COMPLETED,APPROVED,DISPOSED';
const isoToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: getTz(), year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const plusDays = (iso: string, n: number) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const link = (path: string, p: Record<string, string | number | undefined | null>) => { const s = new URLSearchParams(); Object.entries(p).forEach(([k, v]) => { if (v !== undefined && v !== null && v !== '') s.set(k, String(v)); }); const q = s.toString(); return q ? `${path}?${q}` : path; };
import type { Department } from '../lib/types';

interface Light { id: number; code: string; title: string; dueAt: string; priority: string; status: string; assignee?: { name: string }; recurring: boolean }

function TaskMini({ title, items, empty, tone }: { title: string; items: Light[]; empty: string; tone?: 'danger' }) {
  return (
    <Card title={title}>
      {items.length === 0 ? <p className="px-4 py-5 text-sm text-muted">{empty}</p> : (
        <ul>{items.map((i) => (
          <li key={i.id} className="border-b border-line last:border-0">
            <Link to={`/tasks/all?task=${i.id}`} className="flex items-center gap-3 px-4 py-2.5 hover:bg-surface-2">
              <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{i.title}</span><span className={tone === 'danger' ? 'text-xs text-danger' : 'text-xs text-muted'}>{friendlyDue(i.dueAt)}{i.assignee && ` · ${i.assignee.name}`}</span></span>
              <span className="text-xs text-muted">{STATUS_LABEL[i.status as keyof typeof STATUS_LABEL]}</span>
            </Link>
          </li>
        ))}</ul>
      )}
    </Card>
  );
}

const useFilters = () => {
  const [from, setFrom] = useState(''); const [to, setTo] = useState(''); const [dept, setDept] = useState('');
  const depts = useQuery({ queryKey: ['departments'], queryFn: () => api<{ departments: Department[] }>('/org/departments'), staleTime: 300_000 });
  const ui = (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Dashboard filters">
      <label className="flex items-center gap-1.5 text-xs text-muted">From<Input type="date" className="!h-9 !w-36" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
      <label className="flex items-center gap-1.5 text-xs text-muted">To<Input type="date" className="!h-9 !w-36" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></label>
      <Select aria-label="Department" className="!h-9 !w-auto" value={dept} onChange={(e) => setDept(e.target.value)}><option value="">All departments</option>{depts.data?.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Select>
    </div>
  );
  return { ui, query: qs({ from, to, departmentId: dept }), dept };
};

function Employee() {
  const q = useQuery({ queryKey: ['dash', 'employee'], queryFn: () => api<any>('/dashboard/employee'), refetchInterval: 60_000 });
  if (q.isLoading) return <div className="flex justify-center py-16"><Spinner /></div>;
  if (q.isError) return <ErrorBox error={q.error} retry={() => q.refetch()} />;
  const d = q.data, c = d.counts;
  const today = isoToday();
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <Stat label="Due today" value={c.dueToday} to={link('/tasks/assigned-to-me', { status: OPEN, from: today, to: today })} />
        <Stat label="Upcoming (7 days)" value={c.upcoming} to={link('/tasks/assigned-to-me', { status: OPEN, from: plusDays(today, 1), to: plusDays(today, 7) })} />
        <Stat label="Overdue" value={c.overdue} tone={c.overdue ? 'danger' : undefined} to="/tasks/assigned-to-me?overdue=true" />
        <Stat label="In progress" value={c.inProgress} to="/tasks/in-progress" />
        <Stat label="Awaiting review" value={c.awaitingReview} tone={c.awaitingReview ? 'warn' : undefined} to="/tasks/assigned-to-me?status=PENDING_REVIEW" />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <TaskMini title="Today’s recurring tasks" items={d.todaysRecurring} empty="No recurring occurrences today." />
        <TaskMini title="Due today" items={d.dueToday} empty="Nothing due today." />
        <TaskMini title="Overdue" items={d.overdue} empty="Nothing overdue. 🎉" tone="danger" />
        <TaskMini title="Coming up" items={d.upcoming} empty="Nothing due in the next 7 days." />
        <TaskMini title="In progress" items={d.inProgress} empty="You haven’t started anything yet." />
        <TaskMini title="Awaiting review" items={d.awaitingReview} empty="Nothing is waiting for a reviewer." />
        <TaskMini title="Recently completed" items={d.recentlyCompleted} empty="No completed tasks yet." />
      </div>
    </div>
  );
}

const pctFmt = (n: number | null | undefined) => (n == null ? '—' : `${n}%`);

function Manager() {
  const f = useFilters();
  const q = useQuery({ queryKey: ['dash', 'manager', f.query], queryFn: () => api<any>(`/dashboard/manager${f.query}`), placeholderData: (p) => p });
  return (
    <div className="space-y-4">
      {f.ui}
      {q.isLoading ? <div className="flex justify-center py-16"><Spinner /></div> : q.isError ? <ErrorBox error={q.error} retry={() => q.refetch()} /> : (() => {
        const d = q.data, c = d.counts;
        const st = d.assignedByMe as Record<string, number>;
        const today = isoToday();
        const by = (p: Record<string, string | number | undefined>) => link('/tasks/assigned-by-me', { departmentId: f.dept, ...p });
        return (
          <>
            <p className="text-xs text-muted">Tasks due between {d.window.from} and {d.window.to}.</p>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">
              <Stat label="Assigned by me" value={d.assignedByMeTotal} to={by({ from: d.window.from, to: d.window.to })} />
              <Stat label="Due today" value={c.dueToday} to={by({ status: OPEN, from: today, to: today })} />
              <Stat label="Due this week" value={c.dueThisWeek} to={by({ status: OPEN, from: today, to: plusDays(today, 6) })} />
              <Stat label="Overdue" value={c.overdue} tone={c.overdue ? 'danger' : undefined} to={by({ overdue: 'true' })} />
              <Stat label="Awaiting approval" value={c.awaitingApproval} tone={c.awaitingApproval ? 'warn' : undefined} to="/tasks/pending-review" />
              <Stat label="Completion rate" value={pctFmt(d.completionRate)} hint="team, in range" to={by({ status: DONE, from: d.window.from, to: d.window.to })} />
              <Stat label="Recurring compliance" value={pctFmt(d.recurringCompliance.rate)} hint={`${d.recurringCompliance.done}/${d.recurringCompliance.due} done · ${d.recurringCompliance.onTime} on time`} to="/recurring" />
            </div>
            <div className="grid gap-4 lg:grid-cols-2">
              <Card title="Open work by employee"><HBars rows={d.byEmployee.map((e: any) => ({ label: e.name, value: e.open, sub: `${e.overdue} overdue` }))} empty="No open tasks on your team." /></Card>
              <Card title="Overdue by employee"><HBars color="var(--st-crit)" rows={d.byEmployee.filter((e: any) => e.overdue).map((e: any) => ({ label: e.name, value: e.overdue }))} empty="Nobody on your team is overdue." /></Card>
              <TaskMini title="Awaiting your approval" items={d.awaitingApproval} empty="No submissions waiting." />
              <Card title="Tasks I assigned, by status"><StackedStatus parts={Object.entries(st).map(([k, v]) => ({ label: STATUS_LABEL[k as keyof typeof STATUS_LABEL], value: v, color: statusColor(k) }))} /></Card>
            </div>
          </>
        );
      })()}
    </div>
  );
}

const statusColor = (s: string) =>
  ({ ASSIGNED: 'var(--st-neutral)', IN_PROGRESS: 'var(--chart-1)', PENDING_REVIEW: 'var(--st-warn)', COMPLETED: 'var(--st-good)', APPROVED: 'var(--st-good)', RETURNED: 'var(--st-serious)', REOPENED: 'var(--st-serious)', DISPOSED: 'var(--muted)', CANCELLED: 'var(--muted)', SKIPPED: 'var(--muted)' } as Record<string, string>)[s] ?? 'var(--muted)';

function Admin() {
  const f = useFilters();
  const { isSuper } = useAuth();
  const q = useQuery({ queryKey: ['dash', 'admin', f.query], queryFn: () => api<any>(`/dashboard/admin${f.query}`), placeholderData: (p) => p });
  return (
    <div className="space-y-4">
      {f.ui}
      {q.isLoading ? <div className="flex justify-center py-16"><Spinner /></div> : q.isError ? <ErrorBox error={q.error} retry={() => q.refetch()} /> : (() => {
        const d = q.data, t = d.totals;
        const all = (p: Record<string, string | number | undefined>) => link('/tasks/all', { scope: 'all', from: d.window.from, to: d.window.to, departmentId: f.dept, ...p });
        return (
          <>
            <p className="text-xs text-muted">Tasks due between {d.window.from} and {d.window.to}. Numbers come straight from task records.</p>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-6">
              <Stat label="Active users" value={t.activeUsers} to={isSuper ? '/settings?tab=users' : '/dashboard?tab=people'} />
              <Stat label="Total tasks" value={t.tasks} to={all({})} />
              <Stat label="Open" value={t.open} to={all({ status: OPEN })} />
              <Stat label="In progress" value={t.inProgress} to={all({ status: 'IN_PROGRESS' })} />
              <Stat label="Overdue" value={t.overdue} tone={t.overdue ? 'danger' : undefined} to={all({ overdue: 'true' })} />
              <Stat label="Pending review" value={t.pendingReview} tone={t.pendingReview ? 'warn' : undefined} to={all({ status: 'PENDING_REVIEW' })} />
              <Stat label="Completed" value={t.completed} to={all({ status: 'COMPLETED,APPROVED' })} />
              <Stat label="Disposed" value={t.disposed} to={all({ status: 'DISPOSED' })} />
              <Stat label="Completion rate" value={pctFmt(d.completionRate)} to={all({ status: DONE })} />
              <Stat label="Recurring compliance" value={pctFmt(d.recurringCompliance.rate)} hint={`${d.recurringCompliance.done}/${d.recurringCompliance.due}`} to="/recurring" />
            </div>
            <Card title="Status mix"><StackedStatus parts={Object.entries(d.byStatus as Record<string, number>).map(([k, v]) => ({ label: STATUS_LABEL[k as keyof typeof STATUS_LABEL], value: v, color: statusColor(k) }))} /></Card>
            <Card title="Assignments and completions per day"><TrendChart a={d.trends.assigned} b={d.trends.completed} labelA="Assigned" labelB="Completed" /></Card>
            <div className="grid gap-4 lg:grid-cols-2">
              <Card title="Department workload (all tasks)"><HBars rows={d.departmentWorkload.map((x: any) => ({ label: x.department, value: x.total, sub: `${x.open} open, ${x.done} done` }))} /></Card>
              <Card title="Employee workload (open tasks)"><HBars rows={d.employeeWorkload.filter((e: any) => e.open).map((e: any) => ({ label: e.name, value: e.open, sub: `${e.overdue} overdue` }))} empty="No open work." /></Card>
            </div>
          </>
        );
      })()}
    </div>
  );
}

export default function Dashboard() {
  const { user, isSupervisor } = useAuth();
  type T = 'me' | 'team' | 'org' | 'people' | 'projects' | 'tasks';
  const tabs = [
    { id: 'me', label: 'My work' }, ...(isSupervisor ? [{ id: 'team', label: 'My team' }] : []),
    ...(user!.role === 'ADMIN' || user!.role === 'SUPER_ADMIN' ? [{ id: 'org', label: user!.role === 'SUPER_ADMIN' ? 'Organisation' : 'My organisation' }] : []),
    { id: 'people', label: 'People' }, { id: 'projects', label: 'Projects' }, { id: 'tasks', label: 'Tasks' },
  ] as { id: T; label: string }[];
  const [sp, setSp] = useSearchParams();
  const fromUrl = sp.get('tab') as T | null;
  const tab: T = fromUrl && tabs.some((t) => t.id === fromUrl) ? fromUrl : user!.role === 'SUPER_ADMIN' || user!.role === 'ADMIN' ? 'org' : isSupervisor ? 'team' : 'me';
  const setTab = (t: T) => setSp(t === 'me' ? {} : { tab: t }, { replace: true });
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-6xl space-y-4 p-4 sm:p-6">
        <Greeting sub="Your dashboard. Every number comes straight from task records." />
        <Tabs tabs={tabs} value={tab} onChange={setTab} />
        {['people', 'projects', 'tasks'].includes(tab) && <p className="-mt-1 text-xs text-muted">{tab === 'people' ? 'User-wise: workload and on-time record per person (work that has started; future repeats of recurring tasks are not counted). Click a person for their tasks.' : tab === 'projects' ? 'Project-wise: progress and health of every project you can see.' : tab === 'tasks' ? 'Task-wise: every task you can see, filtered any way you like. Download exactly what you filtered.' : ''}</p>}
        <div key={tab} className="anim-in">
          {tab === 'me' ? <Employee /> : tab === 'team' ? <Manager /> : tab === 'org' ? <Admin /> : tab === 'people' ? <PeopleExplorer /> : tab === 'projects' ? <ProjectsExplorer /> : <TasksExplorer />}
        </div>
      </div>
    </div>
  );
}
