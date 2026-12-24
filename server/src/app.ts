import fs from 'fs';
import path from 'path';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import multer from 'multer';
import { Prisma } from '@prisma/client';
import { authenticate, csrfGuard } from './auth/middleware';
import { hideConfidentialAccounts } from './services/hiddenAccounts';
import { config } from './lib/config';
import { HttpError } from './lib/errors';
import { attachmentsRouter } from './routes/attachments';
import { authRouter } from './routes/auth';
import { chatRouter } from './routes/chat';
import { adminRouter, dashboardRouter, reportsRouter, settingsRouter } from './routes/insights';
import { instancesRouter } from './routes/instances';
import { notificationsRouter } from './routes/notifications';
import { orgRouter } from './routes/org';
import { projectsRouter } from './routes/projects';
import { trashRouter } from './routes/trash';
import { seriesRouter } from './routes/series';
import { tasksRouter } from './routes/tasks';
import { usersRouter } from './routes/users';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  if (process.env.TRUST_PROXY) app.set('trust proxy', Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY);

  // HTTPS-only directives (HSTS, upgrade-insecure-requests) would break an HTTP intranet deployment, so they follow COOKIE_SECURE.
  app.use(
    helmet({
      hsts: config.cookieSecure,
      contentSecurityPolicy: { directives: { ...helmet.contentSecurityPolicy.getDefaultDirectives(), 'upgrade-insecure-requests': config.cookieSecure ? [] : null } },
      crossOriginResourcePolicy: { policy: 'same-site' },
    }),
  );
  app.use(cors({ origin: config.webOrigins, credentials: true }));
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());

  app.get('/api/health', (_req, res) => res.json({ ok: true }));

  app.use('/api', csrfGuard);
  app.use('/api/auth', authRouter);

  // Everything below requires a valid session.
  app.use('/api', authenticate, hideConfidentialAccounts);
  app.use('/api/users', usersRouter);
  app.use('/api/org', orgRouter);
  app.use('/api/tasks', tasksRouter);
  app.use('/api/projects', projectsRouter);
  app.use('/api/trash', trashRouter);
  app.use('/api/instances', instancesRouter);
  app.use('/api/series', seriesRouter);
  app.use('/api/attachments', attachmentsRouter);
  app.use('/api/notifications', notificationsRouter);
  app.use('/api/chat', chatRouter);
  app.use('/api/dashboard', dashboardRouter);
  app.use('/api/reports', reportsRouter);
  app.use('/api/settings', settingsRouter);
  app.use('/api/admin', adminRouter);
  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'NOT_FOUND', 'Unknown API endpoint')));

  // Production: the API also serves the built web app (single deployable).
  const webDist = path.resolve(__dirname, '..', '..', 'web', 'dist');
  if (fs.existsSync(webDist)) {
    app.use(express.static(webDist, { index: false, maxAge: '1h' }));
    app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(path.join(webDist, 'index.html')));
  }

  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
    if (err instanceof multer.MulterError) {
      const tooBig = err.code === 'LIMIT_FILE_SIZE';
      return res.status(tooBig ? 413 : 400).json({ error: { code: tooBig ? 'FILE_TOO_LARGE' : 'UPLOAD_ERROR', message: tooBig ? `File is larger than ${config.MAX_UPLOAD_MB} MB` : err.message } });
    }
    if (err instanceof Prisma.PrismaClientKnownRequestError) {
      if (err.code === 'P2002') return res.status(409).json({ error: { code: 'CONFLICT', message: 'That record already exists' } });
      if (err.code === 'P2025') return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Not found' } });
    }
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: { code: 'BAD_JSON', message: 'Malformed JSON body' } });
    if (typeof err?.status === 'number' && err.status < 500) return res.status(err.status).json({ error: { code: 'BAD_REQUEST', message: err.message } });
    console.error('[error]', err);
    res.status(500).json({ error: { code: 'INTERNAL', message: config.isProd ? 'Something went wrong' : String(err?.message ?? err) } });
  });
  return app;
}
