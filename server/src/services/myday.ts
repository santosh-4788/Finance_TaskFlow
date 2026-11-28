/**
 * "My Day": one role-aware snapshot of the day.
 *  - Everyone: their own work (overdue, due today, in progress, waiting for approval, upcoming, done today).
 *  - Team Leader / Team Manager: submissions waiting for their approval, their team's load and their projects' progress.
 *  - Recent activity on everything the viewer may see - so a TL sees their members' activity and the TM sees everyone's,
 *    while a Team Member only ever sees activity on their own tasks (visibility rules come from `Access`).
 */
import type { Prisma } from '@prisma/client';
import type { InstanceStatus } from '../lib/enums';
import { prisma } from '../lib/db';
import { instanceCode } from '../lib/ids';

import { addDaysISO, dayBounds, todayISO } from '../lib/time';
import { Access } from './permissions';
import { OPEN_STATUSES } from './workflow';

const DONE: InstanceStatus[] = ['COMPLETED', 'APPROVED', 'DISPOSED'];
const notFuture = (today: string): Prisma.TaskInstanceWhereInput => ({ OR: [{ seriesId: null }, { scheduledDate: { lte: today } }] });

const select = {
  id: true, title: true, description: true, status: true, priority: true, startAt: true, dueAt: true, completedAt: true, requiresApproval: true,
  assignee: { select: { id: true, name: true } },
  task: { select: { id: true, createdBy: { select: { id: true, name: true } }, project: { select: { id: true, name: true, icon: true, color: true } } } },
} satisfies Prisma.TaskInstanceSelect;
type Row = Prisma.Result<typeof prisma.taskInstance, { select: typeof select }, 'findFirstOrThrow'>;

const card = (r: Row, now: Date) => ({
  id: r.id, code: instanceCode(r.id), title: r.title, status: r.status, priority: r.priority, dueAt: r.dueAt, completedAt: r.completedAt,
  overdue: OPEN_STATUSES.includes(r.status) && r.dueAt < now, requiresApproval: r.requiresApproval,
  description: (r.description ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160), assignee: r.assignee, assignedBy: r.task.createdBy, project: r.task.project,
});

const PRIO = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3 } as const;
const byUrgency = (a: Row, b: Row) => a.dueAt.getTime() - b.dueAt.getTime() || PRIO[a.priority] - PRIO[b.priority];

