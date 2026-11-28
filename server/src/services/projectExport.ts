/**
 * Excel exports for Projects & Tasks: project summary, all tasks, per-person workload, and pending / completed /
 * overdue task lists. Each report is a formatted sheet (bold coloured header, frozen header row, auto-filter,
 * real date cells, overdue rows tinted). `all` puts every report into one workbook.
 * Exports contain exactly what the requester can see on screen - the same visibility rules apply.
 */
import ExcelJS from 'exceljs';
import { DateTime } from 'luxon';
import { orgTz } from '../lib/time';
import { Access } from './permissions';
import { listProjects, listProjectTasks } from './projects';

export const EXPORT_REPORTS = ['all', 'projects', 'tasks', 'people', 'pending', 'completed', 'overdue'] as const;
export type ExportReport = (typeof EXPORT_REPORTS)[number];

const GROUP_LABEL = { TODO: 'To do', IN_PROGRESS: 'In progress', REVIEW: 'Under review', DONE: 'Completed', CLOSED: 'Cancelled' } as const;
const PRIORITY_LABEL = { LOW: 'Low', MEDIUM: 'Medium', HIGH: 'High', CRITICAL: 'Urgent' } as const;
const STATUS_LABEL: Record<string, string> = {
  ASSIGNED: 'Assigned', IN_PROGRESS: 'In progress', PENDING_REVIEW: 'Pending review', COMPLETED: 'Completed', APPROVED: 'Approved', RETURNED: 'Returned',
  REOPENED: 'Reopened', DISPOSED: 'Disposed', CANCELLED: 'Cancelled', SKIPPED: 'Skipped',
};

/** Excel has no time zones: write the org-timezone wall clock as the cell value. */
const xlDate = (d: Date | string | null | undefined) => {
  if (!d) return null;
  const w = DateTime.fromJSDate(new Date(d), { zone: orgTz() });
  return new Date(Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute));
};
const xlDay = (k: string | null) => (k ? new Date(k + 'T00:00:00Z') : null);
const hours = (m: number | null | undefined) => (m ? Math.round((m / 60) * 100) / 100 : null);
/** Neutralise spreadsheet formula injection. */
const safe = (v: unknown) => (typeof v === 'string' && /^[=+\-@\t\r]/.test(v) ? `'${v}` : v);

type Col = { header: string; width: number; fmt?: string };

function sheet(wb: ExcelJS.Workbook, name: string, cols: Col[], rows: unknown[][], highlight?: (i: number) => boolean) {
  const ws = wb.addWorksheet(name);
  ws.columns = cols.map((c) => ({ header: c.header, width: c.width, style: c.fmt ? { numFmt: c.fmt } : {} }));
  const head = ws.getRow(1);
  head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  head.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2563EB' } };
  head.alignment = { vertical: 'middle' };
  head.height = 20;
  rows.forEach((r, i) => {
    const row = ws.addRow(r.map(safe));
    if (highlight?.(i)) row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFDECEA' } };
  });
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  if (cols.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: Math.max(1, rows.length + 1), column: cols.length } };
  if (!rows.length) ws.addRow(['No records']);
  return ws;
}

const DATE = 'dd-mmm-yyyy';
const DATETIME = 'dd-mmm-yyyy hh:mm';

