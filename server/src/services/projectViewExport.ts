/**
 * "Download this view" for every Projects & Tasks view. Each workbook mirrors what the view shows on screen, with the
 * same filters (search, person, priority, tag, cancelled) and the same view settings (month, date range, urgency
 * window, number of weeks). Visibility rules are unchanged: only work the requester may see is exported.
 */
import ExcelJS from 'exceljs';
import { DateTime } from 'luxon';
import { orgTz, todayISO, dateInTz } from '../lib/time';
import { Access } from './permissions';
import { listProjects, listProjectTasks, projectInsights, type ProjectTaskQuery } from './projects';

export const PROJECT_VIEWS = ['by-project', 'board', 'all', 'people', 'calendar', 'timeline', 'matrix', 'throughput', 'delay', 'load'] as const;
export type ProjectView = (typeof PROJECT_VIEWS)[number];

const GROUP = { TODO: 'To do', IN_PROGRESS: 'In progress', REVIEW: 'Under review', DONE: 'Completed', CLOSED: 'Cancelled' } as const;
const GROUP_ORDER = ['TODO', 'IN_PROGRESS', 'REVIEW', 'DONE', 'CLOSED'];
const PRI = { LOW: 'Low', MEDIUM: 'Medium', HIGH: 'High', CRITICAL: 'Urgent' } as const;
const PRI_RANK = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3 } as const;
const DAY = 864e5;
const DT = 'dd-mmm-yyyy hh:mm';
const D = 'dd-mmm-yyyy';

const xlDate = (d: Date | string | null | undefined) => {
  if (!d) return null;
  const w = DateTime.fromJSDate(new Date(d), { zone: orgTz() });
  return new Date(Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute));
};
const xlDay = (k: string | null | undefined) => (k ? new Date(k + 'T00:00:00Z') : null);
const safe = (v: unknown) => (typeof v === 'string' && /^[=+\-@\t\r]/.test(v) ? `'${v}` : v);
const hours = (m: number | null | undefined) => (m ? Math.round((m / 60) * 100) / 100 : null);

type Col = { header: string; width: number; fmt?: string };
function sheet(wb: ExcelJS.Workbook, name: string, cols: Col[], rows: unknown[][], opts: { tint?: (i: number) => boolean; title?: string } = {}) {
  const ws = wb.addWorksheet(name.slice(0, 31));
  let headerRow = 1;
  if (opts.title) {
    ws.addRow([opts.title]).font = { bold: true, size: 13 };
    ws.addRow([]);
    headerRow = 3;
  }
  const h = ws.addRow(cols.map((c) => c.header));
  h.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  h.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A8A' } };
  h.height = 20;
  cols.forEach((c, i) => { ws.getColumn(i + 1).width = c.width; if (c.fmt) ws.getColumn(i + 1).numFmt = c.fmt; });
  rows.forEach((r, i) => {
    const row = ws.addRow(r.map(safe));
    if (opts.tint?.(i)) row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFDECEA' } };
  });
  ws.views = [{ state: 'frozen', ySplit: headerRow }];
  ws.autoFilter = { from: { row: headerRow, column: 1 }, to: { row: headerRow + Math.max(rows.length, 1), column: cols.length } };
  if (!rows.length) ws.addRow(['No records for this view']);
  return ws;
}

export interface ViewExportQuery extends ProjectTaskQuery {
  view: ProjectView;
  month?: string; // calendar: YYYY-MM
  from?: string; to?: string; // timeline window (YYYY-MM-DD)
  within?: number; // matrix: "urgent" = overdue or due within N days
  weeks?: number; // throughput
}

type Row = Awaited<ReturnType<typeof listProjectTasks>>['items'][number];

