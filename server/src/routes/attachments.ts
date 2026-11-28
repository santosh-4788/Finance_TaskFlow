import fs from 'fs';
import { Router } from 'express';
import { prisma } from '../lib/db';
import { ah, notFound } from '../lib/errors';
import { id, parse } from '../lib/validate';
import { filePath } from '../lib/upload';

export const attachmentsRouter = Router();

/** Authorised download: you must be able to see the task the file belongs to. Always served as a forced download. */
attachmentsRouter.get(
  '/:id/download',
  ah(async (req, res) => {
    const a = await prisma.attachment.findUnique({ where: { id: parse(id, req.params.id) } });
    if (!a) throw notFound('File not found');
    const access = req.access!;
    let allowed = access.isSuper || a.uploadedById === req.user!.id;
    if (!allowed && a.instanceId) {
      const inst = await prisma.taskInstance.findUnique({ where: { id: a.instanceId }, include: { task: { select: { createdById: true, projectId: true } } } });
      allowed = !!inst && (await access.canViewInstance(inst));
    }
    if (!allowed && a.taskId) {
      const task = await prisma.task.findUnique({ where: { id: a.taskId }, include: { instances: { select: { assigneeId: true }, take: 500 }, assignees: true } });
      if (task) {
        allowed = access.canManageTask(task) || task.instances.some((i) => i.assigneeId === req.user!.id) || task.assignees.some((x) => x.userId === req.user!.id);
      }
    }
    if (!allowed) throw notFound('File not found');
    const p = filePath(a.storedName);
    if (!fs.existsSync(p)) throw notFound('File is missing from storage');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.download(p, a.originalName);
  }),
);
