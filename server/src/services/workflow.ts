/**
 * Task-instance lifecycle (the state machine) and its server-side permission checks.
 *
 *   ASSIGNED -> IN_PROGRESS -> (complete) -> PENDING_REVIEW -> APPROVED -> DISPOSED
 *                                   |                |            |
 *                                   |                +-> RETURNED +-> REOPENED
 *                                   +-> COMPLETED (no approval) -> DISPOSED
 *   any open state -> CANCELLED (authority) ; recurring occurrence -> SKIPPED (authority, with reason)
 *
 * "Overdue" is deliberately NOT a status: it is derived (see `phaseOf`) so it never changes the workflow state.
 * Completed and Disposed are distinct states and distinct tables (DisposalRecord).
 *
 * Every transition: permission check -> compare-and-swap on the current status (so two concurrent actions
 * can't both win) -> StatusHistory + AuditLog + notifications, all in one transaction.
 */
import type { Prisma } from '@prisma/client';
import type { InstanceStatus } from '../lib/enums';
import { prisma, type Tx } from '../lib/db';
import { audit } from '../lib/audit';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { cleanText } from '../lib/html';
import { instanceCode, taskCode } from '../lib/ids';
import { Access } from './permissions';
import { notify, type NewNotification } from './notifications';
import { getSettings } from './settings';

export const OPEN_STATUSES: InstanceStatus[] = ['ASSIGNED', 'IN_PROGRESS', 'RETURNED', 'REOPENED'];
export const TERMINAL_STATUSES: InstanceStatus[] = ['DISPOSED', 'CANCELLED', 'SKIPPED'];
const START_FROM: InstanceStatus[] = ['ASSIGNED', 'RETURNED', 'REOPENED'];

export type Phase = 'UPCOMING' | 'ACTIVE' | 'OVERDUE' | 'PENDING_REVIEW' | 'COMPLETED' | 'APPROVED' | 'DISPOSED' | 'CANCELLED' | 'SKIPPED';

/** Calculated indicator - upcoming / active / overdue for open work, otherwise the status itself. */
export function phaseOf(i: { status: InstanceStatus; startAt: Date; dueAt: Date }, now = new Date()): Phase {
  if (OPEN_STATUSES.includes(i.status)) return now > i.dueAt ? 'OVERDUE' : now < i.startAt ? 'UPCOMING' : 'ACTIVE';
  return i.status as Phase;
}
export const isOverdue = (i: { status: InstanceStatus; dueAt: Date }, now = new Date()) => OPEN_STATUSES.includes(i.status) && now > i.dueAt;

export const instanceInclude = {
  task: {
    select: {
      id: true, title: true, createdById: true, projectId: true, type: true, assignmentMode: true, departmentId: true, tags: true, instructions: true, expectedOutcome: true,
      remarks: true, estimatedMinutes: true, state: true, createdAt: true,
      createdBy: { select: { id: true, name: true } }, department: { select: { id: true, name: true } }, category: { select: { id: true, name: true } },
    },
  },
  assignee: { select: { id: true, name: true, email: true, managerId: true } },
  series: { select: { id: true, frequency: true, interval: true, status: true, startTime: true, endTime: true } },
} satisfies Prisma.TaskInstanceInclude;

type InstanceRow = Prisma.Result<typeof prisma.taskInstance, { include: typeof instanceInclude }, 'findFirstOrThrow'>;

