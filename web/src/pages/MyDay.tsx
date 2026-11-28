/**
 * My Day — one clear overview of the day, shaped by the viewer's place in the hierarchy:
 *  - Team Member: their own work (overdue, due today, in progress, waiting for approval, up next, done today).
 *  - Team Leader: the above + submissions to approve + their Team Members' load + their projects.
 *  - Team Manager: the above across every project they own (Team Leaders and Team Members).
 * Recent activity is scoped by the server to what the viewer may see.
 */
import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import {
  AlertTriangle, ArrowRight, CalendarClock, CheckCircle2, ChevronRight, ClipboardCheck, Clock, FolderKanban, Hourglass, ListTodo, PlayCircle, Plus,
  RotateCcw, Sparkles, Users,
} from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { openNewTask } from '../components/Layout';
import { TaskDetail } from '../components/TaskDetail';
import { useInstanceActions } from '../components/instance-actions';
import { Avatar, Button, ErrorBox, Spinner } from '../components/ui';
import { Stat, type SysColor } from '../components/Charts';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { friendlyDue, PRIORITY, STATUS_LABEL, timeAgo } from '../lib/format';
import { PROJECT_COLORS, ProjectIcon } from '../lib/projects';
import type { Priority, Status } from '../lib/types';

interface Card {
  id: number; code: string; title: string; status: Status; priority: Priority; dueAt: string; completedAt: string | null; overdue: boolean; requiresApproval: boolean;
  description: string; assignee: { id: number; name: string }; assignedBy: { id: number; name: string }; project: { id: number; name: string; icon: string; color: string } | null;
}
interface DayData {
  role: 'TM' | 'TL' | 'TME'; today: string;
  counts: { open: number; overdue: number; dueToday: number; inProgress: number; awaitingApproval: number; doneToday: number; upcoming: number };
  teamCounts: { open: number; overdue: number; dueToday: number; inProgress: number; review: number; doneToday: number } | null;
  my: { overdue: Card[]; today: Card[]; inProgress: Card[]; upcoming: Card[]; awaitingApproval: Card[]; doneToday: Card[] };
  approvals: Card[];
  team: { user: { id: number; name: string }; role: 'TL' | 'TME'; open: number; inProgress: number; overdue: number; review: number; doneWeek: number }[];
  projects: { id: number; name: string; icon: string; color: string; myRole: string; total: number; done: number; inProgress: number; review: number; overdue: number; members: number }[];
  activity: { id: number; at: string; from: Status | null; to: Status; remarks: string | null; actor: { id: number; name: string } | null; instance: { id: number; code: string; title: string; assignee: { id: number; name: string }; project: { id: number; name: string } | null } }[];
}

const ROLE = {
  TM: { label: 'Team Manager', hint: 'Overview of all your projects, team leaders and members' },
  TL: { label: 'Team Leader', hint: 'Your work and your team members’ progress' },
  TME: { label: 'Team Member', hint: 'Your tasks, priorities and deadlines' },
} as const;

const OPEN = 'ASSIGNED,IN_PROGRESS,RETURNED,REOPENED';
const greeting = () => { const h = new Date().getHours(); return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; };

