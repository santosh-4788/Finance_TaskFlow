/**
 * Task creation / drafts / assignment / editing.
 *
 * Creating a task never produces work by itself: `activate` materialises TaskInstances (one per assignee for
 * one-time tasks; via the occurrence generator for recurring ones). A Draft has a Task row (+ series row if
 * recurring) but zero instances, so nothing appears in anybody's list until it is assigned.
 */
import type { Prisma } from '@prisma/client';
import type { Priority } from '../lib/enums';
import { prisma, type Tx, J, deleteInstances } from '../lib/db';
import { audit } from '../lib/audit';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { cleanHtml, cleanText } from '../lib/html';
import { instanceCode, taskCode } from '../lib/ids';
import { addDaysISO, dateInTz, isValidDate, orgTz, TIME_RE, timeInTz as hhmm, todayISO, toUtc } from '../lib/time';
import { Access } from './permissions';
import { normaliseReminders, type Reminders } from './reminders';
import { checkTaskPlacement } from './projects';
import { notify } from './notifications';
import { generateForSeriesTx, ruleOf } from './occurrences';
import { validateRule, type RecurrenceRule } from './recurrence';
import { getSettings, type OrgSettings } from './settings';
import { OPEN_STATUSES } from './workflow';

export interface RecurrenceInput {
  frequency: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
  interval?: number;
  byWeekday?: number[];
  monthDay?: number | null;
  monthDays?: number[] | null;
  monthNth?: number | null;
  monthWeekday?: number | null;
  yearMonth?: number | null;
  yearDay?: number | null;
  startDate: string;
  endDate?: string | null;
  maxOccurrences?: number | null;
  startTime: string;
  endTime: string;
}

export interface TaskInput {
  title: string;
  description?: string;
  instructions?: string;
  expectedOutcome?: string;
  remarks?: string;
  assigneeIds?: number[];
  departmentId?: number | null;
  teamId?: number | null;
  categoryId?: number | null;
  tags?: string[];
  priority?: Priority;
  type?: 'ONE_TIME' | 'RECURRING';
  startDate?: string | null;
  startTime?: string | null;
  dueDate?: string | null;
  dueTime?: string | null;
  recurrence?: RecurrenceInput | null;
  estimatedMinutes?: number | null;
  evidenceRequired?: boolean;
  requiresApproval?: boolean | null;
  assignmentMode?: 'INDEPENDENT' | 'SHARED';
  projectId?: number | null;
  parentId?: number | null;
  reminders?: Reminders;
  saveAs: 'draft' | 'assign';
}

function fieldError(errors: string[]): never {
  throw badRequest(errors[0], { errors });
}

