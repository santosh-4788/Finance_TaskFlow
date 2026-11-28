import { PageHeader } from '../components/PageHeader';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileEdit, Trash2 } from 'lucide-react';
import { openNewTask } from '../components/Layout';
import { Badge, Button, Empty, ErrorBox, Spinner, useUi } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { timeAgo } from '../lib/format';

export default function Drafts() {
  const qc = useQueryClient();
  const { confirm, toast } = useUi();
  const q = useQuery({ queryKey: ['drafts'], queryFn: () => api<{ drafts: any[] }>('/tasks/drafts') });
  const assign = useMutation({
    mutationFn: (id: number) => api(`/tasks/${id}/assign`, { body: {} }),
    onSuccess: () => { qc.invalidateQueries(); toast.success('Task assigned'); },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Could not assign — open the draft and check the details'),
  });
  const del = useMutation({ mutationFn: (id: number) => api(`/tasks/${id}`, { method: 'DELETE' }), onSuccess: () => { qc.invalidateQueries(); toast.success('Draft deleted'); } });

  return (
    <div className="h-full overflow-y-auto"><div className="mx-auto max-w-3xl p-4 sm:p-6">
      <PageHeader className="mb-6" eyebrow="Workspace" title="Drafts" sub="Tasks you’ve saved but not assigned yet. Nobody sees a draft until you assign it." />
      {q.isLoading ? <div className="flex justify-center py-16"><Spinner /></div> : q.isError ? <ErrorBox error={q.error} /> : q.data!.drafts.length === 0 ? (
        <Empty icon={<FileEdit className="size-6" />} title="No drafts" hint="Use “Save as draft” in the new task form to keep work in progress." />
      ) : (
        <ul className="divide-y divide-line rounded-2xl border border-line bg-surface">
          {q.data!.drafts.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{d.title || 'Untitled'}</div>
                <div className="text-xs text-muted">{d.code} · {d.assignees.length ? d.assignees.map((a: any) => a.user.name).join(', ') : 'No assignee yet'} · edited {timeAgo(d.updatedAt)}</div>
              </div>
              {d.type === 'RECURRING' && <Badge className="bg-accent-soft text-accent">Recurring</Badge>}
              <Button size="sm" onClick={() => openNewTask('', d.id)}>Edit</Button>
              <Button size="sm" variant="primary" loading={assign.isPending && assign.variables === d.id} onClick={() => assign.mutate(d.id)}>Assign</Button>
              <Button size="sm" variant="ghost" aria-label={`Delete draft ${d.title}`} onClick={async () => { if (await confirm({ title: 'Delete this draft?', message: 'The draft disappears from your list.', confirmLabel: 'Delete', danger: true })) del.mutate(d.id); }}><Trash2 className="size-4" /></Button>
            </li>
          ))}
        </ul>
      )}
    </div></div>
  );
}
