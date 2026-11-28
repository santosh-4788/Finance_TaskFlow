/**
 * Recurring occurrence generator.
 *
 * Properties (each covered by tests):
 *  - Real instances: every occurrence x assignee is its own TaskInstance row with its own status/history.
 *  - Idempotent: the DB unique index (seriesId, scheduledDate, assigneeId) + `createMany skipDuplicates`
 *    means running the job twice - or two servers running it at once - can never create a duplicate.
 *  - Serialised per series with a transaction-scoped advisory lock, so concurrent runs queue instead of racing.
 *  - Rolling horizon: only `recurrenceHorizonDays` ahead are materialised, in batches of BATCH_DATES,
 *    tracked by `generatedThrough`. A 5-year daily series never creates 1,800 rows up front.
 */
import { IS_MSSQL, prisma, type Tx } from '../lib/db';
import { addDaysISO, todayISO, toUtc } from '../lib/time';
import { getSettings } from './settings';
import { occurrenceDates, type RecurrenceRule } from './recurrence';

const BATCH_DATES = 400;

export function ruleOf(s: {
  frequency: any; interval: number; byWeekday: number[]; monthDay: number | null; monthDays?: number[]; monthNth: number | null; monthWeekday: number | null;
  yearMonth: number | null; yearDay: number | null; startDate: string; endDate: string | null; maxOccurrences: number | null;
}): RecurrenceRule {
  return {
    frequency: s.frequency, interval: s.interval, byWeekday: s.byWeekday, monthDay: s.monthDay, monthDays: s.monthDays ?? [], monthNth: s.monthNth, monthWeekday: s.monthWeekday,
    yearMonth: s.yearMonth, yearDay: s.yearDay, startDate: s.startDate, endDate: s.endDate, maxOccurrences: s.maxOccurrences,
  };
}

/** Generate any missing occurrences for one series inside an existing transaction. Returns rows created. */
export async function generateForSeriesTx(tx: Tx, seriesId: number, now = new Date()): Promise<number> {
  // One generator per series at a time (released at commit / rollback).
  if (IS_MSSQL) await tx.$executeRaw`EXEC sp_getapplock @Resource = ${`taskflow-series-${seriesId}`}, @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 60000`;
  else await tx.$executeRaw`SELECT pg_advisory_xact_lock(7001, ${seriesId}::int)`;
  const s = await tx.recurrenceSeries.findUnique({
    where: { id: seriesId },
    include: { task: { include: { assignees: { include: { user: { select: { isActive: true } } } } } } },
  });
  if (!s || s.status !== 'ACTIVE' || s.task.state !== 'ACTIVE') return 0;

  const settings = await getSettings(tx);
  const today = todayISO(now, s.timezone);
  let horizon = addDaysISO(today, settings.recurrenceHorizonDays);
  if (s.endDate && s.endDate < horizon) horizon = s.endDate;
  // Sparse schedules (quarterly, half-yearly, yearly) can have no date inside the horizon at all, which would leave the
  // task with no occurrence anywhere - invisible to both assigner and assignee. Always reach the next upcoming date.
  const [next] = occurrenceDates(ruleOf(s), { from: today, until: addDaysISO(today, 366 * 30), limit: 1 });
  if (next && next > horizon) horizon = next;
  const lower = s.generatedThrough ? addDaysISO(s.generatedThrough, 1) : s.startDate;
  if (lower > horizon) return 0;

  const dates = occurrenceDates(ruleOf(s), { until: horizon, from: lower, limit: BATCH_DATES });
  const assignees = s.task.assignees.filter((a) => a.user.isActive).map((a) => a.userId);
  const truncated = dates.length >= BATCH_DATES;
  const coveredThrough = truncated ? dates[dates.length - 1] : horizon;

  let created = 0;
  if (dates.length && assignees.length) {
    const t = s.task;
    const rows = dates.flatMap((date) =>
      assignees.map((assigneeId) => ({
        taskId: t.id,
        seriesId: s.id,
        assigneeId,
        sharedGroup: t.assignmentMode === 'SHARED' ? `s${s.id}-${date}` : null,
        scheduledDate: date,
        title: t.title,
        description: t.description,
        priority: t.priority,
        startAt: toUtc(date, s.startTime, s.timezone),
        dueAt: toUtc(date, s.endTime, s.timezone),
        requiresApproval: t.requiresApproval,
        evidenceRequired: t.evidenceRequired,
      })),
    );
    // Skip occurrences that already exist (the unique index is the final guard).
    const have = new Set(
      (await tx.taskInstance.findMany({ where: { seriesId: s.id, scheduledDate: { in: dates }, isActive: undefined }, select: { scheduledDate: true, assigneeId: true } }))
        .map((r) => `${r.scheduledDate}|${r.assigneeId}`),
    );
    const missing = rows.filter((r) => !have.has(`${r.scheduledDate}|${r.assigneeId}`));
    created = missing.length ? (await tx.taskInstance.createMany({ data: missing })).count : 0;
    // Seed the per-occurrence audit history for rows that do not have one yet (also safe to repeat).
    const fresh = await tx.taskInstance.findMany({ where: { seriesId: s.id, scheduledDate: { in: dates }, history: { none: {} } }, select: { id: true } });
    if (fresh.length)
      await tx.statusHistory.createMany({
        data: fresh.map((f) => ({ instanceId: f.id, fromStatus: null, toStatus: 'ASSIGNED' as const, actorId: t.createdById, remarks: 'Occurrence generated' })),
      });
  }
  await tx.recurrenceSeries.update({ where: { id: s.id }, data: { generatedThrough: coveredThrough } });
  return created;
}

export async function generateForSeries(seriesId: number, now = new Date(), db: typeof prisma = prisma): Promise<number> {
  return db.$transaction((tx) => generateForSeriesTx(tx, seriesId, now), { timeout: 30000 });
}

/** The scheduled job: top up every active series. Safe to run any number of times. */
export async function generateAllOccurrences(now = new Date()): Promise<{ series: number; created: number }> {
  const active = await prisma.recurrenceSeries.findMany({ where: { status: 'ACTIVE', task: { state: 'ACTIVE' } }, select: { id: true } });
  let created = 0;
  for (const { id } of active) {
    try {
      created += await generateForSeries(id, now);
    } catch (e) {
      console.error(`[occurrences] series ${id} failed:`, (e as Error).message); // one bad series must not stop the rest
    }
  }
  return { series: active.length, created };
}
