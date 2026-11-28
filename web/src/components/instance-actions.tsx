import { celebrate } from './Motion';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Paperclip, X } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { api, ApiError } from '../lib/api';
import { ALL_DAY, dateKey, fileSize, todayKey } from '../lib/format';
import type { Instance, Priority, Recurrence } from '../lib/types';
import { RecurrenceEditor, recurrencePayload } from './RecurrenceEditor';
import { RichEditor } from './RichEditor';
import { Button, Field, Input, Modal, Select, Textarea, Toggle, useUi } from './ui';
import { UserPicker } from './UserPicker';

type Inst = Pick<Instance, 'id' | 'title' | 'evidenceRequired' | 'seriesId' | 'scheduledDate'> & Partial<Instance>;

export function useInvalidate() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries();
}

/** Runs a lifecycle action, collecting any required remarks first. Returns a function you call from buttons. */
export function useInstanceActions(opts: { onComplete?: (inst: Inst) => void; onReassign?: (inst: Inst) => void; onEdit?: (inst: Inst) => void } = {}) {
  const { prompt, toast } = useUi();
  const invalidate = useInvalidate();

  const exec = useMutation({
    mutationFn: ({ id, action, body }: { id: number; action: string; body?: object }) => api(`/instances/${id}/actions/${action}`, { body: body ?? {} }),
    onSuccess: (_d, v) => { invalidate(); toast.success(DONE[v.action] ?? 'Done'); },
    onError: (e) => { toast.error(e instanceof ApiError ? e.message : 'Action failed'); invalidate(); },
  });
  const go = (id: number, action: string, body?: object) => exec.mutateAsync({ id, action, body }).catch(() => {});

  const run = async (action: string, inst: Inst) => {
    switch (action) {
      case 'start': return go(inst.id, 'start');
      case 'complete': return opts.onComplete?.(inst);
      case 'reassign': return opts.onReassign?.(inst);
      case 'edit': return opts.onEdit?.(inst);
      case 'approve': {
        const r = await prompt({ title: `Approve “${inst.title}”`, label: 'Remarks (optional)', confirmLabel: 'Approve' });
        return r === null ? undefined : go(inst.id, 'approve', { remarks: r });
      }
      case 'reject':
      case 'return': {
        const reject = action === 'reject';
        const r = await prompt({ title: reject ? `Reject “${inst.title}”` : `Return “${inst.title}” for correction`, label: reject ? 'Why is it being rejected?' : 'What needs to be corrected?', required: true, confirmLabel: reject ? 'Reject' : 'Return to assignee', danger: reject });
        return r === null ? undefined : go(inst.id, 'return', { remarks: r, decision: reject ? 'REJECTED' : 'RETURNED' });
      }
      case 'dispose': {
        const r = await prompt({ title: `Dispose “${inst.title}”`, message: 'Disposing closes the task permanently. It moves to the archive and becomes read-only for everyone except via its history.', label: 'Closing remarks (optional)', confirmLabel: 'Dispose task' });
        return r === null ? undefined : go(inst.id, 'dispose', { remarks: r });
      }
      case 'reopen': {
        const r = await prompt({ title: `Reopen “${inst.title}”`, label: 'Why is it being reopened?', required: true, confirmLabel: 'Reopen' });
        return r === null ? undefined : go(inst.id, 'reopen', { remarks: r });
      }
      case 'cancel': {
        const r = await prompt({ title: `Cancel “${inst.title}”`, message: 'The assignee will be notified. This cannot be undone.', label: 'Reason for cancelling', required: true, confirmLabel: 'Cancel task', danger: true });
        return r === null ? undefined : go(inst.id, 'cancel', { remarks: r });
      }
      case 'skip': {
        const r = await prompt({ title: `Skip the ${inst.scheduledDate} occurrence`, message: 'Only this occurrence is skipped; the rest of the series is unaffected.', label: 'Reason for skipping', required: true, confirmLabel: 'Skip occurrence' });
        return r === null ? undefined : go(inst.id, 'skip', { remarks: r });
      }
    }
  };
  return { run, go, busy: exec.isPending };
}

