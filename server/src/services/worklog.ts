/**
 * Per-work-item checklists and time tracking.
 *
 *  - Checklist: the assignee (or whoever has authority over the item) adds, ticks, renames, reorders and removes
 *    items while the work is still open or waiting for review. Finished / closed work is read-only.
 *  - Time log: only the assignee logs time spent on their own work (never in the future, max 24h per entry);
 *    they may delete their own entries until the item is disposed. Everyone who can see the item sees the log.
 */
import type { InstanceStatus } from '../lib/enums';
import { audit } from '../lib/audit';
import { prisma } from '../lib/db';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { cleanText } from '../lib/html';
import { isValidDate, todayISO } from '../lib/time';
import { Access } from './permissions';

const CHECKLIST_LOCKED: InstanceStatus[] = ['COMPLETED', 'APPROVED', 'DISPOSED', 'CANCELLED', 'SKIPPED'];
const TIME_LOCKED: InstanceStatus[] = ['DISPOSED', 'CANCELLED', 'SKIPPED'];
const MAX_ITEMS = 100;

async function load(access: Access, instanceId: number) {
  const i = await prisma.taskInstance.findUnique({ where: { id: instanceId }, include: { task: { select: { createdById: true, projectId: true } } } });
  if (!i || !(await access.canViewInstance(i))) throw notFound('Task not found');
  return i;
}

async function loadForChecklist(access: Access, instanceId: number) {
  const i = await load(access, instanceId);
  if (!(i.assigneeId === access.actor.id || (await access.hasAuthority(i)))) throw forbidden('Only the assignee or the assigner can change the checklist');
  if (CHECKLIST_LOCKED.includes(i.status)) throw conflict('The checklist of finished or closed work can no longer be changed');
  return i;
}

const itemText = (t: string | undefined) => {
  const v = cleanText(t).slice(0, 300);
  if (!v) throw badRequest('Checklist item text is required');
  return v;
};