export async function availableActions(access: Access, i: InstanceRow): Promise<string[]> {
  const a: string[] = [];
  const me = access.actor.id;
  const isAssignee = i.assigneeId === me;
  const authority = await access.hasAuthority(i);
  const reviewer = await access.canReview(i);
  if (isAssignee) {
    if (START_FROM.includes(i.status)) a.push('start');
    if (OPEN_STATUSES.includes(i.status)) a.push('complete');
  }
  if (reviewer && i.status === 'PENDING_REVIEW') a.push('approve', 'return');
  if (reviewer && (i.status === 'COMPLETED' || i.status === 'APPROVED')) a.push('dispose', 'reopen');
  if (authority && OPEN_STATUSES.includes(i.status)) a.push('reassign', 'edit');
  else if (isAssignee && OPEN_STATUSES.includes(i.status) && (await access.canDelegate(i))) a.push('reassign'); // pass received work on
  if (authority && i.seriesId && OPEN_STATUSES.includes(i.status)) a.push('skip');
  if (authority && !TERMINAL_STATUSES.includes(i.status)) a.push('cancel');
  if (access.canDeleteTask(i.task)) a.push('delete');
  else if (isAssignee && access.isManagerRole && i.task.state !== 'DRAFT') {
    const assignees = await prisma.taskAssignee.findMany({ where: { taskId: i.taskId }, select: { userId: true } });
    if (access.canDeleteTask({ ...i.task, assignees })) a.push('delete');
  }
  if (i.status !== 'DISPOSED' && i.status !== 'CANCELLED' && i.status !== 'SKIPPED') a.push('comment');
  // Quick edits (table cells): priority + reminders for assignee and assigner; adding people for the assigner;
  // and the statuses this person may move the item to directly ("to:TODO", "to:DONE", ...).
  if (!TERMINAL_STATUSES.includes(i.status)) {
    if (isAssignee || authority) a.push('priority', 'reminders');
    if (authority && i.task.state === 'ACTIVE') a.push('add-assignee');
    for (const t of allowedTargets(i, access)) a.push(`to:${t}`);
  }
  return a;
}

export const STATUS_TARGETS = ['TODO', 'IN_PROGRESS', 'REVIEW', 'DONE', 'ARCHIVED', 'CANCELLED'] as const;
export type StatusTarget = (typeof STATUS_TARGETS)[number];

/** Statuses this actor may set directly. Assigner / Super Admin: any (manager override). Assignee: start, or back to "To do". */
export function allowedTargets(i: { status: InstanceStatus; assigneeId: number; task: { createdById: number; projectId?: number | null } }, access: Access): StatusTarget[] {
  if (TERMINAL_STATUSES.includes(i.status)) return [];
  // A Manager/Admin's own received work (#14260) still goes through review: normal assignee moves, plus cancel.
  const ownReceived = access.receivedByManager(i) && !access.authoritySync(i, false);
  if (ownReceived) {
    if (i.status === 'ASSIGNED' || i.status === 'RETURNED' || i.status === 'REOPENED') return ['IN_PROGRESS', 'CANCELLED'];
    if (i.status === 'IN_PROGRESS') return ['TODO', 'CANCELLED'];
    return i.status === 'PENDING_REVIEW' ? ['CANCELLED'] : [];
  }
  if (access.authoritySync(i)) {
    const out: StatusTarget[] = ['TODO', 'IN_PROGRESS', 'REVIEW', 'DONE', 'CANCELLED'];
    if (i.status === 'COMPLETED' || i.status === 'APPROVED') out.push('ARCHIVED');
    return out;
  }
  if (i.assigneeId === access.actor.id) {
    if (i.status === 'ASSIGNED' || i.status === 'RETURNED' || i.status === 'REOPENED') return ['IN_PROGRESS'];
    if (i.status === 'IN_PROGRESS') return ['TODO'];
  }
  return [];
}

export function serializeInstance(i: InstanceRow, now = new Date()) {
  return {
    id: i.id,
    code: instanceCode(i.id),
    taskId: i.taskId,
    taskCode: taskCode(i.taskId),
    seriesId: i.seriesId,
    title: i.title,
    description: i.description,
    priority: i.priority,
    status: i.status,
    phase: phaseOf(i, now),
    overdue: isOverdue(i, now),
    startAt: i.startAt,
    dueAt: i.dueAt,
    scheduledDate: i.scheduledDate,
    requiresApproval: i.requiresApproval,
    evidenceRequired: i.evidenceRequired,
    startedAt: i.startedAt,
    completedAt: i.completedAt,
    completionRemarks: i.completionRemarks,
    approvedAt: i.approvedAt,
    disposedAt: i.disposedAt,
    skipReason: i.skipReason,
    createdAt: i.createdAt,
    assignee: { id: i.assignee.id, name: i.assignee.name, email: i.assignee.email },
    task: {
      id: i.task.id, code: taskCode(i.task.id), type: i.task.type, assignmentMode: i.task.assignmentMode, createdBy: i.task.createdBy, department: i.task.department,
      category: i.task.category, tags: i.task.tags, instructions: i.task.instructions, expectedOutcome: i.task.expectedOutcome, remarks: i.task.remarks,
      estimatedMinutes: i.task.estimatedMinutes, projectId: i.task.projectId,
    },
    series: i.series,
  };
}

