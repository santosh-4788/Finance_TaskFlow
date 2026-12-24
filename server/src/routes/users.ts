import bcrypt from 'bcryptjs';
import { Router } from 'express';
import type { Prisma } from '@prisma/client';
import type { Role } from '../lib/enums';
import { z } from 'zod';
import { destroyUserSessions } from '../auth/session';
import { superOnly } from '../auth/middleware';
import { audit } from '../lib/audit';
import { prisma, type Tx, ci } from '../lib/db';
import { ah, badRequest, conflict, forbidden, HttpError, notFound } from '../lib/errors';
import { cleanText } from '../lib/html';
import { id, optId, parse, password } from '../lib/validate';
import { ancestorIds, buildTree, descendantIds, wouldCreateCycle } from '../services/hierarchy';
import { isHiddenFrom } from '../services/hiddenAccounts';
import { kick } from '../services/chat/hub';
import { chatUserIds, setChatAccess } from '../services/chatAccess';
import { config } from '../lib/config';
import { notify } from '../services/notifications';
import { OPEN_STATUSES } from '../services/workflow';

export const usersRouter = Router();

// A confidential administrator account cannot be looked up, edited, reset or deactivated by anyone else.
usersRouter.param('id', (req, _res, next, raw) => {
  isHiddenFrom(Number(raw), req.user!.id).then((h) => next(h ? notFound('User not found') : undefined), next);
});

const userSelect = {
  id: true, name: true, email: true, role: true, isActive: true, departmentId: true, teamId: true, managerId: true,
  canAssign: true, canAssignCrossDept: true, mustChangePassword: true, lastLoginAt: true, createdAt: true, employeeCode: true, designation: true,
  department: { select: { id: true, name: true } }, team: { select: { id: true, name: true } }, manager: { select: { id: true, name: true } },
} satisfies Prisma.UserSelect;

