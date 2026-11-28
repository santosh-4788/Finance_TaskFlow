/**
 * Recurrence engine - pure calendar arithmetic, no database, no clock.
 *
 * Dates are 'YYYY-MM-DD' strings in the organisation timezone. We do the math in UTC on plain
 * calendar dates so DST / timezone offsets can never shift an occurrence to the wrong day.
 * (The wall-clock start/end times are applied separately, in the org timezone, by the generator.)
 *
 * Occurrences are always enumerated from the rule's startDate so that the Nth occurrence is stable:
 * `maxOccurrences` and "occurrence #" never depend on when the generator happened to run.
 *
 * Short-month policy: a monthly rule for day 31 (or yearly for Feb 29) lands on the LAST day of a
 * month that is too short (30 Apr, 28/29 Feb). Each month is computed independently from the rule,
 * so Jan 31 -> Feb 28 -> Mar 31 (it does not drift to the 28th afterwards).
 */
import { DateTime } from 'luxon';

export type Frequency = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';

export interface RecurrenceRule {
  frequency: Frequency;
  interval: number;
  /** 0 = Sunday ... 6 = Saturday. Weekly only; defaults to the weekday of startDate. */
  byWeekday?: number[];
  /** Monthly: 1-31, or -1 for the last day. Defaults to the day of startDate. */
  monthDay?: number | null;
  /** Monthly: several days of the month (1-31 or -1 = last day). Overrides monthDay when not empty. */
  monthDays?: number[] | null;
  /** Monthly relative pattern: nth (1-4, or -1 = last) monthWeekday (0-6), e.g. "2nd Tuesday". */
  monthNth?: number | null;
  monthWeekday?: number | null;
  /** Yearly: month (1-12) and day. Default to startDate's. */
  yearMonth?: number | null;
  yearDay?: number | null;
  startDate: string;
  endDate?: string | null;
  maxOccurrences?: number | null;
}

const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;
const d = (iso: string) => DateTime.fromISO(iso, { zone: 'utc' });
const fmt = (x: DateTime) => x.toFormat('yyyy-LL-dd');
const daysIn = (year: number, month: number) => DateTime.utc(year, month, 1).daysInMonth!;
const isoWeekday = (jsDay: number) => (jsDay === 0 ? 7 : jsDay);

export function validateRule(r: RecurrenceRule): string[] {
  const errs: string[] = [];
  if (!ISO_RE.test(r.startDate) || !d(r.startDate).isValid) errs.push('Recurrence start date is invalid');
  if (r.endDate && (!ISO_RE.test(r.endDate) || !d(r.endDate).isValid)) errs.push('Recurrence end date is invalid');
  if (r.endDate && r.startDate && r.endDate < r.startDate) errs.push('Recurrence end date cannot be before the start date');
  if (!Number.isInteger(r.interval) || r.interval < 1 || r.interval > 365) errs.push('Interval must be between 1 and 365');
  if (r.maxOccurrences != null && (!Number.isInteger(r.maxOccurrences) || r.maxOccurrences < 1 || r.maxOccurrences > 5000))
    errs.push('Maximum occurrences must be between 1 and 5000');
  if (r.frequency === 'WEEKLY' && r.byWeekday?.some((w) => !Number.isInteger(w) || w < 0 || w > 6)) errs.push('Weekdays must be 0-6');
  if (r.frequency === 'MONTHLY') {
    if (r.monthDay != null && !((r.monthDay >= 1 && r.monthDay <= 31) || r.monthDay === -1)) errs.push('Day of month must be 1-31 or -1 (last day)');
    if (r.monthDays && r.monthDays.length > 31) errs.push('Too many days of the month');
    if (r.monthDays?.some((x) => !Number.isInteger(x) || !((x >= 1 && x <= 31) || x === -1))) errs.push('Days of the month must be 1-31 or -1 (last day)');
    if (r.monthDays?.length && r.monthNth != null) errs.push('Choose either days of the month or a relative pattern, not both');
    if ((r.monthNth == null) !== (r.monthWeekday == null)) errs.push('Relative monthly pattern needs both an ordinal and a weekday');
    if (r.monthNth != null && ![1, 2, 3, 4, -1].includes(r.monthNth)) errs.push('Ordinal must be 1-4 or -1 (last)');
    if (r.monthWeekday != null && (r.monthWeekday < 0 || r.monthWeekday > 6)) errs.push('Weekday must be 0-6');
  }
  if (r.frequency === 'YEARLY') {
    if (r.yearMonth != null && (r.yearMonth < 1 || r.yearMonth > 12)) errs.push('Month must be 1-12');
    if (r.yearDay != null && (r.yearDay < 1 || r.yearDay > 31)) errs.push('Day must be 1-31');
    if (r.yearMonth != null && r.yearDay != null && r.yearDay > daysIn(2024, r.yearMonth)) errs.push('That day does not exist in the chosen month');
  }
  return errs;
}

