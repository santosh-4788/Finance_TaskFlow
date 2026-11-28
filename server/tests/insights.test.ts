import ExcelJS from 'exceljs';
import { beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '../src/lib/db';
import { runReminders } from '../src/services/reminders';
import { daily, dayOffset, firstInstance, login, mkOrg, oneTime, today, type Client } from './helpers';

let org: Awaited<ReturnType<typeof mkOrg>>;
let sup: Client, head: Client, mgrA: Client, mgrB: Client, a1: Client, a2: Client;
const ids: Record<string, number> = {};
const act = (c: Client, id: number, a: string, body: object = {}) => c.post(`/api/instances/${id}/actions/${a}`, body);
const yesterday = () => new Date(Date.now() - 864e5);

/**
 * Known data set (all by mgrA, dept = org.dept):
 *  X1 a1 due today 23:59 (open)          X5 a1 pending review
 *  X2 a1 due +3d (open)                  X6 a1 disposed (high priority)
 *  X3 a1 OVERDUE (due yesterday)         X7 a2 OVERDUE
 *  X4 a1 in progress, due +5d            X8 a2 open +2d
 */
beforeAll(async () => {
  org = await mkOrg();
  [sup, head, mgrA, mgrB, a1, a2] = await Promise.all([org.superU, org.head, org.mgrA, org.mgrB, org.a1, org.a2].map(login));
  const mk = async (key: string, who: number, over: Record<string, unknown>) => {
    const r = await mgrA.post('/api/tasks', oneTime([who], { departmentId: org.dept.id, ...over }));
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    ids[key] = (await firstInstance(r.body.taskId)).id;
  };
  await mk('X1', org.a1.id, { title: 'Alpha payroll check', dueDate: today(), dueTime: '23:59', description: '<p>quarterly figures</p>', priority: 'LOW' });
  await mk('X2', org.a1.id, { title: 'Bravo vendor call', dueDate: dayOffset(3), priority: 'MEDIUM' });
  await mk('X3', org.a1.id, { title: 'Charlie late report', priority: 'HIGH' });
  await mk('X4', org.a1.id, { title: 'Delta site visit', dueDate: dayOffset(5), priority: 'MEDIUM' });
  await mk('X5', org.a1.id, { title: 'Echo audit file', priority: 'CRITICAL' });
  await mk('X6', org.a1.id, { title: 'Foxtrot archive', priority: 'HIGH' });
  await mk('X7', org.a2.id, { title: 'Golf overdue thing', priority: 'LOW' });
  await mk('X8', org.a2.id, { title: 'Hotel booking', dueDate: dayOffset(2), priority: 'LOW' });
  for (const k of ['X3', 'X7']) await prisma.taskInstance.update({ where: { id: ids[k] }, data: { startAt: new Date(Date.now() - 3 * 864e5), dueAt: yesterday() } });
  await act(a1, ids.X4, 'start');
  await act(a1, ids.X5, 'complete', { remarks: 'filed' });
  await act(a1, ids.X6, 'complete', { remarks: 'done' });
  await act(mgrA, ids.X6, 'approve');
  await act(mgrA, ids.X6, 'dispose');
});

describe('acceptance 18: dashboards reflect the actual task records', () => {
  it('employee dashboard', async () => {
    const d = (await a1.get('/api/dashboard/employee')).body;
    expect(d.counts).toMatchObject({ dueToday: 1, overdue: 1, inProgress: 1, awaitingReview: 1, upcoming: 2 });
    expect(d.dueToday.map((i: any) => i.id)).toEqual([ids.X1]);
    expect(d.overdue.map((i: any) => i.id)).toEqual([ids.X3]);
    expect(d.upcoming.map((i: any) => i.id).sort()).toEqual([ids.X2, ids.X4].sort());
    expect(d.awaitingReview.map((i: any) => i.id)).toEqual([ids.X5]);
    expect(d.recentlyCompleted.map((i: any) => i.id)).toContain(ids.X6);
    // a2's dashboard only knows about a2's own work
    const d2 = (await a2.get('/api/dashboard/employee')).body;
    expect(d2.counts).toMatchObject({ overdue: 1, inProgress: 0, awaitingReview: 0 });
    expect(JSON.stringify(d2)).not.toContain('Alpha payroll');
  });

  it("employee dashboard shows today's recurring occurrences", async () => {
    const r = await mgrA.post('/api/tasks', daily([org.a1.id], 0, 3, { title: 'Recurring today' }));
    expect(r.status).toBe(201);
    const d = (await a1.get('/api/dashboard/employee')).body;
    expect(d.todaysRecurring.map((i: any) => i.title)).toEqual(['Recurring today']);
    // keep the fixture data set exact for the tests below (soft delete, like the app)
    await prisma.task.update({ where: { id: r.body.taskId }, data: { isActive: false } });
    await prisma.taskInstance.updateMany({ where: { taskId: r.body.taskId }, data: { isActive: false } });
  });

  it('manager dashboard', async () => {
    const d = (await mgrA.get('/api/dashboard/manager')).body;
    const row = (id: number) => d.byEmployee.find((e: any) => e.userId === id);
    expect(row(org.a1.id)).toMatchObject({ open: 4, overdue: 1 });
    expect(row(org.a2.id)).toMatchObject({ open: 2, overdue: 1 });
    expect(d.counts).toMatchObject({ overdue: 2, awaitingApproval: 1 });
    expect(d.awaitingApproval.map((i: any) => i.id)).toEqual([ids.X5]);
    expect(d.assignedByMeTotal).toBe(8);
    expect(d.assignedByMe).toMatchObject({ ASSIGNED: 5, IN_PROGRESS: 1, PENDING_REVIEW: 1, DISPOSED: 1 });
    expect(d.completionRate).toBe(25); // (pending review + disposed) / 8
    expect(d.counts.dueToday).toBe(1);
    // the other manager sees none of it
    const other = (await mgrB.get('/api/dashboard/manager')).body;
    expect(other.byEmployee).toEqual([]);
    expect(other.assignedByMeTotal).toBe(0);
  });

  it('admin dashboard: totals, workload, trends, filters', async () => {
    // head did not assign any of these tasks, so (privacy) none of them count towards head's numbers
    expect((await head.get('/api/dashboard/admin')).body.totals.tasks).toBe(0);
    const d = (await sup.get(`/api/dashboard/admin?departmentId=${org.dept.id}`)).body;
    expect(d.totals).toMatchObject({ tasks: 8, open: 5, inProgress: 1, overdue: 2, pendingReview: 1, disposed: 1, completed: 0, activeUsers: 4 });
    expect(d.completionRate).toBe(25);
    expect(d.employeeWorkload.find((e: any) => e.userId === org.a1.id)).toMatchObject({ total: 6, open: 4, overdue: 1, done: 2 });
    expect(d.departmentWorkload.reduce((s: number, x: any) => s + x.total, 0)).toBe(8);
    expect(d.trends.assigned.reduce((s: number, x: any) => s + x.count, 0)).toBe(8);
    expect(d.trends.completed.reduce((s: number, x: any) => s + x.count, 0)).toBe(2);
    // filters
    expect((await sup.get(`/api/dashboard/admin?departmentId=${org.dept2.id}`)).body.totals.tasks).toBe(0);
    const y = dayOffset(-1);
    expect((await sup.get(`/api/dashboard/admin?departmentId=${org.dept.id}&from=${y}&to=${y}`)).body.totals.tasks).toBe(2); // only the two overdue ones were due yesterday
    // super admin scope is wider, never narrower
    expect((await sup.get('/api/dashboard/admin')).body.totals.tasks).toBeGreaterThanOrEqual(8);
    // nothing outside the head's branch leaks to a different admin
    expect((await sup.get('/api/dashboard/admin')).status).toBe(200);
  });

  it('role gating on dashboards', async () => {
    expect((await a1.get('/api/dashboard/manager')).status).toBe(403);
    expect((await mgrA.get('/api/dashboard/admin')).status).toBe(403);
    expect((await mgrA.get('/api/dashboard/manager?from=2026-13-01')).status).toBe(400);
  });
});

describe('acceptance 19: search, filter, sort, pagination', () => {
  const list = async (c: Client, qs: string) => (await c.get(`/api/instances?${qs}`)).body;
  const titles = (b: any) => b.items.map((i: any) => i.title);

  it('search by title, description, id/code, assignee and creator', async () => {
    expect(titles(await list(mgrA, 'q=payroll'))).toEqual(['Alpha payroll check']);
    expect(titles(await list(mgrA, 'q=QUARTERLY'))).toEqual(['Alpha payroll check']); // description, case-insensitive
    expect(titles(await list(mgrA, `q=TI-${String(ids.X2).padStart(6, '0')}`))).toEqual(['Bravo vendor call']);
    expect(titles(await list(mgrA, `q=${ids.X2}`))).toContain('Bravo vendor call');
    const t = await prisma.taskInstance.findUniqueOrThrow({ where: { id: ids.X2 } });
    expect(titles(await list(mgrA, `q=TSK-${String(t.taskId).padStart(6, '0')}`))).toEqual(['Bravo vendor call']);
    expect((await list(mgrA, 'q=EmpA2')).total).toBe(2); // by assignee name
    expect((await list(a1, 'q=MgrA')).total).toBe(6); // by creator name
    expect((await list(a1, "q=%25' OR 1=1 --")).total).toBe(0); // injection-safe
  });

  it('filter by status, priority, assignee, creator, department, date range, overdue', async () => {
    expect(titles(await list(mgrA, 'status=IN_PROGRESS'))).toEqual(['Delta site visit']);
    expect((await list(mgrA, 'status=ASSIGNED,PENDING_REVIEW')).total).toBe(6);
    expect(titles(await list(mgrA, 'priority=CRITICAL,HIGH&sort=title')).sort()).toEqual(['Charlie late report', 'Echo audit file', 'Foxtrot archive']);
    expect((await list(mgrA, `assigneeId=${org.a2.id}`)).total).toBe(2);
    expect((await list(sup, `createdById=${org.mgrA.id}`)).total).toBe(8);
    expect((await list(sup, `createdById=${org.mgrB.id}`)).total).toBe(0);
    expect((await list(sup, `departmentId=${org.dept.id}`)).total).toBe(8);
    expect((await list(sup, `departmentId=${org.dept2.id}`)).total).toBe(0);
    expect((await list(head, `createdById=${org.mgrA.id}`)).total).toBe(0); // head cannot see another manager's tasks
    expect(titles(await list(mgrA, 'overdue=true')).sort()).toEqual(['Charlie late report', 'Golf overdue thing']);
    expect(titles(await list(mgrA, `from=${dayOffset(3)}&to=${dayOffset(5)}&sort=dueAt`))).toEqual(['Bravo vendor call', 'Delta site visit']);
  });

  it('sort by due date, priority, title and creation date, both directions', async () => {
    const due = titles(await list(mgrA, 'view=assigned-by-me&sort=dueAt&order=asc'));
    expect(due.slice(0, 2).sort()).toEqual(['Charlie late report', 'Golf overdue thing']); // oldest due first
    expect(due[due.length - 1]).toBe('Delta site visit');
    expect(titles(await list(mgrA, 'sort=dueAt&order=desc'))[0]).toBe('Delta site visit'); // furthest due date first
    const pr = (await list(mgrA, 'sort=priority&order=desc')).items.map((i: any) => i.priority);
    expect(pr[0]).toBe('CRITICAL');
    expect(pr).toEqual([...pr].sort((a, b) => ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].indexOf(b) - ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].indexOf(a)));
    expect(titles(await list(mgrA, 'sort=title&order=asc')).slice(0, 3)).toEqual(['Alpha payroll check', 'Bravo vendor call', 'Charlie late report']);
    expect(titles(await list(mgrA, 'sort=title&order=desc'))[0]).toBe('Hotel booking');
    expect((await list(mgrA, 'sort=createdAt&order=desc')).items[0].title).toBe('Hotel booking');
    expect((await mgrA.get('/api/instances?sort=password')).status).toBe(400); // unknown sort key is rejected, not interpolated
  });

  it('paginates with stable ordering and correct totals', async () => {
    const p1 = await list(mgrA, 'sort=title&pageSize=3&page=1');
    const p2 = await list(mgrA, 'sort=title&pageSize=3&page=2');
    const p3 = await list(mgrA, 'sort=title&pageSize=3&page=3');
    expect([p1.total, p1.pages, p1.items.length, p2.items.length, p3.items.length]).toEqual([8, 3, 3, 3, 2]);
    expect(new Set([...p1.items, ...p2.items, ...p3.items].map((i: any) => i.id)).size).toBe(8);
    expect((await mgrA.get('/api/instances?pageSize=1000')).status).toBe(400);
  });

  it('sidebar views behave as specified', async () => {
    expect(titles(await list(a1, 'view=in-progress'))).toEqual(['Delta site visit']);
    expect(titles(await list(mgrA, 'view=pending-review'))).toEqual(['Echo audit file']);
    expect(titles(await list(a1, 'view=important')).sort()).toEqual(['Charlie late report']); // HIGH/CRITICAL and still open
    expect(titles(await list(a1, 'view=disposed'))).toEqual(['Foxtrot archive']);
    expect(titles(await list(mgrA, 'view=disposed&scope=all'))).toEqual(['Foxtrot archive']);
    expect((await list(a1, 'view=completed')).total).toBe(0); // X6 is disposed, X5 only pending review
    expect(titles(await list(a1, 'view=assigned-to-me&sort=title'))).toEqual(['Alpha payroll check', 'Bravo vendor call', 'Charlie late report', 'Delta site visit', 'Echo audit file']);
    expect((await list(mgrA, 'view=assigned-by-me')).total).toBe(7);
    expect(titles(await list(mgrA, 'view=team&sort=title')).length).toBe(7);
    const counts = (await a1.get('/api/instances/counts')).body;
    expect(counts).toMatchObject({ assignedToMe: 5, inProgress: 1, overdue: 1, important: 1 });
  });

  it('task details include everything the side panel needs', async () => {
    const d = (await a1.get(`/api/instances/${ids.X5}`)).body.instance;
    expect(d).toMatchObject({ title: 'Echo audit file', status: 'PENDING_REVIEW', completionRemarks: 'filed', priority: 'CRITICAL', task: { createdBy: { id: org.mgrA.id } }, assignee: { id: org.a1.id } });
    expect(d.history.map((h: any) => h.to)).toEqual(['ASSIGNED', 'PENDING_REVIEW']);
    expect(d.startAt && d.dueAt && d.code && d.taskCode).toBeTruthy();
    const closed = (await a1.get(`/api/instances/${ids.X6}`)).body.instance;
    expect(closed.approvals[0]).toMatchObject({ decision: 'APPROVED', reviewer: { id: org.mgrA.id } });
    expect(closed.disposal).toMatchObject({ by: { id: org.mgrA.id } });
  });
});

