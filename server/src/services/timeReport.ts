/**
 * Time & hours report: who spent how much time on which task, working hours per person per day, utilisation
 * against a standard working day, estimate vs actual, and per-project totals. Built from the time each assignee
 * logs on their work items (TimeEntry). Scoped to work the viewer may see (Super Admin: everything; a manager:
 * the work they assigned; anyone: their own).
 */
import type { Prisma } from '@prisma/client';
import ExcelJS from 'exceljs';
import { DateTime } from 'luxon';
import { prisma } from '../lib/db';
import { instanceCode, taskCode } from '../lib/ids';
import { orgTz, todayISO } from '../lib/time';
import { Access } from './permissions';
import { statusGroup } from './projects';

export interface TimeQuery { from?: string; to?: string; userId?: number; projectId?: number; departmentId?: number; hoursPerDay?: number }

const GROUP = { TODO: 'To do', IN_PROGRESS: 'In progress', REVIEW: 'Under review', DONE: 'Completed', CLOSED: 'Cancelled' } as const;
const h = (m: number) => Math.round((m / 60) * 100) / 100;

/** Every calendar date in [from, to]. */
function daysBetween(from: string, to: string) {
  const out: string[] = [];
  for (let d = DateTime.fromISO(from); d <= DateTime.fromISO(to) && out.length < 400; d = d.plus({ days: 1 })) out.push(d.toFormat('yyyy-LL-dd'));
  return out;
}
const isWorkday = (k: string) => DateTime.fromISO(k).weekday <= 5; // Mon-Fri

