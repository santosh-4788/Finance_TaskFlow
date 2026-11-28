import { beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '../src/lib/db';
import { daily, firstInstance, login, mkOrg, oneTime, type Client } from './helpers';

let org: Awaited<ReturnType<typeof mkOrg>>;
let sup: Client, mgrA: Client, mgrB: Client, a1: Client, a2: Client;
const act = (c: Client, id: number, a: string, body: object = {}) => c.post(`/api/instances/${id}/actions/${a}`, body);
const setStatus = (c: Client, id: number, to: string, remarks?: string) => c.post(`/api/instances/${id}/status`, { to, remarks });
const mk = async (who: number[] = [], over: object = {}) => {
  const r = await mgrA.post('/api/tasks', oneTime(who.length ? who : [org.a1.id], over));
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return (await firstInstance(r.body.taskId)).id;
};
const status = async (id: number) => (await prisma.taskInstance.findUniqueOrThrow({ where: { id } })).status;

beforeAll(async () => {
  org = await mkOrg();
  [sup, mgrA, mgrB, a1, a2] = await Promise.all([org.superU, org.mgrA, org.mgrB, org.a1, org.a2].map(login));
});

describe('priority from the table', () => {
  it('assignee and assigner can change it at any stage until archived; others cannot', async () => {
    const i = await mk();
    expect((await a1.post(`/api/instances/${i}/priority`, { priority: 'HIGH' })).body.instance.priority).toBe('HIGH');
    // the assigner hears about it
    expect(await prisma.notification.count({ where: { userId: org.mgrA.id, instanceId: i, type: 'UPDATED' } })).toBe(1);
    await act(a1, i, 'complete', { remarks: 'done' }); // -> pending review
    expect((await a1.post(`/api/instances/${i}/priority`, { priority: 'CRITICAL' })).status).toBe(200);
    await act(mgrA, i, 'approve');
    expect((await mgrA.post(`/api/instances/${i}/priority`, { priority: 'LOW' })).body.instance.priority).toBe('LOW');
    expect((await a2.post(`/api/instances/${i}/priority`, { priority: 'LOW' })).status).toBe(404);
    expect((await mgrA.post(`/api/instances/${i}/priority`, { priority: 'NOPE' })).status).toBe(400);
    await act(mgrA, i, 'dispose');
    expect((await mgrA.post(`/api/instances/${i}/priority`, { priority: 'HIGH' })).status).toBe(409);
    const hist = await prisma.statusHistory.findMany({ where: { instanceId: i, remarks: { startsWith: 'Priority changed' } } });
    expect(hist.length).toBe(3);
  });

  it('actions tell the UI what is allowed', async () => {
    const i = await mk();
    const mine = (await a1.get(`/api/instances/${i}`)).body.instance.actions;
    expect(mine).toEqual(expect.arrayContaining(['priority', 'reminders', 'to:IN_PROGRESS']));
    expect(mine).not.toContain('to:DONE');
    expect(mine).not.toContain('add-assignee');
    const theirs = (await mgrA.get(`/api/instances/${i}`)).body.instance.actions;
    expect(theirs).toEqual(expect.arrayContaining(['priority', 'reminders', 'add-assignee', 'to:TODO', 'to:IN_PROGRESS', 'to:REVIEW', 'to:DONE', 'to:CANCELLED']));
    expect(theirs).not.toContain('to:ARCHIVED'); // only completed work can be archived
  });
});

describe('status from the table', () => {
  it('the assigner can move work to any status, with history, records and a notification', async () => {
    const i = await mk();
    let r = await setStatus(mgrA, i, 'IN_PROGRESS');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.instance.status).toBe('IN_PROGRESS');
    r = await setStatus(mgrA, i, 'REVIEW');
    expect(r.body.instance.status).toBe('PENDING_REVIEW');
    r = await setStatus(mgrA, i, 'TODO', 'Please add the totals');
    expect(r.body.instance.status).toBe('RETURNED');
    r = await setStatus(mgrA, i, 'DONE');
    expect(r.body.instance.status).toBe('APPROVED'); // requires approval -> approved by the assigner
    expect(r.body.instance.completedAt).toBeTruthy();
    expect(await prisma.approvalRecord.count({ where: { instanceId: i, decision: 'APPROVED' } })).toBe(1);
    expect(r.body.instance.actions).toContain('to:ARCHIVED');
    r = await setStatus(mgrA, i, 'TODO');
    expect(r.body.instance.status).toBe('REOPENED');
    await setStatus(mgrA, i, 'DONE');
    r = await setStatus(mgrA, i, 'ARCHIVED');
    expect(r.body.instance.status).toBe('DISPOSED');
    expect(await prisma.disposalRecord.count({ where: { instanceId: i } })).toBe(1);
    expect((await setStatus(mgrA, i, 'TODO')).status).toBe(409); // archived is read-only
    const hist = await prisma.statusHistory.findMany({ where: { instanceId: i }, orderBy: { id: 'asc' } });
    expect(hist.map((h) => h.toStatus)).toEqual(['ASSIGNED', 'IN_PROGRESS', 'PENDING_REVIEW', 'RETURNED', 'APPROVED', 'REOPENED', 'APPROVED', 'DISPOSED']);
    expect(hist[3].remarks).toBe('Please add the totals');
    expect(await prisma.notification.count({ where: { userId: org.a1.id, instanceId: i, dedupeKey: { startsWith: 'status:' } } })).toBe(7);
  });

  it('without approval, "Completed" means completed; archiving needs completed work first', async () => {
    const i = await mk([], { requiresApproval: false });
    expect((await setStatus(mgrA, i, 'ARCHIVED')).status).toBe(409);
    expect((await setStatus(mgrA, i, 'DONE')).body.instance.status).toBe('COMPLETED');
    expect((await setStatus(mgrA, i, 'CANCELLED')).body.instance.status).toBe('CANCELLED');
  });

  it('the assignee can start or un-start, but submits only through "complete"', async () => {
    const i = await mk();
    expect((await setStatus(a1, i, 'IN_PROGRESS')).body.instance.status).toBe('IN_PROGRESS');
    expect((await setStatus(a1, i, 'TODO')).body.instance.status).toBe('ASSIGNED');
    const r = await setStatus(a1, i, 'DONE');
    expect(r.status).toBe(403);
    expect(r.body.error.message).toMatch(/Mark complete/);
    expect((await setStatus(a2, i, 'IN_PROGRESS')).status).toBe(404);
    expect((await setStatus(mgrB, i, 'DONE')).status).toBe(404);
    expect((await setStatus(mgrA, i, 'SOMETHING')).status).toBe(400);
    expect(await status(i)).toBe('ASSIGNED');
  });

  it('a super admin can set status on anyone\'s work', async () => {
    const i = await mk();
    expect((await setStatus(sup, i, 'DONE')).body.instance.status).toBe('APPROVED');
  });

  it('completing a shared task from the table completes it for everyone', async () => {
    const r = await mgrA.post('/api/tasks', oneTime([org.a1.id, org.a2.id], { assignmentMode: 'SHARED' }));
    const i1 = await firstInstance(r.body.taskId, org.a1.id);
    const i2 = await firstInstance(r.body.taskId, org.a2.id);
    await setStatus(mgrA, i1.id, 'DONE');
    expect(await status(i2.id)).toBe('CANCELLED');
  });

  it('recurring occurrences can be moved too', async () => {
    const r = await mgrA.post('/api/tasks', daily([org.a1.id], 0, 2));
    const i = await firstInstance(r.body.taskId);
    expect((await setStatus(mgrA, i.id, 'DONE')).body.instance.status).toBe('APPROVED');
  });
});

