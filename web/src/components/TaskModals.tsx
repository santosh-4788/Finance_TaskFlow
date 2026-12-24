import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserPlus } from 'lucide-react';
import { useState } from 'react';
import { api, ApiError } from '../lib/api';
import { addPeopleExclude, type TaskRelations } from '../lib/types';
import { ReminderModal } from './ReminderEditor';
import { Avatar, Button, Modal, Spinner, useUi } from './ui';
import { UserPicker } from './UserPicker';

/** Assign an already-assigned task to more people. */
export function AddPeopleModal({ taskId, title, onClose }: { taskId: number; title: string; onClose: () => void }) {
  const [ids, setIds] = useState<number[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const qc = useQueryClient();
  const { toast } = useUi();
  const rel = useQuery({ queryKey: ['relations', taskId], queryFn: () => api<TaskRelations>(`/tasks/${taskId}/relations`) });
  const m = useMutation({
    mutationFn: () => api(`/tasks/${taskId}/assignees`, { body: { userIds: ids } }),
    onSuccess: () => { qc.invalidateQueries(); toast.success(`${ids.length} ${ids.length === 1 ? 'person' : 'people'} added and notified`); onClose(); },
    onError: (e) => setErr(e instanceof ApiError ? e.message : 'Could not add people'),
  });
  const r = rel.data;
  return (
    <Modal title={<span className="inline-flex items-center gap-2"><UserPlus className="size-4 text-accent" />Add people · {title}</span>} onClose={onClose}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!ids.length} loading={m.isPending} onClick={() => { setErr(null); m.mutate(); }}>{ids.length ? `Assign ${ids.length} ${ids.length === 1 ? 'person' : 'people'}` : 'Pick people first'}</Button></>}>
      {err && <div role="alert" className="mb-3 rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{err}</div>}
      {!r ? <Spinner /> : (
        <div className="space-y-4">
          <div>
            <div className="mb-1.5 text-[13px] font-medium">Already assigned</div>
            <div className="flex flex-wrap gap-1.5">{r.assignees.map((a) => <span key={a.user.id} className="inline-flex items-center gap-1.5 rounded-full bg-surface-2 py-0.5 pl-0.5 pr-2.5 text-sm"><Avatar name={a.user.name} size={22} />{a.user.name}</span>)}</div>
          </div>
          <div>
            <div className="mb-1.5 text-[13px] font-medium">Add</div>
            <UserPicker value={ids} onChange={setIds} exclude={addPeopleExclude(r)} placeholder="Search people…" projectId={r.project?.id} />
            <p className="mt-1.5 text-xs text-muted">{r.type === 'RECURRING' ? 'They get every occurrence from today onward.' : r.assignmentMode === 'SHARED' ? 'Shared task: completion by anyone completes it for everyone.' : 'Each person gets their own copy with the same due date and is notified.'}</p>
          </div>
        </div>
      )}
    </Modal>
  );
}

/** Loads a task's reminder settings, then opens the editor. */
export function ReminderLoader({ taskId, title, onClose }: { taskId: number; title: string; onClose: () => void }) {
  const rel = useQuery({ queryKey: ['relations', taskId], queryFn: () => api<TaskRelations>(`/tasks/${taskId}/relations`) });
  if (!rel.data) return null;
  return <ReminderModal taskId={taskId} title={title} initial={rel.data.reminders} allowCustom={rel.data.type === 'ONE_TIME'} onClose={onClose} />;
}
