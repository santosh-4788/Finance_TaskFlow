/**
 * Changing who works on an already-assigned task, and editing its reminders.
 *
 *  - Add people: one-time task -> each new person gets their own work item copied from the task's current
 *    schedule (shared tasks join the same shared group); recurring task -> they become an assignee of the series
 *    and get every occurrence from today onward (the generator's unique index keeps this idempotent).
 *  - Remove a person: their unfinished work on the task is cancelled (history kept) and they stop receiving
 *    future occurrences. At least one assignee must remain.
 * Only the assigner (task creator) or a Super Admin may do either. Everybody affected is notified.
 */
import { audit } from '../lib/audit';
import { prisma, type Db } from '../lib/db';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { cleanText } from '../lib/html';
import { instanceCode } from '../lib/ids';
import { addDaysISO, dateInTz, todayISO } from '../lib/time';
import { notify } from './notifications';
import { generateForSeriesTx } from './occurrences';
import { Access } from './permissions';
import { normaliseReminders, type Reminders } from './reminders';
import { getSettings } from './settings';
import { OPEN_STATUSES } from './workflow';

/**
 * Who is really working on a task. One-time tasks: everyone holding a live (not cancelled / skipped) work item - this
 * follows reassignments, which move a work item to another person. Recurring tasks: the series' assignee list.
 */
export async function activeAssigneeIds(db: Db, task: { id: number; type: string; assignees: { userId: number }[] }): Promise<Set<number>> {
  if (task.type !== 'ONE_TIME') return new Set(task.assignees.map((a) => a.userId));
  const rows = await db.taskInstance.findMany({ where: { taskId: task.id, seriesId: null, status: { notIn: ['CANCELLED', 'SKIPPED'] } }, select: { assigneeId: true } });
  return new Set(rows.map((r) => r.assigneeId));
}

/** Tell the people already on a task (and its assigner) that its team changed, linking each to their own work item. */
async function tellTeam(db: Db, task: { id: number; title: string; createdById: number }, members: number[], actorId: number, key: string, body: string) {
  const to = [...new Set([...members, task.createdById])].filter((u) => u !== actorId);
  if (!to.length) return;
  const own = await db.taskInstance.findMany({ where: { taskId: task.id, assigneeId: { in: to }, status: { notIn: ['CANCELLED', 'SKIPPED'] } }, orderBy: { id: 'desc' }, select: { id: true, assigneeId: true } });
  const any = await db.taskInstance.findFirst({ where: { taskId: task.id, status: { notIn: ['CANCELLED', 'SKIPPED'] } }, orderBy: { id: 'desc' }, select: { id: true } });
  await notify(db, to.map((userId) => ({ userId, type: 'UPDATED' as const, instanceId: own.find((o) => o.assigneeId === userId)?.id ?? any?.id ?? null, dedupeKey: key, title: `Team changed: ${task.title}`, body })));
}

async function loadOwnActiveTask(access: Access, taskId: number) {
  const task = await prisma.task.findUnique({ where: { id: taskId }, include: { assignees: { include: { user: true } }, series: true } });
  if (!task || !(access.canManageTask(task) || task.assignees.some((a) => a.userId === access.actor.id))) throw notFound('Task not found');
  if (!access.canManageTask(task)) throw forbidden('Only the person who assigned this task, the project owner or a team leader can change its assignees');
  if (task.state !== 'ACTIVE') throw conflict(task.state === 'DRAFT' ? 'Edit the draft to change its assignees' : 'This task is closed');
  return task;
}

