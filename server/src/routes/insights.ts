import { myDay } from '../services/myday';
import { Router } from 'express';
import { z } from 'zod';
import { requireRole, superOnly, supervisorsOnly } from '../auth/middleware';
import { audit } from '../lib/audit';
import { prisma } from '../lib/db';
import { ah, badRequest, notFound } from '../lib/errors';
import { dateStr, id, parse } from '../lib/validate';
import { adminDashboard, employeeDashboard, managerDashboard } from '../services/dashboards';
import { viewWhere, VIEWS, listInstances } from '../services/lists';
import { generateAllOccurrences } from '../services/occurrences';
import { runReminders } from '../services/reminders';
import { toCsv, toXlsx } from '../services/reports';
import { explorerWorkbook, peopleSummary } from '../services/explorer';
import { timeReport, timeReportWorkbook } from '../services/timeReport';
import { getSettings, saveSettings } from '../services/settings';

/** Dashboards, reports/exports, audit log, settings and manual job triggers. */
export const dashboardRouter = Router();
export const reportsRouter = Router();
export const adminRouter = Router();
export const settingsRouter = Router();

const filters = z.object({ from: dateStr.optional(), to: dateStr.optional(), departmentId: id.optional() });

dashboardRouter.get('/employee', ah(async (req, res) => res.json(await employeeDashboard(req.access!))));
// My Day: role-aware snapshot (own work, approvals, team, projects, recent activity).
dashboardRouter.get('/my-day', ah(async (req, res) => res.json(await myDay(req.access!))));

// Explorer (everyone; scoped to what the viewer may see): user-wise summary + Excel downloads.
const explorerQuery = z.object({
  from: dateStr.optional(), to: dateStr.optional(), departmentId: id.optional(), projectId: id.optional(), assigneeId: id.optional(),
  status: z.string().optional(), priority: z.string().optional(), overdue: z.enum(['true', 'false']).optional(), q: z.string().max(200).optional(),
  report: z.enum(['all', 'people', 'projects', 'tasks']).default('all'),
});
dashboardRouter.get('/people', ah(async (req, res) => {
  const q = parse(explorerQuery, req.query);
  res.json({ people: await peopleSummary(req.access!, q) });
}));
dashboardRouter.get('/export.xlsx', ah(async (req, res) => {
  const q = parse(explorerQuery, req.query);
  const list = (s?: string) => (s ? s.split(',').map((x) => x.trim()).filter(Boolean) : undefined);
  const { buffer, filename } = await explorerWorkbook(req.access!, { ...q, status: list(q.status), priority: list(q.priority), overdue: q.overdue === 'true' });
  await audit(prisma, req.user!.id, 'report.export', 'Report', `explorer-${q.report}`, { filters: req.query }, req.ip);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(buffer);
}));
dashboardRouter.get('/manager', supervisorsOnly, ah(async (req, res) => res.json(await managerDashboard(req.access!, parse(filters, req.query)))));
dashboardRouter.get('/admin', requireRole('SUPER_ADMIN', 'ADMIN'), ah(async (req, res) => res.json(await adminDashboard(req.access!, parse(filters, req.query)))));

// ---- Reports -----------------------------------------------------------------------------------------------

const reportQuery = filters.extend({
  q: z.string().max(200).optional(),
  status: z.string().optional(),
  priority: z.string().optional(),
  createdById: id.optional(),
  assigneeId: id.optional(),
  view: z.enum(VIEWS).optional(),
  scope: z.enum(['mine', 'all']).optional(),
  overdue: z.enum(['true', 'false']).optional(),
  sort: z.enum(['dueAt', 'priority', 'createdAt', 'status', 'title']).optional(),
  order: z.enum(['asc', 'desc']).optional(),
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
});
const csvList = (s?: string) => (s ? s.split(',').map((x) => x.trim()).filter(Boolean) : undefined);
const toQuery = (q: z.infer<typeof reportQuery>) => ({ ...q, status: csvList(q.status), priority: csvList(q.priority), overdue: q.overdue === 'true' });

reportsRouter.use(supervisorsOnly);
reportsRouter.get('/tasks', ah(async (req, res) => res.json(await listInstances(req.access!, toQuery(parse(reportQuery, req.query))))));

// Time & hours: who spent how long on what, working hours, utilisation (managers / admins).
const timeQuery = z.object({ from: dateStr.optional(), to: dateStr.optional(), userId: id.optional(), projectId: id.optional(), departmentId: id.optional(), hoursPerDay: z.coerce.number().min(1).max(24).optional() });
reportsRouter.get('/time', ah(async (req, res) => {
  const q = parse(timeQuery, req.query);
  if (q.from && q.to && q.to < q.from) throw badRequest('The end date must be on or after the start date');
  res.json(await timeReport(req.access!, q));
}));
reportsRouter.get('/time.xlsx', ah(async (req, res) => {
  const q = parse(timeQuery, req.query);
  const { buffer, filename } = await timeReportWorkbook(req.access!, q);
  await audit(prisma, req.user!.id, 'report.export', 'Report', 'time', { filters: req.query }, req.ip);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(buffer);
}));