/**
 * Co-assignees of one-time tasks given to several people (batch, one query). For each row: how many of the others are
 * still working (`waitingOn`) and - for people who manage the task - who they are and where they stand (`peers`).
 */
export async function peersLoader(access: Access, rows: { id: number; taskId: number; seriesId: number | null; scheduledDate?: string | null; sharedGroup: string | null; assigneeId: number; task: { createdById: number; projectId: number | null } }[]) {
  const taskIds = [...new Set(rows.filter((r) => r.seriesId == null && !r.sharedGroup).map((r) => r.taskId))];
  const all = taskIds.length
    ? await prisma.taskInstance.findMany({
        where: { taskId: { in: taskIds }, seriesId: null, status: { notIn: ['CANCELLED', 'SKIPPED'] } },
        select: { id: true, taskId: true, status: true, completedAt: true, assignee: { select: { id: true, name: true } } }, orderBy: { id: 'asc' },
      })
    : [];
  // Recurring task given to several people (#14282): the same day's occurrence of everyone else on the series.
  const occ = rows.filter((r) => r.seriesId != null && r.scheduledDate);
  const sameDay = occ.length
    ? await prisma.taskInstance.findMany({
        where: { OR: occ.map((r) => ({ seriesId: r.seriesId!, scheduledDate: r.scheduledDate! })), status: { notIn: ['CANCELLED', 'SKIPPED'] } },
        select: { id: true, seriesId: true, scheduledDate: true, status: true, completedAt: true, assignee: { select: { id: true, name: true } } }, orderBy: { id: 'asc' },
      })
    : [];
  await access.init();
  return (r: (typeof rows)[number]) => {
    if (r.seriesId != null && r.scheduledDate) {
      const mates = sameDay.filter((x) => x.seriesId === r.seriesId && x.scheduledDate === r.scheduledDate && x.id !== r.id);
      return { waitingOn: 0, peers: mates.map((o) => ({ id: o.id, status: o.status, completedAt: o.completedAt, assignee: o.assignee })) };
    }
    if (r.seriesId != null || r.sharedGroup) return { waitingOn: 0, peers: [] as { id: number; status: InstanceStatus; completedAt: Date | null; assignee: { id: number; name: string } }[] };
    const others = all.filter((x) => x.taskId === r.taskId && x.id !== r.id);
    // Whoever manages the task, and every person on it, sees the whole team and where each of them stands.
    const manager = access.authoritySync(r) || access.reviewSync(r) || r.assigneeId === access.actor.id;
    return {
      waitingOn: others.filter((o) => OPEN_STATUSES.includes(o.status)).length,
      peers: manager ? others.map((o) => ({ id: o.id, status: o.status, completedAt: o.completedAt, assignee: o.assignee })) : [],
    };
  };
}

// ---------------------------------------------------------------------------------------------------------------

export type ActionName = 'start' | 'complete' | 'approve' | 'return' | 'dispose' | 'reopen' | 'cancel' | 'skip' | 'reassign';
export interface ActionBody {
  remarks?: string;
  toUserId?: number;
  decision?: 'REJECTED' | 'RETURNED';
}

const need = (v: string | undefined, what: string, min = 1) => {
  const t = cleanText(v);
  if (t.length < min) throw badRequest(`${what} is required`);
  return t;
};