export async function addAssignees(access: Access, taskId: number, userIds: number[], ip?: string | null) {
  const task = await loadOwnActiveTask(access, taskId);
  const settings = await getSettings(prisma);
  const current = await activeAssigneeIds(prisma, task);
  const ids = [...new Set(userIds)];
  if (!ids.length) throw badRequest('Choose at least one person');
  // The assigner hands the work out; they are not added to it as one more assignee.
  if (ids.includes(task.createdById) && !current.has(task.createdById))
    throw badRequest(task.createdById === access.actor.id ? 'You assigned this task, so you cannot add yourself as an assignee' : 'The person who assigned this task cannot be added as an assignee');
  const already = ids.filter((u) => current.has(u));
  if (already.length) {
    const names = (await prisma.user.findMany({ where: { id: { in: already } }, select: { name: true } })).map((u) => u.name);
    throw badRequest(`${names.join(', ') || 'That person'} ${already.length === 1 ? 'is' : 'are'} already assigned to this task`);
  }
  if (!settings.allowMultiAssign) throw badRequest('Assigning to multiple people is disabled by your administrator');
  if (current.size + ids.length > 50) throw badRequest('Too many assignees (max 50)');
  const users = await prisma.user.findMany({ where: { id: { in: ids } } });
  for (const uid of ids) {
    const u = users.find((x) => x.id === uid);
    if (!u) throw badRequest(`User ${uid} does not exist`);
    if (!(await access.canAssignToFor(u, task.projectId))) throw forbidden(`You cannot assign tasks to ${u.name}`);
  }

  return prisma.$transaction(
    async (tx) => {
      // Skip people already on the task (SQL Server has no "skip duplicates").
      const have = new Set((await tx.taskAssignee.findMany({ where: { taskId, userId: { in: ids } }, select: { userId: true } })).map((a) => a.userId));
      const add = ids.filter((u) => !have.has(u));
      if (add.length) await tx.taskAssignee.createMany({ data: add.map((userId) => ({ taskId, userId })) });
      const created: { id: number; assigneeId: number }[] = [];
      if (task.type === 'ONE_TIME') {
        // Copy the current schedule from the most recent unfinished copy (it may have been edited since creation).
        const tpl =
          (await tx.taskInstance.findFirst({ where: { taskId, status: { in: OPEN_STATUSES } }, orderBy: { id: 'desc' } })) ??
          (await tx.taskInstance.findFirst({ where: { taskId }, orderBy: { id: 'desc' } }));
        if (!tpl) throw conflict('This task has no work items to copy');
        // If the original deadline has already passed (e.g. the task was finished long ago), the newcomer gets the same
        // amount of time starting now instead of work that is overdue the moment it is assigned.
        const now = new Date();
        let startAt = tpl.startAt, dueAt = tpl.dueAt;
        if (dueAt <= now) {
          const span = Math.max(dueAt.getTime() - startAt.getTime(), 24 * 3600_000);
          startAt = now;
          dueAt = new Date(now.getTime() + span);
        }
        for (const assigneeId of ids) {
          const i = await tx.taskInstance.create({
            data: {
              taskId, assigneeId, sharedGroup: tpl.sharedGroup, scheduledDate: dateInTz(dueAt), title: tpl.title, description: tpl.description, priority: tpl.priority,
              startAt, dueAt, requiresApproval: tpl.requiresApproval, evidenceRequired: tpl.evidenceRequired,
            },
          });
          await tx.statusHistory.create({ data: { instanceId: i.id, fromStatus: null, toStatus: 'ASSIGNED', actorId: access.actor.id, remarks: 'Added as an assignee' } });
          created.push({ id: i.id, assigneeId });
        }
      } else if (task.series) {
        // Re-run generation from today so the new people get the occurrences that already exist for everyone else.
        const today = todayISO();
        const from = task.series.startDate > today ? task.series.startDate : today;
        if (!task.series.generatedThrough || task.series.generatedThrough >= from)
          await tx.recurrenceSeries.update({ where: { id: task.series.id }, data: { generatedThrough: addDaysISO(from, -1) } });
        await generateForSeriesTx(tx, task.series.id);
        const first = await tx.taskInstance.findMany({ where: { taskId, assigneeId: { in: ids } }, orderBy: [{ scheduledDate: 'asc' }, { id: 'asc' }], distinct: ['assigneeId'], select: { id: true, assigneeId: true } });
        created.push(...first);
      }
      await notify(
        tx,
        ids.filter((u) => u !== access.actor.id).map((userId) => {
          const iid = created.find((c) => c.assigneeId === userId)?.id ?? null;
          return {
            userId, type: 'ASSIGNED' as const, instanceId: iid, dedupeKey: `assigned:${taskId}:added:${userId}:${Date.now()}`,
            title: `New task: ${task.title}`, body: `${access.actor.name} added you to this task${iid ? ` (${instanceCode(iid)})` : ''}.`,
          };
        }),
      );
      const names = users.filter((u) => ids.includes(u.id)).map((u) => u.name).join(', ');
      await tellTeam(tx, task, [...current].filter((u) => !ids.includes(u)), access.actor.id, `team-added:${taskId}:${Date.now()}`, `${access.actor.name} added ${names} to this task.`);
      await audit(tx, access.actor.id, 'task.add_assignees', 'Task', taskId, { added: ids }, ip);
      return created;
    },
    { timeout: 30000 },
  );
}