const roleEnum = z.enum(['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'EMPLOYEE']);

/** People you may see: super admin = everyone; others = themselves + their reporting subtree. */
usersRouter.get(
  '/',
  ah(async (req, res) => {
    const a = req.access!;
    const q = parse(z.object({ q: z.string().max(100).optional(), departmentId: id.optional(), active: z.enum(['true', 'false']).optional(), team: z.enum(['true']).optional() }), req.query);
    const where: Prisma.UserWhereInput = {};
    if (!a.isSuper || q.team) {
      const ids = [...(await a.descendants())];
      where.id = { in: q.team ? ids : [a.actor.id, ...ids] };
    }
    if (q.q) where.OR = [{ name: { contains: q.q, ...ci } }, { email: { contains: q.q, ...ci } }, { employeeCode: { contains: q.q } }];
    if (q.departmentId) where.departmentId = q.departmentId;
    if (q.active) where.isActive = q.active === 'true';
    const users = await prisma.user.findMany({ where, select: userSelect, orderBy: { name: 'asc' }, take: 1000 });
    if (!a.isSuper || !config.chatEnabled) return res.json({ users });
    const chat = await chatUserIds();
    res.json({ users: users.map((u) => ({ ...u, canChat: chat.has(u.id) })) });
  }),
);

// ?projectId= narrows to the people this user may assign inside that project (owner: whole team; lead: their Team Members + self).
usersRouter.get('/assignable', ah(async (req, res) => {
  const pid = req.query.projectId ? parse(id, req.query.projectId) : null;
  res.json({ users: pid ? await req.access!.assignableInProject(pid) : await req.access!.assignableUsers() });
}));

usersRouter.get(
  '/hierarchy',
  ah(async (req, res) => {
    const a = req.access!;
    const all = await prisma.user.findMany({ select: { id: true, name: true, email: true, role: true, isActive: true, departmentId: true, managerId: true }, orderBy: { name: 'asc' } });
    // T1 = Team Manager (manager / admin role, or owns a project), T2 = Team Leader (leads a project), T3 = Team Member.
    const [owners, leads] = await Promise.all([
      prisma.project.findMany({ select: { ownerId: true } }),
      prisma.projectMember.findMany({ where: { role: 'LEAD' }, select: { userId: true } }),
    ]);
    const ownerIds = new Set(owners.map((p) => p.ownerId));
    const leadIds = new Set(leads.map((l) => l.userId));
    const levelOf = (u: { id: number; role: string }) => (u.role !== 'EMPLOYEE' || ownerIds.has(u.id) ? 'T1' : leadIds.has(u.id) ? 'T2' : 'T3');
    const level = new Map(all.map((u) => [u.id, levelOf(u)]));
    type Node = ReturnType<typeof buildTree>[number] & { level?: string; children: Node[] };
    // Each Team Manager lists their Team Leaders first, then Team Members.
    const decorate = (nodes: Node[]): Node[] =>
      nodes
        .map((n) => ({ ...n, level: level.get(n.id), children: decorate(n.children) }))
        .sort((x, y) => (x.level ?? '').localeCompare(y.level ?? '') || x.name.localeCompare(y.name));
    // Project-wise hierarchy: levels are per project - the same person can lead one project (T2) and be a member (T3)
    // under another Team Leader elsewhere. Super admin: every project; others: the projects they own or lead.
    const projectRows = await prisma.project.findMany({
      where: { archived: false, ...(a.isSuper ? {} : { id: { in: a.managedProjectIds() } }) },
      select: { id: true, name: true, icon: true, color: true, owner: { select: { id: true, name: true } }, members: { select: { role: true, user: { select: { id: true, name: true, isActive: true } } } } },
      orderBy: { name: 'asc' },
    });
    const byName = (x: { name: string }, y: { name: string }) => x.name.localeCompare(y.name);
    const projects = projectRows.map((p) => ({
      id: p.id, name: p.name, icon: p.icon, color: p.color, owner: p.owner,
      leads: p.members.filter((m) => m.role === 'LEAD' && m.user.isActive).map((m) => ({ id: m.user.id, name: m.user.name })).sort(byName),
      members: p.members.filter((m) => m.role === 'MEMBER' && m.user.isActive).map((m) => ({ id: m.user.id, name: m.user.name })).sort(byName),
    }));
    if (a.isSuper) return res.json({ tree: decorate(buildTree(all)), projects });
    const allowed = new Set([a.actor.id, ...(await a.descendants())]);
    const sub = all.filter((u) => allowed.has(u.id)).map((u) => (u.id === a.actor.id ? { ...u, managerId: null } : u));
    res.json({ tree: decorate(buildTree(sub)), projects });
  }),
);

// ---- Super-admin user management ---------------------------------------------------------------------------

const userBody = z.object({
  name: z.string().trim().min(1).max(100),
  email: z.string().email().max(200),
  role: roleEnum,
  departmentId: optId,
  teamId: optId,
  managerId: optId,
  canAssign: z.boolean().optional(),
  canAssignCrossDept: z.boolean().optional(),
  canChat: z.boolean().optional(),
  employeeCode: z.string().trim().regex(/^[A-Za-z0-9_-]{1,30}$/, 'Employee code: letters, digits, - or _ only').nullable().optional(),
  designation: z.string().trim().max(100).nullable().optional(),
});

/** Validate that `managerId` is a legal reporting manager for `userId` (null userId = new user). */
async function checkManager(tx: Tx, role: Role, managerId: number | null | undefined, userId: number | null) {
  if (role === 'SUPER_ADMIN' && managerId) throw badRequest('A Super Administrator sits at the top and has no reporting manager');
  if (!managerId) return;
  const m = await tx.user.findUnique({ where: { id: managerId } });
  if (!m || !m.isActive) throw badRequest('Reporting manager must be an active user');
  if (m.role === 'EMPLOYEE') throw badRequest('Employees cannot be reporting managers. Give the person the Manager or Administrator role first.');
  if (userId && (await wouldCreateCycle(tx, userId, managerId))) throw badRequest('That would create a circular reporting relationship');
}

async function checkOrgRefs(tx: Tx, b: { departmentId?: number | null; teamId?: number | null }) {
  if (b.departmentId && !(await tx.department.findUnique({ where: { id: b.departmentId } }))) throw badRequest('Unknown department');
  if (b.teamId) {
    const t = await tx.team.findUnique({ where: { id: b.teamId } });
    if (!t) throw badRequest('Unknown team');
    if (b.departmentId && t.departmentId !== b.departmentId) throw badRequest('That team belongs to a different department');
  }
}

usersRouter.post(
  '/',
  superOnly,
  ah(async (req, res) => {
    const b = parse(userBody.extend({ password, mustChangePassword: z.boolean().optional() }), req.body);
    const email = b.email.toLowerCase();
    if (await prisma.user.findUnique({ where: { email } })) throw conflict('A user with that e-mail already exists');
    if (b.employeeCode && (await prisma.user.findUnique({ where: { employeeCode: b.employeeCode } }))) throw conflict('A user with that employee code already exists');
    const created = await prisma.$transaction(async (tx) => {
      await checkManager(tx, b.role, b.managerId, null);
      await checkOrgRefs(tx, b);
      const u = await tx.user.create({
        data: {
          name: cleanText(b.name), email, role: b.role, passwordHash: await bcrypt.hash(b.password, 12), departmentId: b.departmentId ?? null, teamId: b.teamId ?? null,
          managerId: b.managerId ?? null, canAssign: b.canAssign ?? false, canAssignCrossDept: b.canAssignCrossDept ?? false, mustChangePassword: b.mustChangePassword ?? true,
          employeeCode: b.employeeCode || null, designation: b.designation ? cleanText(b.designation) : null,
        },
        select: userSelect,
      });
      if (b.canChat) await setChatAccess(tx, u.id, true, req.user!.id);
      await audit(tx, req.user!.id, 'user.create', 'User', u.id, { email, role: b.role, managerId: b.managerId ?? null, canChat: !!b.canChat }, req.ip);
      return u;
    });
    res.status(201).json({ user: created });
  }),
);

/** What would change if `userId` got a different manager? Shown before the admin confirms. */
async function managerChangeImpact(tx: Tx, userId: number) {
  const subtree = [userId, ...(await descendantIds(tx, userId))];
  const oldChain = await ancestorIds(tx, userId);
  const [openTasks, awaitingOldChain, directReports] = await Promise.all([
    tx.taskInstance.count({ where: { assigneeId: { in: subtree }, status: { in: [...OPEN_STATUSES, 'PENDING_REVIEW'] } } }),
    tx.taskInstance.count({ where: { assigneeId: { in: subtree }, status: 'PENDING_REVIEW', task: { createdById: { notIn: [userId, ...subtree] } } } }),
    tx.user.count({ where: { managerId: userId, isActive: true } }),
  ]);
  return { openTasks, pendingReviews: awaitingOldChain, directReports, previousManagers: oldChain.length };
}

usersRouter.get(
  '/:id/impact',
  superOnly,
  ah(async (req, res) => {
    const uid = parse(id, req.params.id);
    if (!(await prisma.user.findUnique({ where: { id: uid } }))) throw notFound('User not found');
    res.json({ impact: await managerChangeImpact(prisma, uid) });
  }),
);

usersRouter.patch(
  '/:id',
  superOnly,
  ah(async (req, res) => {
    const uid = parse(id, req.params.id);
    const b = parse(userBody.partial().extend({ confirmManagerChange: z.boolean().optional() }), req.body);
    const out = await prisma.$transaction(async (tx) => {
      const cur = await tx.user.findUnique({ where: { id: uid } });
      if (!cur) throw notFound('User not found');
      const role = b.role ?? cur.role;
      if (uid === req.user!.id && b.role && b.role !== 'SUPER_ADMIN') throw badRequest('You cannot remove your own Super Administrator role');
      const managerChanging = b.managerId !== undefined && b.managerId !== cur.managerId;
      const newManager = b.managerId !== undefined ? b.managerId : cur.managerId;
      await checkManager(tx, role, newManager, uid);
      await checkOrgRefs(tx, { departmentId: b.departmentId !== undefined ? b.departmentId : cur.departmentId, teamId: b.teamId !== undefined ? b.teamId : cur.teamId });
      // A role downgrade that would leave the person managing others is refused (invalid hierarchy).
      if (role === 'EMPLOYEE' && cur.role !== 'EMPLOYEE' && (await tx.user.count({ where: { managerId: uid, isActive: true } })))
        throw badRequest('This person still has direct reports. Move them to another manager before making them an Employee.');
      let impact: Awaited<ReturnType<typeof managerChangeImpact>> | undefined;
      if (managerChanging) {
        impact = await managerChangeImpact(tx, uid);
        if (impact.openTasks > 0 && !b.confirmManagerChange)
          throw new HttpError(409, 'CONFIRM_REQUIRED', `Changing the manager affects ${impact.openTasks} open task(s). Review the impact and confirm.`, { impact });
      }
      if (b.email && b.email.toLowerCase() !== cur.email && (await tx.user.findUnique({ where: { email: b.email.toLowerCase() } }))) throw conflict('A user with that e-mail already exists');
      if (b.employeeCode && b.employeeCode !== cur.employeeCode && (await tx.user.findUnique({ where: { employeeCode: b.employeeCode } }))) throw conflict('A user with that employee code already exists');
      const { confirmManagerChange: _c, ...fields } = b;
      const data: Prisma.UserUncheckedUpdateInput = {
        ...(fields.name !== undefined ? { name: cleanText(fields.name) } : {}),
        ...(fields.email !== undefined ? { email: fields.email.toLowerCase() } : {}),
        ...(fields.role !== undefined ? { role: fields.role } : {}),
        ...(fields.departmentId !== undefined ? { departmentId: fields.departmentId } : {}),
        ...(fields.teamId !== undefined ? { teamId: fields.teamId } : {}),
        ...(fields.managerId !== undefined ? { managerId: fields.managerId } : {}),
        ...(fields.canAssign !== undefined ? { canAssign: fields.canAssign } : {}),
        ...(fields.canAssignCrossDept !== undefined ? { canAssignCrossDept: fields.canAssignCrossDept } : {}),
        ...(fields.employeeCode !== undefined ? { employeeCode: fields.employeeCode || null } : {}),
        ...(fields.designation !== undefined ? { designation: fields.designation ? cleanText(fields.designation) : null } : {}),
      };
      const updated = await tx.user.update({ where: { id: uid }, data, select: userSelect });
      if (b.canChat !== undefined) await setChatAccess(tx, uid, b.canChat, req.user!.id);
      await audit(tx, req.user!.id, managerChanging ? 'user.change_manager' : 'user.update', 'User', uid, { changes: fields, from: { managerId: cur.managerId, role: cur.role }, impact }, req.ip);
      return updated;
    });
    if (b.canChat === false) kick(uid);
    res.json({ user: out });
  }),
);

usersRouter.post(
  '/:id/reset-password',
  superOnly,
  ah(async (req, res) => {
    const uid = parse(id, req.params.id);
    const { password: pw } = parse(z.object({ password }), req.body);
    if (!(await prisma.user.findUnique({ where: { id: uid } }))) throw notFound('User not found');
    await prisma.user.update({ where: { id: uid }, data: { passwordHash: await bcrypt.hash(pw, 12), mustChangePassword: true, failedLogins: 0, lockedUntil: null } });
    await destroyUserSessions(uid);
    await audit(prisma, req.user!.id, 'user.reset_password', 'User', uid, {}, req.ip);
    res.json({ ok: true });
  }),
);

/**
 * Deactivate (never delete) a user. Because history must be preserved and hierarchy must stay valid, the admin
 * must say what happens to (a) the person's direct reports and (b) their open work.
 */
usersRouter.post(
  '/:id/deactivate',
  superOnly,
  ah(async (req, res) => {
    const uid = parse(id, req.params.id);
    const b = parse(
      z.object({ openTasks: z.enum(['KEEP', 'REASSIGN', 'CANCEL']).default('KEEP'), reassignToId: id.optional(), newManagerForReports: id.optional() }),
      req.body,
    );
    if (uid === req.user!.id) throw badRequest('You cannot deactivate your own account');
    const result = await prisma.$transaction(async (tx) => {
      const u = await tx.user.findUnique({ where: { id: uid } });
      if (!u) throw notFound('User not found');
      if (!u.isActive) throw conflict('User is already inactive');
      const reports = await tx.user.findMany({ where: { managerId: uid, isActive: true }, select: { id: true } });
      if (reports.length) {
        if (!b.newManagerForReports) throw new HttpError(409, 'REPORTS_NEED_MANAGER', `${u.name} has ${reports.length} direct report(s). Choose a new manager for them.`, { reports: reports.length });
        await checkManager(tx, 'MANAGER', b.newManagerForReports, null);
        if (b.newManagerForReports === uid || (await descendantIds(tx, uid)).includes(b.newManagerForReports)) throw badRequest('The new manager cannot be someone who reports to this user');
        await tx.user.updateMany({ where: { managerId: uid }, data: { managerId: b.newManagerForReports } });
      }
      const open = await tx.taskInstance.findMany({ where: { assigneeId: uid, status: { in: OPEN_STATUSES } }, select: { id: true, seriesId: true, scheduledDate: true, title: true } });
      let moved = 0, cancelled = 0;
      if (b.openTasks === 'REASSIGN') {
        if (!b.reassignToId) throw badRequest('Choose who takes over the open tasks');
        const to = await tx.user.findUnique({ where: { id: b.reassignToId } });
        if (!to || !to.isActive || to.id === uid) throw badRequest('Choose an active user to take over');
        for (const i of open) {
          const clash = i.seriesId && (await tx.taskInstance.findFirst({ where: { seriesId: i.seriesId, scheduledDate: i.scheduledDate, assigneeId: to.id } }));
          if (clash) {
            await tx.taskInstance.update({ where: { id: i.id }, data: { status: 'CANCELLED' } });
            await tx.statusHistory.create({ data: { instanceId: i.id, fromStatus: 'ASSIGNED', toStatus: 'CANCELLED', actorId: req.user!.id, remarks: 'Assignee deactivated; duplicate of existing occurrence' } });
            continue;
          }
          await tx.taskInstance.update({ where: { id: i.id }, data: { assigneeId: to.id, status: 'ASSIGNED', startedAt: null } });
          await tx.reassignment.create({ data: { instanceId: i.id, fromUserId: uid, toUserId: to.id, byUserId: req.user!.id, reason: 'Previous assignee deactivated' } });
          await tx.statusHistory.create({ data: { instanceId: i.id, fromStatus: 'ASSIGNED', toStatus: 'ASSIGNED', actorId: req.user!.id, remarks: `Reassigned to ${to.name} (assignee deactivated)` } });
          moved++;
        }
        // keep recurring series pointing at the new person so future occurrences continue
        const mine = await tx.taskAssignee.findMany({ where: { userId: uid }, select: { taskId: true } });
        for (const m of mine) {
          const has = await tx.taskAssignee.findUnique({ where: { taskId_userId: { taskId: m.taskId, userId: to.id } } });
          await tx.taskAssignee.delete({ where: { taskId_userId: { taskId: m.taskId, userId: uid } } });
          if (!has) await tx.taskAssignee.create({ data: { taskId: m.taskId, userId: to.id } });
        }
        if (moved) await notify(tx, [{ userId: to.id, type: 'REASSIGNED', dedupeKey: `deactivate-handover:${uid}`, title: `${moved} task(s) handed over to you`, body: `${u.name} was deactivated; their open tasks are now yours.` }]);
      } else if (b.openTasks === 'CANCEL') {
        for (const i of open) {
          await tx.taskInstance.update({ where: { id: i.id }, data: { status: 'CANCELLED' } });
          await tx.statusHistory.create({ data: { instanceId: i.id, fromStatus: 'ASSIGNED', toStatus: 'CANCELLED', actorId: req.user!.id, remarks: 'Assignee deactivated' } });
          cancelled++;
        }
      }
      await tx.user.update({ where: { id: uid }, data: { isActive: false } });
      await tx.session.deleteMany({ where: { userId: uid } });
      await audit(tx, req.user!.id, 'user.deactivate', 'User', uid, { openTasks: b.openTasks, moved, cancelled, reportsMovedTo: reports.length ? b.newManagerForReports : null }, req.ip);
      return { moved, cancelled, reportsMoved: reports.length };
    });
    res.json({ ok: true, ...result });
  }),
);

usersRouter.post(
  '/:id/activate',
  superOnly,
  ah(async (req, res) => {
    const uid = parse(id, req.params.id);
    const u = await prisma.user.findUnique({ where: { id: uid } });
    if (!u) throw notFound('User not found');
    await prisma.user.update({ where: { id: uid }, data: { isActive: true, failedLogins: 0, lockedUntil: null } });
    await audit(prisma, req.user!.id, 'user.activate', 'User', uid, {}, req.ip);
    res.json({ ok: true });
  }),
);

usersRouter.get(
  '/:id',
  ah(async (req, res) => {
    const uid = parse(id, req.params.id);
    if (!(await req.access!.canSeeUser(uid))) throw forbidden('You cannot view that user');
    const u = await prisma.user.findUnique({ where: { id: uid }, select: userSelect });
    if (!u) throw notFound('User not found');
    res.json({ user: u });
  }),
);
