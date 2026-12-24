import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { AlertTriangle, CalendarClock, Check, CircleDashed, Clock, Repeat, Sun, UserRound, Users } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { api, qs } from '../lib/api';
import { dateKey, friendlyDue, STATUS_LABEL, todayKey } from '../lib/format';
import type { Instance, Paged, ProjectTask } from '../lib/types';
import { CompleteModal } from './instance-actions';
import { SkeletonRows } from './Motion';
import { PriorityMenu, ReminderButton, StatusMenu } from './TaskCells';
import { groupOf } from '../lib/projects';
import { ErrorBox, Pagination } from './ui';

/** Thin coloured edge on the left of a row, by priority (urgent/high stand out at a glance). */
const EDGE: Record<string, string> = { CRITICAL: 'before:bg-danger', HIGH: 'before:bg-warn', MEDIUM: 'before:bg-accent/50', LOW: 'before:bg-transparent' };

export function TaskRow({ t, selected, onSelect, showAssignee, onComplete, index = 0, remindLabel, allNames }: {
  t: Instance; selected: boolean; onSelect: () => void; showAssignee: boolean; onComplete: () => void; index?: number; remindLabel?: boolean;
  /** Team Tasks: one row per task, naming every member on it (instead of "Name +2"). */
  allNames?: boolean;
}) {
  const done = ['COMPLETED', 'APPROVED', 'DISPOSED'].includes(t.status);
  const canComplete = t.actions.includes('complete');
  const closed = ['DISPOSED', 'CANCELLED', 'SKIPPED'].includes(t.status);
  const withGroup = { ...t, group: groupOf(t.status) };
  return (
    <li style={{ ['--i' as string]: index }}>
      <div
        role="button" tabIndex={0} aria-pressed={selected} aria-label={`${t.title}. ${STATUS_LABEL[t.status]}${t.overdue ? ', overdue' : ''}. Due ${friendlyDue(t.dueAt)}`}
        onClick={onSelect} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(); } }}
        className={clsx('group relative flex items-start gap-3 border-b border-line px-4 py-3 outline-offset-[-2px] transition-colors hover:bg-surface-2/70',
          'before:absolute before:inset-y-2 before:left-0 before:w-[3px] before:rounded-full', EDGE[t.priority],
          t.overdue && 'bg-danger-soft/25', selected && '!bg-accent-soft/70')}
      >
        <span className="mt-0.5 shrink-0" onClick={(e) => e.stopPropagation()}>
          {canComplete ? (
            <button type="button" aria-label={`Mark “${t.title}” complete`} title="Mark complete" onClick={onComplete}
              className={clsx('flex size-5 items-center justify-center rounded-full border-2 text-transparent transition-all hover:scale-110 hover:border-ok hover:bg-ok-soft hover:text-ok', t.overdue ? 'border-danger' : 'border-muted/60')}>
              <Check className="size-3" strokeWidth={3} />
            </button>
          ) : done ? (
            <span className="pop-in flex size-5 items-center justify-center rounded-full bg-ok text-ok-ink" title={STATUS_LABEL[t.status]}><Check className="size-3" strokeWidth={3} /></span>
          ) : t.status === 'PENDING_REVIEW' ? (
            <span className="flex size-5 items-center justify-center rounded-full bg-warn-soft text-warn" title="Pending review"><Clock className="size-3.5" /></span>
          ) : (
            <span className={clsx('flex size-5 items-center justify-center rounded-full border-2', closed ? 'border-line' : 'border-muted/40')} title={STATUS_LABEL[t.status]}>{t.status === 'IN_PROGRESS' && <CircleDashed className="size-3 animate-spin text-accent [animation-duration:3s]" />}</span>
          )}
        </span>
        <div className="min-w-0 flex-1">
          <div className={clsx('truncate text-[15px] font-medium', (done || closed) && 'text-muted line-through decoration-muted/50')}>{t.title}</div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
            <span className={clsx('inline-flex items-center gap-1', t.overdue && 'font-semibold text-danger')}>
              {t.overdue ? <AlertTriangle className="size-3" /> : <Clock className="size-3" />}{friendlyDue(t.dueAt)}
            </span>
            {t.series && <span className="inline-flex items-center gap-1 text-accent"><Repeat className="size-3" />Recurring</span>}
            {showAssignee && allNames && t.peers?.length ? <span className="inline-flex min-w-0 items-center gap-1"><Users className="size-3 shrink-0" /><span className="truncate">{[t.assignee, ...t.peers.map((p) => p.assignee)].map((u) => u.name).join(', ')}</span></span>
            : showAssignee ? <span className="inline-flex items-center gap-1" title={t.peers?.length ? [t.assignee, ...t.peers.map((p) => p.assignee)].map((u) => u.name).join(', ') : undefined}><UserRound className="size-3" />{t.assignee.name}{!!t.peers?.length && <span className="rounded-full bg-surface-2 px-1.5 text-[11px] font-medium">+{t.peers.length}</span>}</span> : <span className="inline-flex items-center gap-1"><UserRound className="size-3" />from {t.task.createdBy.name}</span>}
            <span className="font-mono">{t.code}</span>
          </div>
        </div>
        {/* Interactive status, reminder and priority. Clicks (also from the portal menus) must not open the row. */}
        <div className="flex shrink-0 flex-col items-end gap-1" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
          <StatusMenu t={withGroup as ProjectTask} />
          <span className="flex items-center gap-1">
            <ReminderButton t={withGroup} labelled={remindLabel} />
            <PriorityMenu t={withGroup} />
          </span>
        </div>
      </div>
    </li>
  );
}