/** Validate + normalise a task payload. `strict` (assigning) enforces everything; drafts only need a title. */
async function normalise(tx: Tx, access: Access, input: TaskInput, settings: OrgSettings, strict: boolean, selfId?: number) {
  const errors: string[] = [];
  const title = cleanText(input.title);
  if (!title) errors.push('Task title is required');
  if (title.length > 200) errors.push('Task title must be 200 characters or fewer');

  const type = input.type ?? 'ONE_TIME';
  const assigneeIds = [...new Set(input.assigneeIds ?? [])];
  if (strict && !assigneeIds.length) errors.push('Choose at least one assignee');
  if (assigneeIds.length > 1 && !settings.allowMultiAssign) errors.push('Assigning to multiple people is disabled by your administrator');
  if (assigneeIds.length > 50) errors.push('Too many assignees (max 50)');

  // Where the task lives decides who may be assigned (project hierarchy vs reporting line).
  const projectId = await checkTaskPlacement(tx, access, input.projectId, input.parentId, selfId);
  if (projectId == null && !access.canCreateTasks()) errors.push('You do not have permission to create tasks outside a project');
  const users = assigneeIds.length ? await tx.user.findMany({ where: { id: { in: assigneeIds } } }) : [];
  for (const id of assigneeIds) {
    const u = users.find((x) => x.id === id);
    if (!u) errors.push(`User ${id} does not exist`);
    else if (!(await access.canAssignToFor(u, projectId))) errors.push(projectId != null ? `${u.name} is not someone you can assign to in this project` : `You cannot assign tasks to ${u.name}`);
  }

  for (const [key, table] of [['departmentId', 'department'], ['teamId', 'team'], ['categoryId', 'category']] as const) {
    const v = input[key];
    if (v != null && !(await (tx as any)[table].findUnique({ where: { id: v } }))) errors.push(`Unknown ${table}`);
  }

  const now = new Date();
  let startAt: Date | null = null;
  let dueAt: Date | null = null;
  let recurrence: (RecurrenceRule & { startTime: string; endTime: string }) | null = null;

  if (type === 'ONE_TIME') {
    const { startDate, startTime, dueDate, dueTime } = input;
    if (startDate && startTime && dueDate && dueTime) {
      if (!isValidDate(startDate) || !isValidDate(dueDate) || !TIME_RE.test(startTime) || !TIME_RE.test(dueTime)) errors.push('Start/due date or time is invalid');
      else {
        startAt = toUtc(startDate, startTime);
        dueAt = toUtc(dueDate, dueTime);
        if (dueAt <= startAt) errors.push('Due date/time must be after the start date/time');
        else if (strict && dueAt <= now) errors.push('Due date/time must be in the future');
      }
    } else if (strict) errors.push('Start date, start time, due date and due time are all required');
  } else {
    const r = input.recurrence;
    if (r) {
      if (!TIME_RE.test(r.startTime) || !TIME_RE.test(r.endTime)) errors.push('Start/end time is invalid');
      else if (r.endTime <= r.startTime) errors.push('Each occurrence must end after it starts (end time after start time)');
      const rule: RecurrenceRule = { ...r, interval: r.interval ?? 1 };
      const re = validateRule(rule);
      errors.push(...re);
      if (!re.length && strict && r.startDate < todayISO(now)) errors.push('Recurrence start date cannot be in the past');
      if (!re.length && strict && r.endDate && toUtc(r.endDate, r.endTime) <= now) errors.push('Recurrence has already ended');
      recurrence = { ...rule, startTime: r.startTime, endTime: r.endTime };
    } else if (strict) errors.push('Recurring tasks need a schedule');
  }

  if (errors.length) fieldError(errors);

  const d = settings.defaultReminders;
  return {
    users,
    assigneeIds,
    recurrence,
    task: {
      title,
      description: cleanHtml(input.description),
      instructions: cleanHtml(input.instructions),
      expectedOutcome: cleanHtml(input.expectedOutcome),
      remarks: cleanText(input.remarks),
      departmentId: input.departmentId ?? null,
      teamId: input.teamId ?? null,
      categoryId: input.categoryId ?? null,
      tags: J([...new Set((input.tags ?? []).map((t) => cleanText(t).slice(0, 30)).filter(Boolean))].slice(0, 20)),
      priority: input.priority ?? 'MEDIUM',
      type,
      startAt,
      dueAt,
      estimatedMinutes: input.estimatedMinutes ?? null,
      evidenceRequired: input.evidenceRequired ?? false,
      requiresApproval: input.requiresApproval ?? settings.defaultRequiresApproval,
      assignmentMode: input.assignmentMode ?? settings.defaultAssignmentMode,
      projectId,
      parentId: projectId == null ? null : input.parentId ?? null,
      reminders: J(normaliseReminders(input.reminders, d)),

    },
  };
}

const seriesData = (r: RecurrenceRule & { startTime: string; endTime: string }) => ({
  frequency: r.frequency, interval: r.interval, byWeekday: J(r.byWeekday ?? []), monthDay: r.monthDay ?? null, monthDays: J(r.monthDays ?? []), monthNth: r.monthNth ?? null,
  monthWeekday: r.monthWeekday ?? null, yearMonth: r.yearMonth ?? null, yearDay: r.yearDay ?? null, startDate: r.startDate, endDate: r.endDate ?? null,
  maxOccurrences: r.maxOccurrences ?? null, startTime: r.startTime, endTime: r.endTime, timezone: orgTz(),
});

