/**
 * Role-specific dashboards. Everything is an aggregate over real TaskInstance rows - there are no
 * placeholder numbers anywhere. Scope follows the same visibility rules as the lists.
 */
import { Prisma } from '@prisma/client';
import type { InstanceStatus } from '../lib/enums';
import { prisma } from '../lib/db';
import { instanceCode } from '../lib/ids';
import { addDaysISO, dateInTz, dayBounds, orgTz, todayISO, toUtc } from '../lib/time';
import { Access } from './permissions';
import { OPEN_STATUSES } from './workflow';

export const DONE: InstanceStatus[] = ['PENDING_REVIEW', 'COMPLETED', 'APPROVED', 'DISPOSED'];
const COUNTED: InstanceStatus[] = ['ASSIGNED', 'IN_PROGRESS', 'PENDING_REVIEW', 'COMPLETED', 'APPROVED', 'RETURNED', 'REOPENED', 'DISPOSED'];

export interface DashFilters { from?: string; to?: string; departmentId?: number }

const light = (i: { id: number; title: string; dueAt: Date; priority: string; status: string; assignee?: { id: number; name: string } | null; scheduledDate?: string; seriesId?: number | null }) => ({
  id: i.id, code: instanceCode(i.id), title: i.title, dueAt: i.dueAt, priority: i.priority, status: i.status, assignee: i.assignee ?? undefined, scheduledDate: i.scheduledDate, recurring: !!i.seriesId,
});
const sel = { id: true, title: true, dueAt: true, priority: true, status: true, scheduledDate: true, seriesId: true, assignee: { select: { id: true, name: true } } } as const;

const pct = (n: number, d: number) => (d ? Math.round((n / d) * 1000) / 10 : null);

// ---- Employee --------------------------------------------------------------------------------------------

export async function employeeDashboard(access: Access, now = new Date()) {
  const me = access.actor.id;
  const today = todayISO(now);
  const { start, end } = dayBounds(today);
  const weekEnd = dayBounds(addDaysISO(today, 7)).start;
  const mineOpen: Prisma.TaskInstanceWhereInput = { assigneeId: me, status: { in: OPEN_STATUSES } };
  const [dueToday, upcoming, overdue, inProgress, awaitingReview, recent, todaysRecurring, dueTodayCount, upcomingCount, overdueCount] = await Promise.all([
    prisma.taskInstance.findMany({ where: { ...mineOpen, dueAt: { gte: start, lt: end } }, select: sel, orderBy: { dueAt: 'asc' }, take: 10 }),
    prisma.taskInstance.findMany({ where: { ...mineOpen, dueAt: { gte: end, lt: weekEnd } }, select: sel, orderBy: { dueAt: 'asc' }, take: 10 }),
    prisma.taskInstance.findMany({ where: { ...mineOpen, dueAt: { lt: now } }, select: sel, orderBy: { dueAt: 'asc' }, take: 10 }),
    prisma.taskInstance.findMany({ where: { assigneeId: me, status: 'IN_PROGRESS' }, select: sel, orderBy: { dueAt: 'asc' }, take: 10 }),
    prisma.taskInstance.findMany({ where: { assigneeId: me, status: 'PENDING_REVIEW' }, select: sel, orderBy: { dueAt: 'asc' }, take: 10 }),
    prisma.taskInstance.findMany({ where: { assigneeId: me, status: { in: ['COMPLETED', 'APPROVED', 'DISPOSED'] } }, select: sel, orderBy: { completedAt: 'desc' }, take: 5 }),
    prisma.taskInstance.findMany({ where: { assigneeId: me, seriesId: { not: null }, scheduledDate: today, status: { notIn: ['CANCELLED', 'SKIPPED'] } }, select: sel, orderBy: { dueAt: 'asc' } }),
    prisma.taskInstance.count({ where: { ...mineOpen, dueAt: { gte: start, lt: end } } }),
    prisma.taskInstance.count({ where: { ...mineOpen, dueAt: { gte: end } } }),
    prisma.taskInstance.count({ where: { ...mineOpen, dueAt: { lt: now } } }),
  ]);
  return {
    kind: 'employee',
    counts: { dueToday: dueTodayCount, upcoming: upcomingCount, overdue: overdueCount, inProgress: inProgress.length, awaitingReview: awaitingReview.length },
    dueToday: dueToday.map(light), upcoming: upcoming.map(light), overdue: overdue.map(light), inProgress: inProgress.map(light), awaitingReview: awaitingReview.map(light),
    recentlyCompleted: recent.map(light), todaysRecurring: todaysRecurring.map(light),
  };
}

