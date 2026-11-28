import { Router } from 'express';
import { z } from 'zod';
import { ah } from '../lib/errors';
import { dateStr, id, parse } from '../lib/validate';
import {
  createProject, deleteProject, listProjects, listProjectTasks, PROJECT_COLORS, PROJECT_ICONS, projectInsights, updateProject, type StatusGroup,
} from '../services/projects';
import { audit } from '../lib/audit';
import { prisma } from '../lib/db';
import { EXPORT_REPORTS, exportProjectsWorkbook } from '../services/projectExport';
import { exportProjectView, PROJECT_VIEWS } from '../services/projectViewExport';

export const projectsRouter = Router();

const csv = (s?: string) => (s ? s.split(',').map((x) => x.trim()).filter(Boolean) : undefined);

const projectBody = z.object({
  name: z.string().max(200).optional(),
  icon: z.enum(PROJECT_ICONS).optional(),
  color: z.enum(PROJECT_COLORS).optional(),
  description: z.string().max(4000).optional(),
  status: z.enum(['PLANNING', 'ACTIVE', 'ON_HOLD', 'COMPLETED']).optional(),
  startDate: dateStr.nullable().optional(),
  endDate: dateStr.nullable().optional(),
  memberIds: z.array(id).max(100).optional(),
  leadIds: z.array(id).max(100).optional(),
  archived: z.boolean().optional(),
});

projectsRouter.get(
  '/',
  ah(async (req, res) => {
    const q = parse(z.object({ includeArchived: z.enum(['true', 'false']).optional(), contributable: z.enum(['true', 'false']).optional() }), req.query);
    res.json({ projects: await listProjects(req.access!, { includeArchived: q.includeArchived === 'true', contributable: q.contributable === 'true' }) });
  }),
);

projectsRouter.post(
  '/',
  ah(async (req, res) => {
    const pid = await createProject(req.access!, parse(projectBody, req.body), req.ip);
    res.status(201).json({ projectId: pid });
  }),
);

const taskQuery = z.object({
  projectId: id.optional(),
  q: z.string().max(200).optional(),
  assigneeId: id.optional(),
  priority: z.string().optional(),
  tag: z.string().max(50).optional(),
  group: z.string().optional(),
  includeClosed: z.enum(['true', 'false']).optional(),
});

projectsRouter.get(
  '/tasks',
  ah(async (req, res) => {
    const q = parse(taskQuery, req.query);
    const group = csv(q.group)?.filter((g): g is StatusGroup => ['TODO', 'IN_PROGRESS', 'REVIEW', 'DONE', 'CLOSED'].includes(g));
    res.json(await listProjectTasks(req.access!, { ...q, priority: csv(q.priority), group, includeClosed: q.includeClosed === 'true' }));
  }),
);

projectsRouter.get(
  '/insights',
  ah(async (req, res) => {
    const q = parse(z.object({ projectId: id.optional(), weeks: z.coerce.number().int().min(2).max(26).optional() }), req.query);
    res.json(await projectInsights(req.access!, q));
  }),
);

projectsRouter.get(
  '/export.xlsx',
  ah(async (req, res) => {
    const q = parse(z.object({ report: z.enum(EXPORT_REPORTS).default('all'), projectId: id.optional() }), req.query);
    const { buffer, filename } = await exportProjectsWorkbook(req.access!, q.report, q.projectId);
    await audit(prisma, req.user!.id, 'report.export', 'Report', `projects-${q.report}`, { projectId: q.projectId ?? null }, req.ip);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  }),
);

/** Download exactly what a Projects & Tasks view shows (same filters and view settings). */
projectsRouter.get(
  '/view-export.xlsx',
  ah(async (req, res) => {
    const q = parse(z.object({
      view: z.enum(PROJECT_VIEWS), projectId: id.optional(), q: z.string().max(200).optional(), assigneeId: id.optional(), priority: z.string().optional(),
      tag: z.string().max(50).optional(), includeClosed: z.enum(['true', 'false']).optional(), month: z.string().regex(/^\d{4}-\d{2}$/).optional(),
      from: dateStr.optional(), to: dateStr.optional(), within: z.coerce.number().int().min(0).max(60).optional(), weeks: z.coerce.number().int().min(2).max(26).optional(),
    }), req.query);
    const { buffer, filename } = await exportProjectView(req.access!, { ...q, priority: csv(q.priority), includeClosed: q.includeClosed === 'true' });
    await audit(prisma, req.user!.id, 'report.export', 'Report', `project-view-${q.view}`, { filters: req.query }, req.ip);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  }),
);

projectsRouter.patch(
  '/:id',
  ah(async (req, res) => {
    const pid = parse(id, req.params.id);
    await updateProject(req.access!, pid, parse(projectBody, req.body), req.ip);
    res.json({ projectId: pid });
  }),
);

projectsRouter.delete('/:id', ah(async (req, res) => { await deleteProject(req.access!, parse(id, req.params.id), req.ip); res.json({ ok: true }); }));