export async function createTask(access: Access, input: TaskInput, ip?: string | null) {
  await access.init();
  // Inside a project the hierarchy decides (owner / team leader); outside, the global create right.
  const allowed = input.projectId != null ? access.canCreateTasksIn(input.projectId) : input.parentId != null || access.canCreateTasks();
  if (!allowed) throw forbidden('You do not have permission to create tasks here');
  return prisma.$transaction(
    async (tx) => {
      const settings = await getSettings(tx);
      const n = await normalise(tx, access, input, settings, input.saveAs === 'assign');
      const task = await tx.task.create({ data: { ...n.task, createdById: access.actor.id, state: 'DRAFT' } });
      if (n.assigneeIds.length) await tx.taskAssignee.createMany({ data: n.assigneeIds.map((userId) => ({ taskId: task.id, userId })) });
      if (n.recurrence) await tx.recurrenceSeries.create({ data: { taskId: task.id, ...seriesData(n.recurrence) } });
      await audit(tx, access.actor.id, 'task.create', 'Task', task.id, { title: task.title, type: task.type, saveAs: input.saveAs, assignees: n.assigneeIds }, ip);
      if (input.saveAs === 'assign') await activate(tx, access, task.id, ip);
      return task.id;
    },
    { timeout: 30000 },
  );
}

async function loadOwnDraft(tx: Tx, access: Access, taskId: number) {
  const task = await tx.task.findUnique({ where: { id: taskId } });
  if (!task || (task.createdById !== access.actor.id && !access.isSuper)) throw notFound('Draft not found');
  if (task.state !== 'DRAFT') throw conflict('This task has already been assigned');
  return task;
}

export async function updateDraft(access: Access, taskId: number, input: TaskInput, ip?: string | null) {
  return prisma.$transaction(
    async (tx) => {
      await loadOwnDraft(tx, access, taskId);
      const settings = await getSettings(tx);
      const n = await normalise(tx, access, input, settings, input.saveAs === 'assign', taskId);
      await tx.task.update({ where: { id: taskId }, data: n.task });
      await tx.taskAssignee.deleteMany({ where: { taskId } });
      if (n.assigneeIds.length) await tx.taskAssignee.createMany({ data: n.assigneeIds.map((userId) => ({ taskId, userId })) });
      if (n.recurrence) await tx.recurrenceSeries.upsert({ where: { taskId }, create: { taskId, ...seriesData(n.recurrence) }, update: { ...seriesData(n.recurrence), generatedThrough: null } });
      else await tx.recurrenceSeries.deleteMany({ where: { taskId } });
      await audit(tx, access.actor.id, 'task.update_draft', 'Task', taskId, { saveAs: input.saveAs }, ip);
      if (input.saveAs === 'assign') await activate(tx, access, taskId, ip);
      return taskId;
    },
    { timeout: 30000 },
  );
}

/** Assign an already-saved draft as it is. */
export async function assignDraft(access: Access, taskId: number, ip?: string | null) {
  return prisma.$transaction(
    async (tx) => {
      const task = await loadOwnDraft(tx, access, taskId);
      const settings = await getSettings(tx);
      const assignees = await tx.taskAssignee.findMany({ where: { taskId }, include: { user: true } });
      const series = await tx.recurrenceSeries.findUnique({ where: { taskId } });
      // Re-run the full validation against the stored draft - it may be stale (e.g. dates now in the past).
      const dto: TaskInput = {
        title: task.title, type: task.type, assigneeIds: assignees.map((a) => a.userId), saveAs: 'assign',
        startDate: task.startAt ? dateInTz(task.startAt) : null, startTime: task.startAt ? hhmm(task.startAt) : null,
        dueDate: task.dueAt ? dateInTz(task.dueAt) : null, dueTime: task.dueAt ? hhmm(task.dueAt) : null,
        recurrence: series ? { ...ruleOf(series), startTime: series.startTime, endTime: series.endTime } : null,
        projectId: task.projectId, parentId: task.parentId,
      };
      await normalise(tx, access, dto, settings, true, taskId);
      await activate(tx, access, taskId, ip);
      return taskId;
    },
    { timeout: 30000 },
  );
}