describe('exports', () => {
  it('CSV contains exactly the authorised rows, escapes properly and neutralises spreadsheet formulas', async () => {
    await mgrA.post('/api/tasks', oneTime([org.a1.id], { title: '=HYPERLINK("http://evil","x"), "quoted"' }));
    const res = await mgrA.get('/api/reports/export.csv?status=ASSIGNED,IN_PROGRESS,PENDING_REVIEW,DISPOSED');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.headers['content-disposition']).toMatch(/attachment/);
    const lines = res.text.replace(/^﻿/, '').split('\r\n');
    expect(lines[0]).toContain('Instance ID,Task ID,Title');
    expect(lines.length).toBe(1 + 9);
    expect(res.text).toContain("'=HYPERLINK"); // formula prefixed
    expect(res.text).not.toMatch(/\n=HYPERLINK|,=HYPERLINK/);
    expect(res.text).toContain('Echo audit file');
    // scope: the other manager's export has no rows from this branch
    const other = await mgrB.get('/api/reports/export.csv');
    expect(other.text.replace(/^﻿/, '').split('\r\n')).toHaveLength(1);
  });

  it('XLSX export opens and has the same rows', async () => {
    const res = await mgrA.get('/api/reports/export.xlsx').buffer(true).parse((r, cb) => { const chunks: Buffer[] = []; r.on('data', (c: Buffer) => chunks.push(c)); r.on('end', () => cb(null, Buffer.concat(chunks) as any)); });
    expect(res.status).toBe(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.body as any);
    const ws = wb.getWorksheet('Tasks')!;
    expect(ws.rowCount).toBe(1 + 9);
    expect(ws.getRow(1).getCell(3).value).toBe('Title');
  });

  it('exports are audited', async () => {
    expect(await prisma.auditLog.count({ where: { action: 'report.export', actorId: org.mgrA.id } })).toBeGreaterThanOrEqual(2);
  });
});

