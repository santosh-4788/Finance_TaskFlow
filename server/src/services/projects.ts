/**
 * Projects & Tasks: projects, sub-tasks, "blocked by / is blocking" dependencies and the project insights
 * (weekly throughput by team, average delay by team, load per person).
 *
 * Privacy is unchanged by projects: a project is only a grouping. Inside a project every viewer still sees ONLY
 * the task instances `Access.visibleInstanceWhere()` allows (assigner + assignee, or Super Admin). Titles of
 * dependency tasks the viewer cannot see are never returned - they are reported as "Restricted task".
 */
import type { Prisma } from '@prisma/client';
import type { InstanceStatus, ProjectStatus } from '../lib/enums';
import { DateTime } from 'luxon';
import { audit } from '../lib/audit';
import { prisma, type Db, ci, hasTag } from '../lib/db';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { cleanText } from '../lib/html';
import { taskCode } from '../lib/ids';
import { isValidDate, orgTz, todayISO } from '../lib/time';
import { Access } from './permissions';
import { ruleOf } from './occurrences';
import { describeRule } from './recurrence';
import { worklogSummary } from './worklog';
import { availableActions, instanceInclude, OPEN_STATUSES, serializeInstance } from './workflow';

// Finance & Accounts icon set first; the older generic keys stay valid so existing projects keep their icon.
export const PROJECT_ICONS = ['ledger', 'rupee', 'invoice', 'calculator', 'bank', 'wallet', 'tax', 'audit', 'compliance', 'payroll', 'budget', 'cash', 'card', 'report', 'growth', 'spreadsheet', 'closing', 'vault',
  'folder', 'rocket', 'megaphone', 'flask', 'target', 'briefcase', 'code', 'palette', 'chart', 'users'] as const;
export const PROJECT_COLORS = ['blue', 'green', 'orange', 'red', 'purple', 'pink', 'teal', 'gray'] as const;

export const DONE_STATUSES: InstanceStatus[] = ['COMPLETED', 'APPROVED', 'DISPOSED'];
export const CLOSED_STATUSES: InstanceStatus[] = ['CANCELLED', 'SKIPPED'];
export type StatusGroup = 'TODO' | 'IN_PROGRESS' | 'REVIEW' | 'DONE' | 'CLOSED';
export const statusGroup = (s: InstanceStatus): StatusGroup =>
  s === 'IN_PROGRESS' ? 'IN_PROGRESS' : s === 'PENDING_REVIEW' ? 'REVIEW' : DONE_STATUSES.includes(s) ? 'DONE' : CLOSED_STATUSES.includes(s) ? 'CLOSED' : 'TODO';

const DAY = 86_400_000;
/** Recurring occurrences whose day hasn't come yet would flood a project; only today's and past ones are shown. */
const notFuture = (today: string): Prisma.TaskInstanceWhereInput => ({ OR: [{ seriesId: null }, { scheduledDate: { lte: today } }] });

// ---------------------------------------------------------------------------------------------------------------
// Visibility / permissions

export function projectVisibleWhere(access: Access): Prisma.ProjectWhereInput {
  if (access.isSuper) return {};
  const me = access.actor.id;
  return {
    OR: [
      { ownerId: me },
      { members: { some: { userId: me } } },
      { tasks: { some: { state: 'ACTIVE', isActive: true, OR: [{ createdById: me }, { assignees: { some: { userId: me } } }] } } },
    ],
  };
}

/** Tasks (definitions) the actor may see: created by them, active and assigned to them, or below them in a project (see Access). */
export function visibleTaskWhere(access: Access): Prisma.TaskWhereInput {
  if (access.isSuper) return {};
  const me = access.actor.id;
  return { OR: [{ createdById: me }, { state: { not: 'DRAFT' }, assignees: { some: { userId: me } } }, ...access.hierarchyTaskWhere()] };
}

