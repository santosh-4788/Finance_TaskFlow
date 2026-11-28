import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { CalendarClock } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { ALL_DAY, fmtDay, MONTHS, WEEKDAYS } from '../lib/format';
import type { Recurrence } from '../lib/types';
import { Field, Input, Select } from './ui';

/** Months per step for the month-based presets. */
const MONTH_STEP = { MONTHLY: 1, QUARTERLY: 3, HALF_YEARLY: 6 } as const;
const isMonthly = (r: Recurrence) => r.frequency in MONTH_STEP;
/** Quarterly / half-yearly are sent to the server as "every 3 / 6 months" (every N quarters = every 3N months). */
export const recurrencePayload = (r: Recurrence) => ({
  frequency: isMonthly(r) ? ('MONTHLY' as const) : (r.frequency as 'DAILY' | 'WEEKLY' | 'YEARLY'),
  interval: (Number(r.interval) || 1) * (MONTH_STEP[r.frequency as keyof typeof MONTH_STEP] ?? 1),
  byWeekday: r.frequency === 'WEEKLY' ? r.byWeekday : undefined,
  monthDay: isMonthly(r) && r.monthMode === 'day' ? r.monthDay : undefined,
  monthDays: isMonthly(r) && r.monthMode === 'days' ? r.monthDays : isMonthly(r) ? [] : undefined,
  monthNth: isMonthly(r) && r.monthMode === 'relative' ? r.monthNth : undefined,
  monthWeekday: isMonthly(r) && r.monthMode === 'relative' ? r.monthWeekday : undefined,
  yearMonth: r.frequency === 'YEARLY' ? r.yearMonth : undefined,
  yearDay: r.frequency === 'YEARLY' ? r.yearDay : undefined,
  startDate: r.startDate,
  endDate: r.endDate || null,
  maxOccurrences: r.maxOccurrences ? Number(r.maxOccurrences) : null,
  ...ALL_DAY,
});

const UNIT = { DAILY: 'day(s)', WEEKLY: 'week(s)', MONTHLY: 'month(s)', QUARTERLY: 'quarter(s)', HALF_YEARLY: 'half-year(s)', YEARLY: 'year(s)' } as const;