export async function timeReport(access: Access, q: TimeQuery) {
  const today = todayISO();
  const to = q.to ?? today;
  const from = q.from ?? DateTime.fromISO(to).startOf('month').toFormat('yyyy-LL-dd');
  const hoursPerDay = q.hoursPerDay ?? 8;
  const instWhere: Prisma.TaskInstanceWhereInput = { AND: [await access.visibleInstanceWhere(), ...(q.projectId ? [{ task: { projectId: q.projectId } }] : [])] };

  const entries = await prisma.timeEntry.findMany({
    where: { loggedOn: { gte: from, lte: to }, ...(q.userId ? { userId: q.userId } : {}), instance: instWhere },
    include: { instance: { select: { id: true, taskId: true, title: true, status: true, dueAt: true, task: { select: { estimatedMinutes: true, createdBy: { select: { name: true } }, project: { select: { id: true, name: true } } } } } } },
    orderBy: [{ loggedOn: 'asc' }, { id: 'asc' }],
    take: 50_000,
  });
  const users = await prisma.user.findMany({
    where: { id: { in: [...new Set(entries.map((e) => e.userId))] }, ...(q.departmentId ? { departmentId: q.departmentId } : {}) },
    select: { id: true, name: true, email: true, employeeCode: true, designation: true, department: { select: { name: true } } },
  });
  const uMap = new Map(users.map((u) => [u.id, u]));
  const rows = entries.filter((e) => uMap.has(e.userId)); // department filter applied through the user

  const days = daysBetween(from, to);
  const workdays = days.filter(isWorkday).length;
  const expectedMinutes = workdays * hoursPerDay * 60;

  // ---- by person
  const perPerson = new Map<number, { minutes: number; dates: Set<string>; tasks: Set<number>; entries: number; byDay: Map<string, number> }>();
  for (const e of rows) {
    const p = perPerson.get(e.userId) ?? { minutes: 0, dates: new Set(), tasks: new Set(), entries: 0, byDay: new Map() };
    p.minutes += e.minutes; p.dates.add(e.loggedOn); p.tasks.add(e.instanceId); p.entries++;
    p.byDay.set(e.loggedOn, (p.byDay.get(e.loggedOn) ?? 0) + e.minutes);
    perPerson.set(e.userId, p);
  }
  const people = [...perPerson.entries()].map(([uid, p]) => {
    const u = uMap.get(uid)!;
    const daysWorked = p.dates.size;
    const longest = Math.max(0, ...p.byDay.values());
    return {
      user: { id: u.id, name: u.name, email: u.email, employeeCode: u.employeeCode, designation: u.designation }, department: u.department?.name ?? '—',
      minutes: p.minutes, hours: h(p.minutes), daysWorked, avgHoursPerDay: daysWorked ? h(p.minutes / daysWorked) : 0, longestDayHours: h(longest),
      tasks: p.tasks.size, entries: p.entries, expectedHours: h(expectedMinutes), utilisation: expectedMinutes ? Math.round((p.minutes / expectedMinutes) * 100) : 0,
      overtimeDays: [...p.byDay.values()].filter((m) => m > hoursPerDay * 60).length,
    };
  }).sort((a, b) => b.minutes - a.minutes);

  // ---- timesheet grid (person x day)
  const timesheet = people.map((p) => ({ user: p.user, days: days.map((d) => perPerson.get(p.user.id)!.byDay.get(d) ?? 0), total: p.minutes }));

  // ---- by task (work item)
  const perTask = new Map<number, { e: (typeof rows)[number]; minutes: number; people: Set<number>; last: string }>();
  for (const e of rows) {
    const t = perTask.get(e.instanceId) ?? { e, minutes: 0, people: new Set(), last: e.loggedOn };
    t.minutes += e.minutes; t.people.add(e.userId); if (e.loggedOn > t.last) t.last = e.loggedOn;
    perTask.set(e.instanceId, t);
  }
  const tasks = [...perTask.values()].map(({ e, minutes, people: ps, last }) => {
    const est = e.instance.task.estimatedMinutes;
    return {
      instanceId: e.instanceId, code: instanceCode(e.instanceId), taskCode: taskCode(e.instance.taskId), title: e.instance.title, project: e.instance.task.project?.name ?? null,
      assignee: uMap.get(e.userId)!.name, assignedBy: e.instance.task.createdBy.name, status: GROUP[statusGroup(e.instance.status)],
      minutes, hours: h(minutes), estimateHours: est ? h(est) : null, varianceHours: est ? h(minutes - est) : null, overEstimate: !!est && minutes > est, people: ps.size, lastLogged: last,
    };
  }).sort((a, b) => b.minutes - a.minutes);

  // ---- by project
  const perProject = new Map<string, { minutes: number; people: Set<number>; tasks: Set<number> }>();
  for (const e of rows) {
    const k = e.instance.task.project?.name ?? 'No project';
    const p = perProject.get(k) ?? { minutes: 0, people: new Set(), tasks: new Set() };
    p.minutes += e.minutes; p.people.add(e.userId); p.tasks.add(e.instanceId);
    perProject.set(k, p);
  }
  const projects = [...perProject.entries()].map(([name, p]) => ({ project: name, minutes: p.minutes, hours: h(p.minutes), people: p.people.size, tasks: p.tasks.size })).sort((a, b) => b.minutes - a.minutes);

  // ---- per day totals
  const perDay = days.map((d) => ({ date: d, workday: isWorkday(d), minutes: rows.filter((e) => e.loggedOn === d).reduce((s, e) => s + e.minutes, 0) }));

  const totalMinutes = rows.reduce((s, e) => s + e.minutes, 0);
  return {
    range: { from, to, days: days.length, workdays, hoursPerDay },
    summary: {
      totalHours: h(totalMinutes), people: people.length, tasks: tasks.length, entries: rows.length,
      avgHoursPerPersonDay: people.length && workdays ? h(totalMinutes / people.length / workdays) : 0,
      utilisation: people.length && expectedMinutes ? Math.round((totalMinutes / (people.length * expectedMinutes)) * 100) : 0,
      overEstimateTasks: tasks.filter((t) => t.overEstimate).length,
    },
    people, timesheet, days, tasks, projects, perDay,
    entries: rows.slice(-2000).reverse().map((e) => ({
      id: e.id, date: e.loggedOn, user: uMap.get(e.userId)!.name, userId: e.userId, minutes: e.minutes, hours: h(e.minutes), note: e.note,
      task: e.instance.title, code: instanceCode(e.instanceId), instanceId: e.instanceId, project: e.instance.task.project?.name ?? null,
    })),
  };
}

// ---- Excel ------------------------------------------------------------------------------------------------------

