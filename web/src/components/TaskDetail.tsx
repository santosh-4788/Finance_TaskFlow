import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { AlertTriangle, ArrowRight, CalendarClock, CheckCheck, Download, Paperclip, Repeat, Send, X } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, API_BASE, ApiError } from '../lib/api';
import { fileSize, fmtDate, fmtDateTime, friendlyDue, PHASE_LABEL, PRIORITY, STATUS_CLS, STATUS_LABEL, timeAgo } from '../lib/format';
import { isWaitingOnOthers, type InstanceDetail, type ProjectTask } from '../lib/types';
import { ActionButtons, CompleteModal, EditModal, ReassignModal, useInstanceActions, useInvalidate } from './instance-actions';
import { TaskRelations } from './TaskRelations';
import { AddPeopleModal, ReminderLoader } from './TaskModals';
import { PriorityMenu, StatusMenu } from './TaskCells';
import { openNewTask } from './Layout';
import { useAuth } from '../lib/auth';
import { groupOf } from '../lib/projects';
import { BellRing, Copy, Trash2, UserPlus } from 'lucide-react';
import { Checklist, TimeLog } from './WorkLog';
import { Avatar, Badge, ErrorBox, IconButton, Select, Spinner, Tabs, Textarea, Button, useUi } from './ui';

export function PriorityBadge({ p }: { p: keyof typeof PRIORITY }) {
  return <Badge className={PRIORITY[p].cls}><span className={clsx('size-1.5 rounded-full', PRIORITY[p].dot)} />{PRIORITY[p].label}</Badge>;
}

function Meta({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] font-medium uppercase tracking-wide text-muted">{label}</dt>
      <dd className="mt-0.5 text-sm">{children}</dd>
    </div>
  );
}

const UNIT = { DAILY: 'day', WEEKLY: 'week', MONTHLY: 'month', YEARLY: 'year' } as const;
/** "every 3 months" reads as "every quarter", "every 6 months" as "every half-year". */
const repeatsEvery = (s: { frequency: string; interval: number }) =>
  s.frequency === 'MONTHLY' && s.interval === 3 ? 'quarter' : s.frequency === 'MONTHLY' && s.interval === 6 ? 'half-year'
  : `${s.interval === 1 ? '' : `${s.interval} `}${UNIT[s.frequency as keyof typeof UNIT]}${s.interval === 1 ? '' : 's'}`;
const Prose = ({ html }: { html: string }) => (html ? <div className="prose-tf" dangerouslySetInnerHTML={{ __html: html }} /> : null); // server-sanitised allow-list HTML

