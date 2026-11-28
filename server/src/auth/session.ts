import crypto from 'crypto';
import type { Response } from 'express';
import { config } from '../lib/config';
import { prisma } from '../lib/db';

export const COOKIE = 'tf_session';

/** Only a keyed hash of the token is stored, so a database leak does not yield usable session cookies. */
const hashToken = (token: string) => crypto.createHmac('sha256', config.SESSION_SECRET).update(token).digest('hex');

export async function createSession(userId: number, meta: { userAgent?: string; ip?: string }) {
  const token = crypto.randomBytes(32).toString('base64url');
  const ttlMs = config.SESSION_TTL_HOURS * 3600 * 1000;
  await prisma.session.create({
    data: { id: hashToken(token), userId, expiresAt: new Date(Date.now() + ttlMs), userAgent: meta.userAgent?.slice(0, 200), ip: meta.ip },
  });
  return { token, ttlMs };
}

export function setCookie(res: Response, token: string, ttlMs: number) {
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: config.cookieSecure, maxAge: ttlMs, path: '/' });
}
export const clearCookie = (res: Response) => res.clearCookie(COOKIE, { httpOnly: true, sameSite: 'lax', secure: config.cookieSecure, path: '/' });

export async function findSession(token: string) {
  const s = await prisma.session.findUnique({ where: { id: hashToken(token) }, include: { user: true } });
  if (!s) return null;
  if (s.expiresAt < new Date()) {
    await prisma.session.delete({ where: { id: s.id } }).catch(() => {});
    return null;
  }
  return s;
}

export const destroySession = (token: string) => prisma.session.deleteMany({ where: { id: hashToken(token) } });
export const destroyUserSessions = (userId: number, exceptToken?: string) =>
  prisma.session.deleteMany({ where: { userId, ...(exceptToken ? { id: { not: hashToken(exceptToken) } } : {}) } });
