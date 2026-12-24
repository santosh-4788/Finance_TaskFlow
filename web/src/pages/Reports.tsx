import { PageHeader } from '../components/PageHeader';
import { useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Badge, Button, Card, Empty, ErrorBox, Input, Pagination, Select, Spinner, Tabs } from '../components/ui';
import { TimeReport } from '../components/TimeReport';
import { api, API_BASE, qs } from '../lib/api';
import { fmtDate, PRIORITY, STATUS_CLS, STATUS_LABEL } from '../lib/format';
import type { Department, Instance, OrgUser, Paged } from '../lib/types';

function TasksReport() {
  const [f, setF] = useState({ q: '', status: '', priority: '', departmentId: '', assigneeId: '', from: '', to: '', overdue: false });
  const [page, setPage] = useState(1);
  const set = (p: Partial<typeof f>) => { setF({ ...f, ...p }); setPage(1); };
  const params = { ...f, overdue: f.overdue || undefined, view: 'all' };
  const depts = useQuery({ queryKey: ['departments'], queryFn: () => api<{ departments: Department[] }>('/org/departments'), staleTime: 300_000 });
  const people = useQuery({ queryKey: ['team-users'], queryFn: () => api<{ users: OrgUser[] }>('/users'), staleTime: 120_000 });
  const q = useQuery({ queryKey: ['report', params, page], queryFn: () => api<Paged<Instance>>(`/reports/tasks${qs({ ...params, page, pageSize: 25, sort: 'dueAt', order: 'desc' })}`), placeholderData: (p) => p });
  const exportQs = qs(params);

  return (
    <div className="space-y-4 anim-in">
      <div className="flex flex-wrap items-center gap-2">
        <p className="flex-1 text-sm text-muted">Every task you’re responsible for, exportable with the filters below.</p>
        <a href={`${API_BASE}/reports/export.csv${exportQs}`} download><Button><Download className="size-4" />CSV</Button></a>
        <a href={`${API_BASE}/reports/export.xlsx${exportQs}`} download><Button variant="primary"><Download className="size-4" />Excel</Button></a>
      </div>
      <Card>
        <div className="grid grid-cols-2 gap-2 p-4 md:grid-cols-4">
          <Input aria-label="Search" placeholder="Search…" value={f.q} onChange={(e) => set({ q: e.target.value })} />
          <Select aria-label="Status" value={f.status} onChange={(e) => set({ status: e.target.value })}><option value="">Any status</option>{Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select>
          <Select aria-label="Priority" value={f.priority} onChange={(e) => set({ priority: e.target.value })}><option value="">Any priority</option>{Object.keys(PRIORITY).map((k) => <option key={k} value={k}>{PRIORITY[k as keyof typeof PRIORITY].label}</option>)}</Select>
          <Select aria-label="Department" value={f.departmentId} onChange={(e) => set({ departmentId: e.target.value })}><option value="">Any department</option>{depts.data?.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Select>
          <Select aria-label="Assignee" value={f.assigneeId} onChange={(e) => set({ assigneeId: e.target.value })}><option value="">Any assignee</option>{people.data?.users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select>
          <label className="flex items-center gap-2 text-xs text-muted">Due from<Input type="date" value={f.from} onChange={(e) => set({ from: e.target.value })} /></label>
          <label className="flex items-center gap-2 text-xs text-muted">to<Input type="date" value={f.to} min={f.from} onChange={(e) => set({ to: e.target.value })} /></label>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.overdue} onChange={(e) => set({ overdue: e.target.checked })} />Overdue only</label>
        </div>
      </Card>
      <Card>
        {q.isLoading ? <div className="flex justify-center py-16"><Spinner /></div> : q.isError ? <ErrorBox error={q.error} /> : q.data!.items.length === 0 ? <Empty title="No tasks match these filters" /> : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[820px] text-sm">
                <thead><tr className="border-b border-line text-left text-xs text-muted"><th className="px-4 py-2 font-medium">ID</th><th className="font-medium">Title</th><th className="font-medium">Assigned to</th><th className="font-medium">Assigned by</th><th className="font-medium">Priority</th><th className="font-medium">Status</th><th className="px-4 font-medium">Due</th></tr></thead>
                <tbody>{q.data!.items.map((t) => (
                  <tr key={t.id} className="border-b border-line last:border-0 hover:bg-surface-2/60">
                    <td className="px-4 py-2 font-mono text-xs"><Link className="text-accent hover:underline" to={`/tasks/all?task=${t.id}`}>{t.code}</Link></td>
                    <td className="max-w-xs truncate pr-3">{t.title}</td><td>{t.assignee.name}</td><td>{t.task.createdBy.name}</td><td>{PRIORITY[t.priority].label}</td>
                    <td><Badge className={STATUS_CLS[t.status]}>{STATUS_LABEL[t.status]}</Badge>{t.overdue && <Badge className="ml-1 bg-danger-soft text-danger">Overdue</Badge>}</td>
                    <td className="whitespace-nowrap px-4 text-muted">{fmtDate(t.dueAt)}</td>
                  </tr>))}</tbody>
              </table>
            </div>
            <Pagination page={q.data!.page} pages={q.data!.pages} total={q.data!.total} onPage={setPage} />
          </>
        )}
      </Card>
    </div>
  );
}

export default function Reports() {
  const [sp, setSp] = useSearchParams();
  const tab = sp.get('tab') === 'time' ? 'time' : 'tasks';
  return (
    <div className="h-full overflow-y-auto"><div className="mx-auto max-w-6xl space-y-4 p-4 sm:p-6">
      <PageHeader className="mb-2" eyebrow="Insights" title="Reports"
        sub={tab === 'time' ? 'How much time each person spent on which task, their working hours and utilisation.' : 'Task status, deadlines and owners across everything you are responsible for.'} />
      <Tabs tabs={[{ id: 'tasks', label: 'Tasks' }, { id: 'time', label: 'Time & hours' }]} value={tab} onChange={(t) => setSp(t === 'time' ? { tab: 'time' } : {}, { replace: true })} />
      {tab === 'time' ? <TimeReport /> : <TasksReport />}
    </div></div>
  );
}