export async function exportProjectsWorkbook(access: Access, report: ExportReport, projectId?: number): Promise<{ buffer: Buffer; filename: string }> {
  const now = new Date();
  const projects = (await listProjects(access, { includeArchived: true }, now)).filter((p) => !projectId || p.id === projectId);
  const tasks = (await listProjectTasks(access, { projectId, includeClosed: true }, now)).items;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'TaskFlow';
  wb.created = now;

  const taskCols: Col[] = [
    { header: 'Project', width: 22 }, { header: 'Task ID', width: 12 }, { header: 'Work ID', width: 12 }, { header: 'Task', width: 38 }, { header: 'Sub-task of', width: 12 },
    { header: 'Assigned to', width: 20 }, { header: 'Assigned by', width: 20 }, { header: 'Department', width: 16 }, { header: 'Status', width: 14 }, { header: 'Workflow status', width: 16 },
    { header: 'Priority', width: 10 }, { header: 'Tags', width: 24 }, { header: 'Start', width: 18, fmt: DATETIME }, { header: 'Due', width: 18, fmt: DATETIME },
    { header: 'Completed', width: 18, fmt: DATETIME }, { header: 'Overdue', width: 9 }, { header: 'Days overdue', width: 12 }, { header: 'Recurring', width: 10 },
    { header: 'Checklist', width: 10 }, { header: 'Time logged (h)', width: 14, fmt: '0.00' }, { header: 'Estimate (h)', width: 12, fmt: '0.00' },
    { header: 'Blocked by', width: 30 }, { header: 'Is blocking', width: 30 },
  ];
  const taskRow = (t: (typeof tasks)[number]) => [
    t.project?.name ?? '', t.taskCode, t.code, t.title, t.parentTaskId ? `TSK-${String(t.parentTaskId).padStart(6, '0')}` : '', t.assignee.name, t.task.createdBy.name,
    t.task.department?.name ?? '', GROUP_LABEL[t.group], STATUS_LABEL[t.status] ?? t.status, PRIORITY_LABEL[t.priority], t.task.tags.join(', '),
    xlDate(t.startAt), xlDate(t.dueAt), xlDate(t.completedAt), t.overdue ? 'Yes' : 'No', t.overdue ? Math.floor((now.getTime() - new Date(t.dueAt).getTime()) / 864e5) : null,
    t.series ? 'Yes' : 'No', t.checklist.total ? `${t.checklist.done}/${t.checklist.total}` : '', hours(t.timeSpentMinutes), hours(t.task.estimatedMinutes),
    t.blockedBy.map((b) => b.title).join('; '), t.blocking.map((b) => b.title).join('; '),
  ];
  const addTasks = (name: string, list: typeof tasks) => sheet(wb, name, taskCols, list.map(taskRow), (i) => list[i].overdue);

  const want = (r: ExportReport) => report === 'all' || report === r;

  if (want('projects'))
    sheet(wb, 'Projects', [
      { header: 'Project', width: 26 }, { header: 'Status', width: 12 }, { header: 'Owner', width: 20 }, { header: 'Members', width: 40 }, { header: 'Start', width: 13, fmt: DATE },
      { header: 'End', width: 13, fmt: DATE }, { header: 'Tasks', width: 8 }, { header: 'Completed', width: 11 }, { header: 'In progress', width: 11 }, { header: 'Overdue', width: 9 },
      { header: '% complete', width: 11, fmt: '0%' }, { header: 'Archived', width: 9 }, { header: 'Description', width: 50 },
    ], projects.map((p) => [
      p.name, { PLANNING: 'Planning', ACTIVE: 'Active', ON_HOLD: 'On hold', COMPLETED: 'Completed' }[p.status], p.owner.name, p.members.map((m) => m.name).join(', '),
      xlDay(p.startDate), xlDay(p.endDate), p.stats.total, p.stats.done, p.stats.inProgress, p.stats.overdue, p.stats.total ? p.stats.done / p.stats.total : 0, p.archived ? 'Yes' : 'No', p.description,
    ]), (i) => projects[i].stats.overdue > 0);

  if (want('tasks')) addTasks('All tasks', tasks);

  if (want('people')) {
    const byUser = new Map<number, { name: string; team: string; total: number; todo: number; prog: number; review: number; done: number; overdue: number; urgent: number; minutes: number }>();
    for (const t of tasks) {
      if (t.group === 'CLOSED') continue;
      const s = byUser.get(t.assignee.id) ?? { name: t.assignee.name, team: t.task.department?.name ?? '', total: 0, todo: 0, prog: 0, review: 0, done: 0, overdue: 0, urgent: 0, minutes: 0 };
      s.total++;
      if (t.group === 'TODO') s.todo++;
      if (t.group === 'IN_PROGRESS') s.prog++;
      if (t.group === 'REVIEW') s.review++;
      if (t.group === 'DONE') s.done++;
      if (t.overdue) s.overdue++;
      if (t.group !== 'DONE' && (t.priority === 'HIGH' || t.priority === 'CRITICAL')) s.urgent++;
      s.minutes += t.timeSpentMinutes;
      byUser.set(t.assignee.id, s);
    }
    const people = [...byUser.values()].sort((a, b) => a.name.localeCompare(b.name));
    sheet(wb, 'By person', [
      { header: 'Person', width: 22 }, { header: 'Department', width: 16 }, { header: 'Total tasks', width: 11 }, { header: 'To do', width: 8 }, { header: 'In progress', width: 11 },
      { header: 'Under review', width: 12 }, { header: 'Completed', width: 11 }, { header: 'Overdue', width: 9 }, { header: 'High / urgent open', width: 17 },
      { header: '% complete', width: 11, fmt: '0%' }, { header: 'Time logged (h)', width: 14, fmt: '0.00' },
    ], people.map((p) => [p.name, p.team, p.total, p.todo, p.prog, p.review, p.done, p.overdue, p.urgent, p.total ? p.done / p.total : 0, hours(p.minutes)]), (i) => people[i].overdue > 0);
    // Then every person's own task list, so "who is doing what" is one click away.
    addTasks('Tasks by person', [...tasks].filter((t) => t.group !== 'CLOSED').sort((a, b) => a.assignee.name.localeCompare(b.assignee.name) || a.dueAt.toString().localeCompare(b.dueAt.toString())));
  }

  if (want('pending')) addTasks('Pending', tasks.filter((t) => ['TODO', 'IN_PROGRESS', 'REVIEW'].includes(t.group)));
  if (want('completed')) addTasks('Completed', tasks.filter((t) => t.group === 'DONE'));
  if (want('overdue')) addTasks('Overdue', tasks.filter((t) => t.overdue).sort((a, b) => a.dueAt.toString().localeCompare(b.dueAt.toString())));

  const stamp = DateTime.fromJSDate(now, { zone: orgTz() }).toFormat('yyyy-LL-dd');
  const scope = projectId ? (projects[0]?.name ?? 'project').replace(/[^\w-]+/g, '-').toLowerCase() : 'all-projects';
  return { buffer: Buffer.from(await wb.xlsx.writeBuffer()), filename: `taskflow-${report}-${scope}-${stamp}.xlsx` };
}