async function swap(tx: Tx, id: number, from: InstanceStatus[], data: Prisma.TaskInstanceUpdateManyMutationInput) {
  const res = await tx.taskInstance.updateMany({ where: { id, status: { in: from } }, data });
  if (res.count !== 1) throw conflict('This task was changed by someone else. Refresh and try again.');
}

async function logHistory(tx: Tx, instanceId: number, from: InstanceStatus | null, to: InstanceStatus, actorId: number | null, remarks?: string | null) {
  await tx.statusHistory.create({ data: { instanceId, fromStatus: from, toStatus: to, actorId, remarks: remarks ?? null } });
}

/**
 * People who should hear about a submission. Outside projects: the task creator and the assignee's direct manager.
 * In a project: a Team Leader's work goes to the Team Manager (owner); a Team Member's work to the project's Team Leaders
 * (or the owner when the project has no leads).
 */
async function reviewerIds(tx: Tx, i: InstanceRow): Promise<number[]> {
  if (i.task.projectId != null) {
    const p = await tx.project.findUnique({ where: { id: i.task.projectId }, select: { ownerId: true, members: { select: { userId: true, role: true } } } });
    if (p) {
      const leads = p.members.filter((m) => m.role === 'LEAD').map((m) => m.userId);
      const assigneeIsSenior = i.assigneeId === p.ownerId || leads.includes(i.assigneeId);
      const to = assigneeIsSenior || !leads.length ? [p.ownerId] : leads;
      return [...new Set(to.filter((x) => x !== i.assigneeId))];
    }
  }
  return [...new Set([i.task.createdById, i.assignee.managerId].filter((x): x is number => !!x && x !== i.assigneeId))];
}

/**
 * Other people still working on the same one-time task (independent copies, not a shared group). While this is > 0 a
 * submitted copy is "completed, waiting for the others" rather than "under review".
 */
export async function openPeerCount(db: Tx, i: { id: number; taskId: number; seriesId: number | null; sharedGroup?: string | null }): Promise<number> {
  if (i.seriesId != null || i.sharedGroup) return 0;
  return db.taskInstance.count({ where: { taskId: i.taskId, seriesId: null, id: { not: i.id }, status: { in: OPEN_STATUSES } } });
}

/**
 * The other people on a one-time task given to several people (live independent copies, or the shared group), so
 * comments and progress reach the whole team, not only the assigner. Empty for single-person and recurring work.
 */
export async function coAssigneeIds(db: Tx, i: { id: number; taskId: number; seriesId: number | null; sharedGroup?: string | null; assigneeId: number }): Promise<number[]> {
  if (i.seriesId != null) return [];
  const where = i.sharedGroup ? { sharedGroup: i.sharedGroup } : { taskId: i.taskId, seriesId: null };
  const rows = await db.taskInstance.findMany({ where: { ...where, id: { not: i.id }, status: { notIn: ['CANCELLED', 'SKIPPED'] } }, select: { assigneeId: true } });
  return [...new Set(rows.map((r) => r.assigneeId))].filter((u) => u !== i.assigneeId);
}

/** Does a completion need approval? In a project everyone but the owner (TM) is reviewed; elsewhere self-assigned work isn't. */
async function needsReviewFor(tx: Tx, i: InstanceRow): Promise<boolean> {
  if (!i.requiresApproval) return false;
  if (i.task.projectId != null) {
    const p = await tx.project.findUnique({ where: { id: i.task.projectId }, select: { ownerId: true } });
    if (p) return i.assigneeId !== p.ownerId;
  }
  return i.task.createdById !== i.assigneeId;
}

