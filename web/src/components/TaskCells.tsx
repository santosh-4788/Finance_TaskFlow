/**
 * Notion-style interactive cells for task tables: click the status, priority, assignee or bell to change it in place.
 * Every change goes through the existing API (workflow actions, PATCH edit, assignee/reminder endpoints), so the
 * server still enforces who may do what; options the user can't use are shown disabled with the reason.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { AlertTriangle, Bell, BellRing, ChevronDown, Clock, UserMinus, UserPlus } from 'lucide-react';
import { useState } from 'react';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { addDays, ALL_DAY, dateKey, fmtDate, PRIORITY, STATUS_LABEL, todayKey } from '../lib/format';
import { GROUP } from '../lib/projects';
import { addPeopleExclude, isWaitingOnOthers, type Instance, type Priority, type ProjectTask, type StatusGroup, type TaskRelations } from '../lib/types';
import { CompleteModal, useInstanceActions } from './instance-actions';
import { MenuItem, MenuLabel, MenuSep, Popover } from './Popover';
import { ReminderQuick } from './ReminderQuick';
import { celebrate } from './Motion';
import { Avatar, Button, useUi } from './ui';
import { UserPicker } from './UserPicker';

const PRIORITIES: Priority[] = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];
const NOT_YOURS = 'Not available to you for this task right now';

// ---- Status ----------------------------------------------------------------------------------------------------

type TargetId = 'TODO' | 'IN_PROGRESS' | 'REVIEW' | 'DONE' | 'ARCHIVED' | 'CANCELLED';
const TARGETS: { id: TargetId; label: string; group: StatusGroup }[] = [
  { id: 'TODO', label: 'To do', group: 'TODO' },
  { id: 'IN_PROGRESS', label: 'In progress', group: 'IN_PROGRESS' },
  { id: 'REVIEW', label: 'Under review', group: 'REVIEW' },
  { id: 'DONE', label: 'Completed', group: 'DONE' },
  { id: 'ARCHIVED', label: 'Archived', group: 'DONE' },
  { id: 'CANCELLED', label: 'Cancelled', group: 'CLOSED' },
];
const currentTarget = (t: Pick<ProjectTask, 'status' | 'group'>): TargetId =>
  t.status === 'DISPOSED' ? 'ARCHIVED' : t.group === 'CLOSED' ? 'CANCELLED' : t.group === 'REVIEW' ? 'REVIEW' : t.group;

/** How a target can be reached by this user: a direct status change, the assignee's "complete" flow, or not at all. */
function route(t: ProjectTask, x: TargetId): { kind: 'set' | 'complete' | 'none'; why?: string } {
  if (t.actions.includes(`to:${x}`)) return { kind: 'set' };
  if ((x === 'REVIEW' || x === 'DONE') && t.actions.includes('complete')) return { kind: 'complete' };
  if (['DISPOSED', 'CANCELLED', 'SKIPPED'].includes(t.status)) return { kind: 'none', why: 'Closed work is read-only' };
  if (x === 'ARCHIVED') return { kind: 'none', why: 'Complete it first' };
  return { kind: 'none', why: 'Only the assigner can set this' };
}

