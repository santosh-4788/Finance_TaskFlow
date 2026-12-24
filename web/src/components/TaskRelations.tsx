import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { AlertTriangle, ArrowUpRight, Ban, BellRing, CheckCircle2, Circle, ListTree, Plus, Repeat, UserMinus, UserPlus, Users, X } from 'lucide-react';
import { GROUP } from '../lib/projects';
import { ReminderModal, reminderSummary } from './ReminderEditor';
import { UserPicker } from './UserPicker';
import { Avatar, Button } from './ui';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { ProjectIcon } from '../lib/projects';
import { addPeopleExclude, type Project, type ProjectTask, type TaskRef, type TaskRelations as Rel } from '../lib/types';
import { openNewTask } from './Layout';
import { Select, useUi } from './ui';

/** Project, parent, sub-tasks and "blocked by / is blocking" for the task behind an instance. */
export function TaskRelations({ taskId, title = 'this task', mainAssigneeId }: { taskId: number; title?: string; mainAssigneeId?: number }) {
  const qc = useQueryClient();
  const { toast, prompt } = useUi();
  const { canCreate } = useAuth();
  const [adding, setAdding] = useState(false);
  const [people, setPeople] = useState<number[]>([]);
  const [addingPeople, setAddingPeople] = useState(false);
  const [editRem, setEditRem] = useState(false);
  const q = useQuery({ queryKey: ['relations', taskId], queryFn: () => api<Rel>(`/tasks/${taskId}/relations`) });
  const r = q.data;
  const projects = useQuery({ queryKey: ['projects', 'contributable'], queryFn: () => api<{ projects: Project[] }>('/projects?contributable=true'), enabled: !!r?.canEdit, staleTime: 60_000 });
  const siblings = useQuery({
    queryKey: ['project-tasks', r?.project?.id, 'siblings'],
    queryFn: () => api<{ items: ProjectTask[] }>(`/projects/tasks?projectId=${r!.project!.id}`),
    enabled: !!r?.canEdit && !!r?.project && adding,
  });
  const onErr = (e: unknown) => toast.error(e instanceof ApiError ? e.message : 'Something went wrong');
  const refresh = () => qc.invalidateQueries();
  const move = useMutation({ mutationFn: (projectId: number | null) => api(`/tasks/${taskId}/project`, { method: 'PUT', body: { projectId, parentId: null } }), onSuccess: () => { refresh(); toast.success('Project updated'); }, onError: onErr });
  const add = useMutation({ mutationFn: (blockedById: number) => api(`/tasks/${taskId}/dependencies`, { body: { blockedById } }), onSuccess: () => { setAdding(false); refresh(); toast.success('Dependency added'); }, onError: onErr });
  const addPeople = useMutation({ mutationFn: () => api(`/tasks/${taskId}/assignees`, { body: { userIds: people } }), onSuccess: () => { setPeople([]); setAddingPeople(false); refresh(); toast.success('Assignees added and notified'); }, onError: onErr });
  const removePerson = useMutation({
    mutationFn: ({ uid, reason }: { uid: number; reason: string }) => api(`/tasks/${taskId}/assignees/${uid}?reason=${encodeURIComponent(reason)}`, { method: 'DELETE' }),
    onSuccess: () => { refresh(); toast.success('Removed from the task'); }, onError: onErr,
  });
  const remove = useMutation({ mutationFn: (blockedById: number) => api(`/tasks/${taskId}/dependencies/${blockedById}`, { method: 'DELETE' }), onSuccess: () => { refresh(); toast.success('Dependency removed'); }, onError: onErr });

  if (!r) return null;
  const linked = new Set([taskId, ...r.blockedBy.map((b) => b.taskId)]);
  const candidates = [...new Map((siblings.data?.items ?? []).filter((i) => !linked.has(i.taskId)).map((i) => [i.taskId, i.title])).entries()];
  const active = r.state === 'ACTIVE';

  return (
    <>
    <section className="space-y-3 rounded-xl border border-line p-3 text-sm" aria-label="Assignees and reminders">
      <div>
        <div className="mb-1 flex items-center gap-1.5 text-xs font-medium text-muted"><Users className="size-3.5" />Assigned to ({r.assignees.length}){r.assignmentMode === 'SHARED' && ' · shared'}
          {r.canEdit && active && !addingPeople && <button className="ml-auto inline-flex items-center gap-0.5 text-accent hover:underline" onClick={() => setAddingPeople(true)}><UserPlus className="size-3.5" />Add people</button>}
        </div>
        <ul className="space-y-1">
          {r.assignees.map((a) => {
            // Per person: once they have submitted, their part is "Completed" (the task's own review comes after).
            const g = a.group === 'REVIEW' ? 'DONE' : a.group;
            // Only whoever manages the task removes people - and never the main assignee (the one shown as "Assigned to"
            // for this task; reassign or cancel it instead).
            const removable = r.canEdit && active && a.user.id !== mainAssigneeId && a.group !== 'CLOSED' && r.assignees.filter((x) => x.group !== 'CLOSED').length > 1;
            return (
              <li key={a.user.id} className="group/p flex items-center gap-2">
                <Avatar name={a.user.name} size={22} /><span className="min-w-0 flex-1 truncate">{a.user.name}</span>
                {a.overdue && <span className="inline-flex items-center gap-0.5 text-[11px] font-medium text-danger"><AlertTriangle className="size-3" />Overdue</span>}
                {g && <span className={clsx('rounded-full px-2 py-0.5 text-[11px] font-medium', GROUP[g].cls)} title={a.group === 'REVIEW' ? 'Submitted - waiting for review' : undefined}>{a.group === 'REVIEW' ? 'Completed' : GROUP[g].label}</span>}
                {removable && (
                  <button type="button" aria-label={`Remove ${a.user.name} from this task`} title="Remove from task" disabled={removePerson.isPending}
                    className="rounded p-0.5 text-muted hover:bg-danger-soft hover:text-danger"
                    onClick={async () => {
                      const why = await prompt({ title: `Remove ${a.user.name} from “${title}”?`, message: 'Their unfinished work on this task is cancelled and they are notified.', label: 'Reason (optional)', confirmLabel: 'Remove', danger: true });
                      if (why !== null) removePerson.mutate({ uid: a.user.id, reason: why });
                    }}>
                    <UserMinus className="size-3.5" />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
        {addingPeople && (
          <div className="mt-2 space-y-2 rounded-lg bg-surface-2/60 p-2">
            <UserPicker value={people} onChange={setPeople} exclude={addPeopleExclude(r)} placeholder="Search people to add…" projectId={r.project?.id} />
            <div className="flex justify-end gap-2">
              <Button size="sm" onClick={() => { setAddingPeople(false); setPeople([]); }}>Cancel</Button>
              <Button size="sm" variant="primary" disabled={!people.length} loading={addPeople.isPending} onClick={() => addPeople.mutate()}>Assign</Button>
            </div>
          </div>
        )}
      </div>
      {r.recurrence && (
        <div className="flex items-start gap-2"><Repeat className="mt-0.5 size-3.5 shrink-0 text-accent" />
          <span><b className="font-medium">{r.recurrence.description}</b>{r.recurrence.endDate && <span className="text-muted"> · until {r.recurrence.endDate}</span>}{r.recurrence.status !== 'ACTIVE' && <span className="text-muted"> · {r.recurrence.status.toLowerCase()}</span>}</span>
        </div>
      )}
      <div className="flex items-start gap-2"><BellRing className="mt-0.5 size-3.5 shrink-0 text-accent" />
        <span className="min-w-0 flex-1 text-muted">{reminderSummary(r.reminders)}</span>
        {r.canEditReminders && <button className="shrink-0 text-xs font-medium text-accent hover:underline" onClick={() => setEditRem(true)}>Edit</button>}
      </div>
    </section>
    {editRem && <ReminderModal taskId={taskId} title={title} initial={r.reminders} allowCustom={r.type === 'ONE_TIME'} onClose={() => setEditRem(false)} />}
    {(r.project || r.parent || r.subtasks.length > 0 || r.blockedBy.length > 0 || r.blocking.length > 0 || r.canEdit) && (
    <section className="space-y-3 rounded-xl border border-line p-3 text-sm" aria-label="Project and dependencies">
      <div className="flex flex-wrap items-center gap-2">
        <span className="w-20 shrink-0 text-xs font-medium text-muted">Project</span>
        {r.canEdit && projects.data ? (
          <Select aria-label="Project" className="!h-8 !w-auto flex-1" value={r.project?.id ?? ''} disabled={move.isPending || !!r.parent} title={r.parent ? 'Sub-tasks follow their parent’s project' : undefined}
            onChange={(e) => move.mutate(e.target.value ? Number(e.target.value) : null)}>
            <option value="">No project</option>
            {r.project && !projects.data.projects.some((p) => p.id === r.project!.id) && <option value={r.project.id}>{r.project.name}</option>}
            {projects.data.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        ) : r.project ? (
          <Link to={`/projects?project=${r.project.id}`} className="inline-flex items-center gap-1.5 hover:underline"><ProjectIcon p={r.project} className="size-5" />{r.project.name}</Link>
        ) : <span className="text-muted">None</span>}
      </div>

      {r.parent && (
        <div className="flex items-center gap-2"><span className="w-20 shrink-0 text-xs font-medium text-muted">Sub-task of</span><span className="inline-flex items-center gap-1"><ArrowUpRight className="size-3.5 text-muted" />{r.parent.title}</span></div>
      )}

      {(r.subtasks.length > 0 || (r.canEdit && canCreate && r.project && !r.parent)) && (
        <div>
          <div className="mb-1 flex items-center gap-2 text-xs font-medium text-muted"><ListTree className="size-3.5" />Sub-tasks {r.subtasks.length > 0 && `(${r.subtasks.filter((s) => s.done).length}/${r.subtasks.length} done)`}
            {r.canEdit && canCreate && r.project && !r.parent && <button className="ml-auto inline-flex items-center gap-0.5 text-accent hover:underline" onClick={() => openNewTask('', undefined, { projectId: r.project!.id, parentId: taskId })}><Plus className="size-3.5" />Add sub-task</button>}
          </div>
          <ul className="space-y-0.5">
            {r.subtasks.map((s) => <li key={s.id} className={clsx('flex items-center gap-1.5', s.done && 'text-muted line-through')}>{s.done ? <CheckCircle2 className="size-3.5 text-ok" /> : <Circle className="size-3.5 text-muted" />}{s.title}</li>)}
          </ul>
        </div>
      )}

      <Deps label="Blocked by" refs={r.blockedBy} onRemove={r.canEdit ? (id) => remove.mutate(id) : undefined} warn={r.blocked} />
      {r.canEdit && (
        adding ? (
          r.project ? (
            <div className="flex items-center gap-2">
              <Select aria-label="Task that blocks this one" className="!h-8 flex-1" defaultValue="" disabled={add.isPending || siblings.isLoading} onChange={(e) => e.target.value && add.mutate(Number(e.target.value))}>
                <option value="">{siblings.isLoading ? 'Loading…' : candidates.length ? 'Choose the blocking task…' : 'No other tasks in this project'}</option>
                {candidates.map(([id, title]) => <option key={id} value={id}>{title}</option>)}
              </Select>
              <button className="text-xs text-muted hover:text-ink" onClick={() => setAdding(false)}>Cancel</button>
            </div>
          ) : <p className="text-xs text-muted">Put this task in a project to link it to the tasks it depends on. <button className="text-accent" onClick={() => setAdding(false)}>OK</button></p>
        ) : <button className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline" onClick={() => setAdding(true)}><Plus className="size-3.5" />Add “blocked by”</button>
      )}
      <Deps label="Is blocking" refs={r.blocking} />
    </section>
    )}
    </>
  );
}

function Deps({ label, refs, onRemove, warn }: { label: string; refs: TaskRef[]; onRemove?: (id: number) => void; warn?: boolean }) {
  if (!refs.length) return null;
  return (
    <div>
      <div className={clsx('mb-1 flex items-center gap-1.5 text-xs font-medium', warn ? 'text-danger' : 'text-muted')}>{warn && <Ban className="size-3.5" />}{label}{warn && ' — waiting on unfinished work'}</div>
      <ul className="space-y-0.5">
        {refs.map((b) => (
          <li key={b.taskId} className="flex items-center gap-1.5">
            {b.done ? <CheckCircle2 className="size-3.5 shrink-0 text-ok" /> : <Circle className="size-3.5 shrink-0 text-muted" />}
            <span className={clsx('truncate', b.done && 'text-muted line-through', b.restricted && 'italic text-muted')}>{b.title}</span>
            <span className="font-mono text-[11px] text-muted">{b.code}</span>
            {onRemove && <button className="ml-auto rounded p-0.5 text-muted hover:bg-surface-2 hover:text-danger" aria-label={`Remove dependency on ${b.title}`} onClick={() => onRemove(b.taskId)}><X className="size-3.5" /></button>}
          </li>
        ))}
      </ul>
    </div>
  );
}
