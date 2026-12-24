import { Router } from 'express';
import fs from 'fs';
import { z } from 'zod';
import { audit } from '../lib/audit';
import { prisma } from '../lib/db';
import { ah, badRequest, conflict, notFound } from '../lib/errors';
import { dateStr, id, parse, timeStr } from '../lib/validate';
import { safeName, upload } from '../lib/upload';
import { listInstances, viewCounts, VIEWS } from '../services/lists';
import { editInstance } from '../services/tasks';
import { setPriority, setStatus } from '../services/quickEdit';
import { STATUS_TARGETS } from '../services/workflow';
import { addChecklistItem, deleteChecklistItem, deleteTime, getWorklog, logTime, updateChecklistItem } from '../services/worklog';
import { addComment, availableActions, instanceInclude, OPEN_STATUSES, peersLoader, performAction, serializeInstance, type ActionName } from '../services/workflow';

export const instancesRouter = Router();

const csv = (s?: string) => (s ? s.split(',').map((x) => x.trim()).filter(Boolean) : undefined);

const listQuery = z.object({
  view: z.enum(VIEWS).optional(),
  scope: z.enum(['mine', 'all']).optional(),
  q: z.string().max(200).optional(),
  status: z.string().optional(),
  priority: z.string().optional(),
  departmentId: id.optional(),
  createdById: id.optional(),
  assigneeId: id.optional(),
  seriesId: id.optional(),
  taskId: id.optional(),
  projectId: id.optional(),
  from: dateStr.optional(),
  to: dateStr.optional(),
  overdue: z.enum(['true', 'false']).optional(),
  doneOn: dateStr.optional(), // finished (completed / approved / closed) on this org-tz date
  sort: z.enum(['dueAt', 'priority', 'createdAt', 'status', 'title']).optional(),
  order: z.enum(['asc', 'desc']).optional(),
  page: z.coerce.number().int().min(1).max(10000).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
});

instancesRouter.get(
  '/',
  ah(async (req, res) => {
    const q = parse(listQuery, req.query);
    res.json(await listInstances(req.access!, { ...q, status: csv(q.status), priority: csv(q.priority), overdue: q.overdue === 'true' }));
  }),
);

instancesRouter.get('/counts', ah(async (req, res) => res.json(await viewCounts(req.access!))));

async function loadVisible(req: import('express').Request, instanceId: number) {
  const row = await prisma.taskInstance.findUnique({ where: { id: instanceId }, include: instanceInclude });
  if (!row || !(await req.access!.canViewInstance(row))) throw notFound('Task not found');
  return row;
}

