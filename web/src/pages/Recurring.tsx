import { PageHeader } from '../components/PageHeader';
import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { Repeat } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Avatar, Badge, Empty, ErrorBox, Spinner } from '../components/ui';
import { api, qs } from '../lib/api';
import { fmtDay } from '../lib/format';
import type { Series } from '../lib/types';

export const SERIES_CLS = { ACTIVE: 'bg-ok-soft text-ok', PAUSED: 'bg-warn-soft text-warn', ENDED: 'bg-surface-2 text-muted' } as const;

export default function Recurring() {
  const [status, setStatus] = useState('');
  const q = useQuery({ queryKey: ['series', status], queryFn: () => api<{ series: Series[] }>(`/series${qs({ status })}`) });
  return (
    <div className="h-full overflow-y-auto"><div className="mx-auto max-w-4xl p-4 sm:p-6">
      <PageHeader className="mb-6" eyebrow="Workspace" title="Recurring tasks" sub="Each repeat is its own task with its own status, remarks and history." />
      <div className="seg-track mb-4 inline-flex gap-0.5 rounded-full p-[3px]" role="group" aria-label="Filter by status">
        {[['', 'All'], ['ACTIVE', 'Active'], ['PAUSED', 'Paused'], ['ENDED', 'Ended']].map(([v, l]) => (
          <button key={v} aria-pressed={status === v} onClick={() => setStatus(v)} className={clsx('rounded-full border px-4 py-1.5 text-[13px] font-medium transition-colors', status === v ? 'border-transparent seg-on' : 'border-transparent text-muted hover:text-ink')}>{l}</button>
        ))}
      </div>
      {q.isLoading ? <div className="flex justify-center py-16"><Spinner /></div> : q.isError ? <ErrorBox error={q.error} retry={() => q.refetch()} /> : q.data!.series.length === 0 ? (
        <Empty icon={<Repeat className="size-6" />} title="No recurring tasks" hint="Create a task and choose “Recurring” to schedule daily, weekly, monthly or yearly work." />
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2">
          {q.data!.series.map((s) => (
            <li key={s.id}>
              <Link to={`/recurring/${s.id}`} className="block h-full rounded-2xl border border-line bg-surface p-4 transition-colors hover:bg-surface-2/60">
                <div className="flex items-start gap-2"><h2 className="min-w-0 flex-1 truncate font-semibold">{s.title}</h2><Badge className={SERIES_CLS[s.status]}>{s.status[0] + s.status.slice(1).toLowerCase()}</Badge></div>
                <p className="mt-0.5 text-sm text-muted">{s.description}</p>
                <div className="mt-3 flex items-center gap-2 text-xs text-muted"><div className="flex -space-x-1.5">{s.assignees.slice(0, 4).map((a) => <Avatar key={a.id} name={a.name} size={22} />)}</div><span className="truncate">{s.assignees.map((a) => a.name).join(', ')}</span></div>
                <div className="mt-3">
                  <div className="mb-1 flex justify-between text-xs text-muted"><span>{s.stats.done} of {s.stats.total} done{s.stats.overdue ? ` · ${s.stats.overdue} overdue` : ''}</span><span>{s.stats.compliance ?? 0}%</span></div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-surface-2"><div className="h-full rounded-full bg-accent" style={{ width: `${s.stats.compliance ?? 0}%` }} /></div>
                </div>
                {s.stats.nextDate && s.status === 'ACTIVE' && <p className="mt-2 text-xs text-muted">Next: {fmtDay(s.stats.nextDate)}</p>}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div></div>
  );
}
