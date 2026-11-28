import ExcelJS from 'exceljs';
import { beforeAll, describe, expect, it } from 'vitest';
import { firstInstance, login, mkOrg, oneTime, today, dayOffset, type Client } from './helpers';

let org: Awaited<ReturnType<typeof mkOrg>>;
let mgrA: Client, mgrB: Client, a1: Client, a2: Client;
const ids: Record<string, number> = {};

beforeAll(async () => {
  org = await mkOrg();
  [mgrA, mgrB, a1, a2] = await Promise.all([org.mgrA, org.mgrB, org.a1, org.a2].map(login));
  const pid = (await mgrA.post('/api/projects', { name: 'Time proj', memberIds: [org.a1.id, org.a2.id] })).body.projectId;
  const mk = async (k: string, who: number, over: object) => { ids[k] = (await firstInstance((await mgrA.post('/api/tasks', oneTime([who], { title: k, ...over }))).body.taskId)).id; };
  await mk('Claims audit', org.a1.id, { projectId: pid, estimatedMinutes: 120 });
  await mk('Renewal calls', org.a1.id, {});
  await mk('Branch visit', org.a2.id, { projectId: pid });
  const log = (c: Client, k: string, minutes: number, date: string, note = '') => c.post(`/api/instances/${ids[k]}/time`, { minutes, date, note });
  await log(a1, 'Claims audit', 150, today(), 'first pass');      // 2.5h, over the 2h estimate
  await log(a1, 'Renewal calls', 360, today());                    // 6h  -> a1 = 8.5h today (over 8h)
  await log(a1, 'Renewal calls', 240, dayOffset(-1));              // 4h yesterday
  await log(a2, 'Branch visit', 300, today(), 'visited Pune');     // 5h
});

describe('time & hours report', () => {
  it('totals hours per person, days worked, utilisation and over-long days', async () => {
    const r = (await mgrA.get(`/api/reports/time?from=${dayOffset(-1)}&to=${today()}&hoursPerDay=8`)).body;
    expect(r.summary).toMatchObject({ totalHours: 17.5, people: 2, tasks: 3, entries: 4 });
    const p1 = r.people.find((p: any) => p.user.id === org.a1.id);
    expect(p1).toMatchObject({ hours: 12.5, daysWorked: 2, avgHoursPerDay: 6.25, longestDayHours: 8.5, tasks: 2, overtimeDays: 1 });
    const p2 = r.people.find((p: any) => p.user.id === org.a2.id);
    expect(p2).toMatchObject({ hours: 5, daysWorked: 1, overtimeDays: 0 });
    // timesheet: one column per day, minutes per person
    const ts = r.timesheet.find((t: any) => t.user.id === org.a1.id);
    expect(r.days).toEqual([dayOffset(-1), today()]);
    expect(ts.days).toEqual([240, 510]);
  });

  it('shows time per task with estimate variance, and per project', async () => {
    const r = (await mgrA.get(`/api/reports/time?from=${dayOffset(-1)}&to=${today()}`)).body;
    const audit = r.tasks.find((t: any) => t.title === 'Claims audit');
    expect(audit).toMatchObject({ hours: 2.5, estimateHours: 2, varianceHours: 0.5, overEstimate: true, assignee: 'EmpA1' });
    expect(r.projects.find((p: any) => p.project === 'Time proj')).toMatchObject({ hours: 7.5, people: 2, tasks: 2 });
    expect(r.projects.find((p: any) => p.project === 'No project')).toMatchObject({ hours: 10 });
    expect(r.entries[0]).toHaveProperty('note');
  });

  it('filters by person and date range', async () => {
    const one = (await mgrA.get(`/api/reports/time?from=${today()}&to=${today()}&userId=${org.a2.id}`)).body;
    expect(one.summary.totalHours).toBe(5);
    expect(one.people.map((p: any) => p.user.id)).toEqual([org.a2.id]);
    expect((await mgrA.get(`/api/reports/time?from=${today()}&to=${dayOffset(-3)}`)).status).toBe(400);
  });

  it('managers only see time on work they assigned; employees cannot open the report', async () => {
    expect((await mgrB.get(`/api/reports/time?from=${dayOffset(-1)}&to=${today()}`)).body.summary.totalHours).toBe(0);
    expect((await a2.get('/api/reports/time')).status).toBe(403);
  });

  it('downloads a workbook with every time view', async () => {
    const r = await mgrA.get(`/api/reports/time.xlsx?from=${dayOffset(-1)}&to=${today()}`).buffer(true).parse((res, cb) => { const ch: Buffer[] = []; res.on('data', (d: Buffer) => ch.push(d)); res.on('end', () => cb(null, Buffer.concat(ch))); });
    expect(r.status).toBe(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(r.body);
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Working hours', 'Timesheet', 'By task', 'By project', 'Daily totals', 'Log entries']);
    expect(wb.getWorksheet('Working hours')!.getRow(4).getCell(1).value).toBe('EmpA1');
    expect(wb.getWorksheet('Working hours')!.getRow(4).getCell(5).value).toBe(12.5);
  });
});