export async function deleteDraft(access: Access, taskId: number, ip?: string | null) {
  await prisma.$transaction(async (tx) => {
    const task = await loadOwnDraft(tx, access, taskId);
    await softDeleteTask(tx, taskId, access.actor.id);
    await audit(tx, access.actor.id, 'task.delete_draft', 'Task', taskId, { title: task.title }, ip);
  });
}

/**
 * Soft delete: the task and its work items stay in the database with isActive = false and are hidden
 * everywhere (see lib/db.ts). Its recurrence stops, dependency links are removed, sub-tasks are detached
 * and unread notifications about it are cleared.
 */
async function softDeleteTask(tx: Tx, taskId: number, actorId: number) {
  const now = new Date();
  await tx.task.update({ where: { id: taskId }, data: { isActive: false, deletedAt: now, deletedById: actorId } });
  await tx.taskInstance.updateMany({ where: { taskId }, data: { isActive: false } });
  await tx.recurrenceSeries.updateMany({ where: { taskId, status: { not: 'ENDED' } }, data: { status: 'ENDED', endedAt: now } });
  await tx.taskDependency.deleteMany({ where: { OR: [{ taskId }, { blockedById: taskId }] } });
  await tx.task.updateMany({ where: { parentId: taskId }, data: { parentId: null } });
  await tx.notification.updateMany({ where: { instance: { taskId }, OR: [{ readAt: null }, { emailedAt: null }] }, data: { readAt: now, emailedAt: now } });
}

/**
 * Delete an assigned task (soft delete - see softDeleteTask).
 * Only the project owner (Team Manager) - or, outside projects, the manager who created it - or a super admin.
 */
export async function deleteTask(access: Access, taskId: number, ip?: string | null) {
  await access.init();
  const task = await prisma.task.findUnique({ where: { id: taskId }, include: { assignees: true, _count: { select: { instances: true, subtasks: { where: { isActive: true } } } } } });
  if (!task) throw notFound('Task not found');
  if (task.state === 'DRAFT') return deleteDraft(access, taskId, ip);
  if (!access.canDeleteTask(task)) throw forbidden('Only the Team Manager (project owner) can delete tasks');
  await prisma.$transaction(async (tx) => {
    const insts = await tx.taskInstance.findMany({ where: { taskId }, select: { id: true, assigneeId: true, status: true } });
    // Let people with unfinished work know it is gone (the notification survives; its link is cleared by the cascade).
    await notify(tx, [...new Set(insts.filter((i) => OPEN_STATUSES.includes(i.status) || i.status === 'PENDING_REVIEW').map((i) => i.assigneeId))]
      .filter((u) => u !== access.actor.id)
      .map((userId) => ({ userId, type: 'CANCELLED' as const, instanceId: null, dedupeKey: `deleted:${taskId}:${userId}`, title: `Deleted: ${task.title}`, body: `${access.actor.name} deleted ${taskCode(taskId)}.` })));
    await softDeleteTask(tx, taskId, access.actor.id);
    await audit(tx, access.actor.id, 'task.delete', 'Task', taskId, { title: task.title, projectId: task.projectId, instances: task._count.instances, assignees: task.assignees.map((a) => a.userId) }, ip);
  });
}

