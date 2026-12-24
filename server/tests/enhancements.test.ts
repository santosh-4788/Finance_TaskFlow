import ExcelJS from 'exceljs';
import { DateTime } from 'luxon';
import { beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '../src/lib/db';
import { orgTz } from '../src/lib/time';
import { describeRule, occurrenceDates } from '../src/services/recurrence';
import { runReminders } from '../src/services/reminders';
import { dayOffset, firstInstance, login, mkOrg, oneTime, type Client } from './helpers';

let org: Awaited<ReturnType<typeof mkOrg>>;
let sup: Client, mgrA: Client, mgrB: Client, a1: Client, a2: Client;
const act = (c: Client, id: number, a: string, body: object = {}) => c.post(`/api/instances/${id}/actions/${a}`, body);
const wall = (date: string, time: string) => DateTime.fromISO(`${date}T${time}`, { zone: orgTz() }).toJSDate();
const notes = (userId: number, instanceId: number, type?: string) => prisma.notification.findMany({ where: { userId, instanceId, ...(type ? { type: type as any } : {}) }, orderBy: { id: 'asc' } });

beforeAll(async () => {
  org = await mkOrg();
  [sup, mgrA, mgrB, a1, a2] = await Promise.all([org.superU, org.mgrA, org.mgrB, org.a1, org.a2].map(login));
});

describe('recurrence: several days a month + quarterly', () => {
  const base = { frequency: 'MONTHLY' as const, interval: 1, startDate: '2026-01-01' };
  it('generates every listed day, clamps short months and collapses duplicates', () => {
    expect(occurrenceDates({ ...base, monthDays: [7, 1] }, { until: '2026-03-31' })).toEqual(['2026-01-01', '2026-01-07', '2026-02-01', '2026-02-07', '2026-03-01', '2026-03-07']);
    expect(occurrenceDates({ ...base, monthDays: [30, 31, -1] }, { until: '2026-02-28', from: '2026-02-01' })).toEqual(['2026-02-28']);
    expect(occurrenceDates({ ...base, monthDays: [1, 7], maxOccurrences: 3 }, { until: '2027-01-01' })).toHaveLength(3);
  });
  it('describes the rules in words', () => {
    expect(describeRule({ ...base, monthDays: [1, 7] })).toBe('Every month on day 1 and day 7');
    expect(describeRule({ ...base, interval: 3, monthDay: 15 })).toBe('Every quarter on day 15');
    expect(describeRule({ ...base, monthDays: [1, -1], interval: 2 })).toBe('Every 2 months on day 1 and the last day');
  });
  it('a salary task on the 1st and 7th creates both occurrences and reminds 2 days before each', async () => {
    const start = DateTime.now().setZone(orgTz()).plus({ months: 1 }).startOf('month').toFormat('yyyy-LL-dd');
    const r = await mgrA.post('/api/tasks', {
      title: 'Send salary payment', assigneeIds: [org.a1.id], type: 'RECURRING', saveAs: 'assign',
      recurrence: { frequency: 'MONTHLY', interval: 1, monthDays: [1, 7], startDate: start, startTime: '10:00', endTime: '18:00' },
      reminders: { beforeDueMinutes: [2 * 24 * 60], atDue: true, afterOverdueMinutes: [] },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const occ = await prisma.taskInstance.findMany({ where: { taskId: r.body.taskId }, orderBy: { scheduledDate: 'asc' }, take: 2 });
    expect(occ.map((o) => o.scheduledDate.slice(8))).toEqual(['01', '07']);
    // 2 days before the 7th (at 18:00 due time) -> one DUE_SOON for that occurrence, never twice
    const twoDaysBefore = new Date(occ[1].dueAt.getTime() - 2 * 864e5 + 60_000);
    await runReminders(twoDaysBefore);
    await runReminders(twoDaysBefore);
    expect(await notes(org.a1.id, occ[1].id, 'DUE_SOON')).toHaveLength(1);
    expect(await notes(org.a1.id, occ[1].id, 'DUE_SOON').then((n) => n[0].title)).toContain('Send salary payment');
  });
});

describe('reminders: repeating overdue, specific times, editing', () => {
  it('overdue work reminds the assignee every day until it is completed', async () => {
    const t = (await mgrA.post('/api/tasks', oneTime([org.a1.id], { title: 'Daily nag' }))).body.taskId;
    const i = await firstInstance(t);
    const due = dayOffset(-3);
    await prisma.taskInstance.update({ where: { id: i.id }, data: { startAt: wall(dayOffset(-4), '09:00'), dueAt: wall(due, '18:00') } });
    const repeat = async () => (await notes(org.a1.id, i.id, 'OVERDUE')).filter((n) => n.dedupeKey.startsWith('overdue-repeat'));
    await runReminders(wall(dayOffset(-1), '08:00')); // before the 09:00 reminder time
    expect(await repeat()).toHaveLength(0);
    await runReminders(wall(dayOffset(-1), '09:05'));
    await runReminders(wall(dayOffset(-1), '15:00'));
    expect(await repeat()).toHaveLength(1);
    expect((await repeat())[0].title).toMatch(/Still overdue \(2 days\)/);
    await runReminders(wall(dayOffset(0), '09:01'));
    expect(await repeat()).toHaveLength(2);
    await act(a1, i.id, 'complete', { remarks: 'finally' });
    await runReminders(wall(dayOffset(1), '09:30'));
    expect(await repeat()).toHaveLength(2); // stopped
  });

  it('weekly repeat, or none, can be chosen per task; reminder time is configurable', async () => {
    const mk = async (reminders: object) => {
      const t = (await mgrA.post('/api/tasks', oneTime([org.a2.id], { reminders }))).body.taskId;
      const i = await firstInstance(t);
      await prisma.taskInstance.update({ where: { id: i.id }, data: { startAt: wall(dayOffset(-10), '09:00'), dueAt: wall(dayOffset(-7), '18:00') } });
      return i.id;
    };
    const none = await mk({ overdueRepeat: 'none' });
    const weekly = await mk({ overdueRepeat: 'weekly', overdueRepeatTime: '14:00' });
    await runReminders(wall(dayOffset(0), '13:00'));
    expect((await notes(org.a2.id, weekly, 'OVERDUE')).filter((n) => n.dedupeKey.startsWith('overdue-repeat'))).toHaveLength(0);
    await runReminders(wall(dayOffset(0), '14:30')); // 7 days overdue -> weekly fires
    expect((await notes(org.a2.id, weekly, 'OVERDUE')).filter((n) => n.dedupeKey.startsWith('overdue-repeat'))).toHaveLength(1);
    expect((await notes(org.a2.id, none, 'OVERDUE')).filter((n) => n.dedupeKey.startsWith('overdue-repeat'))).toHaveLength(0);
  });

  it('a long-overdue recurring task sends one daily reminder per person, not one per missed occurrence', async () => {
    const r = await mgrA.post('/api/tasks', {
      title: 'Ignored daily log', assigneeIds: [org.a2.id], type: 'RECURRING', saveAs: 'assign',
      recurrence: { frequency: 'DAILY', interval: 1, startDate: dayOffset(0), endDate: dayOffset(4), startTime: '09:00', endTime: '10:00' },
    });
    const occ = await prisma.taskInstance.findMany({ where: { taskId: r.body.taskId }, orderBy: { scheduledDate: 'asc' } });
    // pretend all 5 were due on the 5 days before yesterday
    for (const [k, o] of occ.entries()) await prisma.taskInstance.update({ where: { id: o.id }, data: { startAt: wall(dayOffset(-6 + k), '09:00'), dueAt: wall(dayOffset(-6 + k), '10:00') } });
    await runReminders(wall(dayOffset(0), '09:30'));
    const sent = await prisma.notification.findMany({ where: { userId: org.a2.id, instanceId: { in: occ.map((o) => o.id) }, dedupeKey: { startsWith: 'overdue-repeat' } } });
    expect(sent).toHaveLength(1);
    expect(sent[0].instanceId).toBe(occ[4].id); // the latest missed occurrence
    expect(sent[0].body).toMatch(/5 occurrences of this recurring task are overdue/);
  });

  it('a reminder at a specific date and time fires once', async () => {
    const at = DateTime.now().plus({ hours: 5 }).startOf('minute').toUTC().toISO()!;
    const t = (await mgrA.post('/api/tasks', oneTime([org.a1.id], { reminders: { customAt: [at] } }))).body.taskId;
    const i = await firstInstance(t);
    await runReminders(new Date(Date.parse(at) - 60_000));
    expect(await notes(org.a1.id, i.id, 'REMINDER')).toHaveLength(0);
    await runReminders(new Date(Date.parse(at) + 60_000));
    await runReminders(new Date(Date.parse(at) + 120_000));
    expect(await notes(org.a1.id, i.id, 'REMINDER')).toHaveLength(1);
  });

  it('the assigner (and assignee) edit reminders after assignment; others cannot; bad input is rejected', async () => {
    const t = (await mgrA.post('/api/tasks', oneTime([org.a1.id]))).body.taskId;
    const r = await mgrA.put(`/api/tasks/${t}/reminders`, { beforeDueMinutes: [2880, 60], atDue: false, overdueRepeat: 'weekly', overdueRepeatTime: '08:30' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.reminders).toMatchObject({ beforeDueMinutes: [2880, 60], atDue: false, overdueRepeat: 'weekly', overdueRepeatTime: '08:30' });
    expect((await prisma.task.findUniqueOrThrow({ where: { id: t } })).reminders).toMatchObject({ overdueRepeat: 'weekly' });
    expect((await a1.put(`/api/tasks/${t}/reminders`, { atDue: true, overdueRepeat: 'weekly', overdueRepeatTime: '08:30', beforeDueMinutes: [2880, 60] })).status).toBe(200); // assignees may tune reminders too
    expect((await a2.put(`/api/tasks/${t}/reminders`, { atDue: true })).status).toBe(404); // not involved
    expect((await mgrB.put(`/api/tasks/${t}/reminders`, { atDue: true })).status).toBe(404);
    expect((await mgrA.put(`/api/tasks/${t}/reminders`, { overdueRepeat: 'hourly' })).status).toBe(400);
    expect((await mgrA.put(`/api/tasks/${t}/reminders`, { customAt: ['not a date'] })).status).toBe(400);
    const rel = (await mgrA.get(`/api/tasks/${t}/relations`)).body;
    expect(rel.reminders.overdueRepeatTime).toBe('08:30');
  });

  it('new tasks default to a daily overdue reminder', async () => {
    const t = (await mgrA.post('/api/tasks', oneTime([org.a1.id]))).body.taskId;
    expect((await prisma.task.findUniqueOrThrow({ where: { id: t } })).reminders).toMatchObject({ overdueRepeat: 'daily', overdueRepeatTime: '09:00' });
  });
});

describe('multiple assignees on a live task', () => {
  it('adds people to a one-time task with the current schedule and notifies them', async () => {
    const t = (await mgrA.post('/api/tasks', oneTime([org.a1.id], { title: 'Team effort' }))).body.taskId;
    const first = await firstInstance(t);
    await mgrA.patch(`/api/instances/${first.id}`, { scope: 'THIS', dueDate: dayOffset(6) });
    const r = await mgrA.post(`/api/tasks/${t}/assignees`, { userIds: [org.a2.id] });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.assignees.map((a: any) => a.user.id).sort()).toEqual([org.a1.id, org.a2.id].sort());
    const added = await firstInstance(t, org.a2.id);
    expect(added.dueAt.toISOString()).toBe((await prisma.taskInstance.findUniqueOrThrow({ where: { id: first.id } })).dueAt.toISOString());
    expect(await notes(org.a2.id, added.id, 'ASSIGNED')).toHaveLength(1);
    // a2 now sees it in their own list
    expect((await a2.get('/api/instances?view=assigned-to-me')).body.items.some((i: any) => i.id === added.id)).toBe(true);
    expect((await mgrA.post(`/api/tasks/${t}/assignees`, { userIds: [org.a2.id] })).status).toBe(400); // already assigned
    expect((await a1.post(`/api/tasks/${t}/assignees`, { userIds: [org.a2.id] })).status).toBe(403);
    expect((await mgrA.post(`/api/tasks/${t}/assignees`, { userIds: [org.b1.id] })).status).toBe(403); // outside mgrA's line
  });

  it('people added after the deadline passed get fresh time instead of instantly-overdue work', async () => {
    const t = (await mgrA.post('/api/tasks', oneTime([org.a1.id]))).body.taskId;
    const i = await firstInstance(t);
    await prisma.taskInstance.update({ where: { id: i.id }, data: { startAt: new Date(Date.now() - 10 * 864e5), dueAt: new Date(Date.now() - 8 * 864e5) } });
    await act(a1, i.id, 'complete', { remarks: 'done' });
    await act(mgrA, i.id, 'approve');
    expect((await mgrA.post(`/api/tasks/${t}/assignees`, { userIds: [org.a2.id] })).status).toBe(201);
    const added = await firstInstance(t, org.a2.id);
    expect(added.dueAt.getTime()).toBeGreaterThan(Date.now());
    expect(Math.round((added.dueAt.getTime() - added.startAt.getTime()) / 864e5)).toBe(2); // same working time as the original
    expect(added.status).toBe('ASSIGNED');
  });

  it('adds people to a recurring task from today onward', async () => {
    const r = await mgrA.post('/api/tasks', {
      title: 'Daily standup', assigneeIds: [org.a1.id], type: 'RECURRING', saveAs: 'assign',
      recurrence: { frequency: 'DAILY', interval: 1, startDate: dayOffset(0), endDate: dayOffset(5), startTime: '09:00', endTime: '23:59' },
    });
    const t = r.body.taskId;
    expect((await mgrA.post(`/api/tasks/${t}/assignees`, { userIds: [org.a2.id] })).status).toBe(201);
    const a2dates = (await prisma.taskInstance.findMany({ where: { taskId: t, assigneeId: org.a2.id }, orderBy: { scheduledDate: 'asc' } })).map((x) => x.scheduledDate);
    expect(a2dates).toEqual([0, 1, 2, 3, 4, 5].map(dayOffset));
    expect(await prisma.taskInstance.count({ where: { taskId: t, assigneeId: org.a1.id } })).toBe(6); // untouched, no duplicates
  });

  it('removing a person cancels their open work; the last assignee cannot be removed', async () => {
    const t = (await mgrA.post('/api/tasks', oneTime([org.a1.id, org.a2.id]))).body.taskId;
    const i2 = await firstInstance(t, org.a2.id);
    const r = await mgrA.del(`/api/tasks/${t}/assignees/${org.a2.id}?reason=Not needed`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.cancelled).toBe(1);
    expect((await prisma.taskInstance.findUniqueOrThrow({ where: { id: i2.id } })).status).toBe('CANCELLED');
    expect(await notes(org.a2.id, i2.id, 'CANCELLED')).toHaveLength(1);
    expect((await mgrA.del(`/api/tasks/${t}/assignees/${org.a1.id}`)).status).toBe(409);
  });
});

describe('reassigning and multi-person tasks (GoodDay bugs 14239-14246)', () => {
  const rel = async (c: Client, t: number) => (await c.get(`/api/tasks/${t}/relations`)).body;

  it('reassigning moves the same work item and keeps the assignee list in step - no stale person, no duplicate copy', async () => {
    const t = (await mgrA.post('/api/tasks', oneTime([org.a1.id], { title: 'Reassign me' }))).body.taskId;
    const i = await firstInstance(t);
    await a1.post(`/api/instances/${i.id}/comments`, { body: 'a1 was here' });
    expect((await act(mgrA, i.id, 'reassign', { toUserId: org.a2.id })).status).toBe(200);
    // one task record, one work item, history and comments kept on it
    expect(await prisma.taskInstance.count({ where: { taskId: t } })).toBe(1);
    expect((await prisma.taskAssignee.findMany({ where: { taskId: t } })).map((a) => a.userId)).toEqual([org.a2.id]);
    expect((await rel(mgrA, t)).assignees.map((a: any) => a.user.id)).toEqual([org.a2.id]);
    const d = (await a2.get(`/api/instances/${i.id}`)).body.instance;
    expect(d.comments.map((c: any) => c.body)).toContain('a1 was here');
    // the new assignee cannot be "added" again (that used to create a second copy)
    expect((await mgrA.post(`/api/tasks/${t}/assignees`, { userIds: [org.a2.id] })).status).toBe(400);
    expect(await prisma.taskInstance.count({ where: { taskId: t } })).toBe(1);
    // the previous assignee can be added back as a new person
    expect((await mgrA.post(`/api/tasks/${t}/assignees`, { userIds: [org.a1.id] })).status).toBe(201);
  });

  it('cannot reassign a one-time task to someone who already works on it', async () => {
    const t = (await mgrA.post('/api/tasks', oneTime([org.a1.id, org.a2.id]))).body.taskId;
    const i1 = await firstInstance(t, org.a1.id);
    expect((await act(mgrA, i1.id, 'reassign', { toUserId: org.a2.id })).status).toBe(409);
  });

  it('the assigner is never added to their own task through "Add people"', async () => {
    const t = (await mgrA.post('/api/tasks', oneTime([org.a1.id]))).body.taskId;
    expect((await mgrA.post(`/api/tasks/${t}/assignees`, { userIds: [org.mgrA.id] })).status).toBe(400);
    expect((await rel(mgrA, t)).createdById).toBe(org.mgrA.id);
  });

  it('a manager can pass on a task they received to their own team', async () => {
    const head = await login(org.head);
    const t = (await head.post('/api/tasks', oneTime([org.mgrA.id], { title: 'Delegate me' }))).body.taskId;
    const i = await firstInstance(t);
    const d = (await mgrA.get(`/api/instances/${i.id}`)).body.instance;
    expect(d.actions).toContain('reassign');
    expect((await act(mgrA, i.id, 'reassign', { toUserId: org.a1.id })).status).toBe(200);
    expect((await prisma.taskInstance.findUniqueOrThrow({ where: { id: i.id } })).assigneeId).toBe(org.a1.id);
    expect(await notes(org.head.id, i.id, 'REASSIGNED')).toHaveLength(1); // the assigner is told
    // an employee who received work cannot pass it on
    const t2 = (await mgrA.post('/api/tasks', oneTime([org.a1.id]))).body.taskId;
    expect((await act(a1, (await firstInstance(t2)).id, 'reassign', { toUserId: org.a2.id })).status).toBe(403);
  });

  it('a task given to several people goes to review only when all of them have completed it', async () => {
    const t = (await mgrA.post('/api/tasks', oneTime([org.a1.id, org.a2.id], { title: 'Joint report' }))).body.taskId;
    const i1 = await firstInstance(t, org.a1.id);
    const i2 = await firstInstance(t, org.a2.id);
    expect((await act(a1, i1.id, 'complete', { remarks: 'my half' })).status).toBe(200);
    const pending = async () => (await mgrA.get('/api/instances?view=pending-review')).body.items.filter((x: any) => x.taskId === t);
    expect(await pending()).toHaveLength(0); // a2 is still working
    expect((await notes(org.mgrA.id, i1.id, 'SUBMITTED'))[0].title).toMatch(/^Progress:/);
    // the assigner sees ONE row for the task, standing at the copy that is furthest behind
    const mine = (await mgrA.get('/api/instances?view=assigned-by-me&pageSize=100')).body.items.filter((x: any) => x.taskId === t);
    expect(mine.map((x: any) => x.id)).toEqual([i2.id]);
    expect(mine[0].peers.map((p: any) => p.assignee.id)).toEqual([org.a1.id]);
    const d1 = (await a1.get(`/api/instances/${i1.id}`)).body.instance;
    expect(d1.waitingOn).toBe(1);
    expect(d1.peers).toEqual([]); // co-assignee details are for the assigner only
    // the assigner's view of a2's copy includes what a1 did on theirs
    expect((await mgrA.get(`/api/instances/${i2.id}`)).body.instance.teamActivity.some((a: any) => a.instanceId === i1.id && a.to === 'PENDING_REVIEW')).toBe(true);
    expect((await act(a2, i2.id, 'complete', { remarks: 'other half' })).status).toBe(200);
    expect((await pending()).map((x: any) => x.id).sort()).toEqual([i1.id, i2.id].sort());
    expect((await notes(org.mgrA.id, i2.id, 'SUBMITTED'))[0].title).toMatch(/^Review needed:/);
  });

  it('an assignee left behind by a reassignment made before the fix is hidden, and one with only cancelled work can be removed', async () => {
    const t = (await mgrA.post('/api/tasks', oneTime([org.a1.id, org.a2.id]))).body.taskId;
    const i1 = await firstInstance(t, org.a1.id);
    // Old behaviour: a1's copy was moved to someone else without updating the assignee list.
    await prisma.taskInstance.update({ where: { id: i1.id }, data: { assigneeId: org.mgrA.id } });
    expect((await rel(mgrA, t)).assignees.map((a: any) => a.user.id).sort()).toEqual([org.mgrA.id, org.a2.id].sort());
    // Only cancelled work left: shown as cancelled, and removable even though they are not "active".
    await prisma.taskInstance.update({ where: { id: i1.id }, data: { assigneeId: org.a1.id, status: 'CANCELLED' } });
    expect((await rel(mgrA, t)).assignees.find((a: any) => a.user.id === org.a1.id).group).toBe('CLOSED');
    expect((await mgrA.del(`/api/tasks/${t}/assignees/${org.a1.id}`)).status).toBe(200);
    expect((await rel(mgrA, t)).assignees.map((a: any) => a.user.id)).toEqual([org.a2.id]);
  });
});

describe('change notifications', () => {
  it('assignees (not the editor) are told when details or deadlines change', async () => {
    const t = (await mgrA.post('/api/tasks', oneTime([org.a1.id, org.a2.id]))).body.taskId;
    const i1 = await firstInstance(t, org.a1.id);
    await mgrA.patch(`/api/instances/${i1.id}`, { scope: 'THIS', dueDate: dayOffset(4), priority: 'HIGH' });
    const n = await notes(org.a1.id, i1.id, 'UPDATED');
    expect(n).toHaveLength(1);
    expect(n[0].body).toMatch(/priority/);
    expect(n[0].body).toMatch(/due date/);
    expect(await prisma.notification.count({ where: { userId: org.mgrA.id, type: 'UPDATED' } })).toBe(0);
    // "all copies" edit on a multi-assignee one-time task -> both people
    await mgrA.patch(`/api/instances/${i1.id}`, { scope: 'SERIES', title: 'Renamed for everyone' });
    expect(await prisma.notification.count({ where: { type: 'UPDATED', userId: { in: [org.a1.id, org.a2.id] }, title: { contains: 'Renamed for everyone' } } })).toBe(2);
  });
});

describe('Excel exports', () => {
  const download = async (c: Client, qs: string) => {
    const r = await c.get(`/api/projects/export.xlsx?${qs}`).buffer(true).parse((res, cb) => { const chunks: Buffer[] = []; res.on('data', (d: Buffer) => chunks.push(d)); res.on('end', () => cb(null, Buffer.concat(chunks))); });
    return r;
  };
  it('produces formatted workbooks with only what the user may see', async () => {
    const pid = (await mgrA.post('/api/projects', { name: 'Export proj', memberIds: [org.a1.id, org.a2.id] })).body.projectId;
    const late = (await mgrA.post('/api/tasks', oneTime([org.a1.id], { projectId: pid, title: 'Late one' }))).body.taskId;
    await mgrA.post('/api/tasks', oneTime([org.a2.id], { projectId: pid, title: 'Other person task' }));
    const li = await firstInstance(late);
    await prisma.taskInstance.update({ where: { id: li.id }, data: { startAt: new Date(Date.now() - 5 * 864e5), dueAt: new Date(Date.now() - 2 * 864e5) } });

    const r = await download(mgrA, `report=all&projectId=${pid}`);
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toContain('spreadsheetml');
    expect(r.headers['content-disposition']).toMatch(/onetask-all-export-proj-.*\.xlsx/);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(r.body);
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Projects', 'All tasks', 'By person', 'Tasks by person', 'Pending', 'Completed', 'Overdue']);
    const overdue = wb.getWorksheet('Overdue')!;
    expect(overdue.getRow(1).getCell(4).value).toBe('Task');
    expect(overdue.getRow(2).getCell(4).value).toBe('Late one');
    expect(overdue.getRow(2).getCell(16).value).toBe('Yes');
    expect(wb.getWorksheet('All tasks')!.rowCount).toBe(3);

    // an employee's export only contains their own work
    const mine = new ExcelJS.Workbook();
    await mine.xlsx.load((await download(a1, `report=tasks&projectId=${pid}`)).body);
    const titles = mine.worksheets[0].getColumn(4).values.slice(2);
    expect(titles).toEqual(['Late one']);
    expect((await mgrB.get(`/api/projects/export.xlsx?report=tasks&projectId=${pid}`)).status).toBe(404);
    expect((await mgrA.get('/api/projects/export.xlsx?report=bogus')).status).toBe(400);
  });
});