const TASK_COLS: Col[] = [
  { header: 'Project', width: 22 }, { header: 'Task', width: 38 }, { header: 'Work ID', width: 12 }, { header: 'Status', width: 13 }, { header: 'Assignee', width: 20 },
  { header: 'Assigned by', width: 20 }, { header: 'Priority', width: 9 }, { header: 'Start', width: 18, fmt: DT }, { header: 'Due', width: 18, fmt: DT },
  { header: 'Overdue', width: 9 }, { header: 'Days overdue', width: 12 }, { header: 'Tags', width: 22 }, { header: 'Checklist', width: 10 },
  { header: 'Time logged (h)', width: 14, fmt: '0.00' }, { header: 'Estimate (h)', width: 12, fmt: '0.00' }, { header: 'Blocked by', width: 28 }, { header: 'Is blocking', width: 28 },
];
const taskRow = (t: Row, now: Date) => [
  t.project?.name ?? '', t.parentTaskId ? `   ↳ ${t.title}` : t.title, t.code, GROUP[t.group], t.assignee.name, t.task.createdBy.name, PRI[t.priority],
  xlDate(t.startAt), xlDate(t.dueAt), t.overdue ? 'Yes' : 'No', t.overdue ? Math.floor((now.getTime() - new Date(t.dueAt).getTime()) / DAY) : null,
  t.task.tags.join(', '), t.checklist.total ? `${t.checklist.done}/${t.checklist.total}` : '', hours(t.timeSpentMinutes), hours(t.task.estimatedMinutes),
  t.blockedBy.map((b) => b.title).join('; '), t.blocking.map((b) => b.title).join('; '),
];