export function TaskDetail({ id, onClose }: { id: number; onClose: () => void }) {
  const q = useQuery({ queryKey: ['instance', id], queryFn: () => api<{ instance: InstanceDetail }>(`/instances/${id}`), retry: false });
  const [complete, setComplete] = useState<InstanceDetail | null>(null);
  const [reassign, setReassign] = useState<InstanceDetail | null>(null);
  const [edit, setEdit] = useState<InstanceDetail | null>(null);
  const [tab, setTab] = useState<'comments' | 'history'>('comments');
  const [addPeople, setAddPeople] = useState(false);
  const [reminders, setReminders] = useState(false);
  const { canCreate, user } = useAuth();
  const { toast, confirm } = useUi();
  const qc = useQueryClient();
  const del = useMutation({
    mutationFn: () => api(`/tasks/${q.data!.instance.taskId}`, { method: 'DELETE' }),
    onSuccess: () => { qc.invalidateQueries(); toast.success('Task deleted'); onClose(); },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Could not delete the task'),
  });
  const dup = useMutation({
    mutationFn: () => api<{ taskId: number; code: string }>(`/tasks/${q.data!.instance.taskId}/duplicate`, { body: {} }),
    onSuccess: (r) => { toast.success(`Copied as draft ${r.code} — review and assign it`); openNewTask('', r.taskId); },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Could not duplicate'),
  });
  const { run, busy } = useInstanceActions({ onComplete: () => setComplete(q.data!.instance), onReassign: () => setReassign(q.data!.instance), onEdit: () => setEdit(q.data!.instance) });

  if (q.isLoading) return <div className="flex h-full items-center justify-center"><Spinner /></div>;
  if (q.isError) return (
    <div className="p-4">
      <div className="mb-2 flex justify-end"><IconButton label="Close details" onClick={onClose}><X className="size-4" /></IconButton></div>
      <ErrorBox error={(q.error as ApiError).status === 404 ? new Error('This task is not available — it may have been removed, or you no longer have access.') : q.error} />
    </div>
  );
  const t = q.data!.instance;
  const closed = ['DISPOSED', 'CANCELLED', 'SKIPPED'].includes(t.status);
  const finished = ['COMPLETED', 'APPROVED', 'DISPOSED'].includes(t.status);

  return (
    <article className="flex h-full flex-col bg-surface" aria-label={`Task ${t.code}`}>
      <header className="flex items-start gap-3 border-b border-line p-4">
        <div className="min-w-0 flex-1">
          <h2 className={clsx('text-lg font-semibold leading-snug', closed && 'text-muted')}>{t.title}</h2>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {/* Click to change, like the tables */}
            <StatusMenu t={{ ...t, group: groupOf(t.status) } as unknown as ProjectTask} />
            <PriorityMenu t={{ ...t, group: groupOf(t.status) }} />
            {t.overdue && <Badge className="bg-danger-soft text-danger"><AlertTriangle className="size-3" />Overdue</Badge>}
            {t.phase === 'UPCOMING' && <Badge className="bg-surface-2 text-muted">Upcoming</Badge>}
            {t.task.type === 'RECURRING' && <Badge className="bg-accent-soft text-accent"><Repeat className="size-3" />Recurring</Badge>}
            {closed && <Badge className="bg-surface-2 text-muted">Read-only</Badge>}
          </div>
        </div>
        <IconButton label="Close details" onClick={onClose}><X className="size-4" /></IconButton>
      </header>

      <div className="flex-1 space-y-5 overflow-y-auto p-4">
        <div className="flex flex-wrap gap-2">
          <ActionButtons actions={t.actions} inst={t} run={run} busy={busy} only={['start', 'complete', 'approve', 'return', 'dispose', 'reopen', 'reassign', 'edit', 'skip', 'cancel']} />
          {t.actions.includes('add-assignee') && <Button onClick={() => setAddPeople(true)}><UserPlus className="size-4" />Add people</Button>}
          {t.actions.includes('reminders') && <Button onClick={() => setReminders(true)}><BellRing className="size-4" />Reminders</Button>}
          {canCreate && <Button variant="ghost" loading={dup.isPending} onClick={() => dup.mutate()} title="Copy this task as a new draft"><Copy className="size-4" />Duplicate</Button>}
          {t.actions.includes('delete') && (
            <Button variant="ghost" className="text-danger" loading={del.isPending} title="Team Manager only"
              onClick={async () => { if (await confirm({ title: `Delete “${t.title}”?`, message: 'The task and every copy of it disappear for everyone. An administrator can still find it in the database. (To stop work but keep it visible, use Cancel instead.)', confirmLabel: 'Delete', danger: true })) del.mutate(); }}>
              <Trash2 className="size-4" />Delete
            </Button>
          )}
        </div>

        {t.status === 'RETURNED' && t.history.length > 0 && (
          <div role="status" className="rounded-xl border border-danger/30 bg-danger-soft p-3 text-sm text-danger">
            <b>Returned for correction.</b> {t.approvals.at(-1)?.remarks && <span>“{t.approvals.at(-1)!.remarks}”</span>}
          </div>
        )}
        {t.status === 'PENDING_REVIEW' && (
          <div className={clsx('rounded-xl p-3 text-sm', isWaitingOnOthers(t) ? 'bg-ok-soft text-ok' : 'bg-warn-soft text-warn')}>
            {/* The submitter reads "Submitted…"; everyone else (assigner, reviewer) sees who submitted. */}
            {t.assignee.id === user?.id ? 'Submitted' : <><b className="font-semibold">{t.assignee.name}</b> submitted</>} {timeAgo(t.completedAt!)}
            {isWaitingOnOthers(t)
              ? <> · waiting for {t.waitingOn} other assignee{t.waitingOn === 1 ? '' : 's'} to finish before it goes to review{t.peers?.length ? <> ({t.peers.filter((p) => !['PENDING_REVIEW', 'COMPLETED', 'APPROVED', 'DISPOSED'].includes(p.status)).map((p) => p.assignee.name).join(', ')})</> : null}.</>
              : ' and waiting for review.'}
          </div>
        )}
        {t.status === 'SKIPPED' && <div className="rounded-xl bg-surface-2 p-3 text-sm">Skipped: {t.skipReason}</div>}

        <dl className="grid grid-cols-2 gap-x-4 gap-y-3.5">
          <Meta label="Assigned by"><span className="inline-flex items-center gap-1.5"><Avatar name={t.task.createdBy.name} size={20} />{t.task.createdBy.name}</span></Meta>
          <Meta label="Assigned to"><span className="inline-flex items-center gap-1.5"><Avatar name={t.assignee.name} size={20} />{t.assignee.name}</span></Meta>
          <Meta label="Starts">{fmtDate(t.startAt)}</Meta>
          <Meta label="Due"><span className={clsx(t.overdue && 'font-medium text-danger')}>{fmtDate(t.dueAt)}</span><span className="block text-xs text-muted">{friendlyDue(t.dueAt)}</span></Meta>
          {t.task.department && <Meta label="Department">{t.task.department.name}</Meta>}
          {t.task.category && <Meta label="Category">{t.task.category.name}</Meta>}
          {t.task.estimatedMinutes && <Meta label="Estimate">{t.task.estimatedMinutes >= 60 ? `${Math.round(t.task.estimatedMinutes / 6) / 10} h` : `${t.task.estimatedMinutes} min`}</Meta>}
          <Meta label="Review">{t.requiresApproval ? 'Manager review required' : 'Direct completion'}</Meta>
          <Meta label="IDs"><span className="font-mono text-xs">{t.code} · {t.taskCode}</span></Meta>
          {t.task.tags.length > 0 && <Meta label="Tags"><span className="flex flex-wrap gap-1">{t.task.tags.map((x) => <Badge key={x} className="bg-surface-2 text-muted">{x}</Badge>)}</span></Meta>}
        </dl>

        <TaskRelations taskId={t.taskId} title={t.title} mainAssigneeId={t.assignee.id} />

        {t.series && (
          <div className="flex items-center gap-3 rounded-xl border border-line p-3 text-sm">
            <CalendarClock className="size-5 shrink-0 text-accent" />
            <div className="min-w-0 flex-1">
              Occurrence for <b>{fmtDate(t.scheduledDate + 'T12:00:00Z')}</b>
              <div className="text-xs text-muted">Part of a series that repeats every {repeatsEvery(t.series)}. This occurrence has its own status, remarks and history.</div>
            </div>
            <Link to={`/recurring/${t.series.id}`} className="inline-flex items-center gap-1 text-accent hover:underline">Series <ArrowRight className="size-3.5" /></Link>
          </div>
        )}
        {t.sharedWith.length > 0 && (
          <div className="rounded-xl bg-surface-2 p-3 text-sm">Shared task — also assigned to {t.sharedWith.map((s) => s.assignee.name).join(', ')}. Completion by any one person completes it for everyone.</div>
        )}

        {t.description && <section><h3 className="mb-1 text-[13px] font-semibold">Description</h3><Prose html={t.description} /></section>}
        {t.task.instructions && <section><h3 className="mb-1 text-[13px] font-semibold">Instructions</h3><Prose html={t.task.instructions} /></section>}
        {t.task.expectedOutcome && <section><h3 className="mb-1 text-[13px] font-semibold">Expected outcome</h3><Prose html={t.task.expectedOutcome} /></section>}
        {t.task.remarks && <section><h3 className="mb-1 text-[13px] font-semibold">Remarks</h3><p className="text-sm">{t.task.remarks}</p></section>}

        {t.completionRemarks && (
          <section className="rounded-xl border border-line p-3">
            <h3 className="mb-1 flex items-center gap-1.5 text-[13px] font-semibold"><CheckCheck className="size-4 text-ok" />Completion remarks</h3>
            <p className="whitespace-pre-wrap text-sm">{t.completionRemarks}</p>
            {t.completedAt && <p className="mt-1 text-xs text-muted">{t.assignee.name} · {fmtDateTime(t.completedAt)}</p>}
          </section>
        )}
        {(t.approvals.length > 0 || t.disposal) && (
          <section className="space-y-2 rounded-xl border border-line p-3 text-sm">
            <h3 className="text-[13px] font-semibold">Review & disposal</h3>
            {t.approvals.map((a) => (
              <p key={a.id}><b className={a.decision === 'APPROVED' ? 'text-ok' : 'text-danger'}>{a.decision === 'APPROVED' ? 'Approved' : a.decision === 'REJECTED' ? 'Rejected' : 'Returned'}</b> by {a.reviewer.name} · <span className="text-muted">{fmtDateTime(a.at)}</span>{a.remarks && <span className="block text-muted">“{a.remarks}”</span>}</p>
            ))}
            {t.disposal && <p><b>Disposed</b> by {t.disposal.by.name} · <span className="text-muted">{fmtDateTime(t.disposal.at)}</span>{t.disposal.remarks && <span className="block text-muted">“{t.disposal.remarks}”</span>}</p>}
          </section>
        )}
        {t.reassignments.length > 0 && (
          <section className="text-sm"><h3 className="mb-1 text-[13px] font-semibold">Reassignments</h3>
            {t.reassignments.map((r) => <p key={r.id} className="text-muted">{r.from.name} <ArrowRight className="inline size-3" /> {r.to.name} by {r.by.name}, {fmtDate(r.at)}{r.reason && ` — ${r.reason}`}</p>)}
          </section>
        )}

        <Checklist t={t} />
        <TimeLog t={t} />

        <Attachments t={t} />

        <section>
          <Tabs tabs={[{ id: 'comments', label: `Comments (${t.comments.length})` }, { id: 'history', label: 'Activity' }]} value={tab} onChange={setTab} />
          <div className="pt-3">{tab === 'comments' ? <Comments t={t} canComment={t.actions.includes('comment')} /> : <History t={t} />}</div>
        </section>
      </div>

      {addPeople && <AddPeopleModal taskId={t.taskId} title={t.title} onClose={() => setAddPeople(false)} />}
      {reminders && <ReminderLoader taskId={t.taskId} title={t.title} onClose={() => setReminders(false)} />}
      {complete && <CompleteModal inst={complete} onClose={() => setComplete(null)} />}
      {reassign && <ReassignModal inst={reassign} onClose={() => setReassign(null)} />}
      {edit && <EditModal inst={edit} onClose={() => setEdit(null)} />}
    </article>
  );
}

