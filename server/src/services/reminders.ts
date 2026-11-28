/**
 * Reminder / deadline notifications. Runs every minute from the scheduler and is safe to run at any
 * frequency: each notification carries a deterministic dedupeKey (unique per user), so the same
 * event can never be delivered twice - even across overlapping runs or a server restart.
 */
import { prisma } from '../lib/db';
import { instanceCode } from '../lib/ids';
import { dateInTz, formatInTz, TIME_RE, todayISO, toUtc } from '../lib/time';
import { badRequest } from '../lib/errors';
import { notify, type NewNotification } from './notifications';
import { OPEN_STATUSES } from './workflow';

const MIN = 60_000;
const DAY = 24 * 60 * MIN;

export type OverdueRepeat = 'none' | 'daily' | 'weekly';
export interface Reminders {
  /** Advance reminders, minutes before the due time (e.g. 2880 = 2 days). */
  beforeDueMinutes?: number[];
  atDue?: boolean;
  /** One-off overdue reminders, minutes after the due time. */
  afterOverdueMinutes?: number[];
  /** Keep reminding while the work is overdue: every day / every week at `overdueRepeatTime`, until it is finished or closed. Missing = daily. */
  overdueRepeat?: OverdueRepeat;
  overdueRepeatTime?: string; // HH:mm, org timezone
  /** Reminders at specific moments (ISO instants). */
  customAt?: string[];
}

const MAX_OFFSET = 60 * 24 * 60; // 60 days
const clampList = (xs: number[] | undefined, fallback: number[]) =>
  [...new Set((xs ?? fallback).filter((n) => Number.isInteger(n) && n > 0 && n <= MAX_OFFSET))].slice(0, 10);

/** Validate + normalise a reminder configuration (used when creating a task and when editing its reminders). */
export function normaliseReminders(input: Reminders | undefined, d: Required<Pick<Reminders, 'beforeDueMinutes' | 'atDue' | 'afterOverdueMinutes'>> & Reminders): Required<Reminders> {
  const repeat = input?.overdueRepeat ?? d.overdueRepeat ?? 'daily';
  if (!['none', 'daily', 'weekly'].includes(repeat)) throw badRequest('Overdue reminder frequency must be none, daily or weekly');
  const time = input?.overdueRepeatTime ?? d.overdueRepeatTime ?? '09:00';
  if (!TIME_RE.test(time)) throw badRequest('Reminder time must be HH:mm');
  const custom = [...new Set(input?.customAt ?? [])];
  if (custom.length > 10) throw badRequest('At most 10 specific reminder times');
  for (const c of custom) if (Number.isNaN(Date.parse(c))) throw badRequest('A specific reminder time is invalid');
  return {
    beforeDueMinutes: clampList(input?.beforeDueMinutes, d.beforeDueMinutes).sort((a, b) => b - a),
    atDue: input?.atDue ?? d.atDue,
    afterOverdueMinutes: clampList(input?.afterOverdueMinutes, d.afterOverdueMinutes).sort((a, b) => a - b),
    overdueRepeat: repeat,
    overdueRepeatTime: time,
    customAt: custom.map((c) => new Date(c).toISOString()).sort(),
  };
}

