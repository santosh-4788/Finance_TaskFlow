import { Router } from 'express';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../lib/db';
import { ah, notFound } from '../lib/errors';
import { taskCode } from '../lib/ids';
import { todayISO } from '../lib/time';
import { id, parse } from '../lib/validate';
import { ruleOf } from '../services/occurrences';
import { describeRule } from '../services/recurrence';
import { endSeries, loadManagedSeries, pauseSeries, reassignSeries, resumeSeries } from '../services/series';
import { OPEN_STATUSES } from '../services/workflow';

export const seriesRouter = Router();

const include = {
  task: { select: { id: true, title: true, priority: true, createdBy: { select: { id: true, name: true } }, department: { select: { name: true } }, assignees: { select: { user: { select: { id: true, name: true } } } } } },
} satisfies Prisma.RecurrenceSeriesInclude;

async function visibleSeriesWhere(req: import('express').Request): Promise<Prisma.RecurrenceSeriesWhereInput> {
  const a = req.access!;
  const base: Prisma.RecurrenceSeriesWhereInput = { task: { state: 'ACTIVE' } };
  if (a.isSuper) return base;
  return { AND: [base, { task: { OR: [{ createdById: a.actor.id }, { assignees: { some: { userId: a.actor.id } } }, ...a.hierarchyTaskWhere()] } }] };
}

type SeriesRow = Prisma.Result<typeof prisma.recurrenceSeries, { include: typeof include }, 'findFirstOrThrow'>;
interface SeriesStats { total: number; done: number; overdue: number; next: string | null }

/** Occurrence stats for many series in four grouped queries (not four queries per series). */
async function statsFor(ids: number[]): Promise<Map<number, SeriesStats>> {
  const out = new Map<number, SeriesStats>(ids.map((i) => [i, { total: 0, done: 0, overdue: 0, next: null }]));
  if (!ids.length) return out;
  const seriesId = { in: ids };
  const [total, done, overdue, next] = await Promise.all([
    prisma.taskInstance.groupBy({ by: ['seriesId'], _count: { _all: true }, where: { seriesId, status: { notIn: ['CANCELLED', 'SKIPPED'] } } }),
    prisma.taskInstance.groupBy({ by: ['seriesId'], _count: { _all: true }, where: { seriesId, status: { in: ['PENDING_REVIEW', 'COMPLETED', 'APPROVED', 'DISPOSED'] } } }),
    prisma.taskInstance.groupBy({ by: ['seriesId'], _count: { _all: true }, where: { seriesId, status: { in: OPEN_STATUSES }, dueAt: { lt: new Date() } } }),
    prisma.taskInstance.groupBy({ by: ['seriesId'], _min: { scheduledDate: true }, where: { seriesId, status: { in: OPEN_STATUSES }, scheduledDate: { gte: todayISO() } } }),
  ]);
  for (const r of total) out.get(r.seriesId!)!.total = r._count._all;
  for (const r of done) out.get(r.seriesId!)!.done = r._count._all;
  for (const r of overdue) out.get(r.seriesId!)!.overdue = r._count._all;
  for (const r of next) out.get(r.seriesId!)!.next = r._min.scheduledDate ?? null;
  return out;
}

async function decorateAll(rows: SeriesRow[]) {
  const stats = await statsFor(rows.map((r) => r.id));
  return rows.map((r) => decorate(r, stats.get(r.id)!));
}

function decorate(s: SeriesRow, st: SeriesStats, canManage?: boolean) {
  const { total, done, overdue } = st;
  const next = st.next ? { scheduledDate: st.next } : null;
  return {
    id: s.id, taskId: s.taskId, taskCode: taskCode(s.taskId), title: s.task.title, priority: s.task.priority, createdBy: s.task.createdBy, department: s.task.department?.name ?? null,
    assignees: s.task.assignees.map((a) => a.user), frequency: s.frequency, description: describeRule(ruleOf(s)), startDate: s.startDate, endDate: s.endDate,
    maxOccurrences: s.maxOccurrences, startTime: s.startTime, endTime: s.endTime, status: s.status, generatedThrough: s.generatedThrough,
    stats: { total, done, overdue, compliance: total ? Math.round((done / total) * 100) : null, nextDate: next?.scheduledDate ?? null },
    ...(canManage !== undefined ? { canManage } : {}),
  };
}

seriesRouter.get(
  '/',
  ah(async (req, res) => {
    const q = parse(z.object({ status: z.enum(['ACTIVE', 'PAUSED', 'ENDED']).optional() }), req.query);
    const rows = await prisma.recurrenceSeries.findMany({ where: { AND: [await visibleSeriesWhere(req), q.status ? { status: q.status } : {}] }, include, orderBy: { id: 'desc' }, take: 200 });
    res.json({ series: await decorateAll(rows) });
  }),
);

seriesRouter.get(
  '/:id',
  ah(async (req, res) => {
    const sid = parse(id, req.params.id);
    const row = await prisma.recurrenceSeries.findFirst({ where: { AND: [{ id: sid }, await visibleSeriesWhere(req)] }, include });
    if (!row) throw notFound('Recurring task not found');
    let canManage = false;
    try {
      await prisma.$transaction((tx) => loadManagedSeries(tx, req.access!, sid));
      canManage = true;
    } catch { /* view only */ }
    res.json({ series: decorate(row, (await statsFor([row.id])).get(row.id)!, canManage) });
  }),
);

seriesRouter.post('/:id/pause', ah(async (req, res) => res.json(await pauseSeries(req.access!, parse(id, req.params.id), req.ip))));
seriesRouter.post('/:id/resume', ah(async (req, res) => res.json(await resumeSeries(req.access!, parse(id, req.params.id), req.ip))));
seriesRouter.post(
  '/:id/end',
  ah(async (req, res) => {
    const b = parse(z.object({ reason: z.string().max(1000).optional() }), req.body ?? {});
    res.json(await endSeries(req.access!, parse(id, req.params.id), b.reason, req.ip));
  }),
);
seriesRouter.post(
  '/:id/reassign',
  ah(async (req, res) => {
    const b = parse(z.object({ fromUserId: id, toUserId: id, reason: z.string().max(1000).optional() }), req.body);
    res.json(await reassignSeries(req.access!, parse(id, req.params.id), b.fromUserId, b.toUserId, b.reason, req.ip));
  }),
);