export async function getWorklog(instanceId: number) {
  const [checklist, entries] = await Promise.all([
    prisma.checklistItem.findMany({ where: { instanceId }, orderBy: [{ position: 'asc' }, { id: 'asc' }] }),
    prisma.timeEntry.findMany({ where: { instanceId }, orderBy: [{ loggedOn: 'desc' }, { id: 'desc' }] }),
  ]);
  const names = new Map((await prisma.user.findMany({ where: { id: { in: [...new Set(entries.map((e) => e.userId))] } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  return {
    checklist: checklist.map((c) => ({ id: c.id, text: c.text, done: c.done, doneAt: c.doneAt, position: c.position })),
    timeEntries: entries.map((e) => ({ id: e.id, minutes: e.minutes, note: e.note, loggedOn: e.loggedOn, user: { id: e.userId, name: names.get(e.userId) ?? 'Unknown' }, createdAt: e.createdAt })),
    timeSpentMinutes: entries.reduce((s, e) => s + e.minutes, 0),
  };
}

export async function addChecklistItem(access: Access, instanceId: number, text: string, ip?: string | null) {
  await loadForChecklist(access, instanceId);
  const count = await prisma.checklistItem.count({ where: { instanceId } });
  if (count >= MAX_ITEMS) throw badRequest(`A checklist can have at most ${MAX_ITEMS} items`);
  const last = await prisma.checklistItem.findFirst({ where: { instanceId }, orderBy: { position: 'desc' }, select: { position: true } });
  const item = await prisma.checklistItem.create({ data: { instanceId, text: itemText(text), position: (last?.position ?? -1) + 1, createdById: access.actor.id } });
  await audit(prisma, access.actor.id, 'checklist.add', 'TaskInstance', instanceId, { itemId: item.id }, ip);
  return item;
}

export async function updateChecklistItem(access: Access, instanceId: number, itemId: number, patch: { text?: string; done?: boolean; position?: number }, ip?: string | null) {
  await loadForChecklist(access, instanceId);
  const item = await prisma.checklistItem.findFirst({ where: { id: itemId, instanceId } });
  if (!item) throw notFound('Checklist item not found');
  const data: Record<string, unknown> = {};
  if (patch.text !== undefined) data.text = itemText(patch.text);
  if (patch.done !== undefined && patch.done !== item.done) Object.assign(data, { done: patch.done, doneAt: patch.done ? new Date() : null, doneById: patch.done ? access.actor.id : null });
  if (patch.position !== undefined) {
    // Move to an index: rewrite positions so they stay dense 0..n-1.
    const all = await prisma.checklistItem.findMany({ where: { instanceId }, orderBy: [{ position: 'asc' }, { id: 'asc' }], select: { id: true } });
    const ids = all.map((a) => a.id).filter((x) => x !== itemId);
    ids.splice(Math.max(0, Math.min(ids.length, patch.position)), 0, itemId);
    await prisma.$transaction(ids.map((id, position) => prisma.checklistItem.update({ where: { id }, data: { position } })));
  }
  if (Object.keys(data).length) await prisma.checklistItem.update({ where: { id: itemId }, data });
  await audit(prisma, access.actor.id, 'checklist.update', 'TaskInstance', instanceId, { itemId, changed: Object.keys(patch) }, ip);
}

export async function deleteChecklistItem(access: Access, instanceId: number, itemId: number, ip?: string | null) {
  await loadForChecklist(access, instanceId);
  const r = await prisma.checklistItem.deleteMany({ where: { id: itemId, instanceId } });
  if (!r.count) throw notFound('Checklist item not found');
  await audit(prisma, access.actor.id, 'checklist.delete', 'TaskInstance', instanceId, { itemId }, ip);
}

export async function logTime(access: Access, instanceId: number, input: { minutes: number; note?: string; date?: string }, ip?: string | null) {
  const i = await load(access, instanceId);
  if (i.assigneeId !== access.actor.id) throw forbidden('Only the assignee can log time on this task');
  if (TIME_LOCKED.includes(i.status)) throw conflict('Time can no longer be logged on this task');
  if (!Number.isInteger(input.minutes) || input.minutes < 1 || input.minutes > 24 * 60) throw badRequest('Time spent must be between 1 minute and 24 hours');
  const day = input.date ?? todayISO();
  if (!isValidDate(day)) throw badRequest('Date is invalid');
  if (day > todayISO()) throw badRequest('You cannot log time in the future');
  const e = await prisma.timeEntry.create({ data: { instanceId, userId: access.actor.id, minutes: input.minutes, note: cleanText(input.note).slice(0, 500), loggedOn: day } });
  await audit(prisma, access.actor.id, 'time.log', 'TaskInstance', instanceId, { entryId: e.id, minutes: e.minutes, day }, ip);
  return e;
}

export async function deleteTime(access: Access, instanceId: number, entryId: number, ip?: string | null) {
  const i = await load(access, instanceId);
  const e = await prisma.timeEntry.findFirst({ where: { id: entryId, instanceId } });
  if (!e) throw notFound('Time entry not found');
  if (!(e.userId === access.actor.id || access.isSuper)) throw forbidden('You can only remove your own time entries');
  if (TIME_LOCKED.includes(i.status) && !access.isSuper) throw conflict('This task is closed');
  await prisma.timeEntry.delete({ where: { id: entryId } });
  await audit(prisma, access.actor.id, 'time.delete', 'TaskInstance', instanceId, { entryId, minutes: e.minutes }, ip);
}

/** Checklist progress + logged time for many instances at once (list rows). */
export async function worklogSummary(instanceIds: number[]) {
  if (!instanceIds.length) return () => ({ checklist: { done: 0, total: 0 }, timeSpentMinutes: 0 });
  const [items, time] = await Promise.all([
    prisma.checklistItem.groupBy({ by: ['instanceId', 'done'], where: { instanceId: { in: instanceIds } }, _count: { _all: true } }),
    prisma.timeEntry.groupBy({ by: ['instanceId'], where: { instanceId: { in: instanceIds } }, _sum: { minutes: true } }),
  ]);
  return (id: number) => {
    const mine = items.filter((x) => x.instanceId === id);
    return {
      checklist: { done: mine.filter((x) => x.done).reduce((s, x) => s + x._count._all, 0), total: mine.reduce((s, x) => s + x._count._all, 0) },
      timeSpentMinutes: time.find((t) => t.instanceId === id)?._sum.minutes ?? 0,
    };
  };
}
