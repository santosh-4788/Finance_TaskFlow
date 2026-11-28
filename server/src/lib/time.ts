import { DateTime } from 'luxon';
import { config } from './config';

let tz = config.ORG_TIMEZONE;
export const orgTz = () => tz;
export function setOrgTz(z: string) {
  if (!DateTime.now().setZone(z).isValid) throw new Error(`Invalid timezone ${z}`);
  tz = z;
}

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isValidDate(s: string): boolean {
  return DATE_RE.test(s) && DateTime.fromISO(s, { zone: 'utc' }).isValid;
}

/** Calendar date (YYYY-MM-DD) of an instant in the organisation timezone. */
export function dateInTz(d: Date, zone = tz): string {
  return DateTime.fromJSDate(d, { zone }).toFormat('yyyy-LL-dd');
}
export const todayISO = (now = new Date(), zone = tz) => dateInTz(now, zone);

/** Convert a wall-clock date + time in the org timezone to a UTC instant. */
export function toUtc(date: string, time: string, zone = tz): Date {
  const dt = DateTime.fromISO(`${date}T${time}`, { zone });
  if (!dt.isValid) throw new Error(`Invalid date/time ${date} ${time}`);
  return dt.toUTC().toJSDate();
}

/** [start, end) UTC instants of a calendar day in the org timezone. */
export function dayBounds(date: string, zone = tz): { start: Date; end: Date } {
  const s = DateTime.fromISO(date, { zone }).startOf('day');
  return { start: s.toUTC().toJSDate(), end: s.plus({ days: 1 }).toUTC().toJSDate() };
}

export function addDaysISO(date: string, days: number): string {
  return DateTime.fromISO(date, { zone: 'utc' }).plus({ days }).toFormat('yyyy-LL-dd');
}
export function formatInTz(d: Date | null | undefined, zone = tz): string {
  return d ? DateTime.fromJSDate(d, { zone }).toFormat('dd LLL yyyy, hh:mm a') : '';
}

/** Wall-clock HH:mm of an instant in the org timezone. */
export function timeInTz(d: Date, zone = tz): string {
  return DateTime.fromJSDate(d, { zone }).toFormat('HH:mm');
}
