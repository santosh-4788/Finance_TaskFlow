import ExcelJS from 'exceljs';
import { beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '../src/lib/db';
import { dayOffset, firstInstance, login, mkOrg, oneTime, type Client } from './helpers';

let org: Awaited<ReturnType<typeof mkOrg>>;
let mgrA: Client, mgrB: Client, a1: Client;
let pid: number;
const get = async (c: Client, qs: string) => {
  const r = await c.get(`/api/projects/view-export.xlsx?${qs}`).buffer(true).parse((res, cb) => { const ch: Buffer[] = []; res.on('data', (d: Buffer) => ch.push(d)); res.on('end', () => cb(null, Buffer.concat(ch))); });
  return r;
};
const load = async (c: Client, qs: string) => {
  const r = await get(c, qs);
  expect(r.status, String(r.body)).toBe(200);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(r.body);
  return { wb, filename: String(r.headers['content-disposition']) };
};
/** Values of one column below the header row (header is row 3 when the sheet has a title). */
const col = (ws: ExcelJS.Worksheet, n: number) => {
  const header = ws.getRow(1).getCell(2).value ? 1 : 3;
  return (ws.getColumn(n).values as unknown[]).slice(header + 1).filter((v) => v != null && v !== 'No records for this view');
};

beforeAll(async () => {
  org = await mkOrg();
  [mgrA, mgrB, a1] = await Promise.all([org.mgrA, org.mgrB, org.a1].map(login));
  pid = (await mgrA.post('/api/projects', { name: 'View export proj', memberIds: [org.a1.id, org.a2.id] })).body.projectId;
  const mk = async (who: number, over: object) => (await firstInstance((await mgrA.post('/api/tasks', oneTime([who], { projectId: pid, ...over }))).body.taskId)).id;
  await mk(org.a1.id, { title: 'VE urgent soon', priority: 'CRITICAL', dueDate: dayOffset(1), tags: ['ops'] });
  await mk(org.a1.id, { title: 'VE low later', priority: 'LOW', dueDate: dayOffset(20) });
  const late = await mk(org.a2.id, { title: 'VE late', priority: 'HIGH' });
  await prisma.taskInstance.update({ where: { id: late }, data: { startAt: new Date(Date.now() - 5 * 864e5), dueAt: new Date(Date.now() - 2 * 864e5) } });
});

describe('download every Projects & Tasks view', () => {
  it('each view returns a workbook named after the view and project', async () => {
    const expected: Record<string, string[]> = {
      'by-project': ['Summary', 'Tasks by project'], board: ['Board summary', 'Cards'], all: ['All tasks'], people: ['People', 'Tasks by person'],
      timeline: ['Timeline'], matrix: ['Priority matrix'], throughput: ['Weekly throughput'], delay: ['Average delay'], load: ['Load per person'],
    };
    for (const [view, sheets] of Object.entries(expected)) {
      const { wb, filename } = await load(mgrA, `view=${view}&projectId=${pid}`);
      expect(wb.worksheets.map((w) => w.name), view).toEqual(sheets);
      expect(filename).toContain(`taskflow-${view}-view-export-proj`);
    }
    const cal = await load(mgrA, `view=calendar&projectId=${pid}&month=${dayOffset(0).slice(0, 7)}`);
    expect(cal.wb.worksheets[0].name).toBe(`Calendar ${dayOffset(0).slice(0, 7)}`);
  });

  it('filters on screen are applied to the download', async () => {
    const { wb } = await load(mgrA, `view=all&projectId=${pid}&priority=CRITICAL,HIGH`);
    expect(col(wb.worksheets[0], 2).sort()).toEqual(['VE late', 'VE urgent soon']);
    const byTag = await load(mgrA, `view=all&projectId=${pid}&tag=ops`);
    expect(col(byTag.wb.worksheets[0], 2)).toEqual(['VE urgent soon']);
    const mine = await load(mgrA, `view=people&projectId=${pid}&assigneeId=${org.a2.id}`);
    expect(col(mine.wb.getWorksheet('People')!, 1)).toEqual(['EmpA2']);
  });

  it('the priority matrix puts tasks in the right quadrant', async () => {
    const { wb } = await load(mgrA, `view=matrix&projectId=${pid}&within=3`);
    const ws = wb.worksheets[0];
    const quad = Object.fromEntries((col(ws, 3) as string[]).map((t, i) => [t, col(ws, 1)[i]]));
    expect(quad).toEqual({ 'VE urgent soon': 'Do first', 'VE late': 'Do first', 'VE low later': 'Do later' });
  });

  it('only exports what the requester may see', async () => {
    const { wb } = await load(a1, `view=all&projectId=${pid}`);
    expect(col(wb.worksheets[0], 2).sort()).toEqual(['VE low later', 'VE urgent soon']);
    expect((await get(mgrB, `view=all&projectId=${pid}`)).status).toBe(404);
    expect((await get(mgrA, 'view=nope')).status).toBe(400);
  });
});