// ---- shared scope helpers -------------------------------------------------------------------------------

function window(f: DashFilters, now: Date) {
  const today = todayISO(now);
  const from = f.from ?? addDaysISO(today, -30);
  const to = f.to ?? addDaysISO(today, 30);
  return { from, to, gte: toUtc(from, '00:00'), lte: toUtc(to, '23:59') };
}

/** Scope = work the actor assigned (plus their own when includeSelf). Tasks are private to assigner + assignee, so a
 *  manager's team numbers cover only what THEY assigned. Super Administrator: everything. */
async function teamScope(access: Access, includeSelf: boolean): Promise<Prisma.TaskInstanceWhereInput> {
  if (access.isSuper) return {};
  const me = access.actor.id;
  return includeSelf ? { OR: [{ task: { createdById: me } }, { assigneeId: me }] } : { task: { createdById: me }, assigneeId: { not: me } };
}

/** Count timestamps per calendar day (YYYY-MM-DD in `zone`), sorted by day. */
function perDay(dates: Date[], zone: string): { d: string; n: number }[] {
  const m = new Map<string, number>();
  for (const d of dates) { const k = dateInTz(d, zone); m.set(k, (m.get(k) ?? 0) + 1); }
  return [...m.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([d, n]) => ({ d, n }));
}

// ---- Manager ---------------------------------------------------------------------------------------------