type ProjectRef = { id: number; ownerId: number; members: { userId: number; role?: string }[] };
/** Change settings / members / delete: the owner (Team Manager) or a super admin. Leads never. */
export const canManageProject = (access: Access, p: ProjectRef) => access.isSuper || p.ownerId === access.actor.id;
/** May add tasks to the project: the owner (TM), a lead (TL) or a super admin. Team Members never. */
export const canContribute = (access: Access, p: ProjectRef) =>
  access.isSuper || p.ownerId === access.actor.id || p.members.some((m) => m.userId === access.actor.id && m.role === 'LEAD');
const roleIn = (p: { ownerId: number; members: { userId: number; role: string }[] }, uid: number): 'OWNER' | 'LEAD' | 'MEMBER' | null =>
  p.ownerId === uid ? 'OWNER' : ((p.members.find((m) => m.userId === uid)?.role as 'LEAD' | 'MEMBER' | undefined) ?? null);

async function loadProject(db: Db, access: Access, projectId: number) {
  const p = await db.project.findFirst({ where: { AND: [{ id: projectId }, projectVisibleWhere(access)] }, include: { members: true } });
  if (!p) throw notFound('Project not found');
  return p;
}

/** Validates a project / parent choice for a task. Returns the effective projectId (a sub-task inherits its parent's). */
export async function checkTaskPlacement(db: Db, access: Access, projectId: number | null | undefined, parentId: number | null | undefined, selfId?: number) {
  let pid = projectId ?? null;
  if (parentId != null) {
    if (selfId && parentId === selfId) throw badRequest('A task cannot be its own parent');
    const parent = await db.task.findFirst({ where: { AND: [{ id: parentId }, visibleTaskWhere(access)] }, select: { id: true, projectId: true, parentId: true } });
    if (!parent) throw badRequest('Parent task not found');
    if (pid == null) pid = parent.projectId;
    if (parent.projectId !== pid) throw badRequest('A sub-task must be in the same project as its parent');
    if (parent.parentId != null) throw badRequest('Sub-tasks can only be one level deep');
    if (selfId && (await db.task.count({ where: { parentId: selfId } }))) throw badRequest('A task that has sub-tasks cannot itself become a sub-task');
  }
  if (pid != null) {
    const p = await db.project.findUnique({ where: { id: pid }, include: { members: true } });
    if (!p) throw badRequest('Unknown project');
    if (p.archived) throw badRequest('This project is archived');
    if (!canContribute(access, p)) throw forbidden('Only the project owner or a team leader can add tasks to this project');
  }
  return pid;
}

// ---------------------------------------------------------------------------------------------------------------
// Projects CRUD

export interface ProjectInput {
  name?: string;
  icon?: string;
  color?: string;
  description?: string;
  status?: ProjectStatus;
  startDate?: string | null;
  endDate?: string | null;
  memberIds?: number[];
  /** Subset of memberIds who are Team Leaders (co-owners). */
  leadIds?: number[];
  archived?: boolean;
}