reportsRouter.get(
  '/export.csv',
  ah(async (req, res) => {
    const q = toQuery(parse(reportQuery, req.query));
    const csv = await toCsv(req.access!, q);
    await audit(prisma, req.user!.id, 'report.export', 'Report', 'csv', { filters: req.query }, req.ip);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="taskflow-report.csv"');
    res.send(csv);
  }),
);

reportsRouter.get(
  '/export.xlsx',
  ah(async (req, res) => {
    const q = toQuery(parse(reportQuery, req.query));
    const buf = await toXlsx(req.access!, q);
    await audit(prisma, req.user!.id, 'report.export', 'Report', 'xlsx', { filters: req.query }, req.ip);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="taskflow-report.xlsx"');
    res.send(buf);
  }),
);

// ---- Settings (readable by everyone signed in - forms need the defaults; writable by Super Admin) ----------

settingsRouter.get('/', ah(async (_req, res) => res.json({ settings: await getSettings(prisma) })));
settingsRouter.put(
  '/',
  superOnly,
  ah(async (req, res) => {
    const b = parse(
      z.object({
        timezone: z.string().min(1).max(60).optional(),
        defaultRequiresApproval: z.boolean().optional(),
        autoDisposeDirect: z.boolean().optional(),
        allowMultiAssign: z.boolean().optional(),
        defaultAssignmentMode: z.enum(['INDEPENDENT', 'SHARED']).optional(),
        recurrenceHorizonDays: z.number().int().min(7).max(366).optional(),
        defaultReminders: z.object({ beforeDueMinutes: z.array(z.number().int().positive()).max(10), atDue: z.boolean(), afterOverdueMinutes: z.array(z.number().int().positive()).max(10) }).optional(),
      }),
      req.body,
    );
    let settings;
    try {
      settings = await saveSettings(prisma, b);
    } catch (e) {
      throw Object.assign(new Error((e as Error).message), { status: 400 });
    }
    await audit(prisma, req.user!.id, 'settings.update', 'Setting', 'org', b, req.ip);
    res.json({ settings });
  }),
);

// ---- Audit log + manual job triggers (Super Admin) ---------------------------------------------------------

adminRouter.use(superOnly);

adminRouter.get(
  '/audit',
  ah(async (req, res) => {
    const q = parse(
      z.object({ entityType: z.string().max(40).optional(), entityId: z.string().max(40).optional(), actorId: id.optional(), action: z.string().max(60).optional(), from: dateStr.optional(), to: dateStr.optional(), page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(50) }),
      req.query,
    );
    const where = {
      ...(q.entityType ? { entityType: q.entityType } : {}), ...(q.entityId ? { entityId: q.entityId } : {}), ...(q.actorId ? { actorId: q.actorId } : {}),
      ...(q.action ? { action: { contains: q.action } } : {}),
      ...(q.from || q.to ? { createdAt: { ...(q.from ? { gte: new Date(q.from + 'T00:00:00+05:30') } : {}), ...(q.to ? { lte: new Date(q.to + 'T23:59:59+05:30') } : {}) } } : {}),
    };
    const [total, items] = await Promise.all([
      prisma.auditLog.count({ where }),
      prisma.auditLog.findMany({ where, include: { actor: { select: { id: true, name: true } } }, orderBy: { id: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    ]);
    res.json({ items, total, page: q.page, pages: Math.max(1, Math.ceil(total / q.pageSize)) });
  }),
);

/** Full audit trail for one task instance (instance + its parent task + series events). */
adminRouter.get(
  '/audit/instance/:id',
  ah(async (req, res) => {
    const iid = parse(id, req.params.id);
    const inst = await prisma.taskInstance.findUnique({ where: { id: iid }, select: { id: true, taskId: true } });
    if (!inst) throw notFound();
    const items = await prisma.auditLog.findMany({
      where: { OR: [{ entityType: 'TaskInstance', entityId: String(iid) }, { entityType: 'Task', entityId: String(inst.taskId) }] },
      include: { actor: { select: { id: true, name: true } } }, orderBy: { id: 'asc' },
    });
    res.json({ items });
  }),
);

adminRouter.post('/jobs/occurrences', ah(async (req, res) => {
  const r = await generateAllOccurrences();
  await audit(prisma, req.user!.id, 'job.occurrences', 'Job', 'occurrences', r, req.ip);
  res.json(r);
}));
adminRouter.post('/jobs/reminders', ah(async (req, res) => res.json(await runReminders())));
