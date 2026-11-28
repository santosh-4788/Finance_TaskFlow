import { beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '../src/lib/db';
import { generateAllOccurrences, generateForSeries } from '../src/services/occurrences';
import { addDaysISO } from '../src/lib/time';
import { daily, dayOffset, login, mkOrg, today, type Client } from './helpers';

let org: Awaited<ReturnType<typeof mkOrg>>;
let mgr: Client, emp: Client, emp2: Client, mgrB: Client, sup: Client;

beforeAll(async () => {
  org = await mkOrg();
  [mgr, emp, emp2, mgrB, sup] = await Promise.all([login(org.mgrA), login(org.a1), login(org.a2), login(org.mgrB), login(org.superU)]);
});

const act = (c: Client, id: number, a: string, body: object = {}) => c.post(`/api/instances/${id}/actions/${a}`, body);
const occ = (seriesId: number, assigneeId?: number) => prisma.taskInstance.findMany({ where: { seriesId, ...(assigneeId ? { assigneeId } : {}) }, orderBy: { scheduledDate: 'asc' } });
async function mkDaily(over: Record<string, unknown> = {}, start = 1, end: number | null = 10, rec: Record<string, unknown> = {}, who = [org.a1.id]) {
  const r = await mgr.post('/api/tasks', daily(who, start, end, over, rec));
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const series = await prisma.recurrenceSeries.findUniqueOrThrow({ where: { taskId: r.body.taskId } });
  return { taskId: r.body.taskId as number, seriesId: series.id };
}

describe('acceptance 8-9: daily recurring task creates real, independent occurrences', () => {
  it('creates one instance per day with its own id, date, times (org timezone) and history', async () => {
    const { seriesId } = await mkDaily({ title: 'Daily stock count' }, 1, 10);
    const rows = await occ(seriesId);
    expect(rows).toHaveLength(10);
    expect(rows.map((r) => r.scheduledDate)).toEqual(Array.from({ length: 10 }, (_, i) => dayOffset(i + 1)));
    expect(new Set(rows.map((r) => r.id)).size).toBe(10);
    // 09:00-10:00 Asia/Kolkata == 03:30-04:30 UTC
    expect(rows[0].startAt.toISOString()).toBe(`${rows[0].scheduledDate}T03:30:00.000Z`);
    expect(rows[0].dueAt.toISOString()).toBe(`${rows[0].scheduledDate}T04:30:00.000Z`);
    expect(rows.every((r) => r.status === 'ASSIGNED' && r.title === 'Daily stock count')).toBe(true);
    // each has its own audit/history row
    for (const r of rows) expect(await prisma.statusHistory.count({ where: { instanceId: r.id } })).toBe(1);
    // the assignee got ONE notification for the series, not ten
    const n = (await emp.get('/api/notifications?limit=100')).body.items.filter((x: any) => x.title === 'New task: Daily stock count');
    expect(n).toHaveLength(1);
  });

  it('acceptance 10: completing / disposing one occurrence never touches the others', async () => {
    const { seriesId } = await mkDaily({ requiresApproval: true });
    const rows = await occ(seriesId);
    const [d1, d2, d3] = rows;
    await act(emp, d1.id, 'start');
    const c = await act(emp, d1.id, 'complete', { remarks: 'day 1 done' });
    expect(c.body.instance.status).toBe('PENDING_REVIEW');
    await act(mgr, d1.id, 'approve');
    await act(mgr, d1.id, 'dispose');
    const after = await occ(seriesId);
    expect(after[0].status).toBe('DISPOSED');
    expect(after[0].completionRemarks).toBe('day 1 done');
    expect(after[1].status).toBe('ASSIGNED');
    expect(after[1].completedAt).toBeNull();
    expect(after[1].disposedAt).toBeNull();
    expect(after.slice(1).every((r) => r.status === 'ASSIGNED')).toBe(true);
    // each occurrence has its own remarks/evidence/timestamps and audit trail
    await act(emp, d2.id, 'complete', { remarks: 'day 2 different remarks' });
    expect((await prisma.taskInstance.findUniqueOrThrow({ where: { id: d2.id } })).completionRemarks).toBe('day 2 different remarks');
    expect((await prisma.taskInstance.findUniqueOrThrow({ where: { id: d3.id } })).completionRemarks).toBeNull();
    expect(await prisma.disposalRecord.count({ where: { instance: { seriesId } } })).toBe(1);
    expect(await prisma.statusHistory.count({ where: { instanceId: d3.id } })).toBe(1);
  });

  it('the assignee only sees occurrences whose day has arrived in their to-do lists; Planned shows what is ahead', async () => {
    const { seriesId } = await mkDaily({ title: 'Visibility check' }, 0, 5);
    const rows = await occ(seriesId);
    const mine = (await emp.get('/api/instances?view=assigned-to-me&q=Visibility check')).body.items;
    expect(mine.map((i: any) => i.scheduledDate)).toEqual([today()]);
    const planned = (await emp.get('/api/instances?view=planned&q=Visibility check&pageSize=50')).body.items;
    expect(planned.length).toBeGreaterThanOrEqual(5);
    const myDay = (await emp.get('/api/instances?view=my-day&q=Visibility check')).body.items;
    expect(myDay.map((i: any) => i.id)).toEqual([rows[0].id]);
  });
});

describe('acceptance 11: editing a series for future occurrences leaves history alone', () => {
  it('THIS only / FUTURE / SERIES scopes; completed & in-review occurrences are never rewritten', async () => {
    const { seriesId } = await mkDaily({ title: 'Original title' }, 1, 10);
    let rows = await occ(seriesId);
    await act(emp, rows[0].id, 'complete', { remarks: 'done' }); // PENDING_REVIEW
    await act(mgr, rows[0].id, 'approve'); // APPROVED  (history)
    await act(emp, rows[1].id, 'complete', { remarks: 'done 2' }); // PENDING_REVIEW (also history)

    // THIS: only occurrence #3
    expect((await mgr.patch(`/api/instances/${rows[2].id}`, { scope: 'THIS', title: 'Only this one', priority: 'CRITICAL' })).status).toBe(200);
    rows = await occ(seriesId);
    expect(rows.map((r) => r.title).filter((t) => t === 'Only this one')).toHaveLength(1);
    expect(rows[2].title).toBe('Only this one');
    expect(rows[2].priority).toBe('CRITICAL');

    // FUTURE from #5
    const f = await mgr.patch(`/api/instances/${rows[4].id}`, { scope: 'FUTURE', title: 'New title', description: '<p>New instructions</p>' });
    expect(f.status, JSON.stringify(f.body)).toBe(200);
    rows = await occ(seriesId);
    expect(rows.slice(0, 4).map((r) => r.title)).toEqual(['Original title', 'Original title', 'Only this one', 'Original title']);
    expect(rows.slice(4).every((r) => r.title === 'New title')).toBe(true);
    expect(rows[4].description).toBe('<p>New instructions</p>');
    // the template used for FUTURE generation changed too
    expect((await prisma.task.findFirstOrThrow({ where: { series: { id: seriesId } } })).title).toBe('New title');

    // SERIES: everything not yet finished - but never APPROVED / PENDING_REVIEW history
    expect((await mgr.patch(`/api/instances/${rows[5].id}`, { scope: 'SERIES', title: 'Whole series' })).status).toBe(200);
    rows = await occ(seriesId);
    expect(rows[0].title).toBe('Original title'); // approved: untouched
    expect(rows[1].title).toBe('Original title'); // pending review: untouched
    expect(rows.slice(2).every((r) => r.title === 'Whole series')).toBe(true);
    expect(rows[0].status).toBe('APPROVED');
    expect(rows[0].completionRemarks).toBe('done');
  });

  it('changing the time window re-times only the targeted open occurrences', async () => {
    const { seriesId } = await mkDaily({}, 1, 6);
    const rows = await occ(seriesId);
    const r = await mgr.patch(`/api/instances/${rows[3].id}`, { scope: 'FUTURE', startTimeOfDay: '14:00', endTimeOfDay: '15:30' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const after = await occ(seriesId);
    expect(after[0].startAt.toISOString()).toBe(`${after[0].scheduledDate}T03:30:00.000Z`);
    expect(after[3].startAt.toISOString()).toBe(`${after[3].scheduledDate}T08:30:00.000Z`); // 14:00 IST
    expect(after[5].dueAt.toISOString()).toBe(`${after[5].scheduledDate}T10:00:00.000Z`); // 15:30 IST
  });

  it('changing the pattern from here on keeps the past and regenerates only the future (no duplicates)', async () => {
    const { seriesId } = await mkDaily({}, 1, 20);
    let rows = await occ(seriesId);
    await act(emp, rows[0].id, 'complete', { remarks: 'ok' });
    const cut = rows[6]; // 7th occurrence
    const r = await mgr.patch(`/api/instances/${cut.id}`, { scope: 'FUTURE', pattern: { frequency: 'WEEKLY', interval: 1, byWeekday: [1], endDate: dayOffset(40) } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    rows = await occ(seriesId);
    const before = rows.filter((x) => x.scheduledDate < cut.scheduledDate);
    expect(before).toHaveLength(6); // days 1-6 untouched
    expect(before[0].status).toBe('PENDING_REVIEW');
    const after = rows.filter((x) => x.scheduledDate >= cut.scheduledDate);
    for (const a of after) expect(new Date(a.scheduledDate + 'T00:00:00Z').getUTCDay()).toBe(1); // Mondays only
    expect(new Set(rows.map((x) => x.scheduledDate)).size).toBe(rows.length); // no duplicate dates
    expect(after.length).toBeGreaterThan(0);
    expect(after[after.length - 1].scheduledDate <= dayOffset(40)).toBe(true);
  });
});

describe('acceptance 12: monthly & yearly through the real generator and API', () => {
  const post = (rec: Record<string, unknown>) => mgr.post('/api/tasks', { title: 'Cal', assigneeIds: [org.a1.id], type: 'RECURRING', saveAs: 'assign', recurrence: { startTime: '09:00', endTime: '10:00', ...rec } });

  it('monthly on the 31st: short months get their last day', async () => {
    const r = await post({ frequency: 'MONTHLY', interval: 1, monthDay: 31, startDate: '2031-01-31', endDate: '2031-06-30' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const s = await prisma.recurrenceSeries.findUniqueOrThrow({ where: { taskId: r.body.taskId } });
    await generateForSeries(s.id, new Date('2031-03-01T00:00:00Z')); // horizon -> 2031-04-30
    expect((await occ(s.id)).map((x) => x.scheduledDate)).toEqual(['2031-01-31', '2031-02-28', '2031-03-31', '2031-04-30']);
  });

  it('yearly on Feb 29: Feb 28 in common years, Feb 29 in leap years', async () => {
    const r = await post({ frequency: 'YEARLY', interval: 1, yearMonth: 2, yearDay: 29, startDate: '2032-02-29' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const s = await prisma.recurrenceSeries.findUniqueOrThrow({ where: { taskId: r.body.taskId } });
    await generateForSeries(s.id, new Date('2035-01-01T00:00:00Z'));
    expect((await occ(s.id)).map((x) => x.scheduledDate)).toEqual(['2032-02-29', '2033-02-28', '2034-02-28', '2035-02-28']);
  });

  it('preview endpoint shows the upcoming dates and explains invalid rules without saving anything', async () => {
    const p = await mgr.post('/api/tasks/recurrence/preview', { frequency: 'MONTHLY', interval: 1, monthNth: -1, monthWeekday: 5, startDate: '2030-01-01', startTime: '09:00', endTime: '10:00' });
    expect(p.body.valid).toBe(true);
    expect(p.body.dates.slice(0, 3)).toEqual(['2030-01-25', '2030-02-22', '2030-03-29']);
    expect(p.body.description).toBe('Every month on the last Fri');
    const bad = await mgr.post('/api/tasks/recurrence/preview', { frequency: 'YEARLY', yearMonth: 4, yearDay: 31, startDate: '2030-01-01', startTime: '09:00', endTime: '10:00' });
    expect(bad.body.valid).toBe(false);
    expect(bad.body.errors.length).toBeGreaterThan(0);
  });

  it('rejects an occurrence that ends before it starts and a start date in the past', async () => {
    expect((await mgr.post('/api/tasks', daily([org.a1.id], 1, 5, {}, { startTime: '10:00', endTime: '09:00' }))).status).toBe(400);
    expect((await mgr.post('/api/tasks', daily([org.a1.id], -3, 5))).status).toBe(400);
    expect((await mgr.post('/api/tasks', daily([org.a1.id], 5, 2))).status).toBe(400); // end before start
    expect((await mgr.post('/api/tasks', { title: 'x', assigneeIds: [org.a1.id], type: 'RECURRING', saveAs: 'assign' })).status).toBe(400); // no schedule
  });
});

describe('acceptance 13: occurrence generation is idempotent', () => {
  it('running the job repeatedly - even concurrently - never duplicates occurrences', async () => {
    const { seriesId } = await mkDaily({}, 0, null, {}, [org.a1.id, org.a2.id] as any);
    const first = await occ(seriesId);
    expect(first).toHaveLength(2 * 61); // 2 assignees x (today..today+60)
    await generateAllOccurrences();
    await generateAllOccurrences();
    await Promise.all([generateForSeries(seriesId), generateForSeries(seriesId), generateAllOccurrences()]);
    expect(await occ(seriesId)).toHaveLength(2 * 61);
    // even if the cursor were lost, the DB constraint still prevents duplicates
    await prisma.recurrenceSeries.update({ where: { id: seriesId }, data: { generatedThrough: null } });
    const created = await generateForSeries(seriesId);
    expect(created).toBe(0);
    expect(await occ(seriesId)).toHaveLength(2 * 61);
    await expect(
      prisma.taskInstance.create({ data: { taskId: first[0].taskId, seriesId, assigneeId: first[0].assigneeId, scheduledDate: first[0].scheduledDate, title: 'dup', startAt: new Date(), dueAt: new Date() } }),
    ).rejects.toMatchObject({ code: 'P2002' });
  });

  it('rolling horizon: an open-ended series materialises only ~60 days and tops up as time moves', async () => {
    const { seriesId } = await mkDaily({}, 0, null);
    expect(await occ(seriesId)).toHaveLength(61);
    const created = await generateForSeries(seriesId, new Date(Date.now() + 10 * 864e5));
    expect(created).toBe(10);
    const all = await occ(seriesId);
    expect(all).toHaveLength(71);
    expect(all[all.length - 1].scheduledDate).toBe(dayOffset(70));
  });

  it('a long fixed range is generated in the background, not all up front', async () => {
    const { seriesId } = await mkDaily({}, 1, 365 * 2);
    expect((await occ(seriesId)).length).toBeLessThanOrEqual(61);
    // advance a year in a few job runs: everything is eventually there exactly once
    for (const days of [100, 200, 300, 400, 500, 600, 700, 730]) await generateForSeries(seriesId, new Date(Date.now() + days * 864e5));
    const all = await occ(seriesId);
    expect(all).toHaveLength(365 * 2);
    expect(new Set(all.map((x) => x.scheduledDate)).size).toBe(all.length);
  });

  it('maxOccurrences caps the series', async () => {
    const { seriesId } = await mkDaily({}, 1, null, { maxOccurrences: 7 });
    expect(await occ(seriesId)).toHaveLength(7);
    await generateForSeries(seriesId, new Date(Date.now() + 90 * 864e5));
    expect(await occ(seriesId)).toHaveLength(7);
  });
});

describe('series management: skip, pause/resume, end, reassign', () => {
  it('skip needs a reason, marks only that occurrence, and is recorded', async () => {
    const { seriesId } = await mkDaily({}, 1, 5);
    const rows = await occ(seriesId);
    expect((await act(mgr, rows[1].id, 'skip', {})).status).toBe(400);
    expect((await act(emp, rows[1].id, 'skip', { remarks: 'lazy' })).status).toBe(403);
    const r = await act(mgr, rows[1].id, 'skip', { remarks: 'Public holiday' });
    expect(r.body.instance.status).toBe('SKIPPED');
    expect(r.body.instance.skipReason).toBe('Public holiday');
    const after = await occ(seriesId);
    expect(after.map((x) => x.status)).toEqual(['ASSIGNED', 'SKIPPED', 'ASSIGNED', 'ASSIGNED', 'ASSIGNED']);
    await generateForSeries(seriesId);
    expect((await occ(seriesId))[1].status).toBe('SKIPPED'); // generator does not resurrect it
    expect((await emp.get(`/api/instances/${rows[1].id}`)).body.instance.actions).toEqual([]);
  });

  it('pause removes untouched future work and stops generation; resume continues without back-filling the gap', async () => {
    const { seriesId } = await mkDaily({}, 0, null);
    const rows = await occ(seriesId);
    await act(emp, rows[3].id, 'start'); // touched: must survive a pause
    const p = await mgr.post(`/api/series/${seriesId}/pause`);
    expect(p.status).toBe(200);
    const paused = await occ(seriesId);
    expect(paused.map((x) => x.scheduledDate)).toEqual([dayOffset(0), dayOffset(3)]); // today's + the started one
    expect((await prisma.recurrenceSeries.findUniqueOrThrow({ where: { id: seriesId } })).status).toBe('PAUSED');
    await generateForSeries(seriesId, new Date(Date.now() + 5 * 864e5));
    expect(await occ(seriesId)).toHaveLength(2); // paused: nothing generated
    expect((await mgr.post(`/api/series/${seriesId}/pause`)).status).toBe(409);
    const res = await mgr.post(`/api/series/${seriesId}/resume`);
    expect(res.status).toBe(200);
    expect((await prisma.recurrenceSeries.findUniqueOrThrow({ where: { id: seriesId } })).status).toBe('ACTIVE');
    const later = await occ(seriesId);
    expect(later.some((x) => x.scheduledDate === dayOffset(1))).toBe(true); // continues from tomorrow
    expect(later.some((x) => x.scheduledDate === dayOffset(60))).toBe(true);
    expect(new Set(later.map((x) => x.scheduledDate)).size).toBe(later.length); // the started day-3 occurrence is not duplicated
    expect(later.find((x) => x.scheduledDate === dayOffset(3))!.status).toBe('IN_PROGRESS');
  });

  it('end stops the series and keeps history; managing needs authority', async () => {
    const { seriesId } = await mkDaily({}, 0, 20);
    const rows = await occ(seriesId);
    await act(emp, rows[0].id, 'complete', { remarks: 'done' });
    expect((await emp.post(`/api/series/${seriesId}/end`)).status).toBe(403); // involved assignee, not a manager
    expect((await mgrB.post(`/api/series/${seriesId}/end`)).status).toBe(404); // outside hierarchy
    const e = await mgr.post(`/api/series/${seriesId}/end`, { reason: 'Project closed' });
    expect(e.status).toBe(200);
    const after = await occ(seriesId);
    expect(after).toHaveLength(1);
    expect(after[0].status).toBe('PENDING_REVIEW');
    expect((await prisma.recurrenceSeries.findUniqueOrThrow({ where: { id: seriesId } })).status).toBe('ENDED');
    expect((await mgr.post(`/api/series/${seriesId}/resume`)).status).toBe(409);
    const audit = await prisma.auditLog.findFirst({ where: { action: 'series.end', details: { contains: `"seriesId":${seriesId}` } } as never });
    expect(audit).toBeTruthy();
  });

  it('reassign future occurrences moves untouched work to the new person', async () => {
    const { taskId, seriesId } = await mkDaily({}, 1, 8);
    const rows = await occ(seriesId, org.a1.id);
    await act(emp, rows[0].id, 'start');
    const r = await mgr.post(`/api/series/${seriesId}/reassign`, { fromUserId: org.a1.id, toUserId: org.a2.id, reason: 'Leave' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.moved).toBe(7);
    expect((await occ(seriesId, org.a1.id)).map((x) => x.id)).toEqual([rows[0].id]); // started one stays with a1
    expect(await occ(seriesId, org.a2.id)).toHaveLength(7);
    expect((await prisma.taskAssignee.findMany({ where: { taskId } })).map((x) => x.userId)).toEqual([org.a2.id]);
    expect((await mgr.post(`/api/series/${seriesId}/reassign`, { fromUserId: org.a2.id, toUserId: org.b1.id })).status).toBe(403);
    // new assignee sees them, old one doesn't
    expect((await emp2.get(`/api/instances?view=planned&seriesId=${seriesId}&pageSize=50`)).body.items).toHaveLength(7);
    expect((await emp.get(`/api/instances?view=planned&seriesId=${seriesId}&pageSize=50`)).body.items.length).toBeLessThanOrEqual(1);
  });

  it('series list and detail reflect real occurrence stats', async () => {
    const { seriesId } = await mkDaily({ title: 'Stats series' }, 0, 4);
    const rows = await occ(seriesId);
    await act(emp, rows[0].id, 'complete', { remarks: 'ok' });
    const d = await mgr.get(`/api/series/${seriesId}`);
    expect(d.body.series.stats).toMatchObject({ total: 5, done: 1 });
    expect(d.body.series.canManage).toBe(true);
    expect(d.body.series.description).toBe('Every day');
    expect((await emp.get(`/api/series/${seriesId}`)).body.series.canManage).toBe(false);
    expect((await mgrB.get(`/api/series/${seriesId}`)).status).toBe(404);
    expect((await mgr.get('/api/series')).body.series.map((s: any) => s.id)).toContain(seriesId);
    expect((await sup.get('/api/series')).body.series.map((s: any) => s.id)).toContain(seriesId);
    expect(addDaysISO('2026-01-01', 1)).toBe('2026-01-02');
  });
});