/** Draft -> Assigned. Creates the work items and notifies assignees. Must run inside a transaction. */
export async function activate(tx: Tx, access: Access, taskId: number, ip?: string | null) {
  const task = await tx.task.findUniqueOrThrow({ where: { id: taskId }, include: { assignees: { include: { user: true } }, series: true } });
  if (task.state !== 'DRAFT') throw conflict('This task has already been assigned');
  if (!task.assignees.length) throw badRequest('Choose at least one assignee');
  for (const a of task.assignees) if (!(await access.canAssignToFor(a.user, task.projectId))) throw forbidden(`You cannot assign tasks to ${a.user.name}`);
  await tx.task.update({ where: { id: taskId }, data: { state: 'ACTIVE' } });

  if (task.type === 'ONE_TIME') {
    if (!task.startAt || !task.dueAt) throw badRequest('Start and due date/time are required');
    await tx.taskInstance.createMany({
      data: task.assignees.map((a) => ({
        taskId, assigneeId: a.userId, sharedGroup: task.assignmentMode === 'SHARED' ? `t${taskId}` : null, scheduledDate: dateInTz(task.dueAt!),
        title: task.title, description: task.description, priority: task.priority, startAt: task.startAt!, dueAt: task.dueAt!,
        requiresApproval: task.requiresApproval, evidenceRequired: task.evidenceRequired,
      })),
    });
    const made = await tx.taskInstance.findMany({ where: { taskId }, select: { id: true } });
    await tx.statusHistory.createMany({ data: made.map((m) => ({ instanceId: m.id, fromStatus: null, toStatus: 'ASSIGNED' as const, actorId: access.actor.id, remarks: 'Task assigned' })) });
  } else {
    if (!task.series) throw badRequest('Recurring tasks need a schedule');
    await generateForSeriesTx(tx, task.series.id);
  }

  const first = await tx.taskInstance.findMany({ where: { taskId }, orderBy: [{ scheduledDate: 'asc' }, { id: 'asc' }], select: { id: true, assigneeId: true } });
  const firstByUser = new Map<number, number>();
  for (const f of first) if (!firstByUser.has(f.assigneeId)) firstByUser.set(f.assigneeId, f.id);
  await notify(
    tx,
    task.assignees
      .filter((a) => a.userId !== access.actor.id)
      .map((a) => ({
        userId: a.userId,
        type: 'ASSIGNED' as const,
        instanceId: firstByUser.get(a.userId) ?? null,
        dedupeKey: `assigned:${taskId}`,
        title: `New task: ${task.title}`,
        body: task.type === 'RECURRING' ? `${access.actor.name} assigned you a recurring task.` : `${access.actor.name} assigned you a task (${instanceCode(firstByUser.get(a.userId) ?? 0)}).`,
      })),
  );
  await audit(tx, access.actor.id, 'task.assign', 'Task', taskId, { assignees: task.assignees.map((a) => a.userId), type: task.type }, ip);
}

// ---------------------------------------------------------------------------------------------------------------
// Editing active work: this occurrence / this and future / entire series

export type EditScope = 'THIS' | 'FUTURE' | 'SERIES';
export interface EditPatch {
  title?: string;
  description?: string;
  priority?: Priority;
  evidenceRequired?: boolean;
  requiresApproval?: boolean;
  startDate?: string; startTime?: string; dueDate?: string; dueTime?: string; // THIS (and one-time tasks)
  instructions?: string;
  expectedOutcome?: string;
  remarks?: string;
  tags?: string[];
  categoryId?: number | null;
  estimatedMinutes?: number | null;
  startTimeOfDay?: string; endTimeOfDay?: string; // recurring FUTURE/SERIES: per-occurrence window
  pattern?: Partial<Pick<RecurrenceInput, 'frequency' | 'interval' | 'byWeekday' | 'monthDay' | 'monthDays' | 'monthNth' | 'monthWeekday' | 'yearMonth' | 'yearDay' | 'endDate' | 'maxOccurrences'>>;
}

const EDITABLE = OPEN_STATUSES;

