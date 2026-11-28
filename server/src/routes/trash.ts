import { Router } from 'express';
import { ah } from '../lib/errors';
import { id, parse } from '../lib/validate';
import { listDeleted, restoreProject, restoreTask } from '../services/trash';

/** Deleted items (soft-deleted tasks and projects) and restore. */
export const trashRouter = Router();

trashRouter.get('/', ah(async (req, res) => res.json(await listDeleted(req.access!))));
trashRouter.post('/tasks/:id/restore', ah(async (req, res) => res.json(await restoreTask(req.access!, parse(id, req.params.id), req.ip))));
trashRouter.post('/projects/:id/restore', ah(async (req, res) => res.json(await restoreProject(req.access!, parse(id, req.params.id), req.ip))));
