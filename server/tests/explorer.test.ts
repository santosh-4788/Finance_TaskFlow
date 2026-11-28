import ExcelJS from 'exceljs';
import { beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '../src/lib/db';
import { firstInstance, login, mkOrg, oneTime, type Client } from './helpers';

let org: Awaited<ReturnType<typeof mkOrg>>;
let mgrA: Client, mgrB: Client, a1: Client;
const act = (c: Client, id: number, a: string, body: object = {}) => c.post(`/api/instances/${id}/actions/${a}`, body);
const xlsx = async (c: Client, qs: string) => {
  const r = await c.get(`/api/dashboard/export.xlsx?${qs}`).buffer(true).parse((res, cb) => { const ch: Buffer[] = []; res.on('data', (d: Buffer) => ch.push(d)); res.on('end', () => cb(null, Buffer.concat(ch))); });
  expect(r.status).toBe(200);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(r.body);
  return wb;
};

beforeAll(async () => {
  org = await mkOrg();
  [mgrA, mgrB, a1] = await Promise.all([org.mgrA, org.mgrB, org.a1].map(login));
  const pid = (await mgrA.post('/api/projects', { name: 'Explorer proj', memberIds: [org.a1.id] })).body.projectId;
  const mk = async (who: number, over: object = {}) => (await firstInstance((await mgrA.post('/api/tasks', oneTime([who], over))).body.taskId)).id;
  const done = await mk(org.a1.id, { projectId: pid, title: 'Explorer done' });
  await act(a1, done, 'complete', { remarks: 'ok' });
  await act(mgrA, done, 'approve');
  const late = await mk(org.a1.id, { title: 'Explorer late' });
  await prisma.taskInstance.update({ where: { id: late }, data: { startAt: new Date(Date.now() - 4 * 864e5), dueAt: new Date(Date.now() - 2 * 864e5) } });
  await mk(org.a2.id, { title: 'Explorer a2', priority: 'CRITICAL' });
});

describe('dashboard explorer', () => {
  it('people summary counts each person\'s work, scoped to what the viewer can see', async () => {
    const people = (await mgrA.get('/api/dashboard/people')).body.people;
    const p1 = people.find((p: any) => p.user.id === org.a1.id);
    expect(p1).toMatchObject({ total: 2, done: 1, overdue: 1, todo: 1, completionRate: 50 });
    expect(people.find((p: any) => p.user.id === org.a2.id)).toMatchObject({ total: 1, urgent: 1 });
    // an employee only sees themselves; another manager sees none of mgrA's work
    expect((await a1.get('/api/dashboard/people')).body.people.map((p: any) => p.user.id)).toEqual([org.a1.id]);
    expect((await mgrB.get('/api/dashboard/people')).body.people.some((p: any) => [org.a1.id, org.a2.id].includes(p.user.id))).toBe(false);
  });

  it('task lists can be filtered by project', async () => {
    const pid = (await prisma.project.findFirstOrThrow({ where: { name: 'Explorer proj' } })).id;
    const items = (await mgrA.get(`/api/instances?view=all&projectId=${pid}`)).body.items;
    expect(items.map((i: any) => i.title)).toEqual(['Explorer done']);
  });

  it('downloads people / projects / tasks workbooks with filters', async () => {
    const all = await xlsx(mgrA, 'report=all');
    expect(all.worksheets.map((w) => w.name)).toEqual(['By person', 'By project', 'Tasks']);
    const tasks = await xlsx(mgrA, `report=tasks&assigneeId=${org.a1.id}&overdue=true`);
    const titles = tasks.worksheets[0].getColumn(3).values.slice(2);
    expect(titles).toEqual(['Explorer late']);
    expect(tasks.worksheets[0].getRow(2).getCell(14).value).toBe('Yes');
    const mine = await xlsx(a1, 'report=tasks');
    expect(mine.worksheets[0].getColumn(3).values.slice(2).sort()).toEqual(['Explorer done', 'Explorer late']);
    expect((await mgrA.get('/api/dashboard/export.xlsx?report=nope')).status).toBe(400);
  });
});