export interface ListParams { [k: string]: string | number | boolean | string[] | undefined }

type Section = { id: string; label: string; hint: string; icon: typeof Sun; tone: string; items: Instance[] };
/** My Day sections: what's late, what's due today, and what's coming up. */
function sectionize(items: Instance[]): Section[] {
  const today = todayKey();
  const s: Section[] = [
    { id: 'overdue', label: 'Overdue', hint: 'Past the due date. Do these first.', icon: AlertTriangle, tone: 'text-danger', items: [] },
    { id: 'today', label: 'Due today', hint: 'Finish these before the day ends.', icon: Sun, tone: 'text-warn', items: [] },
    { id: 'later', label: 'Coming up', hint: 'Started already, due later.', icon: CalendarClock, tone: 'text-accent', items: [] },
  ];
  for (const t of items) (t.overdue ? s[0] : dateKey(t.dueAt) === today ? s[1] : s[2]).items.push(t);
  return s.filter((x) => x.items.length);
}

/** Fetches + renders a page of instances for any combination of view/filters. Used by every list screen. */
export function TaskListView({ params, page, onPage, selected, onSelect, showAssignee, empty, header, sections }: {
  params: ListParams; page: number; onPage: (p: number) => void; selected: number | null; onSelect: (id: number) => void; showAssignee: boolean; empty: ReactNode; header?: ReactNode;
  /** Group rows into Overdue / Due today / Coming up (My Day). */
  sections?: boolean;
}) {
  const q = useQuery({
    queryKey: ['instances', params, page],
    queryFn: () => api<Paged<Instance>>(`/instances${qs({ ...params, page, pageSize: 25 })}`),
    placeholderData: (p) => p,
    refetchInterval: 60_000,
  });
  const [completing, setCompleting] = useState<Instance | null>(null);

  if (q.isLoading) return <SkeletonRows />;
  if (q.isError) return <ErrorBox error={q.error} retry={() => q.refetch()} />;
  const d = q.data!;
  const row = (t: Instance, i: number) => <TaskRow key={t.id} index={i} t={t} remindLabel={sections} selected={selected === t.id} onSelect={() => onSelect(t.id)} showAssignee={showAssignee} allNames onComplete={() => setCompleting(t)} />;
  let n = 0;
  return (
    <div className={clsx('transition-opacity', q.isFetching && 'opacity-70')}>
      {header}
      {d.items.length === 0 ? empty : (
        <>
          {sections ? sectionize(d.items).map((s) => (
            <section key={s.id} aria-label={`${s.label}, ${s.items.length}`}>
              <h2 className="sticky top-0 z-[1] flex items-center gap-2 border-b border-line bg-solid px-4 py-2 text-xs font-semibold uppercase tracking-[.14em]">
                <s.icon className={clsx('size-3.5', s.tone)} aria-hidden /><span className={s.tone}>{s.label}</span>
                <span className="rounded-full bg-surface-2 px-2 py-0.5 text-[11px] tracking-normal text-ink">{s.items.length}</span>
                <span className="ml-1 hidden text-[11px] font-normal normal-case tracking-normal text-muted sm:inline">{s.hint}</span>
              </h2>
              <ul className="stagger">{s.items.map((t) => row(t, n++))}</ul>
            </section>
          )) : <ul aria-label="Tasks" className="stagger">{d.items.map(row)}</ul>}
          <Pagination page={d.page} pages={d.pages} total={d.total} onPage={onPage} />
        </>
      )}
      {completing && <CompleteModal inst={completing} onClose={() => setCompleting(null)} />}
    </div>
  );
}
