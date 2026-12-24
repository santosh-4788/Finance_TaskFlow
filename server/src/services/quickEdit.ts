/**
 * Notion-style quick edits from table cells: set priority, set status directly, duplicate a task.
 *
 *  Priority  - the assignee or the assigner (or Super Admin) may change it at any stage until the work is archived,
 *              cancelled or skipped.
 *  Status    - the assigner / Super Admin may move a work item to ANY status (a manager override: every move is
 *              recorded in the status history with who did it, approvals/disposals get their records, the assignee is
 *              notified). The assignee may start their work or move it back to "To do"; submitting it still goes
 *              through the normal "complete" action (remarks + evidence rules).
 *  Archived, cancelled and skipped work stays read-only.
 */
import type { Prisma } from '@prisma/client';
import type { InstanceStatus, Priority } from '../lib/enums';
import { audit } from '../lib/audit';
import { prisma, type Tx, J } from '../lib/db';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { cleanText } from '../lib/html';
import { instanceCode, taskCode } from '../lib/ids';
import { notify } from './notifications';
import { Access } from './permissions';
import { allowedTargets, coAssigneeIds, instanceInclude, OPEN_STATUSES, STATUS_TARGETS, TERMINAL_STATUSES, type StatusTarget } from './workflow';

const LABEL: Record<StatusTarget, string> = { TODO: 'To do', IN_PROGRESS: 'In progress', REVIEW: 'Under review', DONE: 'Completed', ARCHIVED: 'Archived', CANCELLED: 'Cancelled' };
const PRIORITY_LABEL: Record<Priority, string> = { LOW: 'Low', MEDIUM: 'Medium', HIGH: 'High', CRITICAL: 'Urgent' };
const DONE: InstanceStatus[] = ['COMPLETED', 'APPROVED'];

async function load(tx: Tx, access: Access, id: number) {
  const inst = await tx.taskInstance.findUnique({ where: { id }, include: instanceInclude });
  if (!inst || !(await access.canViewInstance(inst))) throw notFound('Task not found');
  return inst;
}

export async function setPriority(access: Access, id: number, priority: Priority, ip?: string | null) {
  return prisma.$transaction(async (tx) => {
    const inst = await load(tx, access, id);
    const authority = await access.hasAuthority(inst);
    if (!(authority || inst.assigneeId === access.actor.id)) throw forbidden('Only the assignee or the assigner can change the priority');
    if (TERMINAL_STATUSES.includes(inst.status)) throw conflict('Archived, cancelled or skipped work can no longer be changed');
    if (inst.priority === priority) return inst;
    await tx.taskInstance.update({ where: { id }, data: { priority } });
    await tx.statusHistory.create({ data: { instanceId: id, fromStatus: inst.status, toStatus: inst.status, actorId: access.actor.id, remarks: `Priority changed from ${PRIORITY_LABEL[inst.priority]} to ${PRIORITY_LABEL[priority]}` } });
    await audit(tx, access.actor.id, 'instance.priority', 'TaskInstance', id, { from: inst.priority, to: priority }, ip);
    // Tell the other side (assignee <-> assigner).
    const other = access.actor.id === inst.assigneeId ? inst.task.createdById : inst.assigneeId;
    if (other !== access.actor.id)
      await notify(tx, [{ userId: other, type: 'UPDATED', instanceId: id, dedupeKey: `priority:${id}:${Date.now()}`, title: `Priority ${PRIORITY_LABEL[priority]}: ${inst.title}`, body: `${access.actor.name} changed the priority of ${instanceCode(id)} from ${PRIORITY_LABEL[inst.priority]} to ${PRIORITY_LABEL[priority]}.` }]);
    return tx.taskInstance.findUniqueOrThrow({ where: { id }, include: instanceInclude });
  });
}

const groupOf = (s: InstanceStatus): StatusTarget | null =>
  s === 'IN_PROGRESS' ? 'IN_PROGRESS' : s === 'PENDING_REVIEW' ? 'REVIEW' : DONE.includes(s) ? 'DONE' : s === 'DISPOSED' ? 'ARCHIVED' : s === 'CANCELLED' || s === 'SKIPPED' ? 'CANCELLED' : 'TODO';