export default function MyDay() {
  const { user } = useAuth();
  const q = useQuery({ queryKey: ['my-day'], queryFn: () => api<DayData>('/dashboard/my-day'), refetchInterval: 30_000, refetchOnWindowFocus: true });
  const [open, setOpen] = useState<number | null>(null);

  if (q.isLoading) return <div className="flex h-full items-center justify-center py-20"><Spinner className="size-7" /></div>;
  if (q.isError) return <div className="p-6"><ErrorBox error={q.error} retry={() => q.refetch()} /></div>;
  const d = q.data!;
  // Leads / managers get the team-wide numbers (only when they actually manage a project).
  const tc = d.teamCounts && (d.role !== 'TME' || d.team.length > 0) ? d.teamCounts : null;
  const dateLabel = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(d.today + 'T12:00:00Z'));

  return (
    <div className="flex h-full min-h-0">
      <div className={clsx('min-h-0 min-w-0 flex-1 space-y-5 overflow-y-auto px-4 py-5 sm:px-6', open && 'max-lg:hidden')}>
        {/* Hero: large title, like the top of an Apple app */}
        <header className="flex flex-wrap items-end gap-x-6 gap-y-4 px-1 pt-1">
          <div className="min-w-0 flex-1">
            <p className="text-[13px] font-semibold text-accent">{dateLabel}</p>
            <h1 className="mt-0.5 text-[28px] font-bold leading-tight tracking-[-.025em] sm:text-[34px]">{greeting()}, {user?.name.split(' ')[0]}</h1>
            <p className="mt-1.5 flex flex-wrap items-center gap-2 text-[13.5px] text-muted">
              <span className="inline-flex items-center gap-1 rounded-full bg-accent-soft px-2.5 py-0.5 text-[12px] font-semibold text-accent"><Sparkles className="size-3" />{ROLE[d.role].label}</span>
              {ROLE[d.role].hint}
            </p>
          </div>
          <DayRing d={d} />
        </header>
        <Headline d={d} />

        {/* KPIs: team-wide for Team Managers / Leaders, personal for Team Members */}
        {tc ? (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
            <Stat color="blue" icon={<ListTodo />} label="Open tasks" value={tc.open} hint="Across your projects" to={`/tasks/all?status=${OPEN}`} />
            <Stat color="red" icon={<AlertTriangle />} label="Overdue" value={tc.overdue} hint="Team" to="/tasks/all?overdue=true" />
            <Stat color="orange" icon={<CalendarClock />} label="Due today" value={tc.dueToday} hint="Team" to={`/tasks/all?status=${OPEN}&from=${d.today}&to=${d.today}`} />
            <Stat color="indigo" icon={<PlayCircle />} label="In progress" value={tc.inProgress} hint="Team" to="/tasks/all?status=IN_PROGRESS" />
            <Stat color="purple" icon={<ClipboardCheck />} label="To approve" value={d.approvals.length} hint="Waiting for you" to="/tasks/pending-review" />
            <Stat color="green" icon={<CheckCircle2 />} label="Done today" value={tc.doneToday} hint="Team" to={`/tasks/all?doneOn=${d.today}`} />
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
            <Stat color="red" icon={<AlertTriangle />} label="Overdue" value={d.counts.overdue} to="/tasks/assigned-to-me?overdue=true" />
            <Stat color="orange" icon={<CalendarClock />} label="Due today" value={d.counts.dueToday} to={`/tasks/assigned-to-me?status=${OPEN}&from=${d.today}&to=${d.today}`} />
            <Stat color="indigo" icon={<PlayCircle />} label="In progress" value={d.counts.inProgress} to="/tasks/in-progress" />
            <Stat color="purple" icon={<Hourglass />} label="Awaiting approval" value={d.counts.awaitingApproval} hint="Submitted by you" to="/tasks/assigned-to-me?status=PENDING_REVIEW" />
            <Stat color="green" icon={<CheckCircle2 />} label="Done today" value={d.counts.doneToday} to={`/tasks/all?doneOn=${d.today}&assigneeId=${user?.id}`} />
          </div>
        )}

        <div className="grid gap-5 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
          <div className="min-w-0 space-y-5">
            {d.approvals.length > 0 && (
              <Panel color="purple" flush icon={<ClipboardCheck />} title="Needs your approval" count={d.approvals.length} action={<Link to="/tasks/pending-review" className="text-xs font-medium text-accent hover:underline">Open review list</Link>}>
                <ApprovalList items={d.approvals} onOpen={setOpen} />
              </Panel>
            )}
            <Panel color="blue" flush icon={<ListTodo />} title={tc ? 'My own tasks' : 'My work'} count={d.counts.open + d.counts.awaitingApproval}>
              <MyWork d={d} onOpen={setOpen} />
            </Panel>
          </div>

          <div className="min-w-0 space-y-5">
            {d.team.length > 0 && (
              <Panel color="teal" icon={<Users />} title={d.role === 'TM' ? 'Team leaders & members' : 'My team members'} count={d.team.length}>
                <TeamList team={d.team} />
              </Panel>
            )}
            {d.projects.length > 0 && (
              <Panel color="orange" icon={<FolderKanban />} title="Projects" count={d.projects.length} action={<Link to="/projects" className="text-xs font-medium text-accent hover:underline">All projects</Link>}>
                <ProjectList projects={d.projects} />
              </Panel>
            )}
            <Panel color="gray" icon={<RotateCcw />} title="Recent activity">
              <Activity items={d.activity} onOpen={setOpen} />
            </Panel>
          </div>
        </div>
      </div>

      {open && (
        <aside className="h-full min-h-0 shrink-0 border-l border-line max-lg:fixed max-lg:inset-0 max-lg:z-30 max-lg:pt-[env(safe-area-inset-top)] max-lg:pb-[env(safe-area-inset-bottom)] max-lg:bg-solid lg:w-[min(36rem,42vw)]" aria-label="Task details">
          <div className="h-full anim-slide bg-solid"><TaskDetail key={open} id={open} onClose={() => { setOpen(null); q.refetch(); }} /></div>
        </aside>
      )}
    </div>
  );
}

