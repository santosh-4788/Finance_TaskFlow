import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/db';
import { ah } from '../lib/errors';
import { id, parse } from '../lib/validate';

export const notificationsRouter = Router();

notificationsRouter.get(
  '/',
  ah(async (req, res) => {
    const q = parse(z.object({ unread: z.enum(['true', 'false']).optional(), limit: z.coerce.number().int().min(1).max(100).default(30) }), req.query);
    // Hide notifications about deleted tasks (their work items are soft-deleted).
    const where = { userId: req.user!.id, OR: [{ instanceId: null }, { instance: { isActive: true } }], ...(q.unread === 'true' ? { readAt: null } : {}) };
    const [items, unread] = await Promise.all([
      prisma.notification.findMany({ where, orderBy: { id: 'desc' }, take: q.limit, select: { id: true, type: true, title: true, body: true, instanceId: true, readAt: true, createdAt: true, dedupeKey: true } }),
      prisma.notification.count({ where: { userId: req.user!.id, readAt: null } }),
    ]);
    // Chat alerts keep the page they open in dedupeKey ("chat:/chat?c=...#unique").
    res.json({ items: items.map(({ dedupeKey, ...n }) => ({ ...n, link: dedupeKey?.startsWith('chat:') ? dedupeKey.slice(5).split('#')[0] : null })), unread });
  }),
);

notificationsRouter.get('/count', ah(async (req, res) => res.json({ unread: await prisma.notification.count({ where: { userId: req.user!.id, readAt: null } }) })));

notificationsRouter.post(
  '/read-all',
  ah(async (req, res) => {
    const r = await prisma.notification.updateMany({ where: { userId: req.user!.id, readAt: null }, data: { readAt: new Date() } });
    res.json({ updated: r.count });
  }),
);

notificationsRouter.post(
  '/:id/read',
  ah(async (req, res) => {
    // scoped by userId: you can only ever mark your own notifications
    const r = await prisma.notification.updateMany({ where: { id: parse(id, req.params.id), userId: req.user!.id, readAt: null }, data: { readAt: new Date() } });
    res.json({ updated: r.count });
  }),
);