export async function setStatus(access: Access, id: number, target: StatusTarget, remarksIn: string | undefined, ip?: string | null) {
  const actor = access.actor;
  return prisma.$transaction(
    async (tx) => {
      const inst = await load(tx, access, id);
      const from = inst.status;
      if (groupOf(from) === target) return inst; // nothing to do
      if (!allowedTargets(inst, access).includes(target)) {
        if (TERMINAL_STATUSES.includes(from)) throw conflict('Archived, cancelled or skipped work can no longer be changed');
        if (target === 'ARCHIVED') throw conflict('Only completed work can be archived');
        throw forbidden(inst.assigneeId === actor.id ? 'Use “Mark complete” to submit your work' : 'Only the person who assigned this task can change its status');
      }
      const byManager = inst.assigneeId !== actor.id || inst.task.createdById === actor.id;
      const note = cleanText(remarksIn) || `Status set to ${LABEL[target]} by ${actor.name}`;
      const now = new Date();
      let to: InstanceStatus;
      const data: Prisma.TaskInstanceUpdateManyMutationInput = {};
      switch (target) {
        case 'TODO':
          // Back to the queue. Work that was submitted counts as returned; finished work counts as reopened.
          to = from === 'PENDING_REVIEW' ? 'RETURNED' : DONE.includes(from) ? 'REOPENED' : 'ASSIGNED';
          Object.assign(data, { completedAt: null, approvedAt: null, ...(to === 'ASSIGNED' ? { startedAt: null } : {}) });
          if (from === 'PENDING_REVIEW') await tx.approvalRecord.create({ data: { instanceId: id, reviewerId: actor.id, decision: 'RETURNED', remarks: note } });
          break;
        case 'IN_PROGRESS':
          to = 'IN_PROGRESS';
          Object.assign(data, { startedAt: inst.startedAt ?? now, completedAt: null, approvedAt: null });
          break;
        case 'REVIEW':
          to = 'PENDING_REVIEW';
          Object.assign(data, { startedAt: inst.startedAt ?? now, completedAt: inst.completedAt ?? now, approvedAt: null });
          break;
        case 'DONE':
          to = inst.requiresApproval ? 'APPROVED' : 'COMPLETED';
          Object.assign(data, { startedAt: inst.startedAt ?? now, completedAt: inst.completedAt ?? now, approvedAt: to === 'APPROVED' ? now : null, completionRemarks: inst.completionRemarks ?? `Marked completed by ${actor.name}` });
          if (to === 'APPROVED') await tx.approvalRecord.create({ data: { instanceId: id, reviewerId: actor.id, decision: 'APPROVED', remarks: note } });
          break;
        case 'ARCHIVED':
          to = 'DISPOSED';
          Object.assign(data, { disposedAt: now });
          await tx.disposalRecord.create({ data: { instanceId: id, disposedById: actor.id, remarks: note } });
          break;
        case 'CANCELLED':
          to = 'CANCELLED';
          break;
      }
      // Compare-and-swap so a concurrent action by someone else can't be silently overwritten.
      const res = await tx.taskInstance.updateMany({ where: { id, status: from }, data: { ...data, status: to } });
      if (res.count !== 1) throw conflict('This task was changed by someone else. Refresh and try again.');
      await tx.statusHistory.create({ data: { instanceId: id, fromStatus: from, toStatus: to, actorId: actor.id, remarks: note } });

      // A shared task completed by the manager is complete for everyone.
      if (target === 'DONE' && inst.sharedGroup) {
        const sib = await tx.taskInstance.findMany({ where: { sharedGroup: inst.sharedGroup, id: { not: id }, status: { in: OPEN_STATUSES } }, select: { id: true, status: true } });
        for (const s of sib) {
          await tx.taskInstance.update({ where: { id: s.id }, data: { status: 'CANCELLED' } });
          await tx.statusHistory.create({ data: { instanceId: s.id, fromStatus: s.status, toStatus: 'CANCELLED', actorId: actor.id, remarks: `Shared task completed by ${actor.name}` } });
        }
      }
      await audit(tx, actor.id, 'instance.set_status', 'TaskInstance', id, { from, to, target, override: byManager }, ip);
      const rcpt = actor.id === inst.assigneeId ? inst.task.createdById : inst.assigneeId;
      // Task given to several people: the assigner and every co-assignee hear about it as well.
      const circle = await coAssigneeIds(tx, inst);
      const everyone = [...new Set([rcpt, ...(circle.length ? [...circle, inst.task.createdById, inst.assigneeId] : [])])].filter((u) => u !== actor.id);
      const whose = circle.length ? (inst.assigneeId === actor.id ? 'their part of ' : `${inst.assignee.name}’s part of `) : '';
      const stamp = Date.now();
      await notify(tx, everyone.map((userId) => ({
        userId, type: target === 'CANCELLED' ? ('CANCELLED' as const) : target === 'DONE' && to === 'APPROVED' ? ('APPROVED' as const) : ('UPDATED' as const), instanceId: id,
        dedupeKey: `status:${id}:${stamp}`, title: `${LABEL[target]}: ${inst.title}`, body: `${actor.name} moved ${whose}${instanceCode(id)} to ${LABEL[target]}.${remarksIn ? ` ${note}` : ''}`,
      })));
      return tx.taskInstance.findUniqueOrThrow({ where: { id }, include: instanceInclude });
    },
    { timeout: 15000 },
  );
}