export async function editInstance(access: Access, instanceId: number, scope: EditScope, patch: EditPatch, ip?: string | null) {
  return prisma.$transaction(
    async (tx) => {
      const inst = await tx.taskInstance.findUnique({ where: { id: instanceId }, include: { task: true, series: true } });
      if (!inst || !(await access.canViewInstance(inst))) throw notFound('Task not found');
      if (!(await access.hasAuthority(inst))) throw forbidden('You are not authorised to edit this task');
      if (!EDITABLE.includes(inst.status)) throw conflict(`A task that is ${inst.status} can no longer be edited`);
      if (scope !== 'THIS' && !inst.series && inst.task.type === 'RECURRING') throw conflict('This recurring task has no series');

      const base: Prisma.TaskInstanceUpdateManyMutationInput = {};
      if (patch.title !== undefined) {
        const t = cleanText(patch.title);
        if (!t) throw badRequest('Task title is required');
        base.title = t;
      }
      if (patch.description !== undefined) base.description = cleanHtml(patch.description);
      if (patch.priority) base.priority = patch.priority;
      if (patch.evidenceRequired !== undefined) base.evidenceRequired = patch.evidenceRequired;
      if (patch.requiresApproval !== undefined) base.requiresApproval = patch.requiresApproval;

      const changed: string[] = Object.keys(patch).filter((k) => (patch as any)[k] !== undefined);

      if (scope === 'THIS') {
        const data: Prisma.TaskInstanceUpdateManyMutationInput = { ...base };
        if (patch.startDate || patch.startTime || patch.dueDate || patch.dueTime) {
          const sd = patch.startDate ?? dateInTz(inst.startAt), st = patch.startTime ?? hhmm(inst.startAt);
          const dd = patch.dueDate ?? dateInTz(inst.dueAt), dt = patch.dueTime ?? hhmm(inst.dueAt);
          if (![sd, dd].every(isValidDate) || ![st, dt].every((x) => TIME_RE.test(x))) throw badRequest('Start/due date or time is invalid');
          const s = toUtc(sd, st), d = toUtc(dd, dt);
          if (d <= s) throw badRequest('Due date/time must be after the start date/time');
          data.startAt = s;
          data.dueAt = d;
        }
        if (!Object.keys(data).length) throw badRequest('Nothing to change');
        await tx.taskInstance.update({ where: { id: inst.id }, data });
        await tx.statusHistory.create({ data: { instanceId: inst.id, fromStatus: inst.status, toStatus: inst.status, actorId: access.actor.id, remarks: `Edited this occurrence: ${changed.join(', ')}` } });
        await audit(tx, access.actor.id, 'instance.edit', 'TaskInstance', inst.id, { scope, changed }, ip);
        await notifyEdited(tx, access, [{ id: inst.id, assigneeId: inst.assigneeId }], (base.title as string | undefined) ?? inst.title, changed);
        return { id: inst.id, replaced: false, seriesId: inst.seriesId };
      }

      // FUTURE / SERIES -----------------------------------------------------------------------------------
      const today = todayISO();
      // FUTURE re-plans from this occurrence onward; SERIES re-plans from today (the past is never rewritten).
      const cutoff = scope === 'FUTURE' ? inst.scheduledDate : today;
      const isRecurring = !!inst.series;
      const where: Prisma.TaskInstanceWhereInput = {
        taskId: inst.taskId,
        status: { in: EDITABLE }, // never touches completed / pending review / approved / disposed history
        ...(isRecurring ? { scheduledDate: { gte: scope === 'FUTURE' ? inst.scheduledDate : '0000-00-00' } } : {}),
      };

      // Template (what future occurrences are generated from)
      const tpl: Prisma.TaskUpdateInput = {};
      if (base.title) tpl.title = base.title;
      if (base.description !== undefined) tpl.description = base.description;
      if (patch.priority) tpl.priority = patch.priority;
      if (patch.evidenceRequired !== undefined) tpl.evidenceRequired = patch.evidenceRequired;
      if (patch.requiresApproval !== undefined) tpl.requiresApproval = patch.requiresApproval;
      if (patch.instructions !== undefined) tpl.instructions = cleanHtml(patch.instructions);
      if (patch.expectedOutcome !== undefined) tpl.expectedOutcome = cleanHtml(patch.expectedOutcome);
      if (patch.remarks !== undefined) tpl.remarks = cleanText(patch.remarks);
      if (patch.tags) tpl.tags = J([...new Set(patch.tags.map((t) => cleanText(t).slice(0, 30)).filter(Boolean))].slice(0, 20));
      if (patch.categoryId !== undefined) tpl.category = patch.categoryId ? { connect: { id: patch.categoryId } } : { disconnect: true };
      if (patch.estimatedMinutes !== undefined) tpl.estimatedMinutes = patch.estimatedMinutes;

      if (!isRecurring) {
        // One-time task with several assignees: "future/series" == all still-open copies.
        if (patch.startDate || patch.startTime || patch.dueDate || patch.dueTime) {
          const sd = patch.startDate ?? dateInTz(inst.startAt), st = patch.startTime ?? hhmm(inst.startAt);
          const dd = patch.dueDate ?? dateInTz(inst.dueAt), dt = patch.dueTime ?? hhmm(inst.dueAt);
          if (![sd, dd].every(isValidDate) || ![st, dt].every((x) => TIME_RE.test(x))) throw badRequest('Start/due date or time is invalid');
          const s = toUtc(sd, st), d = toUtc(dd, dt);
          if (d <= s) throw badRequest('Due date/time must be after the start date/time');
          (base as any).startAt = s;
          (base as any).dueAt = d;
          (base as any).scheduledDate = dateInTz(d);
          tpl.startAt = s;
          tpl.dueAt = d;
        }
      }
      if (Object.keys(tpl).length) await tx.task.update({ where: { id: inst.taskId }, data: tpl });
      if (Object.keys(base).length) await tx.taskInstance.updateMany({ where, data: base });

      if (isRecurring && inst.series) {
        let series = inst.series;
        const st = patch.startTimeOfDay ?? series.startTime;
        const et = patch.endTimeOfDay ?? series.endTime;
        if (patch.startTimeOfDay || patch.endTimeOfDay) {
          if (!TIME_RE.test(st) || !TIME_RE.test(et)) throw badRequest('Start/end time is invalid');
          if (et <= st) throw badRequest('Each occurrence must end after it starts');
          series = await tx.recurrenceSeries.update({ where: { id: series.id }, data: { startTime: st, endTime: et } });
          const targets = await tx.taskInstance.findMany({ where, select: { id: true, scheduledDate: true } });
          for (const t of targets)
            await tx.taskInstance.update({ where: { id: t.id }, data: { startAt: toUtc(t.scheduledDate, st, series.timezone), dueAt: toUtc(t.scheduledDate, et, series.timezone) } });
        }

        if (patch.pattern && Object.keys(patch.pattern).length) {
          const merged: RecurrenceRule = {
            ...ruleOf(series), ...patch.pattern, interval: patch.pattern.interval ?? series.interval, startDate: cutoff,
            // A full new pattern (it names a frequency) replaces the old day list instead of inheriting it.
            monthDays: patch.pattern.monthDays ?? (patch.pattern.frequency ? [] : series.monthDays),
          };
          const errs = validateRule(merged);
          if (errs.length) throw badRequest(errs[0], { errors: errs });
          // Remove future work nobody has touched yet; anything started / commented on / evidenced is kept as history.
          await deleteInstances(tx, { seriesId: series.id, scheduledDate: { gte: cutoff }, status: 'ASSIGNED', startedAt: null, comments: { none: {} }, attachments: { none: {} }, history: { every: { toStatus: 'ASSIGNED' } } });
          let max = merged.maxOccurrences ?? null;
          if (max != null) {
            // maxOccurrences counts the whole series: subtract the occurrences that already exist before/around the cut-over.
            const done = await tx.taskInstance.groupBy({ by: ['scheduledDate'], where: { seriesId: series.id } });
            max = Math.max(0, max - done.length);
          }
          series = await tx.recurrenceSeries.update({
            where: { id: series.id },
            data: {
              frequency: merged.frequency, interval: merged.interval, byWeekday: J(merged.byWeekday ?? []), monthDay: merged.monthDay ?? null, monthDays: J(merged.monthDays ?? []), monthNth: merged.monthNth ?? null,
              monthWeekday: merged.monthWeekday ?? null, yearMonth: merged.yearMonth ?? null, yearDay: merged.yearDay ?? null, startDate: cutoff,
              endDate: merged.endDate ?? null, maxOccurrences: max, generatedThrough: addDaysISO(cutoff, -1),
              ...(max === 0 ? { status: 'ENDED' as const, endedAt: new Date() } : {}),
            },
          });
          if (max !== 0) await generateForSeriesTx(tx, series.id);
        }
      }

      // A pattern change re-plans untouched future work, which can include the very occurrence that was edited.
      const stillThere = await tx.taskInstance.findUnique({ where: { id: inst.id }, select: { id: true } });
      if (stillThere)
        await tx.statusHistory.create({ data: { instanceId: inst.id, fromStatus: inst.status, toStatus: inst.status, actorId: access.actor.id, remarks: `Edited ${scope === 'FUTURE' ? 'this and future occurrences' : 'the series'}: ${changed.join(', ')}` } });
      await audit(tx, access.actor.id, 'series.edit', 'Task', inst.taskId, { scope, from: inst.scheduledDate, changed, patch }, ip);
      const affected = await tx.taskInstance.findMany({
        where: { taskId: inst.taskId, status: { in: EDITABLE }, ...(isRecurring ? { scheduledDate: { gte: cutoff } } : {}) },
        orderBy: [{ scheduledDate: 'asc' }, { id: 'asc' }], distinct: ['assigneeId'], select: { id: true, assigneeId: true },
      });
      await notifyEdited(tx, access, affected, (base.title as string | undefined) ?? inst.title, changed, scope === 'FUTURE' ? 'this and future occurrences of ' : scope === 'SERIES' && isRecurring ? 'the series ' : '');
      return { id: inst.id, replaced: !stillThere, seriesId: inst.seriesId };
    },
    { timeout: 30000 },
  );
}

