import type { NextFunction, Request, Response } from 'express';
import type { Role } from '../lib/enums';
import { config } from '../lib/config';
import { forbidden, HttpError, unauthorized } from '../lib/errors';
import { Access, type Actor } from '../services/permissions';
import { COOKIE, findSession } from './session';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: Actor;
      access?: Access;
      sessionToken?: string;
      mustChangePassword?: boolean;
    }
  }
}

/**
 * CSRF defence for a cookie-session API: SameSite=Lax cookies + every state-changing request must carry a custom
 * header (browsers cannot attach one cross-site without a CORS preflight, which we only allow for our own origin)
 * + a present Origin header must be ours.
 */
export function csrfGuard(req: Request, _res: Response, next: NextFunction) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.header('x-requested-with') !== 'taskflow') return next(forbidden('Missing CSRF header'));
  const origin = req.header('origin');
  if (origin && !config.webOrigins.includes(origin) && origin !== `${req.protocol}://${req.get('host')}`) return next(forbidden('Cross-origin request blocked'));
  next();
}

export async function authenticate(req: Request, _res: Response, next: NextFunction) {
  try {
    const token = req.cookies?.[COOKIE];
    if (!token) throw unauthorized();
    const s = await findSession(token);
    if (!s || !s.user.isActive) throw unauthorized('Your session has expired. Please sign in again.');
    const u = s.user;
    req.sessionToken = token;
    req.user = { id: u.id, name: u.name, email: u.email, role: u.role, canAssign: u.canAssign, canAssignCrossDept: u.canAssignCrossDept, departmentId: u.departmentId, managerId: u.managerId };
    req.access = await new Access(req.user).init();
    req.mustChangePassword = u.mustChangePassword;
    // A forced password change blocks everything except the auth endpoints.
    if (u.mustChangePassword && !req.originalUrl.startsWith('/api/auth/')) throw new HttpError(403, 'PASSWORD_CHANGE_REQUIRED', 'You must change your password before continuing');
    next();
  } catch (e) {
    next(e);
  }
}

export const requireRole =
  (...roles: Role[]) =>
  (req: Request, _res: Response, next: NextFunction) =>
    roles.includes(req.user!.role) ? next() : next(forbidden());

/** Admin-style screens: Super Administrator only. */
export const superOnly = requireRole('SUPER_ADMIN');
/** Anyone who can supervise others (reports, team views). */
export const supervisorsOnly = (req: Request, _res: Response, next: NextFunction) =>
  req.user!.role !== 'EMPLOYEE' || req.user!.canAssign ? next() : next(forbidden());