const safe = (v: unknown) => (typeof v === 'string' && /^[=+\-@\t\r]/.test(v) ? `'${v}` : v);
function sheet(wb: ExcelJS.Workbook, name: string, title: string, cols: { header: string; width: number; fmt?: string }[], rows: unknown[][], tint?: (i: number) => boolean) {
  const ws = wb.addWorksheet(name);
  ws.addRow([title]).font = { bold: true, size: 13 };
  ws.addRow([]);
  const hr = ws.addRow(cols.map((c) => c.header));
  hr.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  hr.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A8A' } };
  cols.forEach((c, i) => { ws.getColumn(i + 1).width = c.width; if (c.fmt) ws.getColumn(i + 1).numFmt = c.fmt; });
  rows.forEach((r, i) => { const row = ws.addRow(r.map(safe)); if (tint?.(i)) row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF4E5' } }; });
  ws.views = [{ state: 'frozen', ySplit: 3, xSplit: name === 'Timesheet' ? 1 : 0 }];
  ws.autoFilter = { from: { row: 3, column: 1 }, to: { row: 3 + Math.max(rows.length, 1), column: cols.length } };
  if (!rows.length) ws.addRow(['No time logged in this period']);
  return ws;
}

export async function timeReportWorkbook(access: Access, q: TimeQuery) {
  const r = await timeReport(access, q);
  const wb = new ExcelJS.Workbook();
  wb.creator = 'TaskFlow';
  const period = `${DateTime.fromISO(r.range.from).toFormat('dd LLL yyyy')} – ${DateTime.fromISO(r.range.to).toFormat('dd LLL yyyy')} (${r.range.workdays} working days × ${r.range.hoursPerDay} h)`;
  const HRS = '0.00';
  sheet(wb, 'Working hours', `Working hours by person · ${period}`, [
    { header: 'Person', width: 24 }, { header: 'Employee code', width: 13 }, { header: 'Designation', width: 22 }, { header: 'Department', width: 16 },
    { header: 'Hours logged', width: 13, fmt: HRS }, { header: 'Days worked', width: 11 }, { header: 'Avg hours / day', width: 14, fmt: HRS }, { header: 'Longest day (h)', width: 14, fmt: HRS },
    { header: 'Expected hours', width: 14, fmt: HRS }, { header: 'Utilisation', width: 11, fmt: '0%' }, { header: 'Days over ' + r.range.hoursPerDay + 'h', width: 13 }, { header: 'Tasks', width: 8 }, { header: 'Entries', width: 8 },
  ], r.people.map((p) => [p.user.name, p.user.employeeCode ?? '', p.user.designation ?? '', p.department, p.hours, p.daysWorked, p.avgHoursPerDay, p.longestDayHours, p.expectedHours, p.utilisation / 100, p.overtimeDays, p.tasks, p.entries]),
  (i) => r.people[i].overtimeDays > 0);

  const ts = sheet(wb, 'Timesheet', `Timesheet (hours per day) · ${period}`, [
    { header: 'Person', width: 24 }, ...r.days.map((d) => ({ header: DateTime.fromISO(d).toFormat('ccc dd LLL'), width: 11, fmt: HRS })), { header: 'Total', width: 10, fmt: HRS },
  ], r.timesheet.map((t) => [t.user.name, ...t.days.map((m) => (m ? h(m) : null)), h(t.total)]));
  r.days.forEach((d, i) => { if (DateTime.fromISO(d).weekday > 5) ts.getColumn(i + 2).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F2F6' } }; });

  sheet(wb, 'By task', `Time per task · ${period}`, [
    { header: 'Work ID', width: 12 }, { header: 'Task', width: 38 }, { header: 'Project', width: 20 }, { header: 'Assignee', width: 22 }, { header: 'Assigned by', width: 20 },
    { header: 'Status', width: 13 }, { header: 'Hours logged', width: 13, fmt: HRS }, { header: 'Estimate (h)', width: 12, fmt: HRS }, { header: 'Variance (h)', width: 12, fmt: HRS }, { header: 'Last logged', width: 12 },
  ], r.tasks.map((t) => [t.code, t.title, t.project ?? '', t.assignee, t.assignedBy, t.status, t.hours, t.estimateHours, t.varianceHours, t.lastLogged]), (i) => r.tasks[i].overEstimate);

  sheet(wb, 'By project', `Time per project · ${period}`, [{ header: 'Project', width: 26 }, { header: 'Hours', width: 10, fmt: HRS }, { header: 'People', width: 9 }, { header: 'Tasks', width: 8 }],
    r.projects.map((p) => [p.project, p.hours, p.people, p.tasks]));

  sheet(wb, 'Daily totals', `Hours logged per day · ${period}`, [{ header: 'Date', width: 14 }, { header: 'Day', width: 6 }, { header: 'Hours', width: 10, fmt: HRS }],
    r.perDay.map((d) => [d.date, DateTime.fromISO(d.date).toFormat('ccc'), h(d.minutes)]), (i) => !r.perDay[i].workday);

  sheet(wb, 'Log entries', `Every time entry · ${period}`, [
    { header: 'Date', width: 12 }, { header: 'Person', width: 22 }, { header: 'Work ID', width: 12 }, { header: 'Task', width: 36 }, { header: 'Project', width: 20 }, { header: 'Hours', width: 9, fmt: HRS }, { header: 'What they did', width: 40 },
  ], [...r.entries].reverse().map((e) => [e.date, e.user, e.code, e.task, e.project ?? '', e.hours, e.note]));

  const stamp = DateTime.now().setZone(orgTz()).toFormat('yyyy-LL-dd');
  return { buffer: Buffer.from(await wb.xlsx.writeBuffer()), filename: `taskflow-time-${r.range.from}-to-${r.range.to}-${stamp}.xlsx` };
}
