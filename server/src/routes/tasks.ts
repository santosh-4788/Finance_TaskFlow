import { Router } from 'express';
import fs from 'fs';
import { z } from 'zod';
import { audit } from '../lib/audit';
import { prisma } from '../lib/db';
import { ah, badRequest, forbidden, notFound } from '../lib/errors';
import { instanceCode, taskCode } from '../lib/ids';
import { dateStr, id, optId, parse, timeStr } from '../lib/validate';
import { safeName, upload } from '../lib/upload';
import { describeRule, previewOccurrences, validateRule } from '../services/recurrence';
import { duplicateTask } from '../services/quickEdit';
import { addAssignees, removeAssignee, updateReminders } from '../services/assignees';
import { addDependency, removeDependency, setTaskProject, taskRelations } from '../services/projects';
import { assignDraft, createTask, deleteTask, updateDraft, type TaskInput } from '../services/tasks';

export const tasksRouter = Router();

const recurrence = z.object({
  frequency: z.enum(['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY']),
  interval: z.number().int().min(1).max(365).optional(),
  byWeekday: z.array(z.number().int().min(0).max(6)).max(7).optional(),
  monthDay: z.number().int().min(-1).max(31).nullable().optional(),
  monthDays: z.array(z.number().int().min(-1).max(31)).max(31).nullable().optional(),
  monthNth: z.number().int().nullable().optional(),
  monthWeekday: z.number().int().min(0).max(6).nullable().optional(),
  yearMonth: z.number().int().min(1).max(12).nullable().optional(),
  yearDay: z.number().int().min(1).max(31).nullable().optional(),
  startDate: dateStr,
  endDate: dateStr.nullable().optional(),
  maxOccurrences: z.number().int().min(1).max(5000).nullable().optional(),
  startTime: timeStr,
  endTime: timeStr,
});

export const reminderBody = z.object({
  beforeDueMinutes: z.array(z.number().int()).max(10).optional(),
  atDue: z.boolean().optional(),
  afterOverdueMinutes: z.array(z.number().int()).max(10).optional(),
  overdueRepeat: z.enum(['none', 'daily', 'weekly']).optional(),
  overdueRepeatTime: timeStr.optional(),
  customAt: z.array(z.string().max(40)).max(10).optional(),
});

export const taskBody = z.object({
  title: z.string().max(400),
  description: z.string().max(50_000).optional(),
  instructions: z.string().max(50_000).optional(),
  expectedOutcome: z.string().max(20_000).optional(),
  remarks: z.string().max(5000).optional(),
  assigneeIds: z.array(id).max(50).optional(),
  departmentId: optId,
  teamId: optId,
  categoryId: optId,
  tags: z.array(z.string().max(50)).max(30).optional(),
  priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).optional(),
  type: z.enum(['ONE_TIME', 'RECURRING']).optional(),
  startDate: dateStr.nullable().optional(),
  startTime: timeStr.nullable().optional(),
  dueDate: dateStr.nullable().optional(),
  dueTime: timeStr.nullable().optional(),
  recurrence: recurrence.nullable().optional(),
  estimatedMinutes: z.number().int().min(1).max(60 * 24 * 90).nullable().optional(),
  evidenceRequired: z.boolean().optional(),
  requiresApproval: z.boolean().nullable().optional(),
  assignmentMode: z.enum(['INDEPENDENT', 'SHARED']).optional(),
  projectId: optId,
  parentId: optId,
  reminders: reminderBody.optional(),
  saveAs: z.enum(['draft', 'assign']),
});

tasksRouter.post(
  '/',
  ah(async (req, res) => {
    const body = parse(taskBody, req.body) as TaskInput;
    const taskId = await createTask(req.access!, body, req.ip);
    const instances = await prisma.taskInstance.findMany({ where: { taskId }, orderBy: { id: 'asc' }, take: 5, select: { id: true } });
    res.status(201).json({ taskId, code: taskCode(taskId), state: body.saveAs === 'assign' ? 'ACTIVE' : 'DRAFT', firstInstanceIds: instances.map((i) => i.id), firstInstanceCodes: instances.map((i) => instanceCode(i.id)) });
  }),
);

/** Schedule preview for the form ("what will this actually produce?"). Never errors - returns the problems instead. */
tasksRouter.post(
  '/recurrence/preview',
  ah(async (req, res) => {
    const r = parse(recurrence, req.body);
    const rule = { ...r, interval: r.interval ?? 1 };
    const errors = validateRule(rule);
    if (r.endTime <= r.startTime) errors.push('Each occurrence must end after it starts');
    if (errors.length) return res.json({ valid: false, errors, dates: [], description: '' });
    res.json({ valid: true, errors: [], dates: previewOccurrences(rule, 12), description: describeRule(rule) });
  }),
);

/** My drafts (tasks saved but not yet assigned). */
tasksRouter.get(
  '/drafts',
  ah(async (req, res) => {
    const drafts = await prisma.task.findMany({
      where: { createdById: req.user!.id, state: 'DRAFT' },
      include: { assignees: { include: { user: { select: { id: true, name: true } } } }, series: true },
      orderBy: { updatedAt: 'desc' },
      take: 200,
    });
    res.json({ drafts: drafts.map((d) => ({ ...d, code: taskCode(d.id) })) });
  }),
);