// ---- pieces ------------------------------------------------------------------------------------------------------

function Headline({ d }: { d: DayData }) {
  const parts: ReactNode[] = [];
  if (d.counts.overdue) parts.push(<b key="o" className="font-semibold text-danger">{d.counts.overdue} overdue</b>);
  if (d.counts.dueToday) parts.push(<b key="t" className="font-semibold text-warn">{d.counts.dueToday} due today</b>);
  if (d.approvals.length) parts.push(<b key="a" className="font-semibold text-accent">{d.approvals.length} waiting for your approval</b>);
  return (
    <p className="px-1 text-[14px] text-ink/85">
      {parts.length ? <>You have {parts.reduce<ReactNode[]>((acc, p, i) => (i ? [...acc, i === parts.length - 1 ? ' and ' : ', ', p] : [p]), [])}.</> : d.counts.open ? <>You’re on track — nothing overdue or due today.</> : <>All clear. Nothing on your plate right now.</>}
    </p>
  );
}

/** Activity-ring style progress for today (done vs. still open). */
function DayRing({ d }: { d: DayData }) {
  const total = d.counts.open + d.counts.doneToday;
  const pct = total ? Math.round((d.counts.doneToday / total) * 100) : 0;
  const R = 26, C = 2 * Math.PI * R;
  return (
    <div className="mac-tile is-static flex items-center gap-3 rounded-[16px] py-2.5 pl-2.5 pr-4" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Today’s progress">
      <svg viewBox="0 0 64 64" className="size-14 -rotate-90" aria-hidden>
        <circle cx="32" cy="32" r={R} fill="none" stroke="color-mix(in srgb, var(--sys-green) 22%, transparent)" strokeWidth="8" />
        <circle cx="32" cy="32" r={R} fill="none" stroke="var(--sys-green)" strokeWidth="8" strokeLinecap="round" strokeDasharray={C} strokeDashoffset={C * (1 - pct / 100)} className="ring-anim" style={{ ['--len' as string]: C }} />
      </svg>
      <div className="leading-tight">
        <div className="text-[22px] font-bold tabular-nums tracking-[-.02em]">{pct}%</div>
        <div className="text-[12px] text-muted"><b className="font-semibold text-ink tabular-nums">{d.counts.doneToday}</b> of {total} done today</div>
      </div>
    </div>
  );
}