async function normaliseProject(access: Access, input: ProjectInput, current?: { startDate: string | null; endDate: string | null }) {
  const data: Prisma.ProjectUncheckedUpdateInput = {};
  if (input.name !== undefined) {
    const n = cleanText(input.name).slice(0, 120);
    if (!n) throw badRequest('Project name is required');
    data.name = n;
  }
  if (input.icon !== undefined) {
    if (!(PROJECT_ICONS as readonly string[]).includes(input.icon)) throw badRequest('Unknown icon');
    data.icon = input.icon;
  }
  if (input.color !== undefined) {
    if (!(PROJECT_COLORS as readonly string[]).includes(input.color)) throw badRequest('Unknown colour');
    data.color = input.color;
  }
  if (input.description !== undefined) data.description = cleanText(input.description).slice(0, 2000);
  if (input.status !== undefined) data.status = input.status;
  if (input.archived !== undefined) data.archived = input.archived;
  for (const k of ['startDate', 'endDate'] as const) {
    const v = input[k];
    if (v !== undefined) {
      if (v !== null && !isValidDate(v)) throw badRequest(`${k === 'startDate' ? 'Start' : 'End'} date is invalid`);
      data[k] = v;
    }
  }
  const s = (data.startDate as string | null | undefined) !== undefined ? (data.startDate as string | null) : current?.startDate ?? null;
  const e = (data.endDate as string | null | undefined) !== undefined ? (data.endDate as string | null) : current?.endDate ?? null;
  if (s && e && e < s) throw badRequest('End date must be on or after the start date');

  let memberIds: number[] | undefined;
  const leadIds = new Set(input.leadIds ?? []);
  if (input.memberIds) {
    memberIds = [...new Set(input.memberIds)];
    if (memberIds.length > 100) throw badRequest('Too many members (max 100)');
    const users = await prisma.user.findMany({ where: { id: { in: memberIds } } });
    for (const uid of memberIds) {
      const u = users.find((x) => x.id === uid);
      if (!u) throw badRequest(`User ${uid} does not exist`);
      // Members are people the owner could hand work to (their reporting line / department rules).
      if (!(await access.canAssignTo(u))) throw forbidden(`You cannot add ${u.name} to a project`);
    }
  }
  for (const l of leadIds) if (!memberIds?.includes(l)) throw badRequest('A team leader must also be a project member');
  return { data, memberIds, leadIds };
}

export async function createProject(access: Access, input: ProjectInput, ip?: string | null) {
  if (!access.canCreateProjects()) throw forbidden('Only a Team Manager can create projects');
  if (!input.name) throw badRequest('Project name is required');
  const { data, memberIds, leadIds } = await normaliseProject(access, input);
  return prisma.$transaction(async (tx) => {
    const p = await tx.project.create({ data: { ...(data as Prisma.ProjectUncheckedCreateInput), name: data.name as string, ownerId: access.actor.id } });
    const ids = (memberIds ?? []).filter((x) => x !== access.actor.id);
    if (ids.length) await tx.projectMember.createMany({ data: ids.map((userId) => ({ projectId: p.id, userId, role: leadIds.has(userId) ? ('LEAD' as const) : ('MEMBER' as const) })) });
    await audit(tx, access.actor.id, 'project.create', 'Project', p.id, { name: p.name, members: ids, leads: [...leadIds] }, ip);
    return p.id;
  });
}

export async function updateProject(access: Access, projectId: number, input: ProjectInput, ip?: string | null) {
  const p = await loadProject(prisma, access, projectId);
  if (!canManageProject(access, p)) throw forbidden('Only the project owner can change it');
  const { data, memberIds, leadIds } = await normaliseProject(access, input, p);
  await prisma.$transaction(async (tx) => {
    if (Object.keys(data).length) await tx.project.update({ where: { id: projectId }, data });
    if (memberIds) {
      await tx.projectMember.deleteMany({ where: { projectId } });
      const ids = memberIds.filter((x) => x !== p.ownerId);
      if (ids.length) await tx.projectMember.createMany({ data: ids.map((userId) => ({ projectId, userId, role: leadIds.has(userId) ? ('LEAD' as const) : ('MEMBER' as const) })) });
    }
    await audit(tx, access.actor.id, 'project.update', 'Project', projectId, { changed: Object.keys(input) }, ip);
  });
}

/** Soft delete: the project stays with isActive = false. It never deletes work: its tasks simply become "no project". */
export async function deleteProject(access: Access, projectId: number, ip?: string | null) {
  const p = await loadProject(prisma, access, projectId);
  if (!canManageProject(access, p)) throw forbidden('Only the project owner can delete it');
  await prisma.$transaction(async (tx) => {
    const taskIds = (await tx.task.findMany({ where: { projectId, isActive: undefined } /* include deleted */, select: { id: true } })).map((t) => t.id);
    await tx.task.updateMany({ where: { projectId }, data: { projectId: null } });
    await tx.project.update({ where: { id: projectId }, data: { isActive: false, deletedAt: new Date(), deletedById: access.actor.id } });
    await audit(tx, access.actor.id, 'project.delete', 'Project', projectId, { name: p.name, detachedTasks: taskIds.length, taskIds }, ip);
  });
}

