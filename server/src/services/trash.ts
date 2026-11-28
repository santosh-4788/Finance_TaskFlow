// Deleted items (soft delete): list deleted tasks and projects, and restore them.
import { audit } from '../lib/audit';
import { prisma } from '../lib/db';
import { forbidden, notFound } from '../lib/errors';
import { taskCode } from '../lib/ids';
import type { Access } from './permissions';

type DeletedTask = { id: number; createdById: number; projectId: number | null; state: string; deletedById: number | null };

/** Who may restore a deleted task: super admin, whoever deleted it, anyone allowed to delete it, or the author of a draft. */
function canRestoreTask(access: Access, t: DeletedTask) {
  if (access.isSuper || t.deletedById === access.actor.id) return true;
  if (t.state === 'DRAFT') return t.createdById === access.actor.id;
  return access.canDeleteTask(t);
}
const canRestoreProject = (access: Access, p: { ownerId: number; deletedById: number | null }) =>
  access.isSuper || p.ownerId === access.actor.id || p.deletedById === access.actor.id;

/** Task ids a project held when it was deleted (from the audit trail), so a restore can put them back. */
async function projectTaskIds(projectId: number): Promise<number[]> {
  const log = await prisma.auditLog.findFirst({ where: { action: 'project.delete', entityType: 'Project', entityId: String(projectId) }, orderBy: { id: 'desc' } });
  const ids = (log?.details as { taskIds?: unknown } | null)?.taskIds;
  return Array.isArray(ids) ? ids.filter((x): x is number => typeof x === 'number') : [];
}

export async function listDeleted(access: Access) {
  await access.init();
  const me = access.actor.id;
  const [tasks, projects] = await Promise.all([
    prisma.task.findMany({
      where: { isActive: false, ...(access.isSuper ? {} : { OR: [{ createdById: me }, { deletedById: me }, { projectId: { not: null } }] }) },
      orderBy: { deletedAt: 'desc' },
      take: 500,
      select: {
        id: true, title: true, state: true, type: true, priority: true, createdById: true, projectId: true, deletedAt: true, deletedById: true,
        createdBy: { select: { name: true } }, project: { select: { name: true, isActive: true } }, _count: { select: { instances: true } },
      },
    }),
    prisma.project.findMany({
      where: { isActive: false, ...(access.isSuper ? {} : { OR: [{ ownerId: me }, { deletedById: me }] }) },
      orderBy: { deletedAt: 'desc' },
      take: 200,
      select: { id: true, name: true, icon: true, color: true, status: true, ownerId: true, deletedAt: true, deletedById: true, owner: { select: { name: true } } },
    }),
  ]);
  const visibleTasks = tasks.filter((t) => canRestoreTask(access, t));
  const byIds = [...new Set([...visibleTasks, ...projects].map((x) => x.deletedById).filter((x): x is number => x != null))];
  const names = new Map((await prisma.user.findMany({ where: { id: { in: byIds } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  const taskCounts = await Promise.all(projects.map((p) => projectTaskIds(p.id).then((ids) => ids.length)));
  return {
    tasks: visibleTasks.map((t) => ({
      id: t.id, code: taskCode(t.id), title: t.title, state: t.state, type: t.type, priority: t.priority,
      createdBy: t.createdBy.name, project: t.project?.isActive ? t.project.name : null, workItems: t._count.instances,
      deletedAt: t.deletedAt, deletedBy: t.deletedById ? names.get(t.deletedById) ?? null : null,
    })),
    projects: projects.map((p, i) => ({
      id: p.id, name: p.name, icon: p.icon, color: p.color, status: p.status, owner: p.owner.name, tasks: taskCounts[i],
      deletedAt: p.deletedAt, deletedBy: p.deletedById ? names.get(p.deletedById) ?? null : null,
    })),
  };
}

export async function restoreTask(access: Access, taskId: number, ip?: string | null) {
  await access.init();
  const t = await prisma.task.findFirst({ where: { id: taskId, isActive: false }, include: { series: true } });
  if (!t) throw notFound('Deleted task not found');
  if (!canRestoreTask(access, t)) throw forbidden('You cannot restore this task');
  await prisma.$transaction(async (tx) => {
    // Links to a parent or project that is itself deleted are dropped.
    const parentOk = t.parentId ? !!(await tx.task.findUnique({ where: { id: t.parentId } })) : true;
    const projectOk = t.projectId ? !!(await tx.project.findUnique({ where: { id: t.projectId } })) : true;
    await tx.task.update({
      where: { id: taskId },
      data: { isActive: true, deletedAt: null, deletedById: null, ...(parentOk ? {} : { parentId: null }), ...(projectOk ? {} : { projectId: null }) },
    });
    await tx.taskInstance.updateMany({ where: { taskId }, data: { isActive: true } });
    // The delete ended the recurrence at the same moment; undo exactly that (the scheduler fills in missed dates).
    const s = t.series;
    if (s && s.status === 'ENDED' && s.endedAt && t.deletedAt && Math.abs(s.endedAt.getTime() - t.deletedAt.getTime()) < 5000) {
      await tx.recurrenceSeries.update({ where: { id: s.id }, data: { status: s.pausedAt ? 'PAUSED' : 'ACTIVE', endedAt: null } });
    }
    await audit(tx, access.actor.id, 'task.restore', 'Task', taskId, { title: t.title }, ip);
  });
  return { id: taskId, code: taskCode(taskId) };
}

export async function restoreProject(access: Access, projectId: number, ip?: string | null) {
  const p = await prisma.project.findFirst({ where: { id: projectId, isActive: false } });
  if (!p) throw notFound('Deleted project not found');
  if (!canRestoreProject(access, p)) throw forbidden('Only the project owner can restore it');
  const ids = await projectTaskIds(projectId);
  const reattached = await prisma.$transaction(async (tx) => {
    await tx.project.update({ where: { id: projectId }, data: { isActive: true, deletedAt: null, deletedById: null } });
    // Put back the tasks it held, unless they have since been moved to another project.
    const r = ids.length ? await tx.task.updateMany({ where: { id: { in: ids }, projectId: null }, data: { projectId } }) : { count: 0 };
    await audit(tx, access.actor.id, 'project.restore', 'Project', projectId, { name: p.name, reattachedTasks: r.count }, ip);
    return r.count;
  });
  return { id: projectId, reattachedTasks: reattached };
}
