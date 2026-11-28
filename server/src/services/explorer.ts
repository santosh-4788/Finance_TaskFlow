/**
 * Dashboard explorer: user-wise / project-wise / task-wise views over ALL work the viewer may see, plus Excel
 * downloads. Visibility is the usual rule (assigner + assignee; Super Admin everything), so an employee only ever
 * sees and downloads their own work, a manager the work they assigned, etc.
 */
import type { Prisma } from '@prisma/client';
import ExcelJS from 'exceljs';
import { DateTime } from 'luxon';
import { prisma } from '../lib/db';
import { instanceCode, taskCode } from '../lib/ids';
import { orgTz, todayISO, toUtc } from '../lib/time';
import { buildFilters, type ListQuery } from './lists';
import { Access } from './permissions';
import { listProjects, statusGroup } from './projects';

const DAY = 864e5;
const notFuture = (today: string): Prisma.TaskInstanceWhereInput => ({ OR: [{ seriesId: null }, { scheduledDate: { lte: today } }] });

export interface ExplorerFilter { from?: string; to?: string; departmentId?: number; projectId?: number }

async function baseWhere(access: Access, f: ExplorerFilter, now: Date): Promise<Prisma.TaskInstanceWhereInput> {
  const and: Prisma.TaskInstanceWhereInput[] = [await access.visibleInstanceWhere(), { task: { state: 'ACTIVE' } }, notFuture(todayISO(now))];
  if (f.from) and.push({ dueAt: { gte: toUtc(f.from, '00:00') } });
  if (f.to) and.push({ dueAt: { lte: toUtc(f.to, '23:59') } });
  if (f.departmentId) and.push({ assignee: { departmentId: f.departmentId } });
  if (f.projectId) and.push({ task: { projectId: f.projectId } });
  return { AND: and };
}

/** One row per person with their workload and performance in the period. */
export async function peopleSummary(access: Access, f: ExplorerFilter, now = new Date()) {
  const rows = await prisma.taskInstance.findMany({
    where: await baseWhere(access, f, now),
    select: { status: true, dueAt: true, completedAt: true, priority: true, assignee: { select: { id: true, name: true, email: true, department: { select: { name: true } } } } },
  });
  const m = new Map<number, { user: { id: number; name: string; email: string }; department: string; total: number; todo: number; inProgress: number; review: number; done: number; cancelled: number; overdue: number; urgent: number; onTime: number; late: number; delaySum: number }>();
  for (const r of rows) {
    const s = m.get(r.assignee.id) ?? { user: { id: r.assignee.id, name: r.assignee.name, email: r.assignee.email }, department: r.assignee.department?.name ?? '—', total: 0, todo: 0, inProgress: 0, review: 0, done: 0, cancelled: 0, overdue: 0, urgent: 0, onTime: 0, late: 0, delaySum: 0 };
    const g = statusGroup(r.status);
    if (g === 'CLOSED') { s.cancelled++; m.set(r.assignee.id, s); continue; }
    s.total++;
    if (g === 'TODO') s.todo++;
    if (g === 'IN_PROGRESS') s.inProgress++;
    if (g === 'REVIEW') s.review++;
    if (g === 'DONE') {
      s.done++;
      if (r.completedAt && r.completedAt > r.dueAt) { s.late++; s.delaySum += (r.completedAt.getTime() - r.dueAt.getTime()) / DAY; } else s.onTime++;
    }
    if ((g === 'TODO' || g === 'IN_PROGRESS') && r.dueAt < now) s.overdue++;
    if (g !== 'DONE' && (r.priority === 'HIGH' || r.priority === 'CRITICAL')) s.urgent++;
    m.set(r.assignee.id, s);
  }
  return [...m.values()]
    .map((s) => ({ ...s, completionRate: s.total ? Math.round((s.done / s.total) * 100) : 0, onTimeRate: s.done ? Math.round((s.onTime / s.done) * 100) : null, avgDelayDays: s.late ? Math.round((s.delaySum / s.late) * 10) / 10 : 0 }))
    .sort((a, b) => b.overdue - a.overdue || b.total - a.total || a.user.name.localeCompare(b.user.name));
}

// ---- Excel ------------------------------------------------------------------------------------------------------

const GROUP = { TODO: 'To do', IN_PROGRESS: 'In progress', REVIEW: 'Under review', DONE: 'Completed', CLOSED: 'Cancelled' } as const;
const PRI = { LOW: 'Low', MEDIUM: 'Medium', HIGH: 'High', CRITICAL: 'Urgent' } as const;
const xlDate = (d: Date | null | undefined) => {
  if (!d) return null;
  const w = DateTime.fromJSDate(d, { zone: orgTz() });
  return new Date(Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute));
};
const safe = (v: unknown) => (typeof v === 'string' && /^[=+\-@\t\r]/.test(v) ? `'${v}` : v);

function sheet(wb: ExcelJS.Workbook, name: string, cols: { header: string; width: number; fmt?: string }[], rows: unknown[][], tint?: (i: number) => boolean) {
  const ws = wb.addWorksheet(name);
  ws.columns = cols.map((c) => ({ header: c.header, width: c.width, style: c.fmt ? { numFmt: c.fmt } : {} }));
  const h = ws.getRow(1);
  h.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  h.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A8A' } };
  h.height = 20;
  rows.forEach((r, i) => { const row = ws.addRow(r.map(safe)); if (tint?.(i)) row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFDECEA' } }; });
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: Math.max(1, rows.length + 1), column: cols.length } };
  if (!rows.length) ws.addRow(['No records']);
}

