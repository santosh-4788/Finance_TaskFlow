/** Series-level management of recurring tasks: pause / resume / end / reassign future occurrences. */
import type { Prisma } from '@prisma/client';
import { prisma, type Tx, deleteInstances } from '../lib/db';
import { audit } from '../lib/audit';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { cleanText } from '../lib/html';
import { todayISO } from '../lib/time';
import { generateForSeriesTx } from './occurrences';
import { notify } from './notifications';
import { Access } from './permissions';

/** Creator, super admin, or someone above every assignee may manage the series as a whole. */
export async function loadManagedSeries(tx: Tx, access: Access, seriesId: number) {
  const series = await tx.recurrenceSeries.findUnique({ where: { id: seriesId }, include: { task: { include: { assignees: true } } } });
  if (!series) throw notFound('Recurring task not found');
  const involved = series.task.assignees.some((a) => a.userId === access.actor.id);
  if (!(access.canManageTask(series.task) || involved)) throw notFound('Recurring task not found');
  const manages = access.canManageTask(series.task);
  if (!manages) throw forbidden('You are not authorised to manage this recurring task');
  return series;
}

/** Occurrences nobody has touched yet (safe to delete without losing history). */
const untouched = (seriesId: number, from: string): Prisma.TaskInstanceWhereInput => ({
  seriesId,
  scheduledDate: { gte: from },
  status: 'ASSIGNED',
  startedAt: null,
  comments: { none: {} },
  attachments: { none: {} },
  history: { every: { toStatus: 'ASSIGNED' } },
});

const tomorrow = () => {
  const d = new Date(todayISO() + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};

export async function pauseSeries(access: Access, seriesId: number, ip?: string | null) {
  return prisma.$transaction(async (tx) => {
    const s = await loadManagedSeries(tx, access, seriesId);
    if (s.status !== 'ACTIVE') throw conflict(`This series is already ${s.status.toLowerCase()}`);
    const removed = await deleteInstances(tx, untouched(seriesId, tomorrow()));
    await tx.recurrenceSeries.update({ where: { id: seriesId }, data: { status: 'PAUSED', pausedAt: new Date(), generatedThrough: todayISO() } });
    await audit(tx, access.actor.id, 'series.pause', 'Task', s.taskId, { seriesId, removedFutureOccurrences: removed.count }, ip);
    return { removed: removed.count };
  });
}

export async function resumeSeries(access: Access, seriesId: number, ip?: string | null) {
  return prisma.$transaction(async (tx) => {
    const s = await loadManagedSeries(tx, access, seriesId);
    if (s.status !== 'PAUSED') throw conflict('Only a paused series can be resumed');
    // Skip the gap: occurrences that would have fallen during the pause are not back-filled.
    await tx.recurrenceSeries.update({ where: { id: seriesId }, data: { status: 'ACTIVE', pausedAt: null, generatedThrough: todayISO() } });
    const created = await generateForSeriesTx(tx, seriesId);
    await audit(tx, access.actor.id, 'series.resume', 'Task', s.taskId, { seriesId, generated: created }, ip);
    return { created };
  });
}

export async function endSeries(access: Access, seriesId: number, reason: string | undefined, ip?: string | null) {
  return prisma.$transaction(async (tx) => {
    const s = await loadManagedSeries(tx, access, seriesId);
    if (s.status === 'ENDED') throw conflict('This series has already ended');
    const today = todayISO();
    const removed = await deleteInstances(tx, untouched(seriesId, tomorrow()));
    await tx.recurrenceSeries.update({
      where: { id: seriesId },
      data: { status: 'ENDED', endedAt: new Date(), endDate: s.endDate && s.endDate < today ? s.endDate : today },
    });
    await audit(tx, access.actor.id, 'series.end', 'Task', s.taskId, { seriesId, reason: cleanText(reason) || null, removedFutureOccurrences: removed.count }, ip);
    return { removed: removed.count };
  });
}

/** Hand all FUTURE, not-yet-started occurrences (and the series itself) from one assignee to another. */
export async function reassignSeries(access: Access, seriesId: number, fromUserId: number, toUserId: number, reason: string | undefined, ip?: string | null) {
  if (fromUserId === toUserId) throw badRequest('Choose a different person');
  return prisma.$transaction(async (tx) => {
    const s = await loadManagedSeries(tx, access, seriesId);
    if (!s.task.assignees.some((a) => a.userId === fromUserId)) throw badRequest('That person is not assigned to this series');
    const target = await tx.user.findUnique({ where: { id: toUserId } });
    if (!target || !(await access.canAssignTo(target))) throw forbidden('You cannot assign tasks to that user');

    const alreadyOn = s.task.assignees.some((a) => a.userId === toUserId);
    await tx.taskAssignee.deleteMany({ where: { taskId: s.taskId, userId: fromUserId } });
    if (!alreadyOn) await tx.taskAssignee.create({ data: { taskId: s.taskId, userId: toUserId } });

    const today = todayISO();
    const mine = await tx.taskInstance.findMany({ where: { seriesId, assigneeId: fromUserId, scheduledDate: { gte: today }, status: 'ASSIGNED', startedAt: null }, select: { id: true, scheduledDate: true } });
    let moved = 0;
    for (const m of mine) {
      const clash = await tx.taskInstance.findFirst({ where: { seriesId, scheduledDate: m.scheduledDate, assigneeId: toUserId }, select: { id: true } });
      if (clash) {
        await deleteInstances(tx, { id: m.id }); // target already has this day - drop the duplicate
        continue;
      }
      await tx.taskInstance.update({ where: { id: m.id }, data: { assigneeId: toUserId } });
      await tx.reassignment.create({ data: { instanceId: m.id, fromUserId, toUserId, byUserId: access.actor.id, reason: cleanText(reason) || null } });
      await tx.statusHistory.create({ data: { instanceId: m.id, fromStatus: 'ASSIGNED', toStatus: 'ASSIGNED', actorId: access.actor.id, remarks: 'Reassigned (series)' } });
      moved++;
    }
    await notify(tx, toUserId === access.actor.id ? [] : [{
      userId: toUserId, type: 'REASSIGNED', dedupeKey: `series-reassigned:${seriesId}:${fromUserId}:${Date.now()}`,
      title: `Recurring task assigned to you: ${s.task.title}`, body: `${access.actor.name} reassigned ${moved} upcoming occurrence(s) to you.`,
    }]);
    await audit(tx, access.actor.id, 'series.reassign', 'Task', s.taskId, { seriesId, fromUserId, toUserId, moved }, ip);
    return { moved };
  });
}
