/**
 * Instance listing. Every query is `AND(visibility, view, filters)` - visibility (who may see what) is
 * always applied first and can never be loosened by a filter or a view.
 */
import type { Prisma } from '@prisma/client';
import type { InstanceStatus } from '../lib/enums';
import { prisma, ci, IS_MSSQL } from '../lib/db';
import { parseCode } from '../lib/ids';
import { dayBounds, todayISO, toUtc } from '../lib/time';
import { Access } from './permissions';
import { availableActions, instanceInclude, OPEN_STATUSES, peersLoader, serializeInstance } from './workflow';

export const VIEWS = [
  'my-day', 'important', 'planned', 'assigned-to-me', 'assigned-by-me', 'in-progress', 'pending-review', 'completed', 'disposed', 'team', 'all',
] as const;
export type View = (typeof VIEWS)[number];

export interface ListQuery {
  view?: View;
  scope?: 'mine' | 'all';
  q?: string;
  status?: string[];
  priority?: string[];
  departmentId?: number;
  createdById?: number;
  assigneeId?: number;
  seriesId?: number;
  taskId?: number;
  projectId?: number;
  from?: string; // due on/after (org-tz date)
  to?: string; // due on/before
  overdue?: boolean;
  /** Finished on this date (org timezone). */
  doneOn?: string;
  sort?: 'dueAt' | 'priority' | 'createdAt' | 'status' | 'title';
  order?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
}

const REVIEWISH: InstanceStatus[] = [...OPEN_STATUSES, 'PENDING_REVIEW'];
/** How far along a copy is (lower = further behind). */
const STAGE: Partial<Record<InstanceStatus, number>> = { ASSIGNED: 0, RETURNED: 0, REOPENED: 0, IN_PROGRESS: 1, PENDING_REVIEW: 2 };

/** Recurring occurrences whose day hasn't come yet are hidden from "to-do" lists (they appear in Planned/Recurring). */
const notFuture = (today: string): Prisma.TaskInstanceWhereInput => ({ OR: [{ seriesId: null }, { scheduledDate: { lte: today } }] });