function Attachments({ t }: { t: InstanceDetail }) {
  const task = t.attachments.filter((a) => a.kind === 'TASK');
  const evidence = t.attachments.filter((a) => a.kind === 'EVIDENCE');
  // Several people's evidence (assigner's view of a multi-person task): label each file with its owner.
  const showOwner = new Set(evidence.map((a) => a.owner?.id)).size > 1 || !!t.peers?.length;
  if (!t.attachments.length && !t.evidenceRequired) return null;
  const Row = ({ a }: { a: InstanceDetail['attachments'][number] }) => (
    <li>
      <a href={`${API_BASE}/attachments/${a.id}/download`} className="flex items-center gap-2 rounded-lg bg-surface-2 px-3 py-2 text-sm hover:bg-line/60">
        <Paperclip className="size-4 text-muted" /><span className="flex-1 truncate">{a.originalName}</span>
        {showOwner && a.owner && <span className="shrink-0 rounded-full bg-surface px-2 py-0.5 text-[11px] text-muted">{a.owner.name}</span>}
        <span className="text-xs text-muted">{fileSize(a.size)}</span><Download className="size-4 text-muted" />
      </a>
    </li>
  );
  return (
    <section className="space-y-3">
      {task.length > 0 && <div><h3 className="mb-1 text-[13px] font-semibold">Attachments</h3><ul className="space-y-1">{task.map((a) => <Row key={a.id} a={a} />)}</ul></div>}
      {(evidence.length > 0 || t.evidenceRequired) && (
        <div><h3 className="mb-1 text-[13px] font-semibold">Completion evidence {t.evidenceRequired && <span className="font-normal text-muted">(required)</span>}</h3>
          {evidence.length ? <ul className="space-y-1">{evidence.map((a) => <Row key={a.id} a={a} />)}</ul> : <p className="text-sm text-muted">Nothing attached yet. Evidence is attached when marking the task complete.</p>}
        </div>
      )}
    </section>
  );
}