export async function removeAssignee(access: Access, taskId: number, userId: number, reason: string | undefined, ip?: string | null) {
  const task = await loadOwnActiveTask(access, taskId);
  const active = await activeAssigneeIds(prisma, task);
  if (!active.has(userId) && !task.assignees.some((a) => a.userId === userId)) throw notFound('That person is not assigned to this task');
  // A stale entry (their work was reassigned to someone else) can always be cleared; otherwise someone must remain.
  if (active.has(userId) && active.size <= 1) throw conflict('A task needs at least one assignee. Reassign it or cancel it instead.');
  const remarks = cleanText(reason) || `Removed from the task by ${access.actor.name}`;
  return prisma.$transaction(async (tx) => {
    const open = await tx.taskInstance.findMany({ where: { taskId, assigneeId: userId, status: { in: OPEN_STATUSES } }, select: { id: true, status: true } });
    for (const o of open) {
      // Compare-and-swap like every other transition, so a concurrent completion wins cleanly.
      const r = await tx.taskInstance.updateMany({ where: { id: o.id, status: o.status }, data: { status: 'CANCELLED' } });
      if (r.count) await tx.statusHistory.create({ data: { instanceId: o.id, fromStatus: o.status, toStatus: 'CANCELLED', actorId: access.actor.id, remarks } });
    }
    await tx.taskAssignee.deleteMany({ where: { taskId, userId } });
    if (userId !== access.actor.id)
      await notify(tx, [{ userId, type: 'CANCELLED', instanceId: open[0]?.id ?? null, dedupeKey: `unassigned:${taskId}:${userId}:${Date.now()}`, title: `Removed from: ${task.title}`, body: remarks }]);
    const who = (await tx.user.findUnique({ where: { id: userId }, select: { name: true } }))?.name ?? 'Someone';
    await tellTeam(tx, task, [...active].filter((u) => u !== userId), access.actor.id, `team-removed:${taskId}:${userId}:${Date.now()}`, `${access.actor.name} removed ${who} from this task.${reason ? ` ${remarks}` : ''}`);
    await audit(tx, access.actor.id, 'task.remove_assignee', 'Task', taskId, { userId, cancelled: open.length, reason: remarks }, ip);
    return { cancelled: open.length };
  });
}

export async function updateReminders(access: Access, taskId: number, input: Reminders, ip?: string | null) {
  const task = await prisma.task.findUnique({ where: { id: taskId }, include: { assignees: true } });
  if (!task || !(access.canManageTask(task) || (task.state !== 'DRAFT' && task.assignees.some((a) => a.userId === access.actor.id)))) throw notFound('Task not found');
  // Assignees may tune reminders for the work they have to do, too.
  if (task.state === 'DRAFT' && !(access.isSuper || task.createdById === access.actor.id)) throw forbidden('Only the creator can change a draft');
  if (task.state === 'CANCELLED') throw conflict('This task is closed');
  const settings = await getSettings(prisma);
  const reminders = normaliseReminders(input, settings.defaultReminders);
  await prisma.task.update({ where: { id: taskId }, data: { reminders: reminders as any } });
  await audit(prisma, access.actor.id, 'task.update_reminders', 'Task', taskId, { reminders }, ip);
  return reminders;
}