/** Section in the style of an iOS inset-grouped list: title outside, content in a rounded card. `flush` = rows run edge to edge. */
function Panel({ icon, title, count, action, color = 'blue', flush, children }: { icon: ReactNode; title: string; count?: number; action?: ReactNode; color?: SysColor; flush?: boolean; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <div className="mb-2 flex items-center gap-2 px-1">
        <span className="sys-icon size-6 [&>svg]:size-[13px]" style={{ ['--c' as string]: `var(--sys-${color})` }} aria-hidden>{icon}</span>
        <h2 className="text-[15px] font-semibold tracking-[-.015em]">{title}</h2>
        {count !== undefined && <span className="rounded-full bg-surface-2 px-2 text-[11.5px] font-semibold leading-5 text-muted tabular-nums">{count}</span>}
        <span className="ml-auto">{action}</span>
      </div>
      <div className={clsx('mac-card overflow-hidden rounded-[16px]', !flush && 'p-4')}>{children}</div>
    </section>
  );
}

const SECTIONS = [
  { key: 'overdue', label: 'Overdue', icon: AlertTriangle, cls: 'text-danger' },
  { key: 'today', label: 'Due today', icon: CalendarClock, cls: 'text-warn' },
  { key: 'inProgress', label: 'In progress', icon: PlayCircle, cls: 'text-accent' },
  { key: 'upcoming', label: 'Up next', icon: Clock, cls: 'text-muted' },
  { key: 'awaitingApproval', label: 'Waiting for approval', icon: Hourglass, cls: 'text-warn' },
  { key: 'doneToday', label: 'Done today', icon: CheckCircle2, cls: 'text-ok' },
] as const;

function MyWork({ d, onOpen }: { d: DayData; onOpen: (id: number) => void }) {
  const nonEmpty = SECTIONS.filter((s) => d.my[s.key].length);
  if (!nonEmpty.length) return (
    <div className="flex flex-col items-center gap-1 px-4 py-10 text-center">
      <CheckCircle2 className="size-8 text-ok" />
      <p className="font-medium">Nothing assigned to you right now</p>
      <p className="text-sm text-muted">New tasks show up here as soon as they’re assigned.</p>
    </div>
  );
  return (
    <div className="divide-y divide-line">
      {nonEmpty.map((s) => (
        <div key={s.key}>
          <h3 className={clsx('flex items-center gap-1.5 px-4 pb-1 pt-3 text-[12.5px] font-semibold', s.cls)}><s.icon className="size-3.5" />{s.label}<span className="font-medium text-muted tabular-nums">{d.my[s.key].length}</span></h3>
          <ul className="mac-rows">{d.my[s.key].map((c) => <TaskRow key={c.id} c={c} onOpen={onOpen} />)}</ul>
        </div>
      ))}
      {d.counts.upcoming > d.my.upcoming.length + d.my.inProgress.length && (
        <Link to="/tasks/assigned-to-me" className="flex items-center gap-1 px-4 py-3 text-[13px] font-medium text-accent hover:bg-surface-2">See all my tasks<ArrowRight className="size-3.5" /></Link>
      )}
    </div>
  );
}