export async function runReminders(now = new Date()): Promise<{ created: number }> {
  const instances = await prisma.taskInstance.findMany({
    where: {
      status: { in: OPEN_STATUSES },
      task: { state: 'ACTIVE' },
      assignee: { isActive: true },
      // No lower bound: overdue work keeps getting its repeat reminder until it is finished or closed.
      // Up to a year ahead so reminders at specific moments are found for far-off due dates.
      dueAt: { lte: new Date(now.getTime() + 366 * DAY) },
    },
    select: {
      id: true, title: true, assigneeId: true, seriesId: true, startAt: true, dueAt: true,
      task: { select: { createdById: true, reminders: true } },
    },
    orderBy: { dueAt: 'desc' },
    take: 20000,
  });

  // Recurring work: one repeating overdue reminder per (series, person) - for the latest missed occurrence - instead
  // of one per missed occurrence, so a long-ignored daily task can't flood someone with dozens of reminders a day.
  const latestOverdue = new Map<string, { id: number; count: number }>();
  for (const i of instances) {
    if (!i.seriesId || i.dueAt >= now) continue;
    const k = `${i.seriesId}:${i.assigneeId}`;
    const cur = latestOverdue.get(k);
    latestOverdue.set(k, { id: cur ? cur.id : i.id, count: (cur?.count ?? 0) + 1 }); // instances are sorted by dueAt desc
  }

  const out: NewNotification[] = [];
  for (const i of instances) {
    const r = (i.task.reminders ?? {}) as Reminders;
    const base = { userId: i.assigneeId, instanceId: i.id };
    const due = i.dueAt.getTime();
    const t = now.getTime();
    const code = instanceCode(i.id);

    // A recurring occurrence reaching its start time.
    if (i.seriesId && t >= i.startAt.getTime() && t < due)
      out.push({ ...base, type: 'OCCURRENCE_DUE', dedupeKey: `occ-start:${i.id}`, title: `Due now: ${i.title}`, body: `Today's occurrence (${code}) is ready. Due ${formatInTz(i.dueAt)}.` });

    // "Before due": send only the closest reminder that has become relevant (don't flood if the server was down).
    if (t < due) {
      const hits = (r.beforeDueMinutes ?? []).filter((m) => t >= due - m * MIN).sort((a, b) => a - b);
      if (hits.length)
        out.push({ ...base, type: 'DUE_SOON', dedupeKey: `due-soon:${i.id}:${hits[0]}`, title: `Due soon: ${i.title}`, body: `${code} is due ${formatInTz(i.dueAt)}.` });
    }
    if (t >= due && t - due < 6 * 60 * MIN && r.atDue !== false)
      out.push({ ...base, type: 'DUE_NOW', dedupeKey: `due-now:${i.id}`, title: `Due now: ${i.title}`, body: `${code} was due at ${formatInTz(i.dueAt)}.` });

    if (t > due) {
      const passed = (r.afterOverdueMinutes ?? []).filter((m) => t >= due + m * MIN).sort((a, b) => b - a);
      if (passed.length) {
        out.push({ ...base, type: 'OVERDUE', dedupeKey: `overdue:${i.id}:${passed[0]}`, title: `Overdue: ${i.title}`, body: `${code} was due ${formatInTz(i.dueAt)} and is not complete.` });
        if (i.task.createdById !== i.assigneeId)
          out.push({ userId: i.task.createdById, instanceId: i.id, type: 'OVERDUE', dedupeKey: `overdue-creator:${i.id}`, title: `Overdue: ${i.title}`, body: `${code} assigned by you is overdue.` });
      }

      // Repeating overdue reminder: once per day (or week) at the chosen time, from the day after the due date,
      // until the work leaves an open status (only open work is queried, so finishing it stops them automatically).
      const repeat = r.overdueRepeat ?? 'daily';
      const series = i.seriesId ? latestOverdue.get(`${i.seriesId}:${i.assigneeId}`) : undefined;
      if (repeat !== 'none' && (!series || series.id === i.id)) {
        const today = todayISO(now);
        const dueDay = dateInTz(i.dueAt);
        const days = Math.round((Date.parse(today + 'T00:00:00Z') - Date.parse(dueDay + 'T00:00:00Z')) / DAY);
        const at = TIME_RE.test(r.overdueRepeatTime ?? '') ? r.overdueRepeatTime! : '09:00';
        if (days >= 1 && t >= toUtc(today, at).getTime() && (repeat === 'daily' || days % 7 === 0))
          out.push({ ...base, type: 'OVERDUE', dedupeKey: `overdue-repeat:${i.id}:${today}`, title: `Still overdue (${days} day${days === 1 ? '' : 's'}): ${i.title}`,
            body: series && series.count > 1
              ? `${series.count} occurrences of this recurring task are overdue; the latest (${code}) was due ${formatInTz(i.dueAt)}.`
              : `${code} was due ${formatInTz(i.dueAt)}. Please complete it or update the assigner.` });
      }
    }

    // Reminders at specific moments (fire once, within 12 hours of the chosen time).
    for (const iso of r.customAt ?? []) {
      const at = Date.parse(iso);
      if (!Number.isNaN(at) && t >= at && t - at < 12 * 60 * MIN)
        out.push({ ...base, type: 'REMINDER', dedupeKey: `custom:${i.id}:${iso}`, title: `Reminder: ${i.title}`, body: `${code} is due ${formatInTz(i.dueAt)}.` });
    }
  }
  const created = await notify(prisma, out);
  return { created };
}