function Comments({ t, canComment }: { t: InstanceDetail; canComment: boolean }) {
  const [body, setBody] = useState('');
  const [kind, setKind] = useState<'COMMENT' | 'CLARIFICATION' | 'BLOCKER'>('COMMENT');
  const invalidate = useInvalidate();
  const { toast } = useUi();
  const m = useMutation({
    mutationFn: () => api(`/instances/${t.id}/comments`, { body: { body, kind } }),
    onSuccess: () => { setBody(''); setKind('COMMENT'); invalidate(); },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Could not post'),
  });
  const KIND = { COMMENT: '', CLARIFICATION: 'Clarification requested', BLOCKER: 'Blocker' } as const;
  return (
    <div className="space-y-3">
      {t.comments.length === 0 && <p className="text-sm text-muted">No comments yet.</p>}
      <ul className="space-y-3">
        {t.comments.map((c) => (
          <li key={c.id} className="flex gap-2.5">
            <Avatar name={c.author.name} size={28} />
            <div className="min-w-0 flex-1">
              <div className="text-sm"><b>{c.author.name}</b> <span className="text-xs text-muted">{timeAgo(c.at)}</span> {c.kind !== 'COMMENT' && <Badge className={c.kind === 'BLOCKER' ? 'bg-danger-soft text-danger' : 'bg-warn-soft text-warn'}>{KIND[c.kind]}</Badge>}</div>
              <p className="whitespace-pre-wrap break-words text-sm">{c.body}</p>
            </div>
          </li>
        ))}
      </ul>
      {canComment ? (
        <form onSubmit={(e) => { e.preventDefault(); if (body.trim()) m.mutate(); }} className="space-y-2">
          <Textarea aria-label="Add a comment" value={body} onChange={(e) => setBody(e.target.value)} placeholder="Add a comment…" className="!min-h-[64px]" maxLength={4000}
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && body.trim()) m.mutate(); }} />
          <div className="flex items-center gap-2">
            <Select aria-label="Comment type" className="!h-9 !w-auto" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
              <option value="COMMENT">Comment</option><option value="CLARIFICATION">Request clarification</option><option value="BLOCKER">Report a blocker</option>
            </Select>
            <Button type="submit" variant="primary" size="sm" className="ml-auto" loading={m.isPending} disabled={!body.trim()}><Send className="size-3.5" />Post</Button>
          </div>
        </form>
      ) : <p className="text-xs text-muted">This task is closed. Comments are disabled.</p>}
    </div>
  );
}