export async function viewWhere(access: Access, view: View, scope: 'mine' | 'all' = 'mine', now = new Date()): Promise<Prisma.TaskInstanceWhereInput> {
  const me = access.actor.id;
  const today = todayISO(now);
  const { end: dayEnd } = dayBounds(today);
  switch (view) {
    case 'my-day':
      return { assigneeId: me, status: { in: OPEN_STATUSES }, startAt: { lt: dayEnd } };
    case 'important':
      return { assigneeId: me, status: { in: OPEN_STATUSES }, priority: { in: ['HIGH', 'CRITICAL'] }, AND: [notFuture(today)] };
    case 'planned':
      return { assigneeId: me, status: { in: OPEN_STATUSES }, dueAt: { gte: now } };
    case 'assigned-to-me':
      return { assigneeId: me, status: { in: REVIEWISH }, AND: [notFuture(today)] };
    case 'assigned-by-me': {
      // The assigner also sees each recurring assignment's next upcoming occurrence, so a series that starts later isn't invisible.
      const next = await prisma.taskInstance.findMany({
        where: { task: { createdById: me }, seriesId: { not: null }, scheduledDate: { gt: today }, status: { in: OPEN_STATUSES } },
        orderBy: [{ scheduledDate: 'asc' }, { id: 'asc' }],
        distinct: ['seriesId', 'assigneeId'],
        select: { id: true },
      });
      // A one-time task given to several people is ONE row here: the copy that is furthest behind stands for the task
      // (so it only reads "Under review" once everybody has submitted). Each person's copy stays reachable from it.
      const oneTime = await prisma.taskInstance.findMany({
        where: { task: { createdById: me }, seriesId: null, sharedGroup: null, status: { in: REVIEWISH } },
        select: { id: true, taskId: true, status: true }, orderBy: { id: 'asc' },
      });
      const rep = new Map<number, { id: number; rank: number }>();
      for (const r of oneTime) {
        const rank = STAGE[r.status] ?? 0;
        const cur = rep.get(r.taskId);
        if (!cur || rank < cur.rank) rep.set(r.taskId, { id: r.id, rank });
      }
      const keep = new Set([...rep.values()].map((x) => x.id));
      const hide = oneTime.filter((r) => !keep.has(r.id)).map((r) => r.id);
      return {
        task: { createdById: me }, status: { in: REVIEWISH },
        AND: [{ OR: [notFuture(today), { id: { in: next.map((n) => n.id) } }] }, ...(hide.length ? [{ id: { notIn: hide } }] : [])],
      };
    }
    case 'in-progress':
      return { assigneeId: me, status: 'IN_PROGRESS' };
    case 'pending-review':
      // Submissions this person approves: their own assignments, and (in projects) Team Member work for a lead,
      // everything for the owner. Nobody reviews their own work.
      // A copy of a multi-person one-time task waits until every co-assignee has finished their part.
      return {
        status: 'PENDING_REVIEW',
        AND: [
          await access.reviewableWhere(), { NOT: { assigneeId: me, task: { createdById: { not: me } } } },
          { OR: [{ seriesId: { not: null } }, { sharedGroup: { not: null } }, { task: { instances: { none: { seriesId: null, status: { in: OPEN_STATUSES } } } } }] },
        ],
      };
    case 'completed':
      return scope === 'all' ? { status: { in: ['COMPLETED', 'APPROVED'] } } : { assigneeId: me, status: { in: ['COMPLETED', 'APPROVED'] } };
    case 'disposed':
      return scope === 'all' ? { status: 'DISPOSED' } : { status: 'DISPOSED', OR: [{ assigneeId: me }, { task: { createdById: me } }] };
    case 'team':
      return { assigneeId: { not: me }, status: { in: REVIEWISH }, AND: [notFuture(today), await access.managedWhere()] };
    default:
      return {};
  }
}

export function buildFilters(q: ListQuery, now = new Date()): Prisma.TaskInstanceWhereInput[] {
  const and: Prisma.TaskInstanceWhereInput[] = [];
  if (q.status?.length) and.push({ status: { in: q.status as InstanceStatus[] } });
  if (q.priority?.length) and.push({ priority: { in: q.priority as any } });
  if (q.departmentId) and.push({ task: { departmentId: q.departmentId } });
  if (q.createdById) and.push({ task: { createdById: q.createdById } });
  if (q.assigneeId) and.push({ assigneeId: q.assigneeId });
  if (q.seriesId) and.push({ seriesId: q.seriesId });
  if (q.taskId) and.push({ taskId: q.taskId });
  if (q.projectId) and.push({ task: { projectId: q.projectId } });
  if (q.from) and.push({ dueAt: { gte: toUtc(q.from, '00:00') } });
  if (q.to) and.push({ dueAt: { lte: toUtc(q.to, '23:59') } });
  if (q.overdue) and.push({ status: { in: OPEN_STATUSES }, dueAt: { lt: now } });
  if (q.doneOn) {
    const { start, end } = dayBounds(q.doneOn);
    and.push({ status: { in: ['COMPLETED', 'APPROVED', 'DISPOSED'] }, completedAt: { gte: start, lt: end } });
  }
  const text = q.q?.trim();
  if (text) {
    const code = parseCode(text);
    const or: Prisma.TaskInstanceWhereInput[] = [
      { title: { contains: text, ...ci } },
      { description: { contains: text, ...ci } },
      { assignee: { name: { contains: text, ...ci } } },
      { task: { createdBy: { name: { contains: text, ...ci } } } },
    ];
    if (code) {
      if (code.kind !== 'task') or.push({ id: code.id });
      if (code.kind !== 'instance') or.push({ taskId: code.id });
    }
    and.push({ OR: or });
  }
  return and;
}