export async function performAction(access: Access, instanceId: number, action: ActionName, body: ActionBody, ip?: string | null) {
  const actor = access.actor;
  const result = await prisma.$transaction(
    async (tx) => {
      const inst = await tx.taskInstance.findUnique({ where: { id: instanceId }, include: instanceInclude });
      // Not visible == not found: never confirm the existence of tasks outside the actor's scope.
      if (!inst || !(await access.canViewInstance(inst))) throw notFound('Task not found');

      const code = instanceCode(inst.id);
      const from = inst.status;
      const notes: NewNotification[] = [];
      const base = { instanceId: inst.id };
      const stamp = Date.now();
      let to: InstanceStatus = from;

      const requireAssignee = () => {
        if (inst.assigneeId !== actor.id) throw forbidden('Only the assignee can do this');
      };
      const requireReviewer = async () => {
        if (!(await access.canReview(inst))) throw forbidden('You are not authorised to review this task');
      };
      const requireAuthority = async () => {
        if (!(await access.hasAuthority(inst))) throw forbidden('You are not authorised to manage this task');
      };

      switch (action) {
        case 'start': {
          requireAssignee();
          if (!START_FROM.includes(from)) throw conflict(`A task that is ${from} cannot be started`);
          to = 'IN_PROGRESS';
          await swap(tx, inst.id, START_FROM, { status: to, startedAt: inst.startedAt ?? new Date() });
          await logHistory(tx, inst.id, from, to, actor.id, body.remarks);
          break;
        }
        case 'complete': {
          requireAssignee();
          if (!OPEN_STATUSES.includes(from)) throw conflict(`A task that is ${from} cannot be completed`);
          const remarks = need(body.remarks, 'Completion remarks');
          if (inst.evidenceRequired) {
            const n = await tx.attachment.count({ where: { instanceId: inst.id, kind: 'EVIDENCE' } });
            if (!n) throw badRequest('This task requires completion evidence. Attach a file before completing.');
          }
          const settings = await getSettings(tx);
          const needsReview = await needsReviewFor(tx, inst);
          to = needsReview ? 'PENDING_REVIEW' : settings.autoDisposeDirect ? 'DISPOSED' : 'COMPLETED';
          const now = new Date();
          await swap(tx, inst.id, OPEN_STATUSES, {
            status: to, startedAt: inst.startedAt ?? now, completedAt: now, completionRemarks: remarks, approvedAt: null,
            ...(to === 'DISPOSED' ? { disposedAt: now } : {}),
          });
          await logHistory(tx, inst.id, from, to, actor.id, remarks);
          if (to === 'DISPOSED') {
            await tx.disposalRecord.create({ data: { instanceId: inst.id, disposedById: actor.id, remarks: 'Auto-disposed: direct completion (no approval required)' } });
          }
          // SHARED assignment: completion by one person completes it for everyone else.
          if (inst.sharedGroup) {
            const siblings = await tx.taskInstance.findMany({ where: { sharedGroup: inst.sharedGroup, id: { not: inst.id }, status: { in: OPEN_STATUSES } }, select: { id: true } });
            for (const s of siblings) {
              await tx.taskInstance.update({ where: { id: s.id }, data: { status: 'CANCELLED' } });
              await logHistory(tx, s.id, 'ASSIGNED', 'CANCELLED', actor.id, `Shared task completed by ${actor.name}`);
            }
          }
          // A one-time task given to several people goes to review only when ALL of them have finished their part.
          const othersOpen = to === 'PENDING_REVIEW' ? await openPeerCount(tx, inst) : 0;
          const rcpt = to === 'PENDING_REVIEW' ? await reviewerIds(tx, inst) : [inst.task.createdById].filter((x) => x !== actor.id);
          for (const userId of rcpt)
            notes.push({ userId, type: 'SUBMITTED', ...base, dedupeKey: `submitted:${inst.id}:${stamp}`,
              title: to !== 'PENDING_REVIEW' ? `Completed: ${inst.title}` : othersOpen ? `Progress: ${inst.title}` : `Review needed: ${inst.title}`,
              body: othersOpen
                ? `${actor.name} completed their part of ${code}. Waiting for ${othersOpen} other assignee${othersOpen === 1 ? '' : 's'} before it goes to review. ${remarks}`
                : `${actor.name} marked ${code} as completed. ${remarks}` });
          break;
        }
        case 'approve': {
          await requireReviewer();
          if (from !== 'PENDING_REVIEW') throw conflict('Only submissions pending review can be approved');
          to = 'APPROVED';
          await swap(tx, inst.id, ['PENDING_REVIEW'], { status: to, approvedAt: new Date() });
          await tx.approvalRecord.create({ data: { instanceId: inst.id, reviewerId: actor.id, decision: 'APPROVED', remarks: cleanText(body.remarks) || null } });
          await logHistory(tx, inst.id, from, to, actor.id, body.remarks);
          notes.push({ userId: inst.assigneeId, type: 'APPROVED', ...base, dedupeKey: `approved:${inst.id}:${stamp}`, title: `Approved: ${inst.title}`, body: `${actor.name} approved ${code}.` });
          break;
        }
        case 'return': {
          await requireReviewer();
          if (from !== 'PENDING_REVIEW') throw conflict('Only submissions pending review can be returned');
          const remarks = need(body.remarks, 'Remarks explaining what to correct');
          const decision = body.decision === 'REJECTED' ? 'REJECTED' : 'RETURNED';
          to = 'RETURNED';
          await swap(tx, inst.id, ['PENDING_REVIEW'], { status: to, completedAt: null });
          await tx.approvalRecord.create({ data: { instanceId: inst.id, reviewerId: actor.id, decision, remarks } });
          await logHistory(tx, inst.id, from, to, actor.id, `${decision === 'REJECTED' ? 'Rejected' : 'Returned for correction'}: ${remarks}`);
          notes.push({ userId: inst.assigneeId, type: decision === 'REJECTED' ? 'REJECTED' : 'RETURNED', ...base, dedupeKey: `returned:${inst.id}:${stamp}`,
            title: `${decision === 'REJECTED' ? 'Rejected' : 'Returned'}: ${inst.title}`, body: `${actor.name}: ${remarks}` });
          break;
        }
        case 'dispose': {
          await requireReviewer();
          if (from !== 'COMPLETED' && from !== 'APPROVED') throw conflict('Only completed or approved tasks can be disposed. Tasks pending review must be approved first.');
          to = 'DISPOSED';
          const remarks = cleanText(body.remarks) || null;
          await swap(tx, inst.id, ['COMPLETED', 'APPROVED'], { status: to, disposedAt: new Date() });
          await tx.disposalRecord.create({ data: { instanceId: inst.id, disposedById: actor.id, remarks } });
          await logHistory(tx, inst.id, from, to, actor.id, remarks);
          if (inst.assigneeId !== actor.id)
            notes.push({ userId: inst.assigneeId, type: 'DISPOSED', ...base, dedupeKey: `disposed:${inst.id}`, title: `Closed: ${inst.title}`, body: `${actor.name} disposed ${code}.` });
          break;
        }
        case 'reopen': {
          await requireReviewer();
          if (from !== 'COMPLETED' && from !== 'APPROVED') throw conflict('Only completed or approved tasks can be reopened');
          const remarks = need(body.remarks, 'A reason for reopening');
          to = 'REOPENED';
          await swap(tx, inst.id, ['COMPLETED', 'APPROVED'], { status: to, completedAt: null, approvedAt: null });
          await logHistory(tx, inst.id, from, to, actor.id, remarks);
          notes.push({ userId: inst.assigneeId, type: 'REOPENED', ...base, dedupeKey: `reopened:${inst.id}:${stamp}`, title: `Reopened: ${inst.title}`, body: `${actor.name}: ${remarks}` });
          break;
        }
        case 'cancel': {
          await requireAuthority();
          if (TERMINAL_STATUSES.includes(from)) throw conflict(`A task that is ${from} cannot be cancelled`);
          const remarks = need(body.remarks, 'A reason for cancelling');
          to = 'CANCELLED';
          await swap(tx, inst.id, ['ASSIGNED', 'IN_PROGRESS', 'PENDING_REVIEW', 'COMPLETED', 'APPROVED', 'RETURNED', 'REOPENED'], { status: to });
          await logHistory(tx, inst.id, from, to, actor.id, remarks);
          if (inst.assigneeId !== actor.id)
            notes.push({ userId: inst.assigneeId, type: 'CANCELLED', ...base, dedupeKey: `cancelled:${inst.id}`, title: `Cancelled: ${inst.title}`, body: `${actor.name}: ${remarks}` });
          break;
        }
        case 'skip': {
          await requireAuthority();
          if (!inst.seriesId) throw badRequest('Only occurrences of a recurring task can be skipped');
          if (!OPEN_STATUSES.includes(from)) throw conflict(`An occurrence that is ${from} cannot be skipped`);
          const remarks = need(body.remarks, 'A reason for skipping this occurrence');
          to = 'SKIPPED';
          await swap(tx, inst.id, OPEN_STATUSES, { status: to, skipReason: remarks });
          await logHistory(tx, inst.id, from, to, actor.id, remarks);
          if (inst.assigneeId !== actor.id)
            notes.push({ userId: inst.assigneeId, type: 'CANCELLED', ...base, dedupeKey: `skipped:${inst.id}`, title: `Skipped: ${inst.title}`, body: `${actor.name} skipped ${inst.scheduledDate}: ${remarks}` });
          break;
        }
        case 'reassign': {
          // The task's authority (assigner / project owner / lead), or a manager passing on work they received.
          if (!(await access.hasAuthority(inst)) && !(await access.canDelegate(inst))) throw forbidden('You are not authorised to reassign this task');
          if (!OPEN_STATUSES.includes(from)) throw conflict(`A task that is ${from} cannot be reassigned`);
          if (!body.toUserId) throw badRequest('Choose who to reassign to');
          if (body.toUserId === inst.assigneeId) throw badRequest('Already assigned to that person');
          const target = await tx.user.findUnique({ where: { id: body.toUserId } });
          if (!target || !(await access.canAssignToFor(target, inst.task.projectId))) throw forbidden('You cannot assign tasks to that user');
          const dup = inst.seriesId
            ? await tx.taskInstance.findFirst({ where: { seriesId: inst.seriesId, scheduledDate: inst.scheduledDate, assigneeId: target.id } })
            // One-time task: the same person must never end up with two copies of it.
            : await tx.taskInstance.findFirst({ where: { taskId: inst.taskId, seriesId: null, assigneeId: target.id, status: { notIn: ['CANCELLED', 'SKIPPED'] } } });
          if (dup) throw conflict(inst.seriesId ? `${target.name} already has this occurrence` : `${target.name} is already assigned to this task`);
          const reason = cleanText(body.remarks) || null;
          // The SAME work item moves to the new person, so its comments, history and attachments stay together.
          await tx.taskInstance.update({ where: { id: inst.id }, data: { assigneeId: target.id, status: 'ASSIGNED', startedAt: null } });
          await tx.reassignment.create({ data: { instanceId: inst.id, fromUserId: inst.assigneeId, toUserId: target.id, byUserId: actor.id, reason } });
          if (!inst.seriesId) {
            // Keep the task's assignee list in step (otherwise the previous person still shows as assigned and the new
            // person could be "added" again, creating a duplicate copy).
            const has = await tx.taskAssignee.findUnique({ where: { taskId_userId: { taskId: inst.taskId, userId: target.id } } });
            if (!has) await tx.taskAssignee.create({ data: { taskId: inst.taskId, userId: target.id } });
            const stillHas = await tx.taskInstance.count({ where: { taskId: inst.taskId, assigneeId: inst.assigneeId, status: { notIn: ['CANCELLED', 'SKIPPED'] } } });
            if (!stillHas) await tx.taskAssignee.deleteMany({ where: { taskId: inst.taskId, userId: inst.assigneeId } });
          }
          await logHistory(tx, inst.id, from, 'ASSIGNED', actor.id, `Reassigned from ${inst.assignee.name} to ${target.name}${reason ? `: ${reason}` : ''}`);
          to = 'ASSIGNED';
          notes.push({ userId: target.id, type: 'REASSIGNED', ...base, dedupeKey: `reassigned:${inst.id}:${stamp}`, title: `Assigned to you: ${inst.title}`, body: `${actor.name} reassigned ${code} to you.` });
          if (inst.assigneeId !== actor.id)
            notes.push({ userId: inst.assigneeId, type: 'REASSIGNED', ...base, dedupeKey: `reassigned-from:${inst.id}:${stamp}`, title: `Reassigned: ${inst.title}`, body: `${code} was reassigned to ${target.name}.` });
          if (inst.task.createdById !== actor.id && inst.task.createdById !== target.id)
            notes.push({ userId: inst.task.createdById, type: 'REASSIGNED', ...base, dedupeKey: `reassigned-by:${inst.id}:${stamp}`, title: `Reassigned: ${inst.title}`, body: `${actor.name} reassigned ${code} from ${inst.assignee.name} to ${target.name}.` });
          break;
        }
        default:
          throw badRequest('Unknown action');
      }

      // Task given to several people: everyone on it (the assigner and every co-assignee) hears about each step.
      const circle = await coAssigneeIds(tx, inst);
      if (circle.length) {
        const did = { start: 'started', complete: 'completed', approve: 'approved', return: 'returned', dispose: 'closed', reopen: 'reopened', cancel: 'cancelled', skip: 'skipped', reassign: 'reassigned' }[action];
        const whose = inst.assigneeId === actor.id ? 'their part of' : `${inst.assignee.name}’s part of`;
        const told = new Set(notes.map((n) => n.userId));
        for (const userId of new Set([...circle, inst.task.createdById]))
          if (!told.has(userId))
            notes.push({ userId, type: 'UPDATED', ...base, dedupeKey: `activity:${inst.id}:${action}:${stamp}`, title: `Update: ${inst.title}`,
              body: `${actor.name} ${did} ${whose} ${code}.${body.remarks ? ` ${cleanText(body.remarks).slice(0, 200)}` : ''}` });
      }
      await audit(tx, actor.id, `instance.${action}`, 'TaskInstance', inst.id, { from, to, remarks: body.remarks ?? null, toUserId: body.toUserId ?? null }, ip);
      await notify(tx, notes.filter((n) => n.userId !== actor.id));
      return tx.taskInstance.findUniqueOrThrow({ where: { id: inst.id }, include: instanceInclude });
    },
    { timeout: 15000 },
  );
  return result;
}