export async function exportProjectView(access: Access, q: ViewExportQuery, now = new Date()) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'TaskFlow';
  const projectName = q.projectId ? (await listProjects(access, { includeArchived: true }, now)).find((p) => p.id === q.projectId)?.name : undefined;
  const scope = projectName ?? 'All projects';
  const stamp = DateTime.fromJSDate(now, { zone: orgTz() });
  const title = (v: string) => `${v} · ${scope} · exported ${stamp.toFormat('dd LLL yyyy, HH:mm')}`;
  const insight = ['throughput', 'delay', 'load'].includes(q.view);
  const items = insight ? [] : (await listProjectTasks(access, q, now)).items;
  const od = (i: number, list: Row[]) => list[i].overdue;

  switch (q.view) {
    case 'by-project': {
      // Summary (the "COMPLETE x/y" footers) + one sheet with every project's tasks in order.
      const byP = new Map<string, Row[]>();
      for (const t of items) byP.set(t.project?.name ?? 'No project', [...(byP.get(t.project?.name ?? 'No project') ?? []), t]);
      const names = [...byP.keys()].sort();
      sheet(wb, 'Summary', [{ header: 'Project', width: 26 }, { header: 'Tasks', width: 8 }, { header: 'Completed', width: 10 }, { header: 'Complete', width: 10 }, { header: '% complete', width: 11, fmt: '0%' }, { header: 'Overdue', width: 9 }],
        names.map((n) => { const r = byP.get(n)!.filter((t) => t.group !== 'CLOSED'); const d = r.filter((t) => t.group === 'DONE').length; return [n, r.length, d, `${d}/${r.length}`, r.length ? d / r.length : 0, r.filter((t) => t.overdue).length]; }),
        { title: title('By project') });
      const ordered = names.flatMap((n) => byP.get(n)!.sort((a, b) => (a.parentTaskId ?? a.taskId) - (b.parentTaskId ?? b.taskId) || Number(!!a.parentTaskId) - Number(!!b.parentTaskId)));
      sheet(wb, 'Tasks by project', TASK_COLS, ordered.map((t) => taskRow(t, now)), { tint: (i) => od(i, ordered) });
      break;
    }
    case 'board': {
      const cols = GROUP_ORDER.filter((g) => g !== 'CLOSED' || q.includeClosed);
      sheet(wb, 'Board summary', [{ header: 'Column', width: 16 }, { header: 'Cards', width: 8 }, { header: 'Overdue', width: 9 }],
        cols.map((g) => { const c = items.filter((t) => t.group === g); return [GROUP[g as keyof typeof GROUP], c.length, c.filter((t) => t.overdue).length]; }), { title: title('Board') });
      const ordered = [...items].sort((a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group) || a.dueAt.toString().localeCompare(b.dueAt.toString()));
      sheet(wb, 'Cards', [{ header: 'Column', width: 14 }, ...TASK_COLS.filter((c) => c.header !== 'Status')], ordered.map((t) => { const r = taskRow(t, now); r.splice(3, 1); return [GROUP[t.group], ...r]; }), { tint: (i) => od(i, ordered) });
      break;
    }
    case 'all': {
      sheet(wb, 'All tasks', TASK_COLS, items.map((t) => taskRow(t, now)), { tint: (i) => od(i, items), title: title('All tasks') });
      break;
    }
    case 'people': {
      const m = new Map<string, Row[]>();
      for (const t of items) if (t.group !== 'CLOSED') m.set(t.assignee.name, [...(m.get(t.assignee.name) ?? []), t]);
      const names = [...m.keys()].sort();
      sheet(wb, 'People', [{ header: 'Person', width: 22 }, { header: 'Tasks', width: 8 }, { header: 'Open', width: 8 }, { header: 'Under review', width: 12 }, { header: 'Completed', width: 10 }, { header: '% complete', width: 11, fmt: '0%' }, { header: 'Overdue', width: 9 }, { header: 'High / urgent open', width: 16 }],
        names.map((n) => { const r = m.get(n)!; const d = r.filter((t) => t.group === 'DONE').length; return [n, r.length, r.length - d, r.filter((t) => t.group === 'REVIEW').length, d, r.length ? d / r.length : 0, r.filter((t) => t.overdue).length, r.filter((t) => t.group !== 'DONE' && (t.priority === 'HIGH' || t.priority === 'CRITICAL')).length]; }),
        { title: title('People'), tint: (i) => m.get(names[i])!.some((t) => t.overdue) });
      const ordered = names.flatMap((n) => m.get(n)!.sort((a, b) => Number(a.group === 'DONE') - Number(b.group === 'DONE') || a.dueAt.toString().localeCompare(b.dueAt.toString())));
      sheet(wb, 'Tasks by person', [{ header: 'Person', width: 20 }, ...TASK_COLS.filter((c) => c.header !== 'Assignee')], ordered.map((t) => { const r = taskRow(t, now); r.splice(4, 1); return [t.assignee.name, ...r]; }), { tint: (i) => od(i, ordered) });
      break;
    }
    case 'calendar': {
      const month = q.month ?? todayISO(now).slice(0, 7);
      const inMonth = items.filter((t) => dateInTz(new Date(t.dueAt)).startsWith(month)).sort((a, b) => a.dueAt.toString().localeCompare(b.dueAt.toString()));
      sheet(wb, `Calendar ${month}`, [{ header: 'Due date', width: 13, fmt: D }, { header: 'Day', width: 6 }, ...TASK_COLS], inMonth.map((t) => {
        const k = dateInTz(new Date(t.dueAt));
        return [xlDay(k), DateTime.fromISO(k).toFormat('ccc'), ...taskRow(t, now)];
      }), { tint: (i) => od(i, inMonth), title: title(`Calendar — ${DateTime.fromISO(month + '-01').toFormat('LLLL yyyy')}`) });
      break;
    }
    case 'timeline': {
      const from = q.from ?? '0000-01-01', to = q.to ?? '9999-12-31';
      const rows = items.filter((t) => dateInTz(new Date(t.dueAt)) >= from && dateInTz(new Date(t.startAt)) <= to).sort((a, b) => (a.project?.name ?? '').localeCompare(b.project?.name ?? '') || a.startAt.toString().localeCompare(b.startAt.toString()));
      sheet(wb, 'Timeline', [{ header: 'Project', width: 22 }, { header: 'Task', width: 36 }, { header: 'Assignee', width: 20 }, { header: 'Status', width: 13 }, { header: 'Start', width: 13, fmt: D }, { header: 'Due', width: 13, fmt: D }, { header: 'Duration (days)', width: 14 }, { header: 'Overdue', width: 9 }, { header: 'Blocked by', width: 28 }],
        rows.map((t) => {
          const s = dateInTz(new Date(t.startAt)), d = dateInTz(new Date(t.dueAt));
          return [t.project?.name ?? '', t.title, t.assignee.name, GROUP[t.group], xlDay(s), xlDay(d), Math.round((Date.parse(d) - Date.parse(s)) / DAY) + 1, t.overdue ? 'Yes' : 'No', t.blockedBy.map((b) => b.title).join('; ')];
        }), { tint: (i) => od(i, rows), title: title(`Timeline${q.from ? ` ${q.from} to ${q.to}` : ''}`) });
      break;
    }
    case 'matrix': {
      const within = q.within ?? 3;
      const limit = DateTime.fromISO(todayISO(now)).plus({ days: within }).toFormat('yyyy-LL-dd');
      const open = items.filter((t) => t.group !== 'DONE' && t.group !== 'CLOSED');
      const quad = (t: Row) => {
        const urgent = t.overdue || dateInTz(new Date(t.dueAt)) <= limit;
        const important = t.priority === 'HIGH' || t.priority === 'CRITICAL';
        return urgent && important ? '1 Do first' : important ? '2 Schedule' : urgent ? '3 Delegate' : '4 Do later';
      };
      const rows = [...open].sort((a, b) => quad(a).localeCompare(quad(b)) || PRI_RANK[a.priority] - PRI_RANK[b.priority] || a.dueAt.toString().localeCompare(b.dueAt.toString()));
      sheet(wb, 'Priority matrix', [{ header: 'Quadrant', width: 14 }, ...TASK_COLS], rows.map((t) => [quad(t).slice(2), ...taskRow(t, now)]),
        { tint: (i) => od(i, rows), title: title(`Priority matrix (important = high/urgent; urgent = overdue or due within ${within} day${within === 1 ? '' : 's'})`) });
      break;
    }
    case 'throughput': {
      const d = await projectInsights(access, { projectId: q.projectId, weeks: q.weeks }, now);
      const cols: Col[] = [{ header: 'Week starting', width: 14, fmt: D }, ...d.throughput.map((s) => ({ header: s.team, width: Math.max(12, s.team.length + 2) })), { header: 'Total', width: 9 }];
      sheet(wb, 'Weekly throughput', cols, d.weeks.map((w, i) => [xlDay(w), ...d.throughput.map((s) => s.counts[i]), d.throughput.reduce((n, s) => n + s.counts[i], 0)]), { title: title(`Tasks finished per week, by team (last ${d.weeks.length} weeks)`) });
      break;
    }
    case 'delay': {
      const d = await projectInsights(access, { projectId: q.projectId }, now);
      sheet(wb, 'Average delay', [{ header: 'Team', width: 22 }, { header: 'Average delay (days)', width: 18, fmt: '0.0' }, { header: 'Late tasks', width: 11 }, { header: 'Tasks measured', width: 14 }, { header: '% late', width: 9, fmt: '0%' }],
        d.delay.map((t) => [t.team, t.avgDelayDays, t.late, t.total, t.total ? t.late / t.total : 0]), { title: title('Average delay by team (finished on time = 0; open overdue work counts its delay so far)'), tint: (i) => d.delay[i].avgDelayDays > 0 });
      break;
    }
    case 'load': {
      const d = await projectInsights(access, { projectId: q.projectId }, now);
      sheet(wb, 'Load per person', [{ header: 'Person', width: 22 }, { header: 'Team', width: 18 }, { header: 'To do', width: 8 }, { header: 'In progress', width: 11 }, { header: 'In review', width: 10 }, { header: 'Open total', width: 10 }, { header: 'Overdue', width: 9 }, { header: 'High / urgent', width: 12 }],
        d.load.map((l) => [l.user.name, l.team, l.open - l.inProgress - l.review, l.inProgress, l.review, l.open, l.overdue, l.high]), { title: title('Open work per person'), tint: (i) => d.load[i].overdue > 0 });
      break;
    }
  }
  const slug = (projectName ?? 'all-projects').replace(/[^\w-]+/g, '-').toLowerCase();
  return { buffer: Buffer.from(await wb.xlsx.writeBuffer()), filename: `taskflow-${q.view}-${slug}-${stamp.toFormat('yyyy-LL-dd')}.xlsx` };
}