const ORDER = (sort: ListQuery['sort'], dir: 'asc' | 'desc'): Prisma.TaskInstanceOrderByWithRelationInput[] => {
  switch (sort) {
    case 'priority': return [{ priority: dir }, { dueAt: 'asc' }, { id: 'asc' }];
    case 'createdAt': return [{ createdAt: dir }, { id: dir }];
    case 'status': return [{ status: dir }, { dueAt: 'asc' }, { id: 'asc' }];
    case 'title': return [{ title: dir }, { id: 'asc' }];
    default: return [{ dueAt: dir }, { id: dir }];
  }
};

// Enum sort orders (the PostgreSQL enum declaration order). SQL Server stores these as text, where ORDER BY would be
// alphabetical (CRITICAL, HIGH, LOW, MEDIUM), so there we page through one value at a time in this order instead.
const ENUM_ORDER = {
  priority: ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'],
  status: ['ASSIGNED', 'IN_PROGRESS', 'PENDING_REVIEW', 'COMPLETED', 'APPROVED', 'RETURNED', 'REOPENED', 'DISPOSED', 'CANCELLED', 'SKIPPED'],
} as const;

async function pageByEnum(field: keyof typeof ENUM_ORDER, dir: 'asc' | 'desc', where: Prisma.TaskInstanceWhereInput, skip: number, take: number) {
  const values = dir === 'asc' ? [...ENUM_ORDER[field]] : [...ENUM_ORDER[field]].reverse();
  const bucket = (v: string): Prisma.TaskInstanceWhereInput => ({ AND: [where, { [field]: v }] });
  const counts = await Promise.all(values.map((v) => prisma.taskInstance.count({ where: bucket(v) })));
  const rows: Awaited<ReturnType<typeof prisma.taskInstance.findMany<{ include: typeof instanceInclude }>>> = [];
  let offset = skip;
  for (let k = 0; k < values.length && rows.length < take; k++) {
    if (offset >= counts[k]) { offset -= counts[k]; continue; }
    rows.push(...(await prisma.taskInstance.findMany({
      where: bucket(values[k]), include: instanceInclude, orderBy: [{ dueAt: 'asc' }, { id: 'asc' }], skip: offset, take: take - rows.length,
    })));
    offset = 0;
  }
  return { total: counts.reduce((a, b) => a + b, 0), rows };
}

