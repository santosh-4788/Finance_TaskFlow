/**
 * One-click reminder menu (the bell on every task): quick presets, what's already set, and "More options…".
 * Changes are saved to the task's reminder settings (they apply to everyone assigned to the task).
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { Bell, BellPlus, BellRing, CalendarClock, Clock, Repeat, Settings2, Sunrise, X } from 'lucide-react';
import { useState } from 'react';
import { api, ApiError } from '../lib/api';
import { addDays, fmtDateTime, getTz, todayKey } from '../lib/format';
import type { ProjectTask, Reminders, TaskRelations } from '../lib/types';
import { MenuItem, MenuLabel, MenuSep, Popover } from './Popover';
import { ReminderModal, reminderSummary, withDefaults } from './ReminderEditor';
import { useUi } from './ui';

/** Wall-clock date + time in the organisation timezone -> ISO instant. */
function zoned(date: string, time: string): string {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: getTz(), year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(guess));
  const g = (k: string) => Number(parts.find((p) => p.type === k)!.value);
  const asIfUtc = Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute'));
  return new Date(guess - (asIfUtc - guess)).toISOString();
}

type T = Pick<ProjectTask, 'taskId' | 'title' | 'group' | 'actions' | 'dueAt'>;

export function ReminderQuick({ t, labelled }: { t: T; labelled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [more, setMore] = useState(false);
  const qc = useQueryClient();
  const { toast } = useUi();
  const canEdit = t.actions.includes('reminders');
  const finished = t.group === 'DONE' || t.group === 'CLOSED';
  const rel = useQuery({ queryKey: ['relations', t.taskId], queryFn: () => api<TaskRelations>(`/tasks/${t.taskId}/relations`), enabled: open || more, staleTime: 15_000 });
  const cur = withDefaults(rel.data?.reminders);
  const oneTime = rel.data?.type !== 'RECURRING';
  const save = useMutation({
    mutationFn: ({ r }: { r: Reminders; msg: string }) => api(`/tasks/${t.taskId}/reminders`, { method: 'PUT', body: r }),
    onSuccess: (_d, v) => { qc.invalidateQueries({ queryKey: ['relations', t.taskId] }); toast.success(v.msg); },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Could not save the reminder'),
  });
  const apply = (r: Partial<Reminders>, msg: string) => save.mutate({ r: { ...cur, ...r }, msg });

  const now = Date.now();
  const upcoming = (cur.customAt ?? []).filter((c) => Date.parse(c) > now);
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: getTz(), hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
  const presets = [
    { key: '1h', label: 'In 1 hour', icon: Clock, at: new Date(now + 3600_000).toISOString() },
    ...(hour < 17 ? [{ key: 'eve', label: 'This evening, 6:00 PM', icon: CalendarClock, at: zoned(todayKey(), '18:00') }] : []),
    { key: 'tom', label: 'Tomorrow, 9:00 AM', icon: Sunrise, at: zoned(addDays(todayKey(), 1), '09:00') },
  ];
  const toggleBefore = (m: number, label: string) => {
    const on = cur.beforeDueMinutes.includes(m);
    apply({ beforeDueMinutes: on ? cur.beforeDueMinutes.filter((x) => x !== m) : [...cur.beforeDueMinutes, m] }, on ? `Removed: ${label}` : `Reminder set: ${label}`);
  };
  const has = !!rel.data && (upcoming.length > 0 || cur.beforeDueMinutes.length > 0);

  return (
    <>
      <Popover label={`Reminders for ${t.title}`} width={290} onOpenChange={setOpen} trigger={({ toggle, ref, open: o }) => (
        <button ref={ref} onClick={toggle} aria-haspopup="menu" aria-expanded={o} aria-label={`Reminders for ${t.title}`} title="Set a reminder"
          className={clsx('inline-flex items-center gap-1 rounded-full transition-colors', labelled ? 'border border-line px-2 py-0.5 text-[11px] font-medium' : 'p-1',
            finished ? 'text-muted/50' : 'text-muted hover:bg-accent-soft hover:text-accent', o && 'bg-accent-soft text-accent')}>
          {finished ? <Bell className="size-3.5" /> : has ? <BellRing className="size-3.5 text-accent" /> : <BellPlus className="size-3.5" />}
          {labelled && <span>Remind</span>}
        </button>
      )}>
        {(close) => (
          <div className="p-1">
            <MenuLabel>Reminders</MenuLabel>
            <p className="px-2.5 pb-1.5 text-xs text-muted">{rel.data ? reminderSummary(rel.data.reminders) : 'Loading…'}</p>
            {upcoming.length > 0 && (
              <ul className="mb-1 space-y-1 px-2">
                {upcoming.map((c) => (
                  <li key={c} className="flex items-center gap-2 rounded-lg bg-accent-soft px-2 py-1 text-xs text-accent">
                    <BellRing className="size-3.5" /><span className="flex-1">{fmtDateTime(c)}</span>
                    {canEdit && <button aria-label={`Remove reminder at ${fmtDateTime(c)}`} className="rounded p-0.5 hover:bg-white/20" onClick={() => apply({ customAt: (cur.customAt ?? []).filter((x) => x !== c) }, 'Reminder removed')}><X className="size-3" /></button>}
                  </li>
                ))}
              </ul>
            )}
            {finished ? (
              <p className="px-2.5 py-2 text-xs text-muted">This task is finished, so reminders stop automatically.</p>
            ) : !canEdit ? (
              <p className="px-2.5 py-2 text-xs text-muted">Only people working on or assigning this task can change its reminders.</p>
            ) : (
              <>
                {oneTime && <>
                  <MenuSep />
                  <MenuLabel>Remind at</MenuLabel>
                  {presets.map((p) => (
                    <MenuItem key={p.key} disabled={!rel.data || save.isPending} hint={fmtDateTime(p.at)}
                      onClick={() => { close(); if (!(cur.customAt ?? []).includes(p.at)) apply({ customAt: [...(cur.customAt ?? []).filter((x) => Date.parse(x) > now), p.at].slice(-10) }, `Reminder set for ${fmtDateTime(p.at)}`); }}>
                      <span className="inline-flex items-center gap-2"><p.icon className="size-3.5 text-muted" />{p.label}</span>
                    </MenuItem>
                  ))}
                </>}
                <MenuSep />
                <MenuLabel>Before the due date{oneTime ? '' : ' (every occurrence)'}</MenuLabel>
                {[{ m: 60, l: '1 hour before due' }, { m: 1440, l: '1 day before due' }, { m: 2880, l: '2 days before due' }].map((b) => (
                  <MenuItem key={b.m} checked={cur.beforeDueMinutes.includes(b.m)} disabled={!rel.data || save.isPending} onClick={() => toggleBefore(b.m, b.l)}>{b.l}</MenuItem>
                ))}
                <MenuItem checked={cur.overdueRepeat !== 'none'} disabled={!rel.data || save.isPending}
                  hint={cur.overdueRepeat !== 'none' ? `${cur.overdueRepeat === 'weekly' ? 'Weekly' : 'Daily'} at ${cur.overdueRepeatTime}, until it is done` : 'Off'}
                  onClick={() => apply({ overdueRepeat: cur.overdueRepeat === 'none' ? 'daily' : 'none' }, cur.overdueRepeat === 'none' ? 'Daily overdue reminder on' : 'Overdue reminders off')}>
                  <span className="inline-flex items-center gap-2"><Repeat className="size-3.5 text-muted" />Keep reminding while overdue</span>
                </MenuItem>
                <MenuSep />
                <MenuItem onClick={() => { close(); setMore(true); }}><span className="inline-flex items-center gap-2"><Settings2 className="size-3.5 text-muted" />More options…</span></MenuItem>
              </>
            )}
          </div>
        )}
      </Popover>
      {more && rel.data && <ReminderModal taskId={t.taskId} title={t.title} initial={rel.data.reminders} allowCustom={rel.data.type === 'ONE_TIME'} onClose={() => setMore(false)} />}
    </>
  );
}
