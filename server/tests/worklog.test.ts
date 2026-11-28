import { beforeAll, describe, expect, it } from 'vitest';
import { dayOffset, firstInstance, login, mkOrg, oneTime, today, type Client } from './helpers';

let org: Awaited<ReturnType<typeof mkOrg>>;
let sup: Client, mgrA: Client, mgrB: Client, a1: Client, a2: Client;
const act = (c: Client, id: number, a: string, body: object = {}) => c.post(`/api/instances/${id}/actions/${a}`, body);
const mkInst = async (who: number, over: object = {}) => {
  const r = await mgrA.post('/api/tasks', oneTime([who], over));
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return (await firstInstance(r.body.taskId)).id;
};

beforeAll(async () => {
  org = await mkOrg();
  [sup, mgrA, mgrB, a1, a2] = await Promise.all([org.superU, org.mgrA, org.mgrB, org.a1, org.a2].map(login));
});

describe('checklists', () => {
  it('assignee and assigner manage items; others cannot; progress shows in detail and project rows', async () => {
    const pid = (await mgrA.post('/api/projects', { name: 'Checklist proj', memberIds: [org.a1.id] })).body.projectId;
    const i = await mkInst(org.a1.id, { projectId: pid });
    let r = await a1.post(`/api/instances/${i}/checklist`, { text: 'Collect invoices' });
    expect(r.status).toBe(201);
    r = await mgrA.post(`/api/instances/${i}/checklist`, { text: '  Cross-check totals ' });
    expect(r.body.checklist.map((c: any) => c.text)).toEqual(['Collect invoices', 'Cross-check totals']);
    expect((await a1.post(`/api/instances/${i}/checklist`, { text: '   ' })).status).toBe(400);
    expect((await a2.post(`/api/instances/${i}/checklist`, { text: 'x' })).status).toBe(404); // cannot even see it
    expect((await mgrB.post(`/api/instances/${i}/checklist`, { text: 'x' })).status).toBe(404);

    const [first, second] = r.body.checklist;
    r = await a1.patch(`/api/instances/${i}/checklist/${first.id}`, { done: true });
    expect(r.body.checklist[0]).toMatchObject({ done: true });
    expect(r.body.checklist[0].doneAt).toBeTruthy();
    // reorder: move the second item to the top
    r = await a1.patch(`/api/instances/${i}/checklist/${second.id}`, { position: 0 });
    expect(r.body.checklist.map((c: any) => c.id)).toEqual([second.id, first.id]);
    r = await a1.patch(`/api/instances/${i}/checklist/${second.id}`, { text: 'Cross-check totals (Q3)' });
    expect(r.body.checklist[0].text).toBe('Cross-check totals (Q3)');

    const detail = (await a1.get(`/api/instances/${i}`)).body.instance;
    expect(detail.checklist).toHaveLength(2);
    const row = (await mgrA.get(`/api/projects/tasks?projectId=${pid}`)).body.items[0];
    expect(row.checklist).toEqual({ done: 1, total: 2 });

    r = await a1.del(`/api/instances/${i}/checklist/${first.id}`);
    expect(r.body.checklist).toHaveLength(1);
    expect((await a1.del(`/api/instances/${i}/checklist/${first.id}`)).status).toBe(404);
  });

  it('is locked once the work is finished', async () => {
    const i = await mkInst(org.a1.id);
    const item = (await a1.post(`/api/instances/${i}/checklist`, { text: 'Step 1' })).body.checklist[0];
    await act(a1, i, 'complete', { remarks: 'done' });
    await act(mgrA, i, 'approve');
    expect((await a1.patch(`/api/instances/${i}/checklist/${item.id}`, { done: true })).status).toBe(409);
    expect((await mgrA.post(`/api/instances/${i}/checklist`, { text: 'late' })).status).toBe(409);
  });
});

describe('time tracking', () => {
  it('only the assignee logs time; validation; totals in detail and rows', async () => {
    const pid = (await mgrA.post('/api/projects', { name: 'Time proj', memberIds: [org.a1.id] })).body.projectId;
    const i = await mkInst(org.a1.id, { projectId: pid, estimatedMinutes: 120 });
    let r = await a1.post(`/api/instances/${i}/time`, { minutes: 45, note: 'first pass' });
    expect(r.status).toBe(201);
    r = await a1.post(`/api/instances/${i}/time`, { minutes: 30, date: dayOffset(-1) });
    expect(r.body.timeSpentMinutes).toBe(75);
    expect(r.body.timeEntries.map((e: any) => e.loggedOn)).toEqual([today(), dayOffset(-1)]);
    expect(r.body.timeEntries[0].user.id).toBe(org.a1.id);

    expect((await mgrA.post(`/api/instances/${i}/time`, { minutes: 10 })).status).toBe(403); // assigner can't log for them
    expect((await a1.post(`/api/instances/${i}/time`, { minutes: 0 })).status).toBe(400);
    expect((await a1.post(`/api/instances/${i}/time`, { minutes: 24 * 60 + 1 })).status).toBe(400);
    expect((await a1.post(`/api/instances/${i}/time`, { minutes: 10, date: dayOffset(2) })).status).toBe(400);

    const row = (await mgrA.get(`/api/projects/tasks?projectId=${pid}`)).body.items[0];
    expect(row.timeSpentMinutes).toBe(75);
    expect(row.task.estimatedMinutes).toBe(120);
    expect((await mgrA.get(`/api/instances/${i}`)).body.instance.timeSpentMinutes).toBe(75);

    const entry = r.body.timeEntries[0];
    expect((await mgrA.del(`/api/instances/${i}/time/${entry.id}`)).status).toBe(403);
    expect((await a1.del(`/api/instances/${i}/time/${entry.id}`)).body.timeSpentMinutes).toBe(30);
    expect((await sup.del(`/api/instances/${i}/time/${r.body.timeEntries[1].id}`)).body.timeSpentMinutes).toBe(0);
  });

  it('time can still be logged after completion but not once disposed', async () => {
    const i = await mkInst(org.a1.id);
    await act(a1, i, 'complete', { remarks: 'done' });
    expect((await a1.post(`/api/instances/${i}/time`, { minutes: 15 })).status).toBe(201);
    await act(mgrA, i, 'approve');
    await act(mgrA, i, 'dispose');
    expect((await a1.post(`/api/instances/${i}/time`, { minutes: 15 })).status).toBe(409);
  });
});

describe('rescheduling (used by calendar drag)', () => {
  it('the assigner can move a task to another day; the assignee cannot', async () => {
    const i = await mkInst(org.a2.id);
    const r = await mgrA.patch(`/api/instances/${i}`, { scope: 'THIS', startDate: dayOffset(4), dueDate: dayOffset(5) });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.instance.scheduledDate).toBeDefined();
    expect((await a2.patch(`/api/instances/${i}`, { scope: 'THIS', dueDate: dayOffset(6) })).status).toBe(403);
  });
});
