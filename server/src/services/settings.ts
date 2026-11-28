import { config } from '../lib/config';
import type { Db } from '../lib/db';
import { setOrgTz } from '../lib/time';

export interface OrgSettings {
  timezone: string;
  /** Default for new tasks: does completion go through manager review? Overridable per task. */
  defaultRequiresApproval: boolean;
  /** When approval is not required, completing a task also disposes it (direct completion + disposal). */
  autoDisposeDirect: boolean;
  /** Allow assigning one task to several people at once. */
  allowMultiAssign: boolean;
  defaultAssignmentMode: 'INDEPENDENT' | 'SHARED';
  /** Rolling horizon for recurring occurrence generation. */
  recurrenceHorizonDays: number;
  /** Default reminder rules applied to new tasks. */
  defaultReminders: { beforeDueMinutes: number[]; atDue: boolean; afterOverdueMinutes: number[]; overdueRepeat?: 'none' | 'daily' | 'weekly'; overdueRepeatTime?: string };
}

export const DEFAULT_SETTINGS: OrgSettings = {
  timezone: config.ORG_TIMEZONE,
  defaultRequiresApproval: true,
  autoDisposeDirect: false,
  allowMultiAssign: true,
  defaultAssignmentMode: 'INDEPENDENT',
  recurrenceHorizonDays: config.RECURRENCE_HORIZON_DAYS,
  defaultReminders: { beforeDueMinutes: [60], atDue: true, afterOverdueMinutes: [60], overdueRepeat: 'daily', overdueRepeatTime: '09:00' },
};

export async function getSettings(db: Db): Promise<OrgSettings> {
  const row = await db.setting.findUnique({ where: { key: 'org' } });
  return { ...DEFAULT_SETTINGS, ...((row?.value as object) ?? {}) } as OrgSettings;
}

export async function saveSettings(db: Db, patch: Partial<OrgSettings>): Promise<OrgSettings> {
  const next = { ...(await getSettings(db)), ...patch };
  if (patch.timezone) setOrgTz(patch.timezone); // throws on an invalid zone
  await db.setting.upsert({ where: { key: 'org' }, create: { key: 'org', value: next as any }, update: { value: next as any } });
  return next;
}

/** Load the persisted timezone into the process (called at startup). */
export async function applyStoredTimezone(db: Db) {
  const s = await getSettings(db);
  setOrgTz(s.timezone);
}