export function StatusMenu({ t }: { t: ProjectTask }) {
  const [completing, setCompleting] = useState<Instance | null>(null);
  const qc = useQueryClient();
  const { toast, prompt } = useUi();
  const m = useMutation({
    mutationFn: ({ to, remarks }: { to: TargetId; remarks?: string }) => api(`/instances/${t.id}/status`, { body: { to, remarks } }),
    onSuccess: (_d, v) => { qc.invalidateQueries(); if (v.to === 'DONE') celebrate(); toast.success(`Moved to ${TARGETS.find((x) => x.id === v.to)!.label}`); },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Could not change the status'),
  });
  const cur = currentTarget(t);
  // Submitted, but co-assignees are still working: this person is done; the task isn't under review yet.
  const waiting = isWaitingOnOthers(t);
  const g = GROUP[waiting ? 'DONE' : t.group];
  const label = waiting ? 'Completed' : TARGETS.find((x) => x.id === cur)!.label;
  const tip = waiting ? `Completed · waiting for ${t.waitingOn} other assignee${t.waitingOn === 1 ? '' : 's'} before review` : STATUS_LABEL[t.status];
  const choose = async (x: TargetId) => {
    const r = route(t, x);
    if (r.kind === 'complete') return setCompleting(t as unknown as Instance);
    if (r.kind !== 'set') return;
    if (x === 'CANCELLED') {
      const why = await prompt({ title: `Cancel “${t.title}”?`, message: 'The assignee is notified. Cancelled work is read-only.', label: 'Reason (optional)', confirmLabel: 'Cancel task', danger: true });
      if (why === null) return;
      return m.mutate({ to: x, remarks: why || undefined });
    }
    if (x === 'TODO' && t.group === 'REVIEW') {
      const why = await prompt({ title: `Send “${t.title}” back`, label: 'What needs to change? (optional)', confirmLabel: 'Send back' });
      if (why === null) return;
      return m.mutate({ to: x, remarks: why || undefined });
    }
    m.mutate({ to: x });
  };
  return (
    <>
      <Popover label={`Change status of ${t.title}`} width={250} trigger={({ toggle, ref, open }) => (
        <button ref={ref} onClick={toggle} aria-haspopup="menu" aria-expanded={open} aria-label={`Status: ${label}. Change status`} title={tip} disabled={m.isPending}
          className={clsx('group/s inline-flex items-center gap-1.5 whitespace-nowrap rounded-full py-0.5 pl-2 pr-1.5 text-xs font-medium ring-accent/40 transition hover:ring-2', g.cls)}>
          <span className={clsx('size-1.5 rounded-full', g.dot)} aria-hidden />{label}{t.status === 'RETURNED' && ' · returned'}
          <ChevronDown className="size-3 opacity-50 group-hover/s:opacity-100" />
        </button>
      )}>
        {(close) => (
          <>
            <MenuLabel>Set status</MenuLabel>
            {TARGETS.map((x) => {
              const r = route(t, x.id);
              const on = cur === x.id;
              return (
                <MenuItem key={x.id} checked={on} disabled={!on && r.kind === 'none'}
                  hint={on ? 'Current status' : r.kind === 'complete' ? (x.id === 'DONE' && t.requiresApproval ? 'Submits for review' : 'Add completion remarks') : r.kind === 'none' ? r.why : undefined}
                  onClick={() => { if (on || r.kind === 'none') return; close(); void choose(x.id); }}>
                  <span className="inline-flex items-center gap-2"><span className={clsx('size-2 rounded-full', GROUP[x.group].dot)} />{x.label}</span>
                </MenuItem>
              );
            })}
          </>
        )}
      </Popover>
      {completing && <CompleteModal inst={completing} onClose={() => setCompleting(null)} />}
    </>
  );
}

// ---- Priority --------------------------------------------------------------------------------------------------

export function PriorityMenu({ t }: { t: Pick<ProjectTask, 'id' | 'title' | 'priority' | 'actions' | 'group' | 'status'> }) {
  const qc = useQueryClient();
  const { toast } = useUi();
  const m = useMutation({
    mutationFn: (priority: Priority) => api(`/instances/${t.id}/priority`, { body: { priority } }),
    onSuccess: (_d, p) => { qc.invalidateQueries(); toast.success(`Priority set to ${PRIORITY[p].label}`); },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Could not change priority'),
  });
  const p = PRIORITY[t.priority];
  const editable = t.actions.includes('priority');
  return (
    <Popover label={`Change priority of ${t.title}`} width={220} trigger={({ toggle, ref, open }) => (
      <button ref={ref} onClick={toggle} aria-haspopup="menu" aria-expanded={open} aria-label={`Priority: ${p.label}. Change priority`} disabled={m.isPending}
        className={clsx('group/p inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium ring-accent/40 hover:ring-2', p.cls)}>
        {(t.priority === 'CRITICAL' || t.priority === 'HIGH') && <AlertTriangle className="size-3" />}{p.label}<ChevronDown className="size-3 opacity-50 group-hover/p:opacity-100" />
      </button>
    )}>
      {(close) => (
        <>
          <MenuLabel>Priority</MenuLabel>
          {PRIORITIES.map((x) => (
            <MenuItem key={x} checked={x === t.priority} disabled={!editable && x !== t.priority} onClick={() => { close(); if (x !== t.priority && editable) m.mutate(x); }}>
              <span className={clsx('rounded px-1.5 py-0.5 text-xs font-medium', PRIORITY[x].cls)}>{PRIORITY[x].label}</span>
            </MenuItem>
          ))}
          {!editable && <p className="px-2.5 py-1.5 text-[11px] text-muted">{t.status === 'DISPOSED' || t.group === 'CLOSED' ? 'Archived or cancelled work is read-only.' : 'Only the assignee or the assigner can change the priority.'}</p>}
        </>
      )}
    </Popover>
  );
}