export async function myDay(access: Access, now = new Date()) {
  await access.init();
  const me = access.actor.id;
  const today = todayISO(now);
  const { start: dayStart, end: dayEnd } = dayBounds(today);
  const weekAgo = dayBounds(addDaysISO(today, -6)).start;
  const vis = await access.visibleInstanceWhere();
  const role = access.hierarchyRole();

  // ---- my own work ---------------------------------------------------------------------------------------
  const mine = await prisma.taskInstance.findMany({
    where: { AND: [{ assigneeId: me }, notFuture(today), { OR: [{ status: { in: [...OPEN_STATUSES, 'PENDING_REVIEW'] } }, { completedAt: { gte: dayStart } }] }] },
    select, orderBy: [{ dueAt: 'asc' }, { id: 'asc' }], take: 300,
  });
  const open = mine.filter((r) => OPEN_STATUSES.includes(r.status)).sort(byUrgency);
  const my = {
    overdue: open.filter((r) => r.dueAt < now),
    today: open.filter((r) => r.dueAt >= now && r.dueAt < dayEnd),
    inProgress: open.filter((r) => r.status === 'IN_PROGRESS' && r.dueAt >= dayEnd),
    upcoming: open.filter((r) => r.status !== 'IN_PROGRESS' && r.dueAt >= dayEnd).slice(0, 8),
    awaitingApproval: mine.filter((r) => r.status === 'PENDING_REVIEW'),
    doneToday: mine.filter((r) => DONE.includes(r.status) && r.completedAt && r.completedAt >= dayStart),
  };
  const counts = {
    open: open.length, overdue: my.overdue.length, dueToday: my.today.length, inProgress: open.filter((r) => r.status === 'IN_PROGRESS').length,
    awaitingApproval: my.awaitingApproval.length, doneToday: my.doneToday.length, upcoming: open.filter((r) => r.dueAt >= dayEnd).length,
  };

  // ---- approvals waiting for me ----------------------------------------------------------------------------
  const approvals = await prisma.taskInstance.findMany({
    where: { AND: [vis, await access.reviewableWhere(), { status: 'PENDING_REVIEW', assigneeId: { not: me } }] },
    select, orderBy: [{ completedAt: 'asc' }, { id: 'asc' }], take: 50,
  });

  // ---- team + projects (leads and managers) ------------------------------------------------------------------
  const managed = access.managedProjectIds();
  let team: { user: { id: number; name: string }; role: string; open: number; inProgress: number; overdue: number; review: number; doneWeek: number }[] = [];
  let teamCounts: { open: number; overdue: number; dueToday: number; inProgress: number; review: number; doneToday: number } | null = null;
  let projects: { id: number; name: string; icon: string; color: string; myRole: string; total: number; done: number; inProgress: number; review: number; overdue: number; members: number }[] = [];
  if (managed.length) {
    const ps = await prisma.project.findMany({
      where: { id: { in: managed }, archived: false },
      select: { id: true, name: true, icon: true, color: true, ownerId: true, members: { select: { userId: true, role: true, user: { select: { id: true, name: true, isActive: true } } } } },
      orderBy: { createdAt: 'asc' },
    });
    const rows = await prisma.taskInstance.findMany({
      where: { AND: [vis, { task: { projectId: { in: ps.map((p) => p.id) }, state: 'ACTIVE' } }, notFuture(today), { status: { notIn: ['CANCELLED', 'SKIPPED'] } }] },
      select: { status: true, dueAt: true, completedAt: true, assigneeId: true, task: { select: { projectId: true } } },
    });
    // Whole-team picture for leads / managers (everything they can see in their projects, their own work included).
    teamCounts = {
      open: rows.filter((r) => OPEN_STATUSES.includes(r.status)).length,
      overdue: rows.filter((r) => OPEN_STATUSES.includes(r.status) && r.dueAt < now).length,
      dueToday: rows.filter((r) => OPEN_STATUSES.includes(r.status) && r.dueAt >= now && r.dueAt < dayEnd).length,
      inProgress: rows.filter((r) => r.status === 'IN_PROGRESS').length,
      review: rows.filter((r) => r.status === 'PENDING_REVIEW').length,
      doneToday: rows.filter((r) => DONE.includes(r.status) && r.completedAt && r.completedAt >= dayStart).length,
    };
    projects = ps.map((p) => {
      const pr = rows.filter((r) => r.task.projectId === p.id);
      return {
        id: p.id, name: p.name, icon: p.icon, color: p.color, myRole: access.projectRole(p.id) ?? 'OWNER', members: p.members.length + 1,
        total: pr.length, done: pr.filter((r) => DONE.includes(r.status)).length, inProgress: pr.filter((r) => r.status === 'IN_PROGRESS').length,
        review: pr.filter((r) => r.status === 'PENDING_REVIEW').length, overdue: pr.filter((r) => OPEN_STATUSES.includes(r.status) && r.dueAt < now).length,
      };
    });
    // People below me: everyone in projects I own; Team Members in projects I lead.
    const people = new Map<number, { user: { id: number; name: string }; role: string }>();
    for (const p of ps) {
      const mineRole = access.projectRole(p.id);
      for (const m of p.members) {
        if (m.userId === me || !m.user.isActive) continue;
        if (mineRole === 'OWNER' || access.isSuper || m.role === 'MEMBER') {
          const cur = people.get(m.userId);
          if (!cur || m.role === 'LEAD') people.set(m.userId, { user: { id: m.user.id, name: m.user.name }, role: m.role === 'LEAD' ? 'TL' : 'TME' });
        }
      }
    }
    team = [...people.values()].map((p) => {
      const r = rows.filter((x) => x.assigneeId === p.user.id);
      return {
        ...p, open: r.filter((x) => OPEN_STATUSES.includes(x.status)).length, inProgress: r.filter((x) => x.status === 'IN_PROGRESS').length,
        overdue: r.filter((x) => OPEN_STATUSES.includes(x.status) && x.dueAt < now).length, review: r.filter((x) => x.status === 'PENDING_REVIEW').length,
        doneWeek: r.filter((x) => DONE.includes(x.status) && x.completedAt && x.completedAt >= weekAgo).length,
      };
    }).sort((a, b) => (a.role === b.role ? 0 : a.role === 'TL' ? -1 : 1) || b.overdue - a.overdue || b.open - a.open || a.user.name.localeCompare(b.user.name));
  }

  // ---- recent activity (hierarchy-scoped through instance visibility) ---------------------------------------
  const history = await prisma.statusHistory.findMany({
    where: { instance: vis },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 25,
    select: {
      id: true, fromStatus: true, toStatus: true, remarks: true, createdAt: true,
      actor: { select: { id: true, name: true } },
      instance: { select: { id: true, title: true, assignee: { select: { id: true, name: true } }, task: { select: { project: { select: { id: true, name: true } } } } } },
    },
  });
  const activity = history.map((h) => ({
    id: h.id, at: h.createdAt, from: h.fromStatus, to: h.toStatus, remarks: h.remarks, actor: h.actor,
    instance: { id: h.instance.id, code: instanceCode(h.instance.id), title: h.instance.title, assignee: h.instance.assignee, project: h.instance.task.project },
  }));

  const c = (rs: Row[]) => rs.map((r) => card(r, now));
  return {
    role, today, counts, teamCounts,
    my: { overdue: c(my.overdue), today: c(my.today), inProgress: c(my.inProgress), upcoming: c(my.upcoming), awaitingApproval: c(my.awaitingApproval), doneToday: c(my.doneToday) },
    approvals: c(approvals), team, projects, activity,
  };
}
