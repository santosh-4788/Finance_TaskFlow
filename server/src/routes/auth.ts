import bcrypt from 'bcryptjs';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { authenticate } from '../auth/middleware';
import { clearCookie, createSession, destroySession, destroyUserSessions, setCookie } from '../auth/session';
import { audit } from '../lib/audit';
import { config } from '../lib/config';
import { prisma } from '../lib/db';
import { ah, badRequest, HttpError } from '../lib/errors';
import { orgTz } from '../lib/time';
import { parse, password } from '../lib/validate';

export const authRouter = Router();

const MAX_FAILS = 5;
const LOCK_MINUTES = 15;
// Pre-computed so unknown e-mails cost the same as wrong passwords (no user enumeration by timing).
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10);

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: config.isTest ? 10_000 : 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: { code: 'RATE_LIMITED', message: 'Too many sign-in attempts. Try again later.' } },
});

export async function publicUser(userId: number) {
  const u = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    select: { id: true, name: true, email: true, employeeCode: true, designation: true, role: true, canAssign: true, canAssignCrossDept: true, mustChangePassword: true, departmentId: true, teamId: true, managerId: true, department: { select: { name: true } } },
  });
  // Position in the project hierarchy: Team Manager (owns projects / manager role), Team Leader, Team Member.
  const [owns, leads, member] = await Promise.all([
    prisma.project.count({ where: { ownerId: userId, archived: false } }),
    prisma.projectMember.count({ where: { userId, role: 'LEAD', project: { archived: false } } }),
    prisma.projectMember.count({ where: { userId, role: 'MEMBER', project: { archived: false } } }),
  ]);
  const hierarchyRole = u.role !== 'EMPLOYEE' || owns ? 'TM' : leads ? 'TL' : 'TME';
  return { ...u, timezone: orgTz(), hierarchyRole, projects: { owns, leads, member } };
}

authRouter.post(
  '/login',
  loginLimiter,
  ah(async (req, res) => {
    // "email" is the sign-in name: an e-mail address, or an employee code such as 110166.
    const { email: login, password: pw } = parse(z.object({ email: z.string().trim().min(1, 'Enter your employee code or e-mail').max(200), password: z.string().min(1).max(200) }), req.body);
    const user = login.includes('@')
      ? await prisma.user.findUnique({ where: { email: login.toLowerCase() } })
      : await prisma.user.findUnique({ where: { employeeCode: login } });
    const generic = new HttpError(401, 'INVALID_CREDENTIALS', 'Incorrect employee code / e-mail or password');

    if (user?.lockedUntil && user.lockedUntil > new Date()) throw new HttpError(423, 'LOCKED', 'Account temporarily locked after repeated failed sign-ins. Try again in a few minutes.');
    const ok = await bcrypt.compare(pw, user?.passwordHash ?? DUMMY_HASH);
    if (!user || !ok || !user.isActive) {
      if (user) {
        const fails = user.failedLogins + 1;
        await prisma.user.update({ where: { id: user.id }, data: { failedLogins: fails, ...(fails >= MAX_FAILS ? { lockedUntil: new Date(Date.now() + LOCK_MINUTES * 60_000), failedLogins: 0 } : {}) } });
        await audit(prisma, user.id, 'auth.login_failed', 'User', user.id, { active: user.isActive }, req.ip);
      }
      throw generic;
    }
    await prisma.user.update({ where: { id: user.id }, data: { failedLogins: 0, lockedUntil: null, lastLoginAt: new Date() } });
    const { token, ttlMs } = await createSession(user.id, { userAgent: req.get('user-agent') ?? undefined, ip: req.ip });
    setCookie(res, token, ttlMs);
    await audit(prisma, user.id, 'auth.login', 'User', user.id, {}, req.ip);
    res.json({ user: await publicUser(user.id) });
  }),
);

authRouter.post(
  '/logout',
  ah(async (req, res) => {
    const t = req.cookies?.tf_session;
    if (t) await destroySession(t);
    clearCookie(res);
    res.json({ ok: true });
  }),
);

authRouter.get(
  '/me',
  authenticate,
  ah(async (req, res) => {
    res.json({ user: await publicUser(req.user!.id) });
  }),
);

authRouter.post(
  '/change-password',
  authenticate,
  ah(async (req, res) => {
    const body = parse(z.object({ currentPassword: z.string().min(1), newPassword: password }), req.body);
    const u = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.id } });
    if (!(await bcrypt.compare(body.currentPassword, u.passwordHash))) throw badRequest('Current password is incorrect');
    if (body.currentPassword === body.newPassword) throw badRequest('Choose a password different from the current one');
    await prisma.user.update({ where: { id: u.id }, data: { passwordHash: await bcrypt.hash(body.newPassword, 12), mustChangePassword: false } });
    await destroyUserSessions(u.id, req.sessionToken); // sign out every other device
    await audit(prisma, u.id, 'auth.change_password', 'User', u.id, {}, req.ip);
    res.json({ user: await publicUser(u.id) });
  }),
);