/** Copy a task (definition, assignees, project, tags, reminders, schedule) as a new DRAFT the user can adjust and assign. */
export async function duplicateTask(access: Access, taskId: number, ip?: string | null) {
  const t = await prisma.task.findUnique({ where: { id: taskId }, include: { assignees: true, series: true } });
  if (!t || !(access.canManageTask(t) || (t.state !== 'DRAFT' && t.assignees.some((a) => a.userId === access.actor.id)))) throw notFound('Task not found');
  const project = t.projectId ? await prisma.project.findUnique({ where: { id: t.projectId }, include: { members: true } }) : null;
  const keepProject = !!project && !project.archived && access.canCreateTasksIn(project.id);
  if (!(keepProject || access.canCreateTasks())) throw forbidden('You do not have permission to create tasks');
  const assignees: number[] = [];
  for (const a of t.assignees) {
    const u = await prisma.user.findUnique({ where: { id: a.userId } });
    if (u && (await access.canAssignToFor(u, keepProject ? t.projectId : null))) assignees.push(u.id);
  }
  return prisma.$transaction(async (tx) => {
    const copy = await tx.task.create({
      data: {
        title: `${t.title} (copy)`.slice(0, 200), description: t.description, instructions: t.instructions, expectedOutcome: t.expectedOutcome, remarks: t.remarks,
        createdById: access.actor.id, departmentId: t.departmentId, teamId: t.teamId, categoryId: t.categoryId, tags: J(t.tags), priority: t.priority, type: t.type, state: 'DRAFT',
        startAt: t.startAt, dueAt: t.dueAt, estimatedMinutes: t.estimatedMinutes, evidenceRequired: t.evidenceRequired, requiresApproval: t.requiresApproval,
        assignmentMode: t.assignmentMode, reminders: J(t.reminders), projectId: keepProject ? t.projectId : null, parentId: keepProject ? t.parentId : null,
      },
    });
    if (assignees.length) await tx.taskAssignee.createMany({ data: assignees.map((userId) => ({ taskId: copy.id, userId })) });
    if (t.series) {
      const { id: _i, taskId: _t, createdAt: _c, updatedAt: _u, generatedThrough: _g, pausedAt: _p, endedAt: _e, status: _s, ...rule } = t.series;
      await tx.recurrenceSeries.create({ data: { ...rule, byWeekday: J(rule.byWeekday), monthDays: J(rule.monthDays), taskId: copy.id } });
    }
    await audit(tx, access.actor.id, 'task.duplicate', 'Task', copy.id, { from: taskId }, ip);
    return { taskId: copy.id, code: taskCode(copy.id) };
  });
}

export const assertTarget = (t: string): StatusTarget => {
  if (!(STATUS_TARGETS as readonly string[]).includes(t)) throw badRequest('Unknown status');
  return t as StatusTarget;
};