const FIELD_LABEL: Record<string, string> = {
  title: 'title', description: 'description', priority: 'priority', startDate: 'start date', startTime: 'start time', dueDate: 'due date', dueTime: 'due time',
  instructions: 'instructions', expectedOutcome: 'expected outcome', remarks: 'remarks', tags: 'tags', estimatedMinutes: 'estimate', evidenceRequired: 'evidence rule',
  requiresApproval: 'review rule', startTimeOfDay: 'start time', endTimeOfDay: 'end time', pattern: 'repeat schedule', categoryId: 'category',
};

/** Tells each affected assignee (not the editor) what changed. One notification per person per edit. */
async function notifyEdited(tx: Tx, access: Access, rows: { id: number; assigneeId: number }[], title: string, changed: string[], what = '') {
  const fields = [...new Set(changed.map((c) => FIELD_LABEL[c]).filter(Boolean))];
  if (!fields.length) return;
  const stamp = Date.now();
  const seen = new Set<number>();
  await notify(
    tx,
    rows
      .filter((r) => r.assigneeId !== access.actor.id && !seen.has(r.assigneeId) && seen.add(r.assigneeId))
      .map((r) => ({
        userId: r.assigneeId, type: 'UPDATED' as const, instanceId: r.id, dedupeKey: `updated:${r.id}:${stamp}`,
        title: `Task updated: ${title}`, body: `${access.actor.name} changed the ${fields.join(', ')} of ${what}${instanceCode(r.id)}.`,
      })),
  );
}