async function loadVisibleTask(req: import('express').Request, taskId: number) {
  const a = req.access!;
  const task = await prisma.task.findUnique({
    where: { id: taskId },
    include: {
      assignees: { include: { user: { select: { id: true, name: true, email: true } } } },
      series: true,
      attachments: { where: { kind: 'TASK' }, select: { id: true, originalName: true, size: true, mimeType: true, createdAt: true } },
      createdBy: { select: { id: true, name: true } },
    },
  });
  if (!task) throw notFound('Task not found');
  // Drafts are private to their creator (and Super Admin) - an intended assignee must not see them yet.
  if (task.state === 'DRAFT' && !(a.isSuper || task.createdById === a.actor.id)) throw notFound('Task not found');
  const involved = a.canManageTask(task) || task.assignees.some((x) => x.userId === a.actor.id);
  if (!(a.isSuper || involved)) throw notFound('Task not found'); // do not reveal it exists
  return task;
}

tasksRouter.get(
  '/:id',
  ah(async (req, res) => {
    const task = await loadVisibleTask(req, parse(id, req.params.id));
    res.json({ task: { ...task, code: taskCode(task.id) } });
  }),
);

tasksRouter.put(
  '/:id',
  ah(async (req, res) => {
    const taskId = parse(id, req.params.id);
    await updateDraft(req.access!, taskId, parse(taskBody, req.body) as TaskInput, req.ip);
    res.json({ taskId, code: taskCode(taskId) });
  }),
);

/** Project, parent, sub-tasks and "blocked by / is blocking" for one task. */
tasksRouter.get('/:id/relations', ah(async (req, res) => res.json(await taskRelations(req.access!, parse(id, req.params.id)))));

tasksRouter.put(
  '/:id/project',
  ah(async (req, res) => {
    const taskId = parse(id, req.params.id);
    const b = parse(z.object({ projectId: id.nullable(), parentId: id.nullable().optional() }), req.body);
    const projectId = await setTaskProject(req.access!, taskId, b.projectId, b.parentId ?? null, req.ip);
    res.json({ taskId, projectId });
  }),
);

tasksRouter.post(
  '/:id/dependencies',
  ah(async (req, res) => {
    const taskId = parse(id, req.params.id);
    const b = parse(z.object({ blockedById: id }), req.body);
    await addDependency(req.access!, taskId, b.blockedById, req.ip);
    res.status(201).json(await taskRelations(req.access!, taskId));
  }),
);

tasksRouter.delete(
  '/:id/dependencies/:blockedById',
  ah(async (req, res) => {
    const taskId = parse(id, req.params.id);
    await removeDependency(req.access!, taskId, parse(id, req.params.blockedById), req.ip);
    res.json(await taskRelations(req.access!, taskId));
  }),
);

tasksRouter.post(
  '/:id/assignees',
  ah(async (req, res) => {
    const taskId = parse(id, req.params.id);
    const b = parse(z.object({ userIds: z.array(id).min(1).max(50) }), req.body);
    await addAssignees(req.access!, taskId, b.userIds, req.ip);
    res.status(201).json(await taskRelations(req.access!, taskId));
  }),
);

tasksRouter.delete(
  '/:id/assignees/:userId',
  ah(async (req, res) => {
    const taskId = parse(id, req.params.id);
    const reason = typeof req.query.reason === 'string' ? req.query.reason.slice(0, 500) : undefined;
    const r = await removeAssignee(req.access!, taskId, parse(id, req.params.userId), reason, req.ip);
    res.json({ ...r, relations: await taskRelations(req.access!, taskId) });
  }),
);

tasksRouter.put(
  '/:id/reminders',
  ah(async (req, res) => {
    const taskId = parse(id, req.params.id);
    const reminders = await updateReminders(req.access!, taskId, parse(reminderBody, req.body), req.ip);
    res.json({ taskId, reminders });
  }),
);

tasksRouter.post('/:id/duplicate', ah(async (req, res) => res.status(201).json(await duplicateTask(req.access!, parse(id, req.params.id), req.ip))));

tasksRouter.post('/:id/assign', ah(async (req, res) => { const t = parse(id, req.params.id); await assignDraft(req.access!, t, req.ip); res.json({ taskId: t }); }));
// Drafts: their creator. Assigned tasks: only the Team Manager (project owner) - see deleteTask.
tasksRouter.delete('/:id', ah(async (req, res) => { await deleteTask(req.access!, parse(id, req.params.id), req.ip); res.json({ ok: true }); }));

/** Reference documents attached by the task creator. */
tasksRouter.post(
  '/:id/attachments',
  upload.single('file'),
  ah(async (req, res) => {
    const taskId = parse(id, req.params.id);
    const file = req.file;
    if (!file) throw badRequest('Choose a file to upload');
    try {
      const task = await prisma.task.findUnique({ where: { id: taskId }, include: { assignees: { select: { userId: true } } } });
      if (!task || !req.access!.canManageTask(task)) throw forbidden('Only the task creator, the project owner or a team leader can attach reference files');
      const a = await prisma.attachment.create({
        data: { taskId, kind: 'TASK', originalName: safeName(file.originalname), storedName: file.filename, mimeType: file.mimetype, size: file.size, uploadedById: req.user!.id },
      });
      await audit(prisma, req.user!.id, 'attachment.add', 'Task', taskId, { attachmentId: a.id, name: a.originalName }, req.ip);
      res.status(201).json({ attachment: { id: a.id, originalName: a.originalName, size: a.size } });
    } catch (e) {
      fs.promises.unlink(file.path).catch(() => {});
      throw e;
    }
  }),
);
