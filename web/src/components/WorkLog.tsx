import { useMutation, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { ArrowDown, ArrowUp, Check, Clock, ListChecks, Plus, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fmtDay, fmtMinutes, todayKey } from '../lib/format';
import type { InstanceDetail, Worklog } from '../lib/types';
import { Button, Input, useUi } from './ui';

const CHECKLIST_LOCKED = ['COMPLETED', 'APPROVED', 'DISPOSED', 'CANCELLED', 'SKIPPED'];
const TIME_LOCKED = ['DISPOSED', 'CANCELLED', 'SKIPPED'];

function useWorklogMutation() {
  const qc = useQueryClient();
  const { toast } = useUi();
  return useMutation({
    mutationFn: ({ path, method, body }: { path: string; method?: string; body?: unknown }) => api<Worklog>(path, { method, body }),
    onSuccess: () => qc.invalidateQueries(),
    onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Something went wrong'),
  });
}

/** Checklist inside a work item. Assignee + assigner can edit while the work is open or in review. */
export function Checklist({ t }: { t: InstanceDetail }) {
  const { user } = useAuth();
  const m = useWorklogMutation();
  const [text, setText] = useState('');
  const [editing, setEditing] = useState<{ id: number; text: string } | null>(null);
  // Mirrors the server rule: the assignee, the assigner or a Super Admin, while the work isn't finished.
  const canEdit = (t.assignee.id === user!.id || t.task.createdBy.id === user!.id || user!.role === 'SUPER_ADMIN') && !CHECKLIST_LOCKED.includes(t.status);
  const items = t.checklist;
  if (!items.length && !canEdit) return null;
  const done = items.filter((i) => i.done).length;
  const base = `/instances/${t.id}/checklist`;
  const add = () => { const v = text.trim(); if (v) m.mutate({ path: base, body: { text: v } }, { onSuccess: () => setText('') }); };

  return (
    <section aria-label="Checklist">
      <h3 className="mb-1.5 flex items-center gap-1.5 text-[13px] font-semibold"><ListChecks className="size-4" />Checklist
        {items.length > 0 && <span className="font-normal text-muted">{done}/{items.length}</span>}
      </h3>
      {items.length > 0 && (
        <div className="mb-2 h-1.5 overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-valuenow={done} aria-valuemin={0} aria-valuemax={items.length} aria-label="Checklist progress">
          <div className="h-full rounded-full bg-ok transition-all" style={{ width: `${(done / items.length) * 100}%` }} />
        </div>
      )}
      <ul className="space-y-0.5">
        {items.map((it, idx) => (
          <li key={it.id} className="group flex items-center gap-2 rounded-lg px-1 py-1 hover:bg-surface-2/70">
            <button type="button" role="checkbox" aria-checked={it.done} aria-label={it.text} disabled={!canEdit || m.isPending}
              onClick={() => m.mutate({ path: `${base}/${it.id}`, method: 'PATCH', body: { done: !it.done } })}
              className={clsx('flex size-[18px] shrink-0 items-center justify-center rounded border-2 transition-colors', it.done ? 'border-ok bg-ok text-ok-ink' : 'border-muted/50 hover:border-ok', !canEdit && 'cursor-default')}>
              {it.done && <Check className="size-3" strokeWidth={3} />}
            </button>
            {editing?.id === it.id ? (
              <form className="flex flex-1 gap-1" onSubmit={(e) => { e.preventDefault(); if (editing.text.trim()) m.mutate({ path: `${base}/${it.id}`, method: 'PATCH', body: { text: editing.text } }, { onSuccess: () => setEditing(null) }); }}>
                <Input data-autofocus aria-label="Edit checklist item" className="!h-8" value={editing.text} maxLength={300} onChange={(e) => setEditing({ ...editing, text: e.target.value })} onKeyDown={(e) => e.key === 'Escape' && setEditing(null)} />
                <Button size="sm" type="submit" variant="primary">Save</Button>
              </form>
            ) : (
              <span className={clsx('flex-1 text-sm', it.done && 'text-muted line-through', canEdit && 'cursor-text')} onDoubleClick={() => canEdit && setEditing({ id: it.id, text: it.text })}>{it.text}</span>
            )}
            {canEdit && editing?.id !== it.id && (
              <span className="flex shrink-0 gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
                <button className="rounded p-0.5 text-muted hover:bg-surface-2 disabled:opacity-30" aria-label={`Move “${it.text}” up`} disabled={idx === 0} onClick={() => m.mutate({ path: `${base}/${it.id}`, method: 'PATCH', body: { position: idx - 1 } })}><ArrowUp className="size-3.5" /></button>
                <button className="rounded p-0.5 text-muted hover:bg-surface-2 disabled:opacity-30" aria-label={`Move “${it.text}” down`} disabled={idx === items.length - 1} onClick={() => m.mutate({ path: `${base}/${it.id}`, method: 'PATCH', body: { position: idx + 1 } })}><ArrowDown className="size-3.5" /></button>
                <button className="rounded p-0.5 text-muted hover:bg-surface-2 hover:text-danger" aria-label={`Delete “${it.text}”`} onClick={() => m.mutate({ path: `${base}/${it.id}`, method: 'DELETE' })}><Trash2 className="size-3.5" /></button>
              </span>
            )}
          </li>
        ))}
      </ul>
      {canEdit && (
        <form className="mt-1 flex items-center gap-2 px-1" onSubmit={(e) => { e.preventDefault(); add(); }}>
          <Plus className="size-4 text-muted" aria-hidden />
          <input aria-label="Add a checklist item" value={text} maxLength={300} onChange={(e) => setText(e.target.value)} placeholder="Add an item and press Enter…"
            className="h-8 flex-1 bg-transparent text-sm outline-none placeholder:text-muted" />
        </form>
      )}
      {canEdit && items.length > 0 && <p className="mt-1 px-1 text-[11px] text-muted">Double-click an item to rename it.</p>}
    </section>
  );
}

/** Time spent vs estimate, and the assignee's time log. */
export function TimeLog({ t }: { t: InstanceDetail }) {
  const { user } = useAuth();
  const m = useWorklogMutation();
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ h: '', min: '30', note: '', date: todayKey() });
  const isAssignee = t.assignee.id === user!.id;
  const canLog = isAssignee && !TIME_LOCKED.includes(t.status);
  const est = t.task.estimatedMinutes;
  if (!t.timeEntries.length && !canLog && !est) return null;
  const spent = t.timeSpentMinutes;
  const pct = est ? Math.min(100, (spent / est) * 100) : 0;
  const over = !!est && spent > est;
  const minutes = (Number(f.h) || 0) * 60 + (Number(f.min) || 0);

  return (
    <section aria-label="Time tracking">
      <h3 className="mb-1.5 flex items-center gap-1.5 text-[13px] font-semibold"><Clock className="size-4" />Time tracking</h3>
      <div className="flex items-baseline gap-2 text-sm">
        <span className="text-lg font-semibold tabular-nums">{fmtMinutes(spent)}</span>
        <span className="text-muted">logged{est ? <> of <b className="font-medium text-ink">{fmtMinutes(est)}</b> estimated</> : ''}</span>
        {over && <span className="text-xs font-medium text-danger">{fmtMinutes(spent - est!)} over</span>}
      </div>
      {!!est && (
        <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100} aria-label="Time used of estimate">
          <div className={clsx('h-full rounded-full', over ? 'bg-danger' : 'bg-accent')} style={{ width: `${pct}%` }} />
        </div>
      )}
      {t.timeEntries.length > 0 && (
        <ul className="mt-2 divide-y divide-line rounded-lg border border-line text-sm">
          {t.timeEntries.map((e) => (
            <li key={e.id} className="group flex items-center gap-2 px-2.5 py-1.5">
              <span className="w-16 shrink-0 font-medium tabular-nums">{fmtMinutes(e.minutes)}</span>
              <span className="min-w-0 flex-1 truncate text-muted">{e.note || '—'}</span>
              <span className="shrink-0 text-xs text-muted">{fmtDay(e.loggedOn)}</span>
              {(e.user.id === user!.id || user!.role === 'SUPER_ADMIN') && !TIME_LOCKED.includes(t.status) && (
                <button className="rounded p-0.5 text-muted opacity-0 hover:text-danger focus:opacity-100 group-hover:opacity-100" aria-label={`Delete ${fmtMinutes(e.minutes)} entry`} onClick={() => m.mutate({ path: `/instances/${t.id}/time/${e.id}`, method: 'DELETE' })}><X className="size-3.5" /></button>
              )}
            </li>
          ))}
        </ul>
      )}
      {canLog && (open ? (
        <form className="mt-2 space-y-2 rounded-lg border border-line p-2.5" onSubmit={(e) => { e.preventDefault(); if (minutes > 0) m.mutate({ path: `/instances/${t.id}/time`, body: { minutes, note: f.note, date: f.date } }, { onSuccess: () => { setOpen(false); setF({ h: '', min: '30', note: '', date: todayKey() }); } }); }}>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <label className="flex items-center gap-1">
              <Input aria-label="Hours" type="number" min={0} max={24} className="!h-8 !w-16" value={f.h} onChange={(e) => setF({ ...f, h: e.target.value })} placeholder="0" /> h</label>
            <label className="flex items-center gap-1">
              <Input aria-label="Minutes" type="number" min={0} max={59} className="!h-8 !w-16" value={f.min} onChange={(e) => setF({ ...f, min: e.target.value })} /> m</label>
            <Input aria-label="Date worked" type="date" className="!h-8 !w-auto" max={todayKey()} value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} />
          </div>
          <Input aria-label="What did you work on? (optional)" className="!h-8" placeholder="What did you work on? (optional)" maxLength={500} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
          <div className="flex justify-end gap-2">
            <Button size="sm" onClick={() => setOpen(false)}>Cancel</Button>
            <Button size="sm" type="submit" variant="primary" loading={m.isPending} disabled={minutes <= 0 || minutes > 1440}>Log {minutes > 0 ? fmtMinutes(minutes) : 'time'}</Button>
          </div>
        </form>
      ) : <button className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline" onClick={() => setOpen(true)}><Plus className="size-3.5" />Log time</button>)}
    </section>
  );
}
