import ExcelJS from 'exceljs';
import { prisma } from '../lib/db';
import { instanceCode, taskCode } from '../lib/ids';
import { formatInTz } from '../lib/time';
import { buildFilters, viewWhere, type ListQuery } from './lists';
import { Access } from './permissions';
import { instanceInclude, phaseOf } from './workflow';

const MAX_ROWS = 50_000;

export const REPORT_COLUMNS = [
  'Instance ID', 'Task ID', 'Title', 'Type', 'Scheduled Date', 'Assigned By', 'Assigned To', 'Department', 'Category', 'Priority', 'Status', 'Phase',
  'Start', 'Due', 'Started At', 'Completed At', 'Approved At', 'Disposed At', 'Completion Remarks',
] as const;

/** Rows for export, in batches so a large report never loads everything into memory at once. */
export async function* reportRows(access: Access, q: ListQuery): AsyncGenerator<(string | number)[]> {
  const where = { AND: [await access.visibleInstanceWhere(), await viewWhere(access, q.view ?? 'all', q.scope), ...buildFilters(q)] };
  const now = new Date();
  let cursor: number | undefined;
  let sent = 0;
  while (sent < MAX_ROWS) {
    const rows = await prisma.taskInstance.findMany({
      where, include: { ...instanceInclude, assignee: { select: { id: true, name: true, email: true, managerId: true, department: { select: { name: true } } } } },
      orderBy: { id: 'asc' }, take: 1000, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (!rows.length) return;
    for (const r of rows) {
      yield [
        instanceCode(r.id), taskCode(r.taskId), r.title, r.task.type === 'RECURRING' ? 'Recurring' : 'One-time', r.scheduledDate, r.task.createdBy.name, r.assignee.name,
        (r.assignee as any).department?.name ?? r.task.department?.name ?? '', r.task.category?.name ?? '', r.priority, r.status, phaseOf(r),
        formatInTz(r.startAt), formatInTz(r.dueAt), formatInTz(r.startedAt), formatInTz(r.completedAt), formatInTz(r.approvedAt), formatInTz(r.disposedAt), r.completionRemarks ?? '',
      ];
      sent++;
    }
    cursor = rows[rows.length - 1].id;
  }
}

/** Neutralise spreadsheet formula injection (cells beginning with = + - @ are prefixed with an apostrophe). */
const safeCell = (v: string | number) => (typeof v === 'string' && /^[=+\-@\t\r]/.test(v) ? `'${v}` : v);

export async function toCsv(access: Access, q: ListQuery): Promise<string> {
  const esc = (v: string | number) => {
    const s = String(safeCell(v));
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [REPORT_COLUMNS.map(esc).join(',')];
  for await (const row of reportRows(access, q)) lines.push(row.map(esc).join(','));
  return '﻿' + lines.join('\r\n'); // BOM so Excel opens UTF-8 correctly
}

export async function toXlsx(access: Access, q: ListQuery): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Tasks');
  ws.addRow([...REPORT_COLUMNS]).font = { bold: true };
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  for await (const row of reportRows(access, q)) ws.addRow(row.map(safeCell));
  ws.columns.forEach((c, i) => (c.width = [12, 12, 36, 11, 13, 18, 18, 16, 14, 10, 15, 14, 20, 20, 20, 20, 20, 20, 40][i] ?? 14));
  return Buffer.from(await wb.xlsx.writeBuffer());
}