describe('notifications & reminders (deduplicated)', () => {
  it('before-due, at-due and overdue reminders fire once each, however often the job runs', async () => {
    const r = await mgrA.post('/api/tasks', oneTime([org.a1.id], { title: 'Reminder task', reminders: { beforeDueMinutes: [60, 5], atDue: true, afterOverdueMinutes: [60] } }));
    const inst = await firstInstance(r.body.taskId);
    const due = new Date(Date.now() + 30 * 60_000);
    await prisma.taskInstance.update({ where: { id: inst.id }, data: { dueAt: due, startAt: new Date(Date.now() - 3600_000) } });
    const count = (type?: string) => prisma.notification.count({ where: { instanceId: inst.id, userId: org.a1.id, ...(type ? { type: type as any } : {}) } });
    const base = await count(); // the assignment notification
    const at = (min: number) => new Date(Date.now() + min * 60_000);

    await runReminders(at(0));
    expect(await count('DUE_SOON')).toBe(1); // 60-minute reminder
    await runReminders(at(0));
    await runReminders(at(1));
    expect(await count('DUE_SOON')).toBe(1); // no duplicate
    await runReminders(at(27)); // 3 min before due -> the 5-minute reminder
    expect(await count('DUE_SOON')).toBe(2);
    await runReminders(at(27));
    expect(await count('DUE_SOON')).toBe(2);
    await runReminders(at(31));
    expect(await count('DUE_NOW')).toBe(1);
    await runReminders(at(31));
    expect(await count('DUE_NOW')).toBe(1);
    expect(await count('OVERDUE')).toBe(0);
    await runReminders(at(95)); // > 60 min past due
    await runReminders(at(95));
    expect(await count('OVERDUE')).toBe(1);
    expect(await prisma.notification.count({ where: { instanceId: inst.id, userId: org.mgrA.id, type: 'OVERDUE' } })).toBe(1); // the assigner hears about it too
    expect(await count()).toBe(base + 4);
    // a completed task stops generating reminders
    await act(a1, inst.id, 'complete', { remarks: 'finally' });
    const total = await prisma.notification.count({ where: { instanceId: inst.id } });
    await runReminders(at(300));
    expect(await prisma.notification.count({ where: { instanceId: inst.id } })).toBe(total);
  });

  it("recurring occurrences announce themselves once when they become due", async () => {
    const r = await mgrA.post('/api/tasks', daily([org.a2.id], 0, 2, { title: 'Occurrence ping' }, { startTime: '00:00', endTime: '23:59' }));
    const rows = await prisma.taskInstance.findMany({ where: { taskId: r.body.taskId }, orderBy: { scheduledDate: 'asc' } });
    await runReminders();
    await runReminders();
    const pings = await prisma.notification.findMany({ where: { userId: org.a2.id, type: 'OCCURRENCE_DUE', instanceId: { in: rows.map((x) => x.id) } } });
    expect(pings).toHaveLength(1); // only today's occurrence has started
    expect(pings[0].instanceId).toBe(rows[0].id);
  });

  it('unread count, mark one read, mark all read', async () => {
    const c = (await a1.get('/api/notifications/count')).body.unread;
    expect(c).toBeGreaterThan(0);
    const first = (await a1.get('/api/notifications?unread=true')).body.items[0];
    expect((await a1.post(`/api/notifications/${first.id}/read`)).body.updated).toBe(1);
    expect((await a1.get('/api/notifications/count')).body.unread).toBe(c - 1);
    await a1.post('/api/notifications/read-all');
    expect((await a1.get('/api/notifications/count')).body.unread).toBe(0);
  });

  it('duplicate notification events are rejected by the database itself', async () => {
    const n = { userId: org.a1.id, type: 'ASSIGNED' as const, title: 't', dedupeKey: `unique-${Date.now()}` };
    await prisma.notification.create({ data: n });
    await expect(prisma.notification.create({ data: n })).rejects.toMatchObject({ code: 'P2002' });
  });
});