describe('duplicate', () => {
  it('copies a task as a draft with its assignees, project, reminders and schedule', async () => {
    const pid = (await mgrA.post('/api/projects', { name: 'Dup proj', memberIds: [org.a1.id, org.a2.id] })).body.projectId;
    const src = await mgrA.post('/api/tasks', daily([org.a1.id, org.a2.id], 0, 5, { projectId: pid, tags: ['ops'], priority: 'HIGH', reminders: { overdueRepeat: 'weekly' } }));
    const r = await mgrA.post(`/api/tasks/${src.body.taskId}/duplicate`);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const copy = await prisma.task.findUniqueOrThrow({ where: { id: r.body.taskId }, include: { assignees: true, series: true } });
    expect(copy).toMatchObject({ state: 'DRAFT', projectId: pid, priority: 'HIGH', tags: ['ops'], createdById: org.mgrA.id });
    expect(copy.title).toMatch(/\(copy\)$/);
    expect(copy.assignees.map((a) => a.userId).sort()).toEqual([org.a1.id, org.a2.id].sort());
    expect(copy.series?.frequency).toBe('DAILY');
    expect(copy.reminders).toMatchObject({ overdueRepeat: 'weekly' });
    expect(await prisma.taskInstance.count({ where: { taskId: copy.id } })).toBe(0); // nothing assigned until they choose to
    // an employee without assign rights can't duplicate; an outsider can't see it
    expect((await a1.post(`/api/tasks/${src.body.taskId}/duplicate`)).status).toBe(403);
    expect((await mgrB.post(`/api/tasks/${src.body.taskId}/duplicate`)).status).toBe(404);
  });
});