export type ExplorerReport = 'all' | 'people' | 'projects' | 'tasks';
export interface ExplorerExportQuery extends ExplorerFilter { report: ExplorerReport; assigneeId?: number; status?: string[]; priority?: string[]; overdue?: boolean; q?: string }

export async function explorerWorkbook(access: Access, q: ExplorerExportQuery, now = new Date()) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'TaskFlow';
  const want = (r: ExplorerReport) => q.report === 'all' || q.report === r;

  if (want('people')) {
    const people = await peopleSummary(access, q, now);
    sheet(wb, 'By person', [
      { header: 'Person', width: 22 }, { header: 'E-mail', width: 28 }, { header: 'Department', width: 16 }, { header: 'Total', width: 8 }, { header: 'To do', width: 8 },
      { header: 'In progress', width: 11 }, { header: 'Under review', width: 12 }, { header: 'Completed', width: 10 }, { header: 'Overdue', width: 9 }, { header: 'High / urgent open', width: 16 },
      { header: 'Completion %', width: 12 }, { header: 'On time %', width: 10 }, { header: 'Avg days late', width: 12 }, { header: 'Cancelled', width: 10 },
    ], people.map((p) => [p.user.name, p.user.email, p.department, p.total, p.todo, p.inProgress, p.review, p.done, p.overdue, p.urgent, p.completionRate / 100, p.onTimeRate == null ? null : p.onTimeRate / 100, p.avgDelayDays, p.cancelled]),
    (i) => people[i].overdue > 0);
    const ws = wb.getWorksheet('By person')!;
    ws.getColumn(11).numFmt = '0%';
    ws.getColumn(12).numFmt = '0%';
  }

  if (want('projects')) {
    const projects = (await listProjects(access, { includeArchived: true }, now)).filter((p) => !q.projectId || p.id === q.projectId);
    sheet(wb, 'By project', [
      { header: 'Project', width: 26 }, { header: 'Status', width: 12 }, { header: 'Owner', width: 20 }, { header: 'Members', width: 8 }, { header: 'Start', width: 12 }, { header: 'End', width: 12 },
      { header: 'Tasks', width: 8 }, { header: 'Completed', width: 10 }, { header: 'In progress', width: 11 }, { header: 'Overdue', width: 9 }, { header: '% complete', width: 11, fmt: '0%' }, { header: 'Archived', width: 9 },
    ], projects.map((p) => [p.name, p.status, p.owner.name, p.members.length, p.startDate, p.endDate, p.stats.total, p.stats.done, p.stats.inProgress, p.stats.overdue, p.stats.total ? p.stats.done / p.stats.total : 0, p.archived ? 'Yes' : 'No']),
    (i) => projects[i].stats.overdue > 0);
  }

  if (want('tasks')) {
    const lq: ListQuery = { assigneeId: q.assigneeId, priority: q.priority, overdue: q.overdue, q: q.q, projectId: q.projectId, status: q.status };
    const where: Prisma.TaskInstanceWhereInput = { AND: [await baseWhere(access, q, now), ...buildFilters(lq, now)] };
    const rows = await prisma.taskInstance.findMany({
      where, take: 50_000, orderBy: [{ assigneeId: 'asc' }, { dueAt: 'asc' }],
      include: { assignee: { select: { name: true, department: { select: { name: true } } } }, task: { select: { createdBy: { select: { name: true } }, tags: true, type: true, project: { select: { name: true } } } } },
    });
    sheet(wb, 'Tasks', [
      { header: 'Work ID', width: 12 }, { header: 'Task ID', width: 12 }, { header: 'Task', width: 38 }, { header: 'Project', width: 20 }, { header: 'Assigned to', width: 20 }, { header: 'Department', width: 16 },
      { header: 'Assigned by', width: 20 }, { header: 'Status', width: 13 }, { header: 'Priority', width: 9 }, { header: 'Type', width: 10 }, { header: 'Start', width: 18, fmt: 'dd-mmm-yyyy hh:mm' },
      { header: 'Due', width: 18, fmt: 'dd-mmm-yyyy hh:mm' }, { header: 'Completed', width: 18, fmt: 'dd-mmm-yyyy hh:mm' }, { header: 'Overdue', width: 9 }, { header: 'Days overdue', width: 12 }, { header: 'Tags', width: 22 },
    ], rows.map((r) => {
      const g = statusGroup(r.status);
      const od = (g === 'TODO' || g === 'IN_PROGRESS') && r.dueAt < now;
      return [instanceCode(r.id), taskCode(r.taskId), r.title, r.task.project?.name ?? '', r.assignee.name, r.assignee.department?.name ?? '', r.task.createdBy.name, GROUP[g], PRI[r.priority],
        r.task.type === 'RECURRING' ? 'Recurring' : 'One-time', xlDate(r.startAt), xlDate(r.dueAt), xlDate(r.completedAt), od ? 'Yes' : 'No', od ? Math.floor((now.getTime() - r.dueAt.getTime()) / DAY) : null, r.task.tags.join(', ')];
    }), (i) => { const r = rows[i]; const g = statusGroup(r.status); return (g === 'TODO' || g === 'IN_PROGRESS') && r.dueAt < now; });
  }

  const stamp = DateTime.fromJSDate(now, { zone: orgTz() }).toFormat('yyyy-LL-dd');
  return { buffer: Buffer.from(await wb.xlsx.writeBuffer()), filename: `taskflow-${q.report}-${stamp}.xlsx` };
}
