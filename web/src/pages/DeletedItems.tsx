import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FolderKanban, ListChecks, RotateCcw, Search, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { PageHeader } from '../components/PageHeader';
import { Badge, Button, Empty, ErrorBox, Input, Spinner, Tabs, useUi } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { ProjectIcon } from '../lib/projects';
import { timeAgo } from '../lib/format';

type DeletedTask = { id: number; code: string; title: string; state: string; type: string; priority: string; createdBy: string; project: string | null; workItems: number; deletedAt: string | null; deletedBy: string | null };
type DeletedProject = { id: number; name: string; icon: string; color: string; status: string; owner: string; tasks: number; deletedAt: string | null; deletedBy: string | null };

const deletedLine = (at: string | null, by: string | null) => `Deleted ${at ? timeAgo(at) : ''}${by ? ` by ${by}` : ''}`;

export default function DeletedItems() {
  const qc = useQueryClient();
  const { confirm, toast } = useUi();
  const [tab, setTab] = useState<'tasks' | 'projects'>('tasks');
  const [q, setQ] = useState('');
  const data = useQuery({ queryKey: ['trash'], queryFn: () => api<{ tasks: DeletedTask[]; projects: DeletedProject[] }>('/trash') });

  const done = (msg: string) => { qc.invalidateQueries(); toast.success(msg); };
  const fail = (e: unknown) => toast.error(e instanceof ApiError ? e.message : 'Could not restore');
  const restoreTask = useMutation({ mutationFn: (id: number) => api<{ code: string }>(`/trash/tasks/${id}/restore`, { body: {} }), onSuccess: (r) => done(`${r.code} restored`), onError: fail });
  const restoreProject = useMutation({
    mutationFn: (id: number) => api<{ reattachedTasks: number }>(`/trash/projects/${id}/restore`, { body: {} }),
    onSuccess: (r) => done(r.reattachedTasks ? `Project restored with ${r.reattachedTasks} task${r.reattachedTasks === 1 ? '' : 's'}` : 'Project restored'),
    onError: fail,
  });

  const needle = q.trim().toLowerCase();
  const tasks = useMemo(() => (data.data?.tasks ?? []).filter((t) => !needle || `${t.code} ${t.title} ${t.createdBy} ${t.deletedBy ?? ''}`.toLowerCase().includes(needle)), [data.data, needle]);
  const projects = useMemo(() => (data.data?.projects ?? []).filter((p) => !needle || `${p.name} ${p.owner} ${p.deletedBy ?? ''}`.toLowerCase().includes(needle)), [data.data, needle]);

  return (
    <div className="h-full overflow-y-auto"><div className="mx-auto max-w-4xl p-4 sm:p-6">
      <PageHeader className="mb-5" eyebrow="Workspace" title="Deleted items" sub="Tasks and projects that were deleted. Nothing is lost — restore anything to put it back exactly where it was." />

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Tabs tabs={[{ id: 'tasks', label: `Tasks (${data.data?.tasks.length ?? 0})` }, { id: 'projects', label: `Projects (${data.data?.projects.length ?? 0})` }]} value={tab} onChange={setTab} />
        <div className="relative ml-auto w-full sm:w-64">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search deleted items" className="pl-8" aria-label="Search deleted items" />
        </div>
      </div>

      {data.isLoading ? <div className="flex justify-center py-16"><Spinner /></div> : data.isError ? <ErrorBox error={data.error} retry={() => data.refetch()} /> : tab === 'tasks' ? (
        tasks.length === 0 ? <Empty icon={<Trash2 className="size-6" />} title={needle ? 'No matching deleted tasks' : 'No deleted tasks'} hint="Tasks you delete appear here and can be restored." /> : (
          <ul className="mac-card divide-y divide-line overflow-hidden rounded-[16px]">
            {tasks.map((t) => (
              <li key={t.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <span className="sys-icon size-[30px] [&>svg]:size-[15px]" style={{ ['--c' as string]: 'var(--sys-gray)' }} aria-hidden><ListChecks strokeWidth={2.4} /></span>
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{t.title || 'Untitled'}</div>
                  <div className="truncate text-xs text-muted">
                    {t.code} · created by {t.createdBy}{t.project ? ` · ${t.project}` : ''}{t.workItems ? ` · ${t.workItems} work item${t.workItems === 1 ? '' : 's'}` : ''} · {deletedLine(t.deletedAt, t.deletedBy)}
                  </div>
                </div>
                {t.state === 'DRAFT' && <Badge className="bg-surface-2 text-muted">Draft</Badge>}
                {t.type === 'RECURRING' && <Badge className="bg-accent-soft text-accent">Recurring</Badge>}
                <Button size="sm" loading={restoreTask.isPending && restoreTask.variables === t.id}
                  onClick={async () => { if (await confirm({ title: `Restore “${t.title}”?`, message: 'The task and its work items come back for everyone involved. Dependency links removed by the delete are not restored.', confirmLabel: 'Restore' })) restoreTask.mutate(t.id); }}>
                  <RotateCcw className="size-4" /> Restore
                </Button>
              </li>
            ))}
          </ul>
        )
      ) : projects.length === 0 ? <Empty icon={<FolderKanban className="size-6" />} title={needle ? 'No matching deleted projects' : 'No deleted projects'} hint="Projects you delete appear here and can be restored." /> : (
        <ul className="mac-card divide-y divide-line overflow-hidden rounded-[16px]">
          {projects.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
              <ProjectIcon p={p} className="size-[30px]" />
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{p.name}</div>
                <div className="truncate text-xs text-muted">Owner {p.owner}{p.tasks ? ` · ${p.tasks} task${p.tasks === 1 ? '' : 's'}` : ''} · {deletedLine(p.deletedAt, p.deletedBy)}</div>
              </div>
              <Button size="sm" loading={restoreProject.isPending && restoreProject.variables === p.id}
                onClick={async () => { if (await confirm({ title: `Restore “${p.name}”?`, message: 'The project comes back with its members, and the tasks it held are moved back into it (unless they were moved to another project since).', confirmLabel: 'Restore' })) restoreProject.mutate(p.id); }}>
                <RotateCcw className="size-4" /> Restore
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div></div>
  );
}