function TaskRow({ c, onOpen, showAssignee }: { c: Card; onOpen: (id: number) => void; showAssignee?: boolean }) {
  const done = ['COMPLETED', 'APPROVED', 'DISPOSED'].includes(c.status);
  return (
    <li>
      <button onClick={() => onOpen(c.id)} className="group flex w-full items-start gap-3 px-4 py-2.5 text-left transition-colors hover:bg-surface-2 active:bg-surface-2">
        <span className={clsx('mt-[3px] flex size-[15px] shrink-0 items-center justify-center rounded-full border-[1.5px]', done ? 'border-ok bg-ok' : 'border-muted/45')} title={`${PRIORITY[c.priority].label} priority`}>{done ? <CheckCircle2 className="size-3 text-ok-ink" /> : <span className={clsx('size-[5px] rounded-full', PRIORITY[c.priority].dot)} />}</span>
        <span className="min-w-0 flex-1">
          <span className={clsx('block truncate text-[14px] font-medium tracking-[-.01em]', done && 'text-muted line-through')}>{c.title}</span>
          {c.description && <span className="mt-0.5 block truncate text-xs text-muted">{c.description}</span>}
          <span className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-muted">
            {c.project && <span className="inline-flex items-center gap-1"><ProjectIcon p={c.project} className="size-4" />{c.project.name}</span>}
            <span className={clsx('inline-flex items-center gap-1', c.overdue && 'font-semibold text-danger')}><Clock className="size-3" />{done ? 'Done' : `Due ${friendlyDue(c.dueAt)}`}</span>
            <span className={clsx('rounded-full px-1.5 py-px font-medium', PRIORITY[c.priority].cls)}>{PRIORITY[c.priority].label}</span>
            {!done && <span>{STATUS_LABEL[c.status]}</span>}
            {showAssignee ? <span className="inline-flex items-center gap-1"><Avatar name={c.assignee.name} size={14} />{c.assignee.name}</span> : <span>from {c.assignedBy.name}</span>}
          </span>
        </span>
        <ChevronRight className="mt-1 size-4 shrink-0 text-muted/60 transition group-hover:translate-x-0.5" />
      </button>
    </li>
  );
}

function ApprovalList({ items, onOpen }: { items: Card[]; onOpen: (id: number) => void }) {
  const { run, busy } = useInstanceActions();
  return (
    <ul className="mac-rows">
      {items.slice(0, 8).map((c) => (
        <li key={c.id} className="flex flex-wrap items-center gap-2 px-4 py-2.5">
          <button onClick={() => onOpen(c.id)} className="flex min-w-0 flex-1 items-center gap-2.5 text-left">
            <Avatar name={c.assignee.name} size={28} />
            <span className="min-w-0">
              <span className="block truncate text-sm font-medium">{c.title}</span>
              <span className="block truncate text-[11px] text-muted">{c.assignee.name}{c.project && ` · ${c.project.name}`}{c.completedAt && ` · submitted ${timeAgo(c.completedAt)}`}</span>
            </span>
          </button>
          <span className="flex gap-1.5">
            <Button size="sm" disabled={busy} onClick={() => run('return', c as any)}>Return</Button>
            <Button size="sm" variant="primary" disabled={busy} onClick={() => run('approve', c as any)}>Approve</Button>
          </span>
        </li>
      ))}
      {items.length > 8 && <li><Link to="/tasks/pending-review" className="block px-4 py-2.5 text-[13px] font-medium text-accent hover:bg-surface-2">+{items.length - 8} more</Link></li>}
    </ul>
  );
}