// ---- Assignees -------------------------------------------------------------------------------------------------

export function AssigneeMenu({ t }: { t: ProjectTask }) {
  const [open, setOpen] = useState(false);
  const [add, setAdd] = useState<number[]>([]);
  const qc = useQueryClient();
  const { toast, prompt } = useUi();
  const rel = useQuery({ queryKey: ['relations', t.taskId], queryFn: () => api<TaskRelations>(`/tasks/${t.taskId}/relations`), enabled: open });
  const r = rel.data;
  const onErr = (e: unknown) => toast.error(e instanceof ApiError ? e.message : 'Something went wrong');
  const addM = useMutation({ mutationFn: () => api(`/tasks/${t.taskId}/assignees`, { body: { userIds: add } }), onSuccess: () => { setAdd([]); qc.invalidateQueries(); toast.success('Assignees added and notified'); }, onError: onErr });
  const rmM = useMutation({ mutationFn: ({ uid, reason }: { uid: number; reason: string }) => api(`/tasks/${t.taskId}/assignees/${uid}?reason=${encodeURIComponent(reason)}`, { method: 'DELETE' }), onSuccess: () => { qc.invalidateQueries(); toast.success('Removed from the task'); }, onError: onErr });

  return (
    <Popover label={`Assignees of ${t.title}`} width={300} onOpenChange={setOpen} trigger={({ toggle, ref, open: o }) => {
      return (
        <button ref={ref} onClick={toggle} aria-haspopup="menu" aria-expanded={o} aria-label={`Assigned to ${t.assignee.name}. Show or change assignees`}
          className="inline-flex max-w-full items-center gap-1.5 whitespace-nowrap rounded-md px-1 py-0.5 hover:bg-surface-2">
          <Avatar name={t.assignee.name} size={20} /><span className="truncate">{t.assignee.name}</span>
          {t.actions.includes('add-assignee') && <UserPlus className="size-3.5 shrink-0 text-muted opacity-0 transition group-hover:opacity-100" aria-hidden />}
        </button>
      );
    }}>
      {() => (
        <div className="p-1.5">
          <MenuLabel>Assigned to this task</MenuLabel>
          {!r ? <p className="px-2.5 py-2 text-xs text-muted">Loading…</p> : (
            <ul className="space-y-0.5">
              {r.assignees.map((a) => (
                <li key={a.user.id} className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-surface-2">
                  <Avatar name={a.user.name} size={22} />
                  <span className="min-w-0 flex-1 truncate">{a.user.name}</span>
                  {a.group && <span className={clsx('rounded-full px-1.5 py-0.5 text-[10px] font-medium', GROUP[a.group].cls)}>{GROUP[a.group].label}</span>}
                  {a.overdue && <AlertTriangle className="size-3.5 text-danger" aria-label="Overdue" />}
                  {r.canEdit && r.state === 'ACTIVE' && r.assignees.length > 1 && (
                    <button role="menuitem" aria-label={`Remove ${a.user.name}`} title="Remove from task" className="rounded p-0.5 text-muted hover:text-danger"
                      onClick={async () => { const why = await prompt({ title: `Remove ${a.user.name} from “${t.title}”?`, message: 'Their unfinished work on this task is cancelled and they are notified.', label: 'Reason (optional)', confirmLabel: 'Remove', danger: true }); if (why !== null) rmM.mutate({ uid: a.user.id, reason: why }); }}>
                      <UserMinus className="size-3.5" />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {r?.canEdit && r.state === 'ACTIVE' && (
            <>
              <MenuSep />
              <MenuLabel>Add people</MenuLabel>
              <div className="space-y-2 px-1">
                <UserPicker inline value={add} onChange={setAdd} exclude={addPeopleExclude(r)} placeholder="Search people…" projectId={r.project?.id} />
                <Button size="sm" variant="primary" className="w-full" disabled={!add.length} loading={addM.isPending} onClick={() => addM.mutate()}>
                  <UserPlus className="size-4" />{add.length ? `Assign ${add.length} ${add.length === 1 ? 'person' : 'people'}` : 'Pick people above first'}
                </Button>
                {!add.length && <p className="text-[11px] font-medium text-accent">Click the search box to see everyone you can assign, then pick one or more.</p>}
                <p className="text-[11px] text-muted">{r.type === 'RECURRING' ? 'They get every occurrence from today.' : r.assignmentMode === 'SHARED' ? 'Shared task: completion by anyone completes it for all.' : 'Each person gets their own copy with the same due date.'}</p>
              </div>
            </>
          )}
        </div>
      )}
    </Popover>
  );
}

// ---- Due date --------------------------------------------------------------------------------------------------

/** Due date with clear urgency: overdue (red, days late), due today / within 2 days (amber), otherwise plain. */
export function DueCell({ t }: { t: Pick<ProjectTask, 'dueAt' | 'overdue' | 'group'> }) {
  const open = t.group === 'TODO' || t.group === 'IN_PROGRESS';
  const k = dateKey(t.dueAt);
  const today = todayKey();
  const daysLate = Math.floor((Date.now() - new Date(t.dueAt).getTime()) / 864e5);
  if (t.overdue)
    return <span className="inline-flex flex-col whitespace-nowrap font-medium text-danger"><span className="inline-flex items-center gap-1"><AlertTriangle className="size-3" />{fmtDate(t.dueAt)}</span><span className="text-[11px] font-normal">{daysLate < 1 ? 'Overdue today' : `${daysLate} day${daysLate === 1 ? '' : 's'} overdue`}</span></span>;
  if (open && k <= addDays(today, 2))
    return <span className="inline-flex flex-col whitespace-nowrap font-medium text-warn"><span className="inline-flex items-center gap-1"><Clock className="size-3" />{fmtDate(t.dueAt)}</span><span className="text-[11px] font-normal">{k === today ? 'Due today' : k === addDays(today, 1) ? 'Due tomorrow' : 'Due soon'}</span></span>;
  return <span className="whitespace-nowrap">{fmtDate(t.dueAt)}</span>;
}

// ---- Reminders -------------------------------------------------------------------------------------------------

/** Bell button: shows the task's reminder plan; the assigner can edit it. */
/** The bell on every task: one-click reminder presets (see ReminderQuick). */
export function ReminderButton({ t, labelled }: { t: Pick<ProjectTask, 'taskId' | 'title' | 'group' | 'actions' | 'dueAt'>; labelled?: boolean }) {
  return <ReminderQuick t={t} labelled={labelled} />;
}

// ---- Due date picker ---------------------------------------------------------------------------------------------

/** Click the due date to move it (the assigner, while the work is open). Start moves with it so the duration is kept. */
export function DueMenu({ t }: { t: ProjectTask }) {
  const qc = useQueryClient();
  const { toast } = useUi();
  const [day, setDay] = useState(dateKey(t.dueAt));
  const m = useMutation({
    mutationFn: ({ d }: { d: string }) => {
      const delta = Math.round((Date.parse(d + 'T00:00:00Z') - Date.parse(dateKey(t.dueAt) + 'T00:00:00Z')) / 864e5);
      return api(`/instances/${t.id}`, { method: 'PATCH', body: { scope: 'THIS', startDate: addDays(dateKey(t.startAt), delta), startTime: ALL_DAY.startTime, dueDate: d, dueTime: ALL_DAY.endTime } });
    },
    onSuccess: (_r, v) => { qc.invalidateQueries(); toast.success(`Due ${fmtDate(v.d + 'T12:00:00Z')} — assignee notified`); },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Could not change the due date'),
  });
  if (!t.actions.includes('edit')) return <DueCell t={t} />;
  const today = todayKey();
  const nextMon = addDays(today, ((8 - new Date(today + 'T00:00:00Z').getUTCDay()) % 7) || 7);
  const picks = [{ l: 'Today', d: today }, { l: 'Tomorrow', d: addDays(today, 1) }, { l: 'Next Monday', d: nextMon }, { l: 'In 1 week', d: addDays(today, 7) }];
  return (
    <Popover label={`Change due date of ${t.title}`} width={260} trigger={({ toggle, ref, open }) => (
      <button ref={ref} onClick={() => { setDay(dateKey(t.dueAt)); toggle(); }} aria-haspopup="menu" aria-expanded={open} aria-label={`Due ${fmtDate(t.dueAt)}. Change due date`}
        className="rounded-md px-1 py-0.5 text-left hover:bg-surface-2 hover:ring-2 hover:ring-accent/30">
        <DueCell t={t} />
      </button>
    )}>
      {(close) => (
        <div className="p-1">
          <MenuLabel>Due date</MenuLabel>
          {picks.map((p) => (
            <MenuItem key={p.l} checked={dateKey(t.dueAt) === p.d} onClick={() => { close(); if (p.d !== dateKey(t.dueAt)) m.mutate({ d: p.d }); }} hint={fmtDate(p.d + 'T12:00:00Z')}>{p.l}</MenuItem>
          ))}
          <MenuSep />
          <form className="flex flex-wrap items-center gap-1.5 px-1.5 pb-1.5" onSubmit={(e) => { e.preventDefault(); close(); m.mutate({ d: day }); }}>
            <input type="date" aria-label="Due date" value={day} onChange={(e) => setDay(e.target.value)} className="h-8 flex-1 rounded-md border border-line bg-surface px-2 text-sm" />
            <Button type="submit" size="sm" variant="primary" className="w-full" disabled={!day}>Set due date</Button>
          </form>
        </div>
      )}
    </Popover>
  );
}

// ---- Inline rename -----------------------------------------------------------------------------------------------

/** Click the pencil (or double-click the title) to rename. One-time tasks rename every open copy; occurrences only themselves. */
export function useRename(t: Pick<ProjectTask, 'id' | 'title' | 'series' | 'actions'>) {
  const qc = useQueryClient();
  const { toast } = useUi();
  const [editing, setEditing] = useState(false);
  const m = useMutation({
    mutationFn: (title: string) => api(`/instances/${t.id}`, { method: 'PATCH', body: { scope: t.series ? 'THIS' : 'SERIES', title } }),
    onSuccess: () => { qc.invalidateQueries(); toast.success('Renamed'); setEditing(false); },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Could not rename'),
  });
  const can = t.actions.includes('edit');
  const input = editing ? (
    <input autoFocus aria-label="Task name" defaultValue={t.title} maxLength={200}
      onKeyDown={(e) => { if (e.key === 'Enter') { const v = e.currentTarget.value.trim(); if (v && v !== t.title) m.mutate(v); else setEditing(false); } if (e.key === 'Escape') setEditing(false); }}
      onBlur={(e) => { const v = e.currentTarget.value.trim(); if (v && v !== t.title) m.mutate(v); else setEditing(false); }}
      className="h-7 min-w-0 flex-1 rounded-md border border-accent bg-surface px-2 text-sm font-medium outline-none ring-2 ring-accent/25" />
  ) : null;
  return { can, editing, start: () => can && setEditing(true), input };
}