instancesRouter.get(
  '/:id',
  ah(async (req, res) => {
    const iid = parse(id, req.params.id);
    const row = await loadVisible(req, iid);
    const [history, comments, attachments, approvals, disposal, reassignments, siblings, worklog] = await Promise.all([
      prisma.statusHistory.findMany({ where: { instanceId: iid }, include: { actor: { select: { id: true, name: true } } }, orderBy: { id: 'asc' } }),
      prisma.comment.findMany({ where: { instanceId: iid }, include: { author: { select: { id: true, name: true } } }, orderBy: { id: 'asc' } }),
      prisma.attachment.findMany({ where: { OR: [{ instanceId: iid }, { taskId: row.taskId, kind: 'TASK' }] }, select: { id: true, kind: true, originalName: true, size: true, mimeType: true, createdAt: true, uploadedById: true }, orderBy: { id: 'asc' } }),
      prisma.approvalRecord.findMany({ where: { instanceId: iid }, orderBy: { id: 'asc' } }),
      prisma.disposalRecord.findUnique({ where: { instanceId: iid } }),
      prisma.reassignment.findMany({ where: { instanceId: iid }, orderBy: { id: 'asc' } }),
      row.sharedGroup ? prisma.taskInstance.findMany({ where: { sharedGroup: row.sharedGroup, id: { not: iid } }, select: { id: true, status: true, assignee: { select: { id: true, name: true } } } }) : Promise.resolve([]),
      getWorklog(iid),
    ]);
    // Resolve reviewer / disposer / reassigner names in one query.
    const ids = new Set<number>();
    approvals.forEach((a) => ids.add(a.reviewerId));
    if (disposal) ids.add(disposal.disposedById);
    reassignments.forEach((r) => [r.fromUserId, r.toUserId, r.byUserId].forEach((x) => ids.add(x)));
    const names = new Map((await prisma.user.findMany({ where: { id: { in: [...ids] } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
    const n = (x: number) => ({ id: x, name: names.get(x) ?? 'Unknown' });
    // Multi-person one-time task: co-assignees and status of everyone (members see the team; only whoever manages
    // the task also gets everybody's completion evidence).
    const peerInfo = (await peersLoader(req.access!, [row]))(row);
    const manager = req.access!.authoritySync(row) || req.access!.reviewSync(row);
    const peerIds = manager ? peerInfo.peers.map((p) => p.id) : [];
    const peerEvidence = peerIds.length
      ? await prisma.attachment.findMany({ where: { instanceId: { in: peerIds }, kind: 'EVIDENCE' }, select: { id: true, kind: true, originalName: true, size: true, mimeType: true, createdAt: true, uploadedById: true, instanceId: true }, orderBy: { id: 'asc' } })
      : [];
    const ownerOf = (iid: number) => peerInfo.peers.find((p) => p.id === iid)?.assignee ?? null;
    // Task given to several people: every one of them (and the assigner) reads the whole conversation and the same
    // activity history - comments, status changes, people added / removed - not just what happened on their own copy.
    const coCopies = row.sharedGroup
      ? siblings.map((s) => ({ id: s.id, assignee: s.assignee }))
      : row.seriesId == null
        ? await prisma.taskInstance.findMany({ where: { taskId: row.taskId, seriesId: null, id: { not: iid } }, select: { id: true, assignee: { select: { id: true, name: true } } } })
        : [];
    const coIds = coCopies.map((c) => c.id);
    const [coComments, peerHistory] = coIds.length
      ? await Promise.all([
          prisma.comment.findMany({ where: { instanceId: { in: coIds } }, include: { author: { select: { id: true, name: true } } }, orderBy: { id: 'asc' } }),
          prisma.statusHistory.findMany({ where: { instanceId: { in: coIds } }, include: { actor: { select: { id: true, name: true } } }, orderBy: { id: 'asc' } }),
        ])
      : [[], []];
    const copyOwner = (x: number) => coCopies.find((c) => c.id === x)?.assignee ?? null;
    const allComments = [
      // Only the sender is shown with a comment - never whose copy it was posted on (who it was addressed to).
      ...comments.map((c) => ({ id: c.id, kind: c.kind, body: c.body, author: c.author, at: c.createdAt, for: null })),
      ...coComments.map((c) => ({ id: c.id, kind: c.kind, body: c.body, author: c.author, at: c.createdAt, for: null })),
    ].sort((a, b) => a.at.getTime() - b.at.getTime() || a.id - b.id);
    // Completion evidence of every assignee (theirs first), each labelled with whose copy it belongs to.
    const me = { id: row.assignee.id, name: row.assignee.name };
    const allAttachments = [
      ...attachments.map((a) => ({ ...a, owner: a.kind === 'EVIDENCE' ? me : null })),
      ...peerEvidence.map(({ instanceId, ...a }) => ({ ...a, owner: instanceId != null ? ownerOf(instanceId) : null })),
    ];
    res.json({
      instance: {
        ...serializeInstance(row),
        ...peerInfo,
        teamActivity: [
          ...peerHistory.map((h) => ({ id: `h${h.id}`, kind: 'status' as const, instanceId: h.instanceId, for: copyOwner(h.instanceId), from: h.fromStatus, to: h.toStatus, remarks: h.remarks, actor: h.actor, at: h.createdAt })),
          ...(coIds.length ? allComments : []).map((c) => ({ id: `c${c.id}`, kind: 'comment' as const, instanceId: 0, for: c.for, from: null, to: null, remarks: c.body, actor: c.author, at: c.at })),
        ],
        actions: await availableActions(req.access!, row),
        history: history.map((h) => ({ id: h.id, from: h.fromStatus, to: h.toStatus, remarks: h.remarks, actor: h.actor, at: h.createdAt })),
        comments: allComments,
        attachments: allAttachments,
        approvals: approvals.map((a) => ({ id: a.id, decision: a.decision, remarks: a.remarks, reviewer: n(a.reviewerId), at: a.createdAt })),
        disposal: disposal ? { by: n(disposal.disposedById), remarks: disposal.remarks, at: disposal.createdAt } : null,
        reassignments: reassignments.map((r) => ({ id: r.id, from: n(r.fromUserId), to: n(r.toUserId), by: n(r.byUserId), reason: r.reason, at: r.createdAt })),
        sharedWith: siblings.map((s) => ({ id: s.id, status: s.status, assignee: s.assignee })),
        ...worklog,
      },
    });
  }),
);

const actionBody = z.object({ remarks: z.string().max(4000).optional(), toUserId: id.optional(), decision: z.enum(['REJECTED', 'RETURNED']).optional() });
const ACTIONS: ActionName[] = ['start', 'complete', 'approve', 'return', 'dispose', 'reopen', 'cancel', 'skip', 'reassign'];

instancesRouter.post(
  '/:id/actions/:action',
  ah(async (req, res) => {
    const iid = parse(id, req.params.id);
    const action = req.params.action as ActionName;
    if (!ACTIONS.includes(action)) throw notFound('Unknown action');
    const row = await performAction(req.access!, iid, action, parse(actionBody, req.body ?? {}), req.ip);
    res.json({ instance: { ...serializeInstance(row), actions: await availableActions(req.access!, row) } });
  }),
);

const editBody = z.object({
  scope: z.enum(['THIS', 'FUTURE', 'SERIES']).default('THIS'),
  title: z.string().max(400).optional(),
  description: z.string().max(50_000).optional(),
  priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).optional(),
  evidenceRequired: z.boolean().optional(),
  requiresApproval: z.boolean().optional(),
  startDate: dateStr.optional(), startTime: timeStr.optional(), dueDate: dateStr.optional(), dueTime: timeStr.optional(),
  instructions: z.string().max(50_000).optional(),
  expectedOutcome: z.string().max(20_000).optional(),
  remarks: z.string().max(5000).optional(),
  tags: z.array(z.string().max(50)).max(30).optional(),
  categoryId: id.nullable().optional(),
  estimatedMinutes: z.number().int().min(1).nullable().optional(),
  startTimeOfDay: timeStr.optional(), endTimeOfDay: timeStr.optional(),
  pattern: z.object({
    frequency: z.enum(['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY']).optional(),
    interval: z.number().int().min(1).max(365).optional(),
    byWeekday: z.array(z.number().int().min(0).max(6)).optional(),
    monthDay: z.number().int().min(-1).max(31).nullable().optional(),
    monthDays: z.array(z.number().int().min(-1).max(31)).max(31).nullable().optional(),
    monthNth: z.number().int().nullable().optional(),
    monthWeekday: z.number().int().min(0).max(6).nullable().optional(),
    yearMonth: z.number().int().min(1).max(12).nullable().optional(),
    yearDay: z.number().int().min(1).max(31).nullable().optional(),
    endDate: dateStr.nullable().optional(),
    maxOccurrences: z.number().int().min(1).max(5000).nullable().optional(),
  }).optional(),
});

instancesRouter.patch(
  '/:id',
  ah(async (req, res) => {
    const iid = parse(id, req.params.id);
    const { scope, ...patch } = parse(editBody, req.body);
    const r = await editInstance(req.access!, iid, scope, patch as any, req.ip);
    // A schedule change can re-plan the occurrence that was edited (it is regenerated under a new id).
    if (r.replaced) return res.json({ replaced: true, seriesId: r.seriesId });
    const row = await loadVisible(req, iid);
    res.json({ instance: { ...serializeInstance(row), actions: await availableActions(req.access!, row) } });
  }),
);

instancesRouter.post(
  '/:id/comments',
  ah(async (req, res) => {
    const iid = parse(id, req.params.id);
    const b = parse(z.object({ body: z.string().min(1).max(4000), kind: z.enum(['COMMENT', 'CLARIFICATION', 'BLOCKER']).default('COMMENT') }), req.body);
    const c = await addComment(req.access!, iid, b.kind, b.body);
    res.status(201).json({ comment: { id: c.id, kind: c.kind, body: c.body, author: c.author, at: c.createdAt } });
  }),
);

/** Completion evidence: only the assignee, only while the work is open. */
instancesRouter.post(
  '/:id/evidence',
  upload.single('file'),
  ah(async (req, res) => {
    const file = req.file;
    if (!file) throw badRequest('Choose a file to upload');
    try {
      const iid = parse(id, req.params.id);
      const row = await loadVisible(req, iid);
      if (row.assigneeId !== req.user!.id) throw conflict('Only the assignee can attach completion evidence');
      if (!OPEN_STATUSES.includes(row.status)) throw conflict('Evidence can only be added while the task is open');
      const a = await prisma.attachment.create({
        data: { instanceId: iid, kind: 'EVIDENCE', originalName: safeName(file.originalname), storedName: file.filename, mimeType: file.mimetype, size: file.size, uploadedById: req.user!.id },
      });
      await audit(prisma, req.user!.id, 'evidence.add', 'TaskInstance', iid, { attachmentId: a.id, name: a.originalName }, req.ip);
      res.status(201).json({ attachment: { id: a.id, originalName: a.originalName, size: a.size, kind: a.kind } });
    } catch (e) {
      fs.promises.unlink(file.path).catch(() => {});
      throw e;
    }
  }),
);

// ---- Checklist & time log ------------------------------------------------------------------------------------

instancesRouter.post(
  '/:id/checklist',
  ah(async (req, res) => {
    const iid = parse(id, req.params.id);
    const b = parse(z.object({ text: z.string().max(1000) }), req.body);
    await addChecklistItem(req.access!, iid, b.text, req.ip);
    res.status(201).json(await getWorklog(iid));
  }),
);

instancesRouter.patch(
  '/:id/checklist/:itemId',
  ah(async (req, res) => {
    const iid = parse(id, req.params.id);
    const b = parse(z.object({ text: z.string().max(1000).optional(), done: z.boolean().optional(), position: z.number().int().min(0).max(1000).optional() }), req.body);
    await updateChecklistItem(req.access!, iid, parse(id, req.params.itemId), b, req.ip);
    res.json(await getWorklog(iid));
  }),
);

instancesRouter.delete(
  '/:id/checklist/:itemId',
  ah(async (req, res) => {
    const iid = parse(id, req.params.id);
    await deleteChecklistItem(req.access!, iid, parse(id, req.params.itemId), req.ip);
    res.json(await getWorklog(iid));
  }),
);

instancesRouter.post(
  '/:id/time',
  ah(async (req, res) => {
    const iid = parse(id, req.params.id);
    const b = parse(z.object({ minutes: z.number().int(), note: z.string().max(1000).optional(), date: dateStr.optional() }), req.body);
    await logTime(req.access!, iid, b, req.ip);
    res.status(201).json(await getWorklog(iid));
  }),
);

instancesRouter.delete(
  '/:id/time/:entryId',
  ah(async (req, res) => {
    const iid = parse(id, req.params.id);
    await deleteTime(req.access!, iid, parse(id, req.params.entryId), req.ip);
    res.json(await getWorklog(iid));
  }),
);

// ---- Quick edits from table cells ----------------------------------------------------------------------------

instancesRouter.post(
  '/:id/priority',
  ah(async (req, res) => {
    const iid = parse(id, req.params.id);
    const b = parse(z.object({ priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']) }), req.body);
    const row = await setPriority(req.access!, iid, b.priority, req.ip);
    res.json({ instance: { ...serializeInstance(row), actions: await availableActions(req.access!, row) } });
  }),
);

instancesRouter.post(
  '/:id/status',
  ah(async (req, res) => {
    const iid = parse(id, req.params.id);
    const b = parse(z.object({ to: z.enum(STATUS_TARGETS), remarks: z.string().max(2000).optional() }), req.body);
    const row = await setStatus(req.access!, iid, b.to, b.remarks, req.ip);
    res.json({ instance: { ...serializeInstance(row), actions: await availableActions(req.access!, row) } });
  }),
);
