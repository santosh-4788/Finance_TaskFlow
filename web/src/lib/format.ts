import type { Priority, Status, Phase } from './types';

let TZ = 'Asia/Kolkata';
export const setTz = (tz: string) => { TZ = tz || TZ; };
export const getTz = () => TZ;

const fmt = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-GB', { timeZone: TZ, ...o });

export function dateKey(d: Date | string): string {
  const p = fmt({ year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(d));
  const g = (t: string) => p.find((x) => x.type === t)!.value;
  return `${g('year')}-${g('month')}-${g('day')}`;
}
export const todayKey = () => dateKey(new Date());
export function addDays(key: string, n: number): string {
  const d = new Date(key + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/** Tasks are date-based, not time-based: open from the start of the start day to the end of the due day. */
export const ALL_DAY = { startTime: '00:00', endTime: '23:59' } as const;
/** HH:mm in the org timezone. */
export const timeKey = (d: Date | string) => fmt({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(d));

export const fmtDate = (d: Date | string | null | undefined) => (d ? fmt({ day: '2-digit', month: 'short', year: 'numeric' }).format(new Date(d)) : '—');
export const fmtTime = (d: Date | string | null | undefined) => (d ? fmt({ hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(d)) : '');
export const fmtDateTime = (d: Date | string | null | undefined) => (d ? `${fmtDate(d)}, ${fmtTime(d)}` : '—');
export const fmtDay = (key: string) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'short', day: '2-digit', month: 'short' }).format(new Date(key + 'T00:00:00Z'));

/** "Today" / "Tomorrow" / "Yesterday" / "12 Oct". Due dates are date-only, so no time is shown. */
export function friendlyDue(iso: string): string {
  const k = dateKey(iso), t = todayKey();
  if (k === t) return 'Today';
  if (k === addDays(t, 1)) return 'Tomorrow';
  if (k === addDays(t, -1)) return 'Yesterday';
  return new Intl.DateTimeFormat('en-GB', { timeZone: TZ, day: '2-digit', month: 'short' }).format(new Date(iso));
}

export function timeAgo(iso: string): string {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d ago`;
  return fmtDate(iso);
}

export const PRIORITY: Record<Priority, { label: string; cls: string; dot: string; rank: number }> = {
  LOW: { label: 'Low', cls: 'bg-surface-2 text-muted', dot: 'bg-muted/50', rank: 0 },
  MEDIUM: { label: 'Medium', cls: 'bg-accent-soft text-accent', dot: 'bg-accent', rank: 1 },
  HIGH: { label: 'High', cls: 'bg-warn-soft text-warn', dot: 'bg-warn', rank: 2 },
  CRITICAL: { label: 'Urgent', cls: 'bg-danger-soft text-danger', dot: 'bg-danger', rank: 3 },
};

export const STATUS_LABEL: Record<Status, string> = {
  ASSIGNED: 'Assigned', IN_PROGRESS: 'In progress', PENDING_REVIEW: 'Pending review', COMPLETED: 'Completed', APPROVED: 'Approved',
  RETURNED: 'Returned', REOPENED: 'Reopened', DISPOSED: 'Disposed', CANCELLED: 'Cancelled', SKIPPED: 'Skipped',
};
export const PHASE_LABEL: Record<Phase, string> = { UPCOMING: 'Upcoming', ACTIVE: 'Active', OVERDUE: 'Overdue', ...STATUS_LABEL } as any;

export const STATUS_CLS: Record<Status, string> = {
  ASSIGNED: 'bg-surface-2 text-muted', IN_PROGRESS: 'bg-accent-soft text-accent', PENDING_REVIEW: 'bg-warn-soft text-warn', COMPLETED: 'bg-ok-soft text-ok',
  APPROVED: 'bg-ok-soft text-ok', RETURNED: 'bg-danger-soft text-danger', REOPENED: 'bg-warn-soft text-warn', DISPOSED: 'bg-surface-2 text-muted',
  CANCELLED: 'bg-surface-2 text-muted line-through', SKIPPED: 'bg-surface-2 text-muted',
};

export const ROLE_LABEL = { SUPER_ADMIN: 'Super Administrator', ADMIN: 'Administrator', MANAGER: 'Manager', EMPLOYEE: 'Employee' } as const;
export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export const fileSize = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`);
export const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((s) => s[0]!.toUpperCase()).join('');
export const stripHtml = (h: string) => h.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

/** 95 -> "1h 35m", 45 -> "45m". */
export const fmtMinutes = (m: number) => (m >= 60 ? `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}` : `${m}m`);