export async function listInstances(access: Access, q: ListQuery, now = new Date()) {
  const view = q.view ?? 'all';
  const page = Math.max(1, q.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, q.pageSize ?? 25));
  const base: Prisma.TaskInstanceWhereInput = {
    AND: [await access.visibleInstanceWhere(), await viewWhere(access, view, q.scope, now), ...buildFilters(q, now)],
  };
  // A task given to several people is ONE row (the copy furthest behind stands for it), listing everyone - one-time and
  // recurring alike (#14259, #14282). Pending review keeps one row per submission: each person's work is approved on its own.
  const team = view !== 'pending-review' ? await teamGroups(base) : null;
  const where: Prisma.TaskInstanceWhereInput = team?.hide.length ? { AND: [base, { id: { notIn: team.hide } }] } : base;
  const finish = async (rows: Parameters<typeof serializeInstance>[0][]) => {
    const items = await serializeRows(access, rows, now);
    return team ? items.map((it) => (team.grouped(it.id) ? { ...it, peers: team.matesOf(it.id) } : it)) : items;
  };
  const defaultSort = view === 'completed' || view === 'disposed' ? 'desc' : 'asc';
  if (IS_MSSQL && (q.sort === 'priority' || q.sort === 'status')) {
    const { total, rows } = await pageByEnum(q.sort, q.order ?? defaultSort, where, (page - 1) * pageSize, pageSize);
    const items = await finish(rows);
    return { items, total, page, pageSize, pages: Math.max(1, Math.ceil(total / pageSize)) };
  }
  const [total, rows] = await Promise.all([
    prisma.taskInstance.count({ where }),
    prisma.taskInstance.findMany({
      where,
      include: instanceInclude,
      orderBy: ORDER(q.sort, q.order ?? defaultSort),
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
  ]);
  const items = await finish(rows);
  return { items, total, page, pageSize, pages: Math.max(1, Math.ceil(total / pageSize)) };
}

/** Sidebar badge counts. */
export async function viewCounts(access: Access, now = new Date()) {
  const vis = await access.visibleInstanceWhere();
  const count = async (view: View, extra?: Prisma.TaskInstanceWhereInput) =>
    prisma.taskInstance.count({ where: { AND: [vis, await viewWhere(access, view, 'mine', now), ...(extra ? [extra] : [])] } });
  const { start: dayStart, end: dayEnd } = dayBounds(todayISO(now));
  const [myDay, assignedToMe, pendingReview, inProgress, overdue, important, dueToday, doneToday] = await Promise.all([
    count('my-day'),
    count('assigned-to-me'),
    count('pending-review'),
    count('in-progress'),
    count('assigned-to-me', { status: { in: OPEN_STATUSES }, dueAt: { lt: now } }),
    count('important'),
    // "Today at a glance" on My Day: open work due later today, and my work finished today.
    count('my-day', { dueAt: { gte: now, lt: dayEnd } }),
    prisma.taskInstance.count({ where: { AND: [vis, { assigneeId: access.actor.id, completedAt: { gte: dayStart, lt: dayEnd } }] } }),
  ]);
  return { myDay, assignedToMe, pendingReview, inProgress, overdue, important, dueToday, doneToday };
}

/** List rows: the instance, what this person may do with it, and its co-assignees (multi-person one-time tasks). */
/**
 * Group the rows a list would show by "the same piece of work for several people": a one-time task's copies, a shared
 * group, or one day's occurrence of a recurring task. One representative per group (least advanced, then oldest) is
 * kept; `matesOf` gives the others so the row can name everyone.
 */
async function teamGroups(where: Prisma.TaskInstanceWhereInput) {
  const rows = await prisma.taskInstance.findMany({
    where, orderBy: { id: 'asc' },
    select: { id: true, taskId: true, seriesId: true, scheduledDate: true, sharedGroup: true, status: true, completedAt: true, assignee: { select: { id: true, name: true } } },
  });
  const keyOf = (r: (typeof rows)[number]) => (r.seriesId != null ? `s${r.seriesId}|${r.scheduledDate}` : r.sharedGroup ? `g${r.sharedGroup}` : `t${r.taskId}`);
  const groups = new Map<string, typeof rows>();
  for (const r of rows) groups.set(keyOf(r), [...(groups.get(keyOf(r)) ?? []), r]);
  const hide: number[] = [];
  const mates = new Map<number, { id: number; status: InstanceStatus; completedAt: Date | null; assignee: { id: number; name: string } }[]>();
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    const rep = g.reduce((best, r) => ((STAGE[r.status] ?? 0) < (STAGE[best.status] ?? 0) ? r : best), g[0]!);
    hide.push(...g.filter((r) => r.id !== rep.id).map((r) => r.id));
    mates.set(rep.id, g.filter((r) => r.id !== rep.id).map((r) => ({ id: r.id, status: r.status, completedAt: r.completedAt, assignee: r.assignee })));
  }
  return { hide, grouped: (id: number) => mates.has(id), matesOf: (id: number) => mates.get(id) ?? [] };
}

async function serializeRows(access: Access, rows: Parameters<typeof serializeInstance>[0][], now: Date) {
  const peers = await peersLoader(access, rows);
  return Promise.all(rows.map(async (r) => ({ ...serializeInstance(r, now), ...peers(r), actions: await availableActions(access, r) })));
}