const userLite = { select: { id: true, name: true } } as const;

export async function listProjects(access: Access, opts: { includeArchived?: boolean; contributable?: boolean } = {}, now = new Date()) {
  const projects = await prisma.project.findMany({
    where: { AND: [projectVisibleWhere(access), opts.includeArchived ? {} : { archived: false }] },
    include: { owner: userLite, members: { include: { user: userLite } } },
    orderBy: [{ archived: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
  });
  const rows = await prisma.taskInstance.findMany({
    where: { AND: [await access.visibleInstanceWhere(), { task: { projectId: { in: projects.map((p) => p.id) }, state: 'ACTIVE' } }, notFuture(todayISO(now))] },
    select: { status: true, dueAt: true, task: { select: { projectId: true } } },
  });
  const stats = new Map<number, { total: number; done: number; inProgress: number; overdue: number }>();
  for (const r of rows) {
    const g = statusGroup(r.status);
    if (g === 'CLOSED') continue;
    const s = stats.get(r.task.projectId!) ?? { total: 0, done: 0, inProgress: 0, overdue: 0 };
    s.total++;
    if (g === 'DONE') s.done++;
    if (g === 'IN_PROGRESS') s.inProgress++;
    if (OPEN_STATUSES.includes(r.status) && r.dueAt < now) s.overdue++;
    stats.set(r.task.projectId!, s);
  }
  return projects
    .map((p) => ({
      id: p.id, name: p.name, icon: p.icon, color: p.color, description: p.description, status: p.status, startDate: p.startDate, endDate: p.endDate,
      archived: p.archived, createdAt: p.createdAt, owner: p.owner, members: p.members.map((m) => ({ ...m.user, role: m.role })),
      stats: stats.get(p.id) ?? { total: 0, done: 0, inProgress: 0, overdue: 0 },
      myRole: access.isSuper && !roleIn(p, access.actor.id) ? ('OWNER' as const) : roleIn(p, access.actor.id),
      canManage: canManageProject(access, p), canContribute: !p.archived && canContribute(access, p), canDelete: canManageProject(access, p),
    }))
    .filter((p) => !opts.contributable || p.canContribute);
}

// ---------------------------------------------------------------------------------------------------------------
// Project task rows (By project / Board / All views)

export interface ProjectTaskQuery {
  projectId?: number;
  q?: string;
  assigneeId?: number;
  priority?: string[];
  tag?: string;
  group?: StatusGroup[];
  includeClosed?: boolean;
}

/** Dependency summary for a set of tasks, hiding titles of tasks the viewer may not see. */
async function relationsFor(access: Access, taskIds: number[]) {
  const deps = await prisma.taskDependency.findMany({ where: { OR: [{ taskId: { in: taskIds } }, { blockedById: { in: taskIds } }] } });
  const otherIds = [...new Set(deps.flatMap((d) => [d.taskId, d.blockedById]))];
  const [visible, all, openCounts] = await Promise.all([
    prisma.task.findMany({ where: { AND: [{ id: { in: otherIds } }, visibleTaskWhere(access)] }, select: { id: true } }),
    prisma.task.findMany({ where: { id: { in: otherIds } }, select: { id: true, title: true, state: true } }),
    // A task is "done" when it is active and none of its (non-cancelled) copies is still unfinished.
    prisma.taskInstance.groupBy({ by: ['taskId'], where: { taskId: { in: otherIds }, status: { notIn: [...DONE_STATUSES, ...CLOSED_STATUSES] } }, _count: { _all: true } }),
  ]);
  const vis = new Set(visible.map((v) => v.id));
  const open = new Set(openCounts.map((o) => o.taskId));
  const byId = new Map(all.map((t) => [t.id, t]));
  const ref = (tid: number) => {
    const t = byId.get(tid);
    const done = !!t && t.state === 'ACTIVE' && !open.has(tid);
    return vis.has(tid) ? { taskId: tid, code: taskCode(tid), title: t?.title ?? '', done, restricted: false } : { taskId: tid, code: taskCode(tid), title: 'Restricted task', done, restricted: true };
  };
  return (taskId: number) => {
    const blockedBy = deps.filter((d) => d.taskId === taskId).map((d) => ref(d.blockedById));
    const blocking = deps.filter((d) => d.blockedById === taskId).map((d) => ref(d.taskId));
    return { blockedBy, blocking, blocked: blockedBy.some((b) => !b.done) };
  };
}

export async function listProjectTasks(access: Access, q: ProjectTaskQuery, now = new Date()) {
  const projects = await prisma.project.findMany({ where: { AND: [projectVisibleWhere(access), q.projectId ? { id: q.projectId } : { archived: false }] }, select: { id: true, name: true, icon: true, color: true } });
  if (q.projectId && !projects.length) throw notFound('Project not found');
  const and: Prisma.TaskInstanceWhereInput[] = [
    await access.visibleInstanceWhere(),
    { task: { projectId: { in: projects.map((p) => p.id) }, state: 'ACTIVE' } },
    notFuture(todayISO(now)),
  ];
  if (!q.includeClosed) and.push({ status: { notIn: CLOSED_STATUSES } });
  if (q.assigneeId) and.push({ assigneeId: q.assigneeId });
  if (q.priority?.length) and.push({ priority: { in: q.priority as any } });
  if (q.tag) and.push({ task: { tags: hasTag(q.tag) } });
  const text = q.q?.trim();
  if (text) and.push({ OR: [{ title: { contains: text, ...ci } }, { assignee: { name: { contains: text, ...ci } } }, { task: { tags: hasTag(text) } }] });

  const rows = await prisma.taskInstance.findMany({
    where: { AND: and },
    include: { ...instanceInclude, task: { select: { ...instanceInclude.task.select, projectId: true, parentId: true, _count: { select: { subtasks: { where: { isActive: true } } } } } } },
    orderBy: [{ dueAt: 'asc' }, { id: 'asc' }],
    take: 1000,
  });
  const filtered = q.group?.length ? rows.filter((r) => q.group!.includes(statusGroup(r.status))) : rows;
  const rel = await relationsFor(access, [...new Set(filtered.map((r) => r.taskId))]);
  const wl = await worklogSummary(filtered.map((r) => r.id));
  const pmap = new Map(projects.map((p) => [p.id, p]));
  const items = await Promise.all(
    filtered.map(async (r) => ({
      ...serializeInstance(r as any, now),
      actions: await availableActions(access, r as any),
      group: statusGroup(r.status),
      project: pmap.get(r.task.projectId!) ?? null,
      parentTaskId: r.task.parentId,
      subtaskCount: r.task._count.subtasks,
      ...rel(r.taskId),
      ...wl(r.id),
    })),
  );
  return { items, truncated: rows.length === 1000 };
}

// ---------------------------------------------------------------------------------------------------------------
// Task placement + relations

async function loadOwnTask(access: Access, taskId: number) {
  const t = await prisma.task.findFirst({ where: { AND: [{ id: taskId }, visibleTaskWhere(access)] }, include: { assignees: { select: { userId: true } } } });
  if (!t) throw notFound('Task not found');
  if (!access.canManageTask(t)) throw forbidden('Only the person who assigned this task, the project owner or a team leader can change it');
  return t;
}

export async function setTaskProject(access: Access, taskId: number, projectId: number | null, parentId: number | null, ip?: string | null) {
  const t = await loadOwnTask(access, taskId);
  const pid = await checkTaskPlacement(prisma, access, projectId, parentId, taskId);
  await prisma.$transaction(async (tx) => {
    await tx.task.update({ where: { id: taskId }, data: { projectId: pid, parentId: pid == null ? null : parentId } });
    // Sub-tasks always travel with their parent.
    await tx.task.updateMany({ where: { parentId: taskId }, data: { projectId: pid } });
    await audit(tx, access.actor.id, 'task.set_project', 'Task', taskId, { from: t.projectId, to: pid, parentId }, ip);
  });
  return pid;
}

/** True if `from` (transitively) waits on `target` - adding target->from would then close a loop. */
async function dependsOn(from: number, target: number): Promise<boolean> {
  const seen = new Set<number>();
  let frontier = [from];
  while (frontier.length) {
    if (frontier.includes(target)) return true;
    frontier.forEach((f) => seen.add(f));
    const next = await prisma.taskDependency.findMany({ where: { taskId: { in: frontier } }, select: { blockedById: true } });
    frontier = [...new Set(next.map((n) => n.blockedById))].filter((x) => !seen.has(x));
  }
  return false;
}

export async function addDependency(access: Access, taskId: number, blockedById: number, ip?: string | null) {
  if (taskId === blockedById) throw badRequest('A task cannot block itself');
  await loadOwnTask(access, taskId);
  const blocker = await prisma.task.findFirst({ where: { AND: [{ id: blockedById }, visibleTaskWhere(access)] }, select: { id: true, state: true } });
  if (!blocker) throw badRequest('Blocking task not found');
  if (await dependsOn(blockedById, taskId)) throw conflict('That would create a circular dependency');
  if (await prisma.taskDependency.findUnique({ where: { taskId_blockedById: { taskId, blockedById } } })) throw conflict('That dependency already exists');
  await prisma.taskDependency.create({ data: { taskId, blockedById, createdById: access.actor.id } });
  await audit(prisma, access.actor.id, 'task.add_dependency', 'Task', taskId, { blockedById }, ip);
}

export async function removeDependency(access: Access, taskId: number, blockedById: number, ip?: string | null) {
  await loadOwnTask(access, taskId);
  const r = await prisma.taskDependency.deleteMany({ where: { taskId, blockedById } });
  if (!r.count) throw notFound('Dependency not found');
  await audit(prisma, access.actor.id, 'task.remove_dependency', 'Task', taskId, { blockedById }, ip);
}

/** Project, parent, sub-tasks and dependencies of one task (task detail panel). */
export async function taskRelations(access: Access, taskId: number) {
  const t = await prisma.task.findFirst({
    where: { AND: [{ id: taskId }, visibleTaskWhere(access)] },
    include: { project: { select: { id: true, name: true, icon: true, color: true } }, parent: { select: { id: true, title: true } }, series: true, assignees: { include: { user: { select: { id: true, name: true } } } } },
  });
  if (!t) throw notFound('Task not found');
  // Each assignee's current piece of work on this task (latest occurrence that has started, else the next one).
  const today = todayISO();
  // The task's managers, and every person working on it, see the whole team (who else is on it and where they stand).
  const isMember = t.assignees.some((a) => a.userId === access.actor.id)
    || (await prisma.taskInstance.count({ where: { taskId, assigneeId: access.actor.id, status: { notIn: ['CANCELLED', 'SKIPPED'] } } })) > 0;
  const canSeeAll = access.canManageTask(t) || isMember;
  const teamWhere = canSeeAll ? {} : await access.visibleInstanceWhere();
  const work = await prisma.taskInstance.findMany({
    where: { AND: [{ taskId }, teamWhere, { OR: [{ seriesId: null }, { scheduledDate: { lte: today } }] }] },
    orderBy: [{ scheduledDate: 'desc' }, { id: 'desc' }], distinct: ['assigneeId'], select: { id: true, assigneeId: true, status: true, dueAt: true },
  });
  const nextWork = t.series
    ? await prisma.taskInstance.findMany({ where: { AND: [{ taskId, scheduledDate: { gt: today } }, teamWhere] }, orderBy: [{ scheduledDate: 'asc' }], distinct: ['assigneeId'], select: { id: true, assigneeId: true, status: true, dueAt: true } })
    : [];
  // One-time task: the people actually holding its work (reassignment moves a copy to someone else), each with their
  // live copy - not the stored list, which could still name someone whose work was reassigned away.
  let people: { user: { id: number; name: string } }[] = t.assignees;
  if (t.type === 'ONE_TIME') {
    const all = await prisma.taskInstance.findMany({
      where: { AND: [{ taskId, seriesId: null }, teamWhere] },
      orderBy: { id: 'asc' }, select: { id: true, assigneeId: true, status: true, dueAt: true, assignee: { select: { id: true, name: true } } },
    });
    const live = all.filter((i) => i.status !== 'CANCELLED' && i.status !== 'SKIPPED');
    const pick = new Map<number, (typeof all)[number]>();
    for (const i of live) if (!pick.has(i.assigneeId)) pick.set(i.assigneeId, i); // first live copy per person
    // Listed people whose only work was cancelled still show (as cancelled); stale entries with no work at all don't.
    for (const a of t.assignees) {
      if (pick.has(a.userId)) continue;
      const last = [...all].reverse().find((i) => i.assigneeId === a.userId);
      if (last) pick.set(a.userId, last);
    }
    work.length = 0;
    work.push(...[...pick.values()].map(({ id, assigneeId, status, dueAt }) => ({ id, assigneeId, status, dueAt })));
    people = [...pick.values()].map((i) => ({ user: i.assignee }));
  }
  const assignees = people
    .filter((a) => canSeeAll || a.user.id === access.actor.id || work.some((w) => w.assigneeId === a.user.id))
    .map((a) => {
      const w = work.find((x) => x.assigneeId === a.user.id) ?? nextWork.find((x) => x.assigneeId === a.user.id);
      return { user: a.user, instanceId: w?.id ?? null, status: w?.status ?? null, group: w ? statusGroup(w.status) : null, overdue: !!w && OPEN_STATUSES.includes(w.status) && w.dueAt < new Date() };
    });
  const subs = await prisma.task.findMany({ where: { AND: [{ parentId: taskId }, visibleTaskWhere(access)] }, select: { id: true, title: true }, orderBy: { id: 'asc' } });
  const subOpen = await prisma.taskInstance.groupBy({ by: ['taskId'], where: { taskId: { in: subs.map((s) => s.id) }, status: { notIn: [...DONE_STATUSES, ...CLOSED_STATUSES] } }, _count: { _all: true } });
  const openSet = new Set(subOpen.map((s) => s.taskId));
  const rel = (await relationsFor(access, [taskId]))(taskId);
  return {
    taskId,
    project: t.project,
    parent: t.parent,
    subtasks: subs.map((s) => ({ ...s, code: taskCode(s.id), done: !openSet.has(s.id) })),
    ...rel,
    canEdit: access.canManageTask(t),
    canDelete: t.state !== 'DRAFT' && access.canDeleteTask(t),
    canEditReminders: t.state !== 'CANCELLED' && (access.canManageTask(t) || t.assignees.some((a) => a.userId === access.actor.id)),
    type: t.type,
    state: t.state,
    assignmentMode: t.assignmentMode,
    createdById: t.createdById,
    assignees,
    reminders: t.reminders,
    recurrence: t.series ? { description: describeRule(ruleOf(t.series)), startTime: t.series.startTime, endTime: t.series.endTime, status: t.series.status, seriesId: t.series.id, endDate: t.series.endDate } : null,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Insights

const weekStart = (d: Date) => DateTime.fromJSDate(d, { zone: orgTz() }).startOf('week').toFormat('yyyy-LL-dd'); // ISO week: Monday

export async function projectInsights(access: Access, opts: { projectId?: number; weeks?: number }, now = new Date()) {
  const weeks = Math.min(26, Math.max(2, opts.weeks ?? 8));
  const projects = await prisma.project.findMany({ where: { AND: [projectVisibleWhere(access), opts.projectId ? { id: opts.projectId } : { archived: false }] }, select: { id: true } });
  if (opts.projectId && !projects.length) throw notFound('Project not found');
  const rows = await prisma.taskInstance.findMany({
    where: { AND: [await access.visibleInstanceWhere(), { task: { projectId: { in: projects.map((p) => p.id) }, state: 'ACTIVE' } }, notFuture(todayISO(now)), { status: { notIn: CLOSED_STATUSES } }] },
    select: { status: true, dueAt: true, completedAt: true, priority: true, assignee: { select: { id: true, name: true, department: { select: { name: true } } } } },
  });
  const team = (r: (typeof rows)[number]) => r.assignee.department?.name ?? 'No department';

  // Weekly throughput: finished work per ISO week, per team (assignee's department).
  const thisWeek = DateTime.fromJSDate(now, { zone: orgTz() }).startOf('week');
  const weekKeys = Array.from({ length: weeks }, (_, i) => thisWeek.minus({ weeks: weeks - 1 - i }).toFormat('yyyy-LL-dd'));
  const tp = new Map<string, number[]>();
  for (const r of rows) {
    if (statusGroup(r.status) !== 'DONE' || !r.completedAt) continue;
    const i = weekKeys.indexOf(weekStart(r.completedAt));
    if (i < 0) continue;
    const arr = tp.get(team(r)) ?? Array(weeks).fill(0);
    arr[i]++;
    tp.set(team(r), arr);
  }

  // Average delay: days past due when finished (finished on time = 0), plus open work that is already overdue (delay so far).
  const dl = new Map<string, { sum: number; n: number; late: number }>();
  for (const r of rows) {
    const g = statusGroup(r.status);
    let delay: number | null = null;
    if (g === 'DONE' && r.completedAt) delay = Math.max(0, (r.completedAt.getTime() - r.dueAt.getTime()) / DAY);
    else if (g !== 'DONE' && r.dueAt < now) delay = (now.getTime() - r.dueAt.getTime()) / DAY;
    if (delay === null) continue;
    const s = dl.get(team(r)) ?? { sum: 0, n: 0, late: 0 };
    s.sum += delay;
    s.n++;
    if (delay > 0) s.late++;
    dl.set(team(r), s);
  }

  // Load per person: unfinished work (to do + in progress + waiting for review).
  const ld = new Map<number, { user: { id: number; name: string }; team: string; open: number; inProgress: number; review: number; overdue: number; high: number }>();
  for (const r of rows) {
    const g = statusGroup(r.status);
    if (g === 'DONE') continue;
    const s = ld.get(r.assignee.id) ?? { user: { id: r.assignee.id, name: r.assignee.name }, team: team(r), open: 0, inProgress: 0, review: 0, overdue: 0, high: 0 };
    s.open++;
    if (g === 'IN_PROGRESS') s.inProgress++;
    if (g === 'REVIEW') s.review++;
    if (g !== 'REVIEW' && r.dueAt < now) s.overdue++;
    if (r.priority === 'HIGH' || r.priority === 'CRITICAL') s.high++;
    ld.set(r.assignee.id, s);
  }

  const round = (n: number) => Math.round(n * 10) / 10;
  return {
    weeks: weekKeys,
    throughput: [...tp.entries()].map(([t, counts]) => ({ team: t, counts, total: counts.reduce((a, b) => a + b, 0) })).sort((a, b) => b.total - a.total || a.team.localeCompare(b.team)),
    delay: [...dl.entries()].map(([t, s]) => ({ team: t, avgDelayDays: round(s.sum / s.n), late: s.late, total: s.n })).sort((a, b) => b.avgDelayDays - a.avgDelayDays || a.team.localeCompare(b.team)),
    load: [...ld.values()].sort((a, b) => b.open - a.open || a.user.name.localeCompare(b.user.name)),
  };
}