const DONE: Record<string, string> = {
  start: 'Started', complete: 'Marked complete', approve: 'Approved', return: 'Sent back to the assignee', dispose: 'Task disposed', reopen: 'Task reopened',
  cancel: 'Task cancelled', skip: 'Occurrence skipped', reassign: 'Reassigned',
};

export const ACTION_META: Record<string, { label: string; variant: 'primary' | 'secondary' | 'success' | 'danger' | 'ghost' }> = {
  start: { label: 'Start working', variant: 'primary' },
  complete: { label: 'Mark complete', variant: 'success' },
  approve: { label: 'Approve', variant: 'success' },
  return: { label: 'Return for correction', variant: 'secondary' },
  reject: { label: 'Reject', variant: 'danger' },
  dispose: { label: 'Dispose', variant: 'primary' },
  reopen: { label: 'Reopen', variant: 'secondary' },
  reassign: { label: 'Reassign', variant: 'secondary' },
  edit: { label: 'Edit', variant: 'secondary' },
  skip: { label: 'Skip this occurrence', variant: 'secondary' },
  cancel: { label: 'Cancel task', variant: 'ghost' },
};

// ---- Completion (remarks + evidence) -----------------------------------------------------------------------

export function CompleteModal({ inst, onClose }: { inst: Inst; onClose: () => void }) {
  const [remarks, setRemarks] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const invalidate = useInvalidate();
  const { toast } = useUi();
  const m = useMutation({
    mutationFn: async () => {
      for (const f of files) { const fd = new FormData(); fd.append('file', f); await api(`/instances/${inst.id}/evidence`, { form: fd }); }
      return api<{ instance: Instance }>(`/instances/${inst.id}/actions/complete`, { body: { remarks } });
    },
    onSuccess: (r) => { invalidate(); celebrate(); toast.success(r.instance.status === 'PENDING_REVIEW' ? 'Submitted for review 🎉' : 'Marked complete 🎉'); onClose(); },
    onError: (e) => { setErr(e instanceof ApiError ? e.message : 'Could not complete the task'); invalidate(); },
  });
  const needFile = inst.evidenceRequired && files.length === 0;
  return (
    <Modal title="Mark as complete" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="success" loading={m.isPending} disabled={!remarks.trim()} onClick={() => { setErr(null); m.mutate(); }}>Complete</Button></>}>
      <p className="mb-3 text-sm text-muted">“{inst.title}”</p>
      {err && <div role="alert" className="mb-3 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">{err}</div>}
      <Field label="Completion remarks *" hint="Tell your reviewer what was done.">{(id) => <Textarea id={id} data-autofocus value={remarks} onChange={(e) => setRemarks(e.target.value)} maxLength={2000} />}</Field>
      <div className="mt-4">
        <div className="mb-1 text-[13px] font-medium">Evidence {inst.evidenceRequired ? <span className="text-danger">(required)</span> : <span className="font-normal text-muted">(optional)</span>}</div>
        <input ref={fileRef} type="file" multiple hidden onChange={(e) => { setFiles([...files, ...Array.from(e.target.files ?? [])]); e.target.value = ''; }} />
        <Button size="sm" onClick={() => fileRef.current?.click()}><Paperclip className="size-4" />Attach files</Button>
        <ul className="mt-2 space-y-1">
          {files.map((f, i) => (
            <li key={i} className="flex items-center gap-2 rounded-lg bg-surface-2 px-3 py-1.5 text-sm"><span className="flex-1 truncate">{f.name}</span><span className="text-xs text-muted">{fileSize(f.size)}</span>
              <button type="button" aria-label={`Remove ${f.name}`} onClick={() => setFiles(files.filter((_, j) => j !== i))}><X className="size-4 text-muted" /></button></li>
          ))}
        </ul>
        {needFile && <p className="mt-1 text-xs text-danger">Attach at least one file to complete this task.</p>}
      </div>
    </Modal>
  );
}

// ---- Reassign ----------------------------------------------------------------------------------------------