/** Infinite ascending stream of candidate dates >= startDate. */
function* candidates(r: RecurrenceRule): Generator<string> {
  const start = d(r.startDate);
  const step = Math.max(1, r.interval);
  switch (r.frequency) {
    case 'DAILY':
      for (let k = 0; ; k++) yield fmt(start.plus({ days: k * step }));
    case 'WEEKLY': {
      const days = (r.byWeekday && r.byWeekday.length ? r.byWeekday : [start.weekday % 7]).map(isoWeekday);
      const sorted = [...new Set(days)].sort((a, b) => a - b);
      const weekStart = start.minus({ days: start.weekday - 1 }); // Monday of the start week
      for (let k = 0; ; k++) {
        const ws = weekStart.plus({ weeks: k * step });
        for (const wd of sorted) {
          const day = ws.plus({ days: wd - 1 });
          if (day >= start) yield fmt(day);
        }
      }
    }
    case 'MONTHLY': {
      for (let k = 0; ; k++) {
        const first = start.startOf('month').plus({ months: k * step });
        const dim = first.daysInMonth!;
        let day: number;
        if (r.monthDays && r.monthDays.length) {
          // Several days per month (e.g. 1st and 7th). Short months clamp to their last day; duplicates collapse.
          const days = [...new Set(r.monthDays.map((x) => (x === -1 ? dim : Math.min(x, dim))))].sort((a, b) => a - b);
          for (const dd of days) {
            const date = first.set({ day: dd });
            if (date >= start) yield fmt(date);
          }
          continue;
        }
        if (r.monthNth != null && r.monthWeekday != null) {
          const wd = isoWeekday(r.monthWeekday);
          if (r.monthNth > 0) {
            day = 1 + ((wd - first.weekday + 7) % 7) + 7 * (r.monthNth - 1);
          } else {
            const last = first.endOf('month');
            day = dim - ((last.weekday - wd + 7) % 7);
          }
          if (day > dim) continue;
        } else {
          const want = r.monthDay ?? start.day;
          day = want === -1 ? dim : Math.min(want, dim);
        }
        const date = first.set({ day });
        if (date >= start) yield fmt(date);
      }
    }
    case 'YEARLY': {
      const month = r.yearMonth ?? start.month;
      const want = r.yearDay ?? start.day;
      for (let k = 0; ; k++) {
        const year = start.year + k * step;
        const date = DateTime.utc(year, month, Math.min(want, daysIn(year, month)));
        if (date >= start) yield fmt(date);
      }
    }
  }
}

export interface OccurrenceOptions {
  /** Inclusive upper bound. Required so the loop always terminates. */
  until: string;
  /** Inclusive lower bound on what is *returned* (earlier ones are still counted for maxOccurrences). */
  from?: string;
  /** Safety cap on the number of dates returned. */
  limit?: number;
}

export function occurrenceDates(rule: RecurrenceRule, opts: OccurrenceOptions): string[] {
  const errs = validateRule(rule);
  if (errs.length) throw new Error(errs.join('; '));
  const bound = rule.endDate && rule.endDate < opts.until ? rule.endDate : opts.until;
  const limit = opts.limit ?? 5000;
  const out: string[] = [];
  let index = 0;
  for (const date of candidates(rule)) {
    if (date > bound) break;
    if (rule.maxOccurrences != null && index >= rule.maxOccurrences) break;
    index++;
    if (opts.from && date < opts.from) continue;
    out.push(date);
    if (out.length >= limit) break;
  }
  return out;
}

/** Next `count` occurrences, for the "preview before saving" UI. */
export function previewOccurrences(rule: RecurrenceRule, count = 12): string[] {
  const far = fmt(d(rule.startDate).plus({ years: 30 }));
  return occurrenceDates(rule, { until: far, limit: count });
}

export function describeRule(r: RecurrenceRule): string {
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const ord = (n: number) => (n === -1 ? 'last' : ['', '1st', '2nd', '3rd', '4th'][n]);
  const every = (unit: string) => (r.interval === 1 ? `Every ${unit}` : `Every ${r.interval} ${unit}s`);
  switch (r.frequency) {
    case 'DAILY':
      return every('day');
    case 'WEEKLY':
      return `${every('week')} on ${(r.byWeekday?.length ? r.byWeekday : [d(r.startDate).weekday % 7]).map((x) => days[x]).join(', ')}`;
    case 'MONTHLY': {
      const unit = r.interval === 3 ? 'Every quarter' : r.interval === 6 ? 'Every half-year' : every('month');
      if (r.monthDays && r.monthDays.length) {
        const list = [...new Set(r.monthDays)].sort((a, b) => (a === -1 ? 99 : a) - (b === -1 ? 99 : b)).map((x) => (x === -1 ? 'the last day' : `day ${x}`));
        return `${unit} on ${list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}` : list[0]}`;
      }
      return r.monthNth != null && r.monthWeekday != null
        ? `${unit} on the ${ord(r.monthNth)} ${days[r.monthWeekday]}`
        : `${unit} on ${r.monthDay === -1 ? 'the last day' : `day ${r.monthDay ?? d(r.startDate).day}`}`;
    }
    case 'YEARLY':
      return `${every('year')} on ${DateTime.utc(2024, r.yearMonth ?? d(r.startDate).month, r.yearDay ?? d(r.startDate).day).toFormat('d LLL')}`;
  }
}