// ---- comments ---------------------------------------------------------------------------------------------

export async function addComment(access: Access, instanceId: number, kind: 'COMMENT' | 'CLARIFICATION' | 'BLOCKER', bodyText: string) {
  const body = cleanText(bodyText);
  if (!body) throw badRequest('Comment cannot be empty');
  if (body.length > 4000) throw badRequest('Comment is too long');
  return prisma.$transaction(async (tx) => {
    const inst = await tx.taskInstance.findUnique({ where: { id: instanceId }, include: instanceInclude });
    if (!inst || !(await access.canViewInstance(inst))) throw notFound('Task not found');
    if (TERMINAL_STATUSES.includes(inst.status)) throw conflict('This task is closed and read-only');
    const c = await tx.comment.create({ data: { instanceId, authorId: access.actor.id, kind, body }, include: { author: { select: { id: true, name: true } } } });
    // Task given to several people: every co-assignee and the assigner see each comment too.
    const circle = await coAssigneeIds(tx, inst);
    const direct = access.actor.id === inst.assigneeId ? await reviewerIds(tx, inst) : [inst.assigneeId];
    const to = [...new Set([...direct, ...(circle.length ? [...circle, inst.assigneeId, inst.task.createdById] : [])])];
    await notify(
      tx,
      to.filter((u) => u !== access.actor.id).map((userId) => ({
        userId, type: kind === 'BLOCKER' ? ('BLOCKER' as const) : ('COMMENT' as const), instanceId, dedupeKey: `comment:${c.id}`,
        title: `${kind === 'BLOCKER' ? 'Blocker reported' : kind === 'CLARIFICATION' ? 'Clarification requested' : 'New comment'}: ${inst.title}`,
        body: `${access.actor.name}: ${body.slice(0, 200)}`,
      })),
    );
    await audit(tx, access.actor.id, 'instance.comment', 'TaskInstance', instanceId, { kind });
    return c;
  });
}
