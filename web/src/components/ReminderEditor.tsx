import { useMutation, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { BellRing, Plus, X } from 'lucide-react';
import { useState } from 'react';
import { api, ApiError } from '../lib/api';
import { fmtDateTime } from '../lib/format';
import type { Reminders } from '../lib/types';
import { Button, Input, Modal, Select, Toggle, useUi } from './ui';

const BEFORE_PRESETS = [{ m: 15, l: '15 min' }, { m: 60, l: '1 hour' }, { m: 1440, l: '1 day' }, { m: 2880, l: '2 days' }, { m: 10080, l: '1 week' }];
const AFTER_PRESETS = [{ m: 60, l: '1 hour' }, { m: 1440, l: '1 day' }];
const UNITS = { minutes: 1, hours: 60, days: 1440 } as const;

/** 2880 -> "2 days", 90 -> "1 h 30 min". */
export function offsetLabel(m: number) {
  if (m % 10080 === 0) return `${m / 10080} week${m === 10080 ? '' : 's'}`;
  if (m % 1440 === 0) return `${m / 1440} day${m === 1440 ? '' : 's'}`;
  if (m % 60 === 0) return `${m / 60} hour${m === 60 ? '' : 's'}`;
  return m > 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
}

export const withDefaults = (r: Partial<Reminders> | undefined): Reminders => ({
  beforeDueMinutes: r?.beforeDueMinutes ?? [60], atDue: r?.atDue ?? true, afterOverdueMinutes: r?.afterOverdueMinutes ?? [60],
  overdueRepeat: r?.overdueRepeat ?? 'daily', overdueRepeatTime: r?.overdueRepeatTime ?? '09:00', customAt: r?.customAt ?? [],
});

/** One-line description of a reminder set, e.g. "2 days & 1 hour before · at due · daily at 09:00 while overdue". */
export function reminderSummary(raw: Partial<Reminders> | undefined) {
  const r = withDefaults(raw);
  const parts: string[] = [];
  if (r.beforeDueMinutes.length) parts.push(`${[...r.beforeDueMinutes].sort((a, b) => b - a).map(offsetLabel).join(' & ')} before`);
  if (r.atDue) parts.push('at due time');
  if (r.afterOverdueMinutes.length) parts.push(`${r.afterOverdueMinutes.map(offsetLabel).join(' & ')} after`);
  if (r.overdueRepeat !== 'none') parts.push(`${r.overdueRepeat === 'weekly' ? 'weekly' : 'daily'} at ${r.overdueRepeatTime} while overdue`);
  if (r.customAt?.length) parts.push(`${r.customAt.length} specific time${r.customAt.length === 1 ? '' : 's'}`);
  return parts.length ? parts.join(' · ') : 'No reminders';
}

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick}
      className={clsx('h-8 rounded-full border px-3 text-xs font-medium transition-colors', on ? 'border-accent bg-accent text-accent-ink' : 'border-line bg-surface text-ink hover:bg-surface-2')}>
      {children}
    </button>
  );
}