export async function managerDashboard(access: Access, f: DashFilters, now = new Date()) {
  const me = access.actor.id;
  const w = window(f, now);
  const today = todayISO(now);
  const { start, end } = dayBounds(today);
  const weekEnd = dayBounds(addDaysISO(today, 7)).start;
  const team = await teamScope(access, false);
  const dept: Prisma.TaskInstanceWhereInput = f.departmentId ? { task: { departmentId: f.departmentId } } : {};
  const inWindow: Prisma.TaskInstanceWhereInput = { dueAt: { gte: w.gte, lte: w.lte }, status: { in: COUNTED } };
  const scoped = (extra: Prisma.TaskInstanceWhereInput = {}): Prisma.TaskInstanceWhereInput => ({ AND: [team, dept, extra] });

  const [byMeGroups, pendingByEmp, overdueByEmp, awaiting, dueToday, dueWeek, windowTotal, windowDone, recTotal, recDone, recOnTime] = await Promise.all([
    prisma.taskInstance.groupBy({ by: ['status'], where: { AND: [{ task: { createdById: me } }, dept, inWindow] }, _count: { _all: true } }),
    // "pending" = work whose start time has arrived; future occurrences of a recurring task are scheduled, not pending
    prisma.taskInstance.groupBy({ by: ['assigneeId'], where: scoped({ status: { in: OPEN_STATUSES }, startAt: { lte: now } }), _count: { _all: true } }),
    prisma.taskInstance.groupBy({ by: ['assigneeId'], where: scoped({ status: { in: OPEN_STATUSES }, dueAt: { lt: now } }), _count: { _all: true } }),
    prisma.taskInstance.findMany({ where: scoped({ status: 'PENDING_REVIEW' }), select: sel, orderBy: { completedAt: 'asc' }, take: 10 }),
    prisma.taskInstance.count({ where: scoped({ status: { in: OPEN_STATUSES }, dueAt: { gte: start, lt: end } }) }),
    prisma.taskInstance.count({ where: scoped({ status: { in: OPEN_STATUSES }, dueAt: { gte: start, lt: weekEnd } }) }),
    prisma.taskInstance.count({ where: scoped(inWindow) }),
    prisma.taskInstance.count({ where: scoped({ ...inWindow, status: { in: DONE } }) }),
    prisma.taskInstance.count({ where: scoped({ seriesId: { not: null }, dueAt: { gte: w.gte, lte: now < w.lte ? now : w.lte }, status: { in: COUNTED } }) }),
    prisma.taskInstance.count({ where: scoped({ seriesId: { not: null }, dueAt: { gte: w.gte, lte: now < w.lte ? now : w.lte }, status: { in: DONE } }) }),
    // Recurring work finished on time (completedAt <= dueAt, a column-to-column comparison).
    prisma.taskInstance.count({
      where: scoped({ seriesId: { not: null }, completedAt: { not: null, lte: prisma.taskInstance.fields.dueAt }, dueAt: { gte: w.gte, lte: w.lte }, status: { in: ['PENDING_REVIEW', 'COMPLETED', 'APPROVED', 'DISPOSED'] } }),
    }),
  ]);

  const ids = [...new Set([...pendingByEmp.map((g) => g.assigneeId), ...overdueByEmp.map((g) => g.assigneeId)])];
  const names = new Map((await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  const overdueMap = new Map(overdueByEmp.map((g) => [g.assigneeId, g._count._all]));
  const byEmployee = pendingByEmp
    .map((g) => ({ userId: g.assigneeId, name: names.get(g.assigneeId) ?? '?', open: g._count._all, overdue: overdueMap.get(g.assigneeId) ?? 0 }))
    .sort((a, b) => b.overdue - a.overdue || b.open - a.open);

  return {
    kind: 'manager',
    window: { from: w.from, to: w.to },
    assignedByMe: Object.fromEntries(byMeGroups.map((g) => [g.status, g._count._all])),
    assignedByMeTotal: byMeGroups.reduce((s, g) => s + g._count._all, 0),
    byEmployee,
    awaitingApproval: awaiting.map(light),
    counts: { dueToday, dueThisWeek: dueWeek, overdue: byEmployee.reduce((s, e) => s + e.overdue, 0), awaitingApproval: awaiting.length },
    completionRate: pct(windowDone, windowTotal),
    recurringCompliance: { rate: pct(recDone, recTotal), due: recTotal, done: recDone, onTime: recOnTime },
  };
}

// ---- Administrator ---------------------------------------------------------------------------------------

export async function adminDashboard(access: Access, f: DashFilters, now = new Date()) {
  const w = window(f, now);
  const team = await teamScope(access, true);
    const dept: Prisma.TaskInstanceWhereInput = f.departmentId ? { task: { departmentId: f.departmentId } } : {};
  const base: Prisma.TaskInstanceWhereInput = { AND: [team, dept, { dueAt: { gte: w.gte, lte: w.lte } }] };
  const userWhere: Prisma.UserWhereInput = { isActive: true, ...(access.isSuper ? {} : { id: { in: [access.actor.id, ...(await access.descendants())] } }), ...(f.departmentId ? { departmentId: f.departmentId } : {}) };

  const tz = orgTz();

  const [activeUsers, byStatus, overdue, byAssignee, assignedTrend, completedTrend, recTotal, recDone, depts] = await Promise.all([
    prisma.user.count({ where: userWhere }),
    prisma.taskInstance.groupBy({ by: ['status'], where: base, _count: { _all: true } }),
    prisma.taskInstance.count({ where: { AND: [base, { status: { in: OPEN_STATUSES }, dueAt: { lt: now } }] } }),
    prisma.taskInstance.groupBy({ by: ['assigneeId', 'status'], where: base, _count: { _all: true } }),
    // Daily trends, bucketed by calendar day in the organisation time zone (works on any database).
    prisma.taskInstance.findMany({ where: { AND: [team, dept, { createdAt: { gte: w.gte, lte: w.lte } }] }, select: { createdAt: true } }).then((r) => perDay(r.map((x) => x.createdAt), tz)),
    prisma.taskInstance.findMany({ where: { AND: [team, dept, { completedAt: { not: null, gte: w.gte, lte: w.lte } }] }, select: { completedAt: true } }).then((r) => perDay(r.map((x) => x.completedAt!), tz)),
    prisma.taskInstance.count({ where: { AND: [team, dept, { seriesId: { not: null }, dueAt: { gte: w.gte, lte: now < w.lte ? now : w.lte }, status: { in: COUNTED } }] } }),
    prisma.taskInstance.count({ where: { AND: [team, dept, { seriesId: { not: null }, dueAt: { gte: w.gte, lte: now < w.lte ? now : w.lte }, status: { in: DONE } }] } }),
    prisma.department.findMany({ select: { id: true, name: true } }),
  ]);

  const status = Object.fromEntries(byStatus.map((g) => [g.status, g._count._all]));
  const total = byStatus.reduce((s, g) => s + g._count._all, 0);
  const sumOf = (...ss: string[]) => ss.reduce((s, k) => s + (status[k] ?? 0), 0);
  const done = DONE.reduce((s, k) => s + (status[k] ?? 0), 0);
  const considered = total - sumOf('CANCELLED', 'SKIPPED');

  // Workload per employee / per department (assignee's department)
  const userIds = [...new Set(byAssignee.map((g) => g.assigneeId))];
  const users = await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true, departmentId: true } });
  const uMap = new Map(users.map((u) => [u.id, u]));
  const deptName = new Map(depts.map((d) => [d.id, d.name]));
  const empRows = new Map<number, { userId: number; name: string; open: number; overdue: number; done: number; total: number }>();
  const deptRows = new Map<string, { department: string; open: number; done: number; total: number }>();
  for (const g of byAssignee) {
    const u = uMap.get(g.assigneeId);
    if (!u || g.status === 'CANCELLED' || g.status === 'SKIPPED') continue;
    const n = g._count._all;
    const isOpen = OPEN_STATUSES.includes(g.status);
    const isDone = DONE.includes(g.status);
    const e = empRows.get(u.id) ?? { userId: u.id, name: u.name, open: 0, overdue: 0, done: 0, total: 0 };
    e.total += n; if (isOpen) e.open += n; if (isDone) e.done += n;
    empRows.set(u.id, e);
    const dn = (u.departmentId && deptName.get(u.departmentId)) || 'Unassigned';
    const d = deptRows.get(dn) ?? { department: dn, open: 0, done: 0, total: 0 };
    d.total += n; if (isOpen) d.open += n; if (isDone) d.done += n;
    deptRows.set(dn, d);
  }
  if (empRows.size) {
    const od = await prisma.taskInstance.groupBy({ by: ['assigneeId'], where: { AND: [base, { status: { in: OPEN_STATUSES }, dueAt: { lt: now } }] }, _count: { _all: true } });
    for (const o of od) { const e = empRows.get(o.assigneeId); if (e) e.overdue = o._count._all; }
  }

  return {
    kind: 'admin',
    window: { from: w.from, to: w.to },
    totals: {
      activeUsers, tasks: total, open: sumOf('ASSIGNED', 'RETURNED', 'REOPENED'), inProgress: sumOf('IN_PROGRESS'), overdue,
      pendingReview: sumOf('PENDING_REVIEW'), completed: sumOf('COMPLETED', 'APPROVED'), disposed: sumOf('DISPOSED'), cancelled: sumOf('CANCELLED', 'SKIPPED'),
    },
    byStatus: status,
    completionRate: pct(done, considered),
    recurringCompliance: { rate: pct(recDone, recTotal), due: recTotal, done: recDone },
    employeeWorkload: [...empRows.values()].sort((a, b) => b.open - a.open).slice(0, 25),
    departmentWorkload: [...deptRows.values()].sort((a, b) => b.total - a.total),
    trends: {
      assigned: assignedTrend.map((r) => ({ date: r.d, count: Number(r.n) })),
      completed: completedTrend.map((r) => ({ date: r.d, count: Number(r.n) })),
    },
  };
}