/** Recurrence builder with a live preview of the dates it will actually generate. */
export function RecurrenceEditor({ value, onChange, hideStart }: { value: Recurrence; onChange: (r: Recurrence) => void; hideStart?: boolean }) {
  const set = (p: Partial<Recurrence>) => onChange({ ...value, ...p });
  const [debounced, setDebounced] = useState(value);
  useEffect(() => { const t = setTimeout(() => setDebounced(value), 300); return () => clearTimeout(t); }, [value]);
  const [endMode, setEndMode] = useState<'never' | 'date' | 'count'>(value.endDate ? 'date' : value.maxOccurrences ? 'count' : 'never');

  const preview = useQuery({
    queryKey: ['rec-preview', recurrencePayload(debounced)],
    queryFn: () => api<{ valid: boolean; errors: string[]; dates: string[]; description: string }>('/tasks/recurrence/preview', { body: recurrencePayload(debounced) }),
    enabled: !!debounced.startDate,
    placeholderData: (p) => p,
  });

  const toggleDay = (d: number) => set({ byWeekday: value.byWeekday.includes(d) ? value.byWeekday.filter((x) => x !== d) : [...value.byWeekday, d].sort() });

  return (
    <div className="space-y-4 rounded-xl border border-line bg-surface-2/50 p-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <Field label="Repeats">
          {(id) => (
            <Select id={id} value={value.frequency} onChange={(e) => set({ frequency: e.target.value as Recurrence['frequency'] })}>
              <option value="DAILY">Daily</option><option value="WEEKLY">Weekly</option><option value="MONTHLY">Monthly</option><option value="QUARTERLY">Quarterly</option><option value="HALF_YEARLY">Half-yearly</option><option value="YEARLY">Yearly</option>
            </Select>
          )}
        </Field>
        <Field label="Every">
          {(id) => (
            <div className="flex items-center gap-2">
              <Input id={id} type="number" min={1} max={365} value={value.interval} onChange={(e) => set({ interval: Number(e.target.value) })} className="w-20" />
              <span className="text-sm text-muted">{UNIT[value.frequency]}</span>
            </div>
          )}
        </Field>
        {!hideStart && <Field label="Starts on" className="col-span-2 sm:col-span-1">{(id) => <Input id={id} type="date" value={value.startDate} onChange={(e) => set({ startDate: e.target.value })} />}</Field>}
      </div>

      {value.frequency === 'WEEKLY' && (
        <fieldset>
          <legend className="mb-1 text-[13px] font-medium">On</legend>
          <div className="flex flex-wrap gap-1.5">
            {[1, 2, 3, 4, 5, 6, 0].map((d) => (
              <button key={d} type="button" aria-pressed={value.byWeekday.includes(d)} onClick={() => toggleDay(d)}
                className={clsx('h-9 min-w-11 rounded-full border px-3 text-sm font-medium', value.byWeekday.includes(d) ? 'border-accent bg-accent text-accent-ink' : 'border-line bg-surface text-ink hover:bg-surface-2')}>
                {WEEKDAYS[d]}
              </button>
            ))}
          </div>
          {value.byWeekday.length === 0 && <p className="mt-1 text-xs text-muted">No day chosen: uses the weekday of the start date.</p>}
        </fieldset>
      )}

      {isMonthly(value) && (
        <fieldset className="space-y-2">
          <legend className="mb-1 text-[13px] font-medium">On {value.frequency !== 'MONTHLY' && <span className="font-normal text-muted">(in the first month of each {value.frequency === 'QUARTERLY' ? 'quarter' : 'half-year'}, counted from the start date)</span>}</legend>
          <label className="flex flex-wrap items-center gap-2 text-sm">
            <input type="radio" name="mm" checked={value.monthMode === 'day'} onChange={() => set({ monthMode: 'day' })} />
            Day
            <Select aria-label="Day of month" className="!w-32" value={value.monthDay} disabled={value.monthMode !== 'day'} onChange={(e) => set({ monthDay: Number(e.target.value) })}>
              {Array.from({ length: 31 }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1}</option>)}
              <option value={-1}>Last day</option>
            </Select>
            <span className="text-xs text-muted">(shorter months use their last day)</span>
          </label>
          <div className="text-sm">
            <label className="flex items-center gap-2">
              <input type="radio" name="mm" checked={value.monthMode === 'days'} onChange={() => set({ monthMode: 'days', monthDays: value.monthDays.length ? value.monthDays : [value.monthDay] })} />
              Several days {value.monthMode === 'days' && value.monthDays.length > 0 && <span className="text-xs text-muted">({[...value.monthDays].sort((a, b) => (a === -1 ? 99 : a) - (b === -1 ? 99 : b)).map((d) => (d === -1 ? 'last' : d)).join(', ')})</span>}
            </label>
            {value.monthMode === 'days' && (
              <div className="mt-2 grid max-w-sm grid-cols-7 gap-1" role="group" aria-label="Days of the month">
                {[...Array.from({ length: 31 }, (_, i) => i + 1), -1].map((d) => {
                  const on = value.monthDays.includes(d);
                  return (
                    <button key={d} type="button" aria-pressed={on} aria-label={d === -1 ? 'Last day' : `Day ${d}`}
                      onClick={() => set({ monthDays: on ? value.monthDays.filter((x) => x !== d) : [...value.monthDays, d] })}
                      className={clsx('h-8 rounded-md border text-xs font-medium', d === -1 && 'col-span-2', on ? 'border-accent bg-accent text-accent-ink' : 'border-line bg-surface hover:bg-surface-2')}>
                      {d === -1 ? 'Last' : d}
                    </button>
                  );
                })}
              </div>
            )}
            {value.monthMode === 'days' && !value.monthDays.length && <p className="mt-1 text-xs text-danger">Pick at least one day.</p>}
          </div>
          <label className="flex flex-wrap items-center gap-2 text-sm">
            <input type="radio" name="mm" checked={value.monthMode === 'relative'} onChange={() => set({ monthMode: 'relative' })} />
            The
            <Select aria-label="Which" className="!w-28" value={value.monthNth} disabled={value.monthMode !== 'relative'} onChange={(e) => set({ monthNth: Number(e.target.value) })}>
              <option value={1}>1st</option><option value={2}>2nd</option><option value={3}>3rd</option><option value={4}>4th</option><option value={-1}>last</option>
            </Select>
            <Select aria-label="Weekday" className="!w-32" value={value.monthWeekday} disabled={value.monthMode !== 'relative'} onChange={(e) => set({ monthWeekday: Number(e.target.value) })}>
              {WEEKDAYS.map((w, i) => <option key={w} value={i}>{w}</option>)}
            </Select>
          </label>
        </fieldset>
      )}

      {value.frequency === 'YEARLY' && (
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Month">{(id) => <Select id={id} value={value.yearMonth} onChange={(e) => set({ yearMonth: Number(e.target.value) })}>{MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}</Select>}</Field>
          <Field label="Day">{(id) => <Input id={id} type="number" min={1} max={31} value={value.yearDay} onChange={(e) => set({ yearDay: Number(e.target.value) })} className="w-20" />}</Field>
          <p className="pb-2 text-xs text-muted">29 Feb falls on 28 Feb in non-leap years.</p>
        </div>
      )}


      <fieldset>
        <legend className="mb-1 text-[13px] font-medium">Ends</legend>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
          <label className="flex items-center gap-2"><input type="radio" name="end" checked={endMode === 'never'} onChange={() => { setEndMode('never'); set({ endDate: '', maxOccurrences: '' }); }} />Never</label>
          <label className="flex items-center gap-2"><input type="radio" name="end" checked={endMode === 'date'} onChange={() => { setEndMode('date'); set({ maxOccurrences: '' }); }} />On
            <Input aria-label="End date" type="date" className="!h-9 !w-40" disabled={endMode !== 'date'} value={value.endDate} min={value.startDate} onChange={(e) => set({ endDate: e.target.value })} /></label>
          <label className="flex items-center gap-2"><input type="radio" name="end" checked={endMode === 'count'} onChange={() => { setEndMode('count'); set({ endDate: '' }); }} />After
            <Input aria-label="Number of occurrences" type="number" min={1} max={5000} className="!h-9 !w-24" disabled={endMode !== 'count'} value={value.maxOccurrences} onChange={(e) => set({ maxOccurrences: e.target.value })} /> occurrences</label>
        </div>
      </fieldset>

      <div className="rounded-lg border border-line bg-surface p-3" aria-live="polite">
        <div className="mb-2 flex items-center gap-2 text-[13px] font-medium"><CalendarClock className="size-4 text-accent" />Preview {preview.data?.valid && <span className="font-normal text-muted">— {preview.data.description}</span>}</div>
        {preview.data && !preview.data.valid && <ul className="list-disc pl-5 text-sm text-danger">{preview.data.errors.map((e) => <li key={e}>{e}</li>)}</ul>}
        {preview.data?.valid && (preview.data.dates.length ? (
          <div className="flex flex-wrap gap-1.5">
            {preview.data.dates.map((d) => <span key={d} className="rounded-md bg-surface-2 px-2 py-1 text-xs tabular-nums">{fmtDay(d)}</span>)}
            {preview.data.dates.length >= 12 && <span className="px-1 py-1 text-xs text-muted">…</span>}
          </div>
        ) : <p className="text-sm text-muted">No occurrences with these settings.</p>)}
        {!preview.data && <p className="text-sm text-muted">Fill in the schedule to preview it.</p>}
      </div>
    </div>
  );
}