/** Full reminder configuration: advance reminders, at-due, after-due, repeating overdue reminders and specific times. */
export function ReminderEditor({ value, onChange, allowCustom = true }: { value: Reminders; onChange: (r: Reminders) => void; allowCustom?: boolean }) {
  const [amount, setAmount] = useState('3');
  const [unit, setUnit] = useState<keyof typeof UNITS>('days');
  const [when, setWhen] = useState('');
  const set = (p: Partial<Reminders>) => onChange({ ...value, ...p });
  const toggle = (list: number[], m: number) => (list.includes(m) ? list.filter((x) => x !== m) : [...list, m]);
  const custom = value.beforeDueMinutes.filter((m) => !BEFORE_PRESETS.some((p) => p.m === m));
  const addCustom = () => {
    const m = Math.round(Number(amount) * UNITS[unit]);
    if (m > 0 && m <= 60 * 1440 && !value.beforeDueMinutes.includes(m)) set({ beforeDueMinutes: [...value.beforeDueMinutes, m] });
  };

  return (
    <div className="space-y-4 text-sm">
      <fieldset>
        <legend className="mb-1.5 text-[13px] font-medium">Remind before the due date</legend>
        <div className="flex flex-wrap items-center gap-1.5">
          {BEFORE_PRESETS.map((p) => <Chip key={p.m} on={value.beforeDueMinutes.includes(p.m)} onClick={() => set({ beforeDueMinutes: toggle(value.beforeDueMinutes, p.m) })}>{p.l} before</Chip>)}
          {custom.map((m) => (
            <span key={m} className="inline-flex h-8 items-center gap-1 rounded-full border border-accent bg-accent pl-3 pr-1.5 text-xs font-medium text-accent-ink">
              {offsetLabel(m)} before<button type="button" aria-label={`Remove ${offsetLabel(m)} before`} onClick={() => set({ beforeDueMinutes: value.beforeDueMinutes.filter((x) => x !== m) })} className="rounded-full p-0.5 hover:bg-white/20"><X className="size-3" /></button>
            </span>
          ))}
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-muted">Custom:</span>
          <Input aria-label="Custom advance amount" type="number" min={1} className="!h-8 !w-20" value={amount} onChange={(e) => setAmount(e.target.value)} />
          <Select aria-label="Custom advance unit" className="!h-8 !w-auto" value={unit} onChange={(e) => setUnit(e.target.value as keyof typeof UNITS)}>
            <option value="minutes">minutes</option><option value="hours">hours</option><option value="days">days</option>
          </Select>
          <span className="text-xs text-muted">before</span>
          <Button size="sm" onClick={addCustom}><Plus className="size-3.5" />Add</Button>
        </div>
      </fieldset>

      <Toggle checked={value.atDue} onChange={(v) => set({ atDue: v })} label="Remind at the due time" />

      <fieldset>
        <legend className="mb-1.5 text-[13px] font-medium">If it becomes overdue</legend>
        <div className="flex flex-wrap gap-1.5">
          {AFTER_PRESETS.map((p) => <Chip key={p.m} on={value.afterOverdueMinutes.includes(p.m)} onClick={() => set({ afterOverdueMinutes: toggle(value.afterOverdueMinutes, p.m) })}>{p.l} after (assignee + you)</Chip>)}
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <span>Keep reminding the assignee</span>
          <Select aria-label="Overdue reminder frequency" className="!h-8 !w-auto" value={value.overdueRepeat} onChange={(e) => set({ overdueRepeat: e.target.value as Reminders['overdueRepeat'] })}>
            <option value="daily">every day</option><option value="weekly">every week</option><option value="none">never (off)</option>
          </Select>
          {value.overdueRepeat !== 'none' && <>
            <span>at</span>
            <Input aria-label="Overdue reminder time" type="time" className="!h-8 !w-28" value={value.overdueRepeatTime} onChange={(e) => set({ overdueRepeatTime: e.target.value })} />
            <span className="text-xs text-muted">until it is completed or closed</span>
          </>}
        </div>
      </fieldset>

      {allowCustom && (
        <fieldset>
          <legend className="mb-1.5 text-[13px] font-medium">Remind at a specific date &amp; time</legend>
          {!!value.customAt?.length && (
            <ul className="mb-2 flex flex-wrap gap-1.5">
              {value.customAt.map((c) => (
                <li key={c} className="inline-flex h-8 items-center gap-1 rounded-full bg-surface-2 pl-3 pr-1.5 text-xs">{fmtDateTime(c)}
                  <button type="button" aria-label={`Remove reminder at ${fmtDateTime(c)}`} onClick={() => set({ customAt: value.customAt!.filter((x) => x !== c) })} className="rounded-full p-0.5 hover:bg-line"><X className="size-3" /></button>
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap items-center gap-1.5">
            <Input aria-label="Reminder date and time" type="datetime-local" className="!h-8 !w-auto" value={when} onChange={(e) => setWhen(e.target.value)} />
            <Button size="sm" disabled={!when} onClick={() => { const iso = new Date(when).toISOString(); if (!value.customAt?.includes(iso)) set({ customAt: [...(value.customAt ?? []), iso] }); setWhen(''); }}><Plus className="size-3.5" />Add</Button>
          </div>
        </fieldset>
      )}
    </div>
  );
}

/** Edit an existing task's reminders (assigner only). */
export function ReminderModal({ taskId, title, initial, allowCustom, onClose }: { taskId: number; title: string; initial: Partial<Reminders>; allowCustom: boolean; onClose: () => void }) {
  const [r, setR] = useState(withDefaults(initial));
  const [err, setErr] = useState<string | null>(null);
  const qc = useQueryClient();
  const { toast } = useUi();
  const m = useMutation({
    mutationFn: () => api(`/tasks/${taskId}/reminders`, { method: 'PUT', body: r }),
    onSuccess: () => { qc.invalidateQueries(); toast.success('Reminders saved'); onClose(); },
    onError: (e) => setErr(e instanceof ApiError ? e.message : 'Could not save reminders'),
  });
  return (
    <Modal title={<span className="inline-flex items-center gap-2"><BellRing className="size-4 text-accent" />Reminders · {title}</span>} onClose={onClose}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={m.isPending} onClick={() => { setErr(null); m.mutate(); }}>Save reminders</Button></>}>
      {err && <div role="alert" className="mb-3 rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{err}</div>}
      <p className="mb-3 text-xs text-muted">Reminders go to every assignee of this task{allowCustom ? '' : ', for every occurrence'}. Finished or closed work never gets reminders.</p>
      <ReminderEditor value={r} onChange={setR} allowCustom={allowCustom} />
    </Modal>
  );
}