export function ReassignModal({ inst, onClose }: { inst: Inst; onClose: () => void }) {
  const [to, setTo] = useState<number[]>([]);
  const [reason, setReason] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const invalidate = useInvalidate();
  const { toast } = useUi();
  const m = useMutation({
    mutationFn: () => api(`/instances/${inst.id}/actions/reassign`, { body: { toUserId: to[0], remarks: reason } }),
    onSuccess: () => { invalidate(); toast.success('Reassigned'); onClose(); },
    onError: (e) => setErr(e instanceof ApiError ? e.message : 'Could not reassign'),
  });
  return (
    <Modal title="Reassign task" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={m.isPending} disabled={!to.length} onClick={() => m.mutate()}>Reassign</Button></>}>
      <p className="mb-3 text-sm text-muted">“{inst.title}” is currently with <b className="text-ink">{inst.assignee?.name}</b>. Their progress on it will be reset.</p>
      {err && <div role="alert" className="mb-3 rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{err}</div>}
      <Field label="New assignee">{(id) => <UserPicker id={id} multi={false} value={to} onChange={setTo} exclude={inst.assignee ? [inst.assignee.id] : []} projectId={inst.task?.projectId ?? null} />}</Field>
      <Field label="Reason (optional)" className="mt-3">{(id) => <Input id={id} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
    </Modal>
  );
}

// ---- Edit (this occurrence / this and future / whole series) -----------------------------------------------

export function EditModal({ inst, onClose }: { inst: Inst & Instance; onClose: () => void }) {
  const recurring = !!inst.seriesId;
  const [scope, setScope] = useState<'THIS' | 'FUTURE' | 'SERIES'>('THIS');
  const [title, setTitle] = useState(inst.title);
  const [description, setDescription] = useState(inst.description);
  const [priority, setPriority] = useState<Priority>(inst.priority);
  const [evidence, setEvidence] = useState(inst.evidenceRequired);
  const [approval, setApproval] = useState(inst.requiresApproval);
  // Date-only: a task is open from the start of its start day to the end of its due day.
  const [sd, setSd] = useState(dateKey(inst.startAt)); const st = ALL_DAY.startTime;
  const [dd, setDd] = useState(dateKey(inst.dueAt)); const dt = ALL_DAY.endTime;
  const tod = { s: ALL_DAY.startTime, e: ALL_DAY.endTime };
  const [changePattern, setChangePattern] = useState(false);
  const [rec, setRec] = useState<Recurrence>({
    frequency: (inst.series?.frequency as any) ?? 'DAILY', interval: inst.series?.interval ?? 1, byWeekday: [], monthMode: 'day', monthDay: 1, monthDays: [], monthNth: 1, monthWeekday: 1, yearMonth: 1, yearDay: 1,
    startDate: scope === 'FUTURE' ? inst.scheduledDate : todayKey(), endDate: '', maxOccurrences: '', startTime: tod.s, endTime: tod.e,
  });
  const [err, setErr] = useState<string | null>(null);
  const invalidate = useInvalidate();
  const { toast } = useUi();

  const m = useMutation({
    mutationFn: () => {
      const body: any = { scope, title, description, priority, evidenceRequired: evidence, requiresApproval: approval };
      if (scope === 'THIS') Object.assign(body, { startDate: sd, startTime: st, dueDate: dd, dueTime: dt });
      else if (recurring) {
        if (tod.s !== inst.series?.startTime || tod.e !== inst.series?.endTime) Object.assign(body, { startTimeOfDay: tod.s, endTimeOfDay: tod.e });
        if (changePattern) { const p = recurrencePayload({ ...rec, startDate: rec.startDate }); body.pattern = { frequency: p.frequency, interval: p.interval, byWeekday: p.byWeekday, monthDay: p.monthDay, monthDays: p.monthDays, monthNth: p.monthNth, monthWeekday: p.monthWeekday, yearMonth: p.yearMonth, yearDay: p.yearDay, endDate: p.endDate, maxOccurrences: p.maxOccurrences }; }
      } else Object.assign(body, { startDate: sd, startTime: st, dueDate: dd, dueTime: dt });
      return api(`/instances/${inst.id}`, { method: 'PATCH', body });
    },
    onSuccess: () => { invalidate(); toast.success(scope === 'THIS' ? 'Task updated' : scope === 'FUTURE' ? 'This and future occurrences updated' : 'Series updated'); onClose(); },
    onError: (e) => setErr(e instanceof ApiError ? e.message : 'Could not save changes'),
  });

  const scopes: { id: typeof scope; label: string; hint: string }[] = recurring
    ? [{ id: 'THIS', label: 'Only this occurrence', hint: inst.scheduledDate }, { id: 'FUTURE', label: 'This and future occurrences', hint: 'Completed occurrences are never changed' }, { id: 'SERIES', label: 'Entire series', hint: 'All occurrences that are not yet finished' }]
    : [{ id: 'THIS', label: 'This task', hint: '' }];

  return (
    <Modal wide title="Edit task" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={m.isPending} disabled={!title.trim()} onClick={() => { setErr(null); m.mutate(); }}>Save changes</Button></>}>
      <div className="space-y-4">
        {err && <div role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">{err}</div>}
        {recurring && (
          <fieldset className="rounded-xl border border-line p-3">
            <legend className="px-1 text-[13px] font-medium">Apply changes to</legend>
            <div className="space-y-1">
              {scopes.map((s) => (
                <label key={s.id} className="flex cursor-pointer items-start gap-2 rounded-lg px-2 py-1.5 hover:bg-surface-2">
                  <input type="radio" className="mt-1" name="scope" checked={scope === s.id} onChange={() => setScope(s.id)} />
                  <span className="text-sm">{s.label}<span className="block text-xs text-muted">{s.hint}</span></span>
                </label>
              ))}
            </div>
          </fieldset>
        )}
        <Field label="Title">{(id) => <Input id={id} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />}</Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Priority">{(id) => <Select id={id} value={priority} onChange={(e) => setPriority(e.target.value as Priority)}><option value="LOW">Low</option><option value="MEDIUM">Medium</option><option value="HIGH">High</option><option value="CRITICAL">Urgent</option></Select>}</Field>
        </div>
        {(scope === 'THIS' || !recurring) ? (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Field label="Start date">{(id) => <Input id={id} type="date" value={sd} onChange={(e) => setSd(e.target.value)} />}</Field>
            <Field label="Due date">{(id) => <Input id={id} type="date" value={dd} min={sd} onChange={(e) => setDd(e.target.value)} />}</Field>
          </div>
        ) : (
          <>
            <Toggle checked={changePattern} onChange={setChangePattern} label="Change the repeat pattern" hint={`Untouched occurrences from ${scope === 'FUTURE' ? inst.scheduledDate : 'today'} onward are re-planned; anything already started or finished is kept.`} />
            {changePattern && <RecurrenceEditor value={{ ...rec, startDate: scope === 'FUTURE' ? inst.scheduledDate : todayKey(), startTime: tod.s, endTime: tod.e }} onChange={setRec} hideStart />}
          </>
        )}
        <Field label="Description">{() => <RichEditor label="Description" value={description} onChange={setDescription} />}</Field>
        <div className="rounded-xl border border-line px-4 py-2">
          <Toggle checked={approval} onChange={setApproval} label="Requires manager review" />
          <Toggle checked={evidence} onChange={setEvidence} label="Completion evidence is mandatory" />
        </div>
      </div>
    </Modal>
  );
}

export function ActionButtons({ actions, inst, run, busy, size = 'md', only }: { actions: string[]; inst: Inst; run: (a: string, i: Inst) => void; busy?: boolean; size?: 'sm' | 'md'; only?: string[] }): ReactNode {
  const list = actions.flatMap((a) => (a === 'return' ? ['return', 'reject'] : [a])).filter((a) => ACTION_META[a] && (!only || only.includes(a)));
  return list.map((a) => (
    <Button key={a} size={size} variant={ACTION_META[a].variant} disabled={busy} onClick={() => run(a, inst)}>{ACTION_META[a].label}</Button>
  ));
}