function TeamList({ team }: { team: DayData['team'] }) {
  const max = Math.max(1, ...team.map((t) => t.open + t.review));
  return (
    <ul className="space-y-2.5">
      {team.map((p) => (
        <li key={p.user.id} className="flex items-center gap-2.5">
          <Avatar name={p.user.name} size={30} />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <Link to={`/projects?view=all&assigneeId=${p.user.id}`} className="truncate text-sm font-medium hover:underline">{p.user.name}</Link>
              <span className={clsx('rounded-full px-1.5 py-px text-[10px] font-bold', p.role === 'TL' ? 'bg-warn-soft text-warn' : 'bg-surface-2 text-muted')}>{p.role}</span>
            </div>
            <div className="mt-1 flex h-1.5 overflow-hidden rounded-full bg-surface-2" aria-hidden title={`${p.inProgress} in progress · ${p.open - p.inProgress} to do · ${p.review} in review`}>
              <span className="bg-accent" style={{ width: `${(p.inProgress / max) * 100}%` }} />
              <span className="bg-muted/35" style={{ width: `${(Math.max(0, p.open - p.inProgress) / max) * 100}%` }} />
              <span className="bg-warn" style={{ width: `${(p.review / max) * 100}%` }} />
            </div>
            <div className="mt-1 flex flex-wrap gap-x-2.5 text-[11px] text-muted">
              <span>{p.open} open</span>{p.inProgress > 0 && <span>{p.inProgress} in progress</span>}{p.review > 0 && <span className="text-warn">{p.review} to review</span>}
              {p.overdue > 0 && <span className="font-semibold text-danger">{p.overdue} overdue</span>}<span className="text-ok">{p.doneWeek} done this week</span>
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}

function ProjectList({ projects }: { projects: DayData['projects'] }) {
  return (
    <ul className="space-y-3">
      {projects.map((p) => {
        const pct = p.total ? Math.round((p.done / p.total) * 100) : 0;
        return (
          <li key={p.id}>
            <Link to={`/projects?project=${p.id}`} className="group flex items-center gap-2.5">
              <ProjectIcon p={p} className="size-8" />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 text-sm"><span className="truncate font-medium group-hover:underline">{p.name}</span><span className="ml-auto text-xs font-semibold tabular-nums">{pct}%</span></div>
                <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-surface-2"><div className={clsx('grow-bar h-full rounded-full', PROJECT_COLORS[p.color]?.bar ?? 'pc-blue pc-bar')} style={{ width: `${pct}%` }} /></div>
                <div className="mt-1 flex flex-wrap gap-x-2.5 text-[11px] text-muted">
                  <span>{p.done}/{p.total} done</span>{p.inProgress > 0 && <span>{p.inProgress} in progress</span>}{p.review > 0 && <span className="text-warn">{p.review} in review</span>}
                  {p.overdue > 0 && <span className="font-semibold text-danger">{p.overdue} overdue</span>}<span>{p.myRole === 'LEAD' ? 'You lead' : 'You own'}</span>
                </div>
              </div>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

const verb = (a: DayData['activity'][number]) => {
  if (a.from === null) return 'assigned';
  if (a.from === a.to) return (a.remarks ?? 'updated').replace(/:.*$/, '').toLowerCase();
  switch (a.to) {
    case 'IN_PROGRESS': return a.from === 'ASSIGNED' ? 'started' : 'moved to in progress';
    case 'PENDING_REVIEW': return 'submitted for review';
    case 'COMPLETED': return 'completed';
    case 'APPROVED': return 'approved';
    case 'RETURNED': return 'returned';
    case 'REOPENED': return 'reopened';
    case 'DISPOSED': return 'closed';
    case 'CANCELLED': return 'cancelled';
    case 'ASSIGNED': return a.remarks?.startsWith('Reassigned') ? 'reassigned' : 'moved back to to-do';
    default: return STATUS_LABEL[a.to].toLowerCase();
  }
};

function Activity({ items, onOpen }: { items: DayData['activity']; onOpen: (id: number) => void }) {
  const list = useMemo(() => items.slice(0, 15), [items]);
  if (!list.length) return <p className="py-4 text-center text-sm text-muted">No activity yet.</p>;
  return (
    <ol className="relative space-y-3 before:absolute before:bottom-1 before:left-[13px] before:top-1 before:w-px before:bg-line">
      {list.map((a) => (
        <li key={a.id} className="relative flex gap-2.5">
          <span className="relative z-[1] ring-4 ring-surface rounded-full"><Avatar name={a.actor?.name ?? 'System'} size={26} /></span>
          <div className="min-w-0 flex-1 text-xs leading-5">
            <span className="font-semibold">{a.actor?.name ?? 'System'}</span> <span className="text-muted">{verb(a)}</span>{' '}
            <button onClick={() => onOpen(a.instance.id)} className="font-medium hover:underline">{a.instance.title}</button>
            {a.instance.assignee.id !== a.actor?.id && <span className="text-muted"> · {a.instance.assignee.name}</span>}
            <div className="text-[11px] text-muted">{timeAgo(a.at)}{a.instance.project && ` · ${a.instance.project.name}`}</div>
          </div>
        </li>
      ))}
    </ol>
  );
}