function History({ t }: { t: InstanceDetail }) {
  // This copy's history, plus (for whoever manages the task) what co-assignees did on their own copies - one timeline.
  type Row = { key: string; kind: 'status' | 'comment'; for: { id: number; name: string } | null; from: string | null; to: string | null; remarks: string | null; actor: { id: number; name: string } | null; at: string };
  const rows: Row[] = [
    ...t.history.map((h) => ({ key: `o${h.id}`, kind: 'status' as const, for: t.teamActivity?.length ? t.assignee : null, from: h.from, to: h.to, remarks: h.remarks, actor: h.actor, at: h.at })),
    ...(t.teamActivity ?? []).map((a) => ({ key: a.id, kind: a.kind, for: a.for, from: a.from, to: a.to, remarks: a.remarks, actor: a.actor, at: a.at })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  return (
    <ol className="relative space-y-3 border-l border-line pl-4">
      {rows.map((h) => (
        <li key={h.key} className="relative text-sm">
          <span className={clsx('absolute -left-[21px] top-1.5 size-2.5 rounded-full border-2 border-surface', h.kind === 'comment' ? 'bg-muted' : 'bg-accent')} />
          <div>
            <b>{h.kind === 'comment' ? 'Comment' : h.from && h.from === h.to ? 'Edited' : STATUS_LABEL[h.to as keyof typeof STATUS_LABEL]}</b>
            {h.actor && <span className="text-muted"> by {h.actor.name}</span>}
            {/* Comments show only who wrote them - never who they were addressed to. */}
            {h.kind !== 'comment' && h.for && h.for.id !== h.actor?.id && <span className="ml-1 rounded-full bg-surface-2 px-1.5 py-0.5 text-[11px] text-muted">for {h.for.name}</span>}
            {' '}<span className="text-xs text-muted">· {fmtDateTime(h.at)}</span>
          </div>
          {h.remarks && <p className="whitespace-pre-wrap break-words text-muted">{h.remarks}</p>}
        </li>
      ))}
      <li className="text-xs text-muted">Phase now: {PHASE_LABEL[t.phase]}</li>
    </ol>
  );
}
