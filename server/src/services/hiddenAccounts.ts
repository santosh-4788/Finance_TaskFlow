/**
 * Confidential administrator accounts (config `HIDDEN_ACCOUNTS`). Nobody but the account holder may see them:
 *  - user lists, people pickers, the hierarchy tree and project teams drop them;
 *  - anywhere else their name / e-mail would appear (task "assigned by", history, audit log, notification text)
 *    it reads "Administrator".
 * Done once, on every API response, so no screen can leak the account by forgetting a filter.
 */
import type { NextFunction, Request, Response } from 'express';
import { config } from '../lib/config';
import { prisma } from '../lib/db';
import { chatUserIds } from './chatAccess';

export interface HiddenUser { id: number; name: string; email: string }
const MASK = 'Administrator';
let cache: { at: number; users: HiddenUser[] } | null = null;

export async function hiddenUsers(): Promise<HiddenUser[]> {
  if (!config.hiddenAccounts.length) return [];
  if (cache && Date.now() - cache.at < 60_000) return cache.users;
  const users = await prisma.user.findMany({ where: { email: { in: config.hiddenAccounts } }, select: { id: true, name: true, email: true } });
  cache = { at: Date.now(), users };
  return users;
}

/** Is `userId` a hidden account that `viewerId` must not see? */
export async function isHiddenFrom(userId: number, viewerId: number): Promise<boolean> {
  if (userId === viewerId) return false;
  return (await hiddenUsers()).some((h) => h.id === userId);
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function scrubber(hidden: HiddenUser[]) {
  const ids = new Set(hidden.map((h) => h.id));
  const emails = new Set(hidden.map((h) => h.email.toLowerCase()));
  const names = new Set(hidden.map((h) => h.name));
  const text = new RegExp(hidden.flatMap((h) => [h.email, h.name]).filter(Boolean).map(escape).join('|'), 'gi');
  /** A person record of a hidden account: { id, name, email? } or a wrapper { user: {...} }. */
  const isHiddenPerson = (o: any): boolean =>
    !!o && typeof o === 'object' && !Array.isArray(o) &&
    ((typeof o.email === 'string' && emails.has(o.email.toLowerCase())) || (ids.has(o.id) && names.has(o.name)) || (o.user && isHiddenPerson(o.user)));
  const walk = (v: any): any => {
    if (typeof v === 'string') return v.replace(text, MASK);
    if (Array.isArray(v)) return v.filter((x) => !isHiddenPerson(x)).map(walk);
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      const out: any = {};
      for (const [k, x] of Object.entries(v)) {
        if (k === 'email' && typeof x === 'string' && emails.has(x.toLowerCase())) continue;
        out[k] = walk(x);
      }
      return out;
    }
    return v;
  };
  return walk;
}

/** Express middleware (after authenticate): scrub hidden accounts out of every JSON / text response. */
export async function hideConfidentialAccounts(req: Request, res: Response, next: NextFunction) {
  try {
    let hidden = (await hiddenUsers()).filter((h) => h.id !== req.user?.id);
    // In chat, one who was given chat appears by name to the people they write to (never in search: see routes/chat.ts).
    if (hidden.length && req.path.startsWith('/chat/')) { const withChat = await chatUserIds(); hidden = hidden.filter((h) => !withChat.has(h.id)); }
    if (!hidden.length) return next();
    const walk = scrubber(hidden);
    const json = res.json.bind(res);
    res.json = (body: any) => json(walk(JSON.parse(JSON.stringify(body ?? null))));
    const send = res.send.bind(res);
    res.send = (body: any) => send(typeof body === 'string' ? walk(body) : body);
    next();
  } catch (e) {
    next(e);
  }
}
