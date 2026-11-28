import { PageHeader } from '../components/PageHeader';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowLeft, Pause, Play, Square, UserCog } from 'lucide-react';
import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { TaskDetail } from '../components/TaskDetail';
import { TaskListView } from '../components/TaskList';
import { Badge, Button, Empty, ErrorBox, Field, Input, Modal, Select, Spinner, useUi } from '../components/ui';
import { UserPicker } from '../components/UserPicker';
import { useInvalidate } from '../components/instance-actions';
import { api, ApiError } from '../lib/api';
import { fmtDay } from '../lib/format';
import type { Series } from '../lib/types';
import { SERIES_CLS } from './Recurring';

export default function SeriesDetail() {
  const { id } = useParams();
  const [sp, setSp] = useSearchParams();
  const { confirm, prompt, toast } = useUi();
  const invalidate = useInvalidate();
  const [reassign, setReassign] = useState(false);
  const q = useQuery({ queryKey: ['series-one', id], queryFn: () => api<{ series: Series }>(`/series/${id}`), retry: false });
  const act = useMutation({
    mutationFn: ({ path, body }: { path: string; body?: object }) => api(`/series/${id}/${path}`, { body: body ?? {} }),
    onSuccess: (_d, v) => { invalidate(); toast.success({ pause: 'Series paused', resume: 'Series resumed', end: 'Series ended' }[v.path] ?? 'Done'); },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Action failed'),
  });
  if (q.isLoading) return <div className="flex justify-center py-16"><Spinner /></div>;
  if (q.isError) return <ErrorBox error={q.error} />;
  const s = q.data!.series;
  const selected = Number(sp.get('task')) || null;
  const page = Number(sp.get('page')) || 1;
  const put = (k: string, v: string | null) => { const n = new URLSearchParams(sp); v ? n.set(k, v) : n.delete(k); setSp(n, { replace: true }); };

  return (
    <div className="grid h-full lg:grid-cols-[minmax(0,1fr)_minmax(380px,460px)]">
      <section className={selected ? 'flex min-h-0 flex-col max-lg:hidden' : 'flex min-h-0 flex-col'}>
        <div className="border-b border-line bg-surface p-4 sm:px-6">
          <Link to="/recurring" className="mb-2 inline-flex items-center gap-1 text-sm text-muted hover:text-ink"><ArrowLeft className="size-4" />Recurring tasks</Link>
          <div className="flex flex-wrap items-start gap-3">
            <div className="min-w-0 flex-1">
              <p className="eyebrow">Recurring task · {s.taskCode}</p>
              <h1 className="mt-1 flex flex-wrap items-center gap-2 text-3xl font-bold tracking-tight">{s.title} <Badge className={SERIES_CLS[s.status]}>{s.status[0] + s.status.slice(1).toLowerCase()}</Badge></h1>
              <p className="text-sm text-muted">{s.description} · from {fmtDay(s.startDate)}{s.endDate ? ` to ${fmtDay(s.endDate)}` : ''}{s.maxOccurrences ? ` · ${s.maxOccurrences} occurrences` : ''}</p>
              <p className="text-xs text-muted">{s.taskCode} · assigned by {s.createdBy.name} to {s.assignees.map((a) => a.name).join(', ')}</p>
            </div>
            {s.canManage && s.status !== 'ENDED' && (
              <div className="flex flex-wrap gap-2">
                {s.status === 'ACTIVE' ? <Button size="sm" onClick={async () => { if (await confirm({ title: 'Pause this series?', message: 'Upcoming occurrences nobody has touched are removed and no new ones are created until you resume. Past and started occurrences are kept.', confirmLabel: 'Pause' })) act.mutate({ path: 'pause' }); }}><Pause className="size-4" />Pause</Button>
                  : <Button size="sm" variant="primary" onClick={() => act.mutate({ path: 'resume' })}><Play className="size-4" />Resume</Button>}
                <Button size="sm" onClick={() => setReassign(true)}><UserCog className="size-4" />Reassign future</Button>
                <Button size="sm" variant="danger" onClick={async () => { const r = await prompt({ title: 'End this series', message: 'No further occurrences will be created. History is kept.', label: 'Reason (optional)', confirmLabel: 'End series', danger: true }); if (r !== null) act.mutate({ path: 'end', body: { reason: r } }); }}><Square className="size-4" />End series</Button>
              </div>
            )}
          </div>
          <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[['Occurrences', s.stats.total], ['Done', s.stats.done], ['Overdue', s.stats.overdue], ['Compliance', s.stats.compliance == null ? '—' : `${s.stats.compliance}%`]].map(([l, v]) => (
              <div key={l as string} className="rounded-[20px] border border-line bg-surface px-4 py-3 shadow-card"><dt className="text-xs font-medium text-muted">{l}</dt><dd className={l === "Overdue" && Number(v) > 0 ? "text-2xl font-bold tabular-nums text-danger" : "text-2xl font-bold tabular-nums"}>{v}</dd></div>
            ))}
          </dl>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto bg-surface">
          <TaskListView params={{ view: 'all', seriesId: Number(id), sort: 'dueAt', order: 'desc' }} page={page} onPage={(p) => put('page', String(p))} selected={selected} onSelect={(i) => put('task', String(i))} showAssignee
            empty={<Empty title="No occurrences yet" hint="Occurrences are created on a rolling horizon, ahead of their date." />} />
        </div>
      </section>
      <aside className={selected ? 'border-l border-line max-lg:fixed max-lg:inset-0 max-lg:z-30 max-lg:pt-[env(safe-area-inset-top)] max-lg:pb-[env(safe-area-inset-bottom)] max-lg:bg-solid' : 'max-lg:hidden border-l border-line'}>
        {selected ? <TaskDetail key={selected} id={selected} onClose={() => put('task', null)} /> : <div className="flex h-full items-center justify-center bg-surface-2/40 p-8"><Empty title="Select an occurrence" hint="Each occurrence has its own status, remarks, evidence and history." /></div>}
      </aside>
      {reassign && <ReassignSeries series={s} onClose={() => setReassign(false)} />}
    </div>
  );
}

function ReassignSeries({ series, onClose }: { series: Series; onClose: () => void }) {
  const [from, setFrom] = useState(String(series.assignees[0]?.id ?? ''));
  const [to, setTo] = useState<number[]>([]);
  const [reason, setReason] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const invalidate = useInvalidate();
  const { toast } = useUi();
  const m = useMutation({
    mutationFn: () => api<{ moved: number }>(`/series/${series.id}/reassign`, { body: { fromUserId: Number(from), toUserId: to[0], reason } }),
    onSuccess: (r) => { invalidate(); toast.success(`${r.moved} upcoming occurrence(s) reassigned`); onClose(); },
    onError: (e) => setErr(e instanceof ApiError ? e.message : 'Could not reassign'),
  });
  return (
    <Modal title="Reassign future occurrences" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!to.length} loading={m.isPending} onClick={() => m.mutate()}>Reassign</Button></>}>
      <p className="mb-3 text-sm text-muted">Upcoming occurrences nobody has started move to the new person. Started, completed and past occurrences stay as they are.</p>
      {err && <div role="alert" className="mb-3 rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{err}</div>}
      <div className="space-y-3">
        <Field label="From">{(id) => <Select id={id} value={from} onChange={(e) => setFrom(e.target.value)}>{series.assignees.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select>}</Field>
        <Field label="To">{(id) => <UserPicker id={id} multi={false} value={to} onChange={setTo} exclude={[Number(from)]} />}</Field>
        <Field label="Reason (optional)">{(id) => <Input id={id} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
      </div>
    </Modal>
  );
}
