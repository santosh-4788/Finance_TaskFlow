import { ThemePicker } from '../components/ThemePicker';
import { PageHeader } from '../components/PageHeader';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { ChevronDown, ChevronRight, Plus } from 'lucide-react';
import { useState } from 'react';
import { Avatar, Badge, Button, Card, ErrorBox, Field, Input, Modal, Pagination, Select, Spinner, Tabs, Toggle, useUi } from '../components/ui';
import { api, ApiError, qs } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fmtDateTime, ROLE_LABEL } from '../lib/format';
import type { Category, Department, OrgUser, Role, Settings } from '../lib/types';
import { ChangePasswordForm } from './ChangePassword';

type Tab = 'account' | 'users' | 'org' | 'hierarchy' | 'system' | 'audit';

export default function SettingsPage() {
  const { isSuper, isSupervisor, user } = useAuth();
  const tabs: { id: Tab; label: string }[] = [
    { id: 'account', label: 'Account' },
    ...(isSuper ? [{ id: 'users' as Tab, label: 'Users' }, { id: 'org' as Tab, label: 'Departments & categories' }] : []),
    ...(isSupervisor ? [{ id: 'hierarchy' as Tab, label: 'Hierarchy' }] : []),
    ...(isSuper ? [{ id: 'system' as Tab, label: 'System' }, { id: 'audit' as Tab, label: 'Audit log' }] : []),
  ];
  const [tab, setTab] = useState<Tab>(() => { const t = new URLSearchParams(window.location.search).get('tab'); return tabs.some((x) => x.id === t) ? (t as Tab) : 'account'; });
  return (
    <div className="h-full overflow-y-auto"><div className="mx-auto max-w-5xl space-y-4 p-4 sm:p-6">
      <PageHeader className="mb-2" eyebrow="Administration" title="Settings" sub="Your account, people, organisation structure and system rules." />
      <Tabs tabs={tabs} value={tab} onChange={setTab} />
      {tab === 'account' && (
        <div className="grid gap-4 md:grid-cols-2">
          <Card title="Appearance" className="md:col-span-2">
            <div className="space-y-3 p-4">
              <p className="text-sm text-muted">Pick a colour theme. It applies to every page instantly and is remembered on this device. Use the sun/moon button in the header for light or dark mode.</p>
              <ThemePicker />
            </div>
          </Card>
          <Card title="Profile"><dl className="space-y-2 p-4 text-sm">
            <div><dt className="text-xs text-muted">Name</dt><dd>{user!.name}</dd></div><div><dt className="text-xs text-muted">E-mail</dt><dd>{user!.email}</dd></div>
            <div><dt className="text-xs text-muted">Role</dt><dd>{ROLE_LABEL[user!.role]}</dd></div>{user!.department && <div><dt className="text-xs text-muted">Department</dt><dd>{user!.department.name}</dd></div>}
            <div><dt className="text-xs text-muted">Time zone</dt><dd>{user!.timezone}</dd></div>
          </dl></Card>
          <Card title="Change password"><div className="p-4"><ChangePasswordForm /></div></Card>
        </div>
      )}
      {tab === 'users' && <UsersAdmin />}
      {tab === 'org' && <OrgAdmin />}
      {tab === 'hierarchy' && <Hierarchy />}
      {tab === 'system' && <System />}
      {tab === 'audit' && <Audit />}
    </div></div>
  );
}

// ---- Users -------------------------------------------------------------------------------------------------

function UsersAdmin() {
  const [q, setQ] = useState('');
  const [active, setActive] = useState('true');
  const [edit, setEdit] = useState<OrgUser | 'new' | null>(null);
  const [deact, setDeact] = useState<OrgUser | null>(null);
  const { prompt, toast } = useUi();
  const qc = useQueryClient();
  const users = useQuery({ queryKey: ['users', q, active], queryFn: () => api<{ users: OrgUser[] }>(`/users${qs({ q, active })}`) });
  const act = useMutation({ mutationFn: (p: { path: string; body?: object }) => api(p.path, { body: p.body ?? {} }), onSuccess: () => qc.invalidateQueries(), onError: (e) => toast.error((e as Error).message) });
  return (
    <Card title="People" action={<Button size="sm" variant="primary" onClick={() => setEdit('new')}><Plus className="size-4" />Add user</Button>}>
      <div className="flex flex-wrap gap-2 p-4 pb-2">
        <Input aria-label="Search users" placeholder="Search name or e-mail" className="!w-64" value={q} onChange={(e) => setQ(e.target.value)} />
        <Select aria-label="Active filter" className="!w-auto" value={active} onChange={(e) => setActive(e.target.value)}><option value="true">Active</option><option value="false">Inactive</option><option value="">All</option></Select>
      </div>
      {users.isLoading ? <div className="flex justify-center py-10"><Spinner /></div> : users.isError ? <ErrorBox error={users.error} /> : (
        <div className="overflow-x-auto"><table className="w-full min-w-[760px] text-sm">
          <thead><tr className="border-b border-line text-left text-xs text-muted"><th className="px-4 py-2 font-medium">Name</th><th className="font-medium">Role</th><th className="font-medium">Department</th><th className="font-medium">Reports to</th><th className="font-medium">Last sign-in</th><th /></tr></thead>
          <tbody>{users.data!.users.map((u) => (
            <tr key={u.id} className="border-b border-line last:border-0">
              <td className="px-4 py-2"><div className="flex items-center gap-2"><Avatar name={u.name} size={28} /><div><div className="font-medium">{u.name} {!u.isActive && <Badge className="bg-surface-2 text-muted">Inactive</Badge>}</div><div className="text-xs text-muted">{u.email}{u.employeeCode && <> · <span className="font-mono">{u.employeeCode}</span></>}</div>{u.designation && <div className="text-xs text-accent">{u.designation}</div>}</div></div></td>
              <td>{ROLE_LABEL[u.role]}{u.canAssign && u.role === 'EMPLOYEE' && <span className="block text-xs text-muted">can assign</span>}</td>
              <td>{u.department?.name ?? '—'}</td><td>{u.manager?.name ?? '—'}</td><td className="text-muted">{u.lastLoginAt ? fmtDateTime(u.lastLoginAt) : 'Never'}</td>
              <td className="whitespace-nowrap px-4 text-right">
                <Button size="sm" variant="ghost" onClick={() => setEdit(u)}>Edit</Button>
                <Button size="sm" variant="ghost" onClick={async () => { const p = await prompt({ title: `Reset password for ${u.name}`, label: 'Temporary password', hint: 'Min 8 characters with a letter and a number. They must change it at next sign-in.', required: true, confirmLabel: 'Reset' }); if (p) act.mutate({ path: `/users/${u.id}/reset-password`, body: { password: p } }, { onSuccess: () => toast.success('Password reset') }); }}>Reset password</Button>
                {u.isActive ? <Button size="sm" variant="ghost" className="text-danger" onClick={() => setDeact(u)}>Deactivate</Button> : <Button size="sm" variant="ghost" onClick={() => act.mutate({ path: `/users/${u.id}/activate` }, { onSuccess: () => toast.success('User reactivated') })}>Reactivate</Button>}
              </td>
            </tr>))}</tbody>
        </table></div>
      )}
      {edit && <UserModal user={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
      {deact && <DeactivateModal user={deact} onClose={() => setDeact(null)} />}
    </Card>
  );
}

function useOrg() {
  const depts = useQuery({ queryKey: ['departments'], queryFn: () => api<{ departments: Department[] }>('/org/departments') });
  const all = useQuery({ queryKey: ['users-all'], queryFn: () => api<{ users: OrgUser[] }>('/users?active=true') });
  return { depts: depts.data?.departments ?? [], users: all.data?.users ?? [] };
}

function UserModal({ user, onClose }: { user: OrgUser | null; onClose: () => void }) {
  const { depts, users } = useOrg();
  const { confirm, toast } = useUi();
  const qc = useQueryClient();
  const [f, setF] = useState({ name: user?.name ?? '', email: user?.email ?? '', role: (user?.role ?? 'EMPLOYEE') as Role, departmentId: String(user?.departmentId ?? ''), teamId: String(user?.teamId ?? ''), managerId: String(user?.managerId ?? ''), canAssign: user?.canAssign ?? false, canAssignCrossDept: user?.canAssignCrossDept ?? false, password: user ? '' : 'Pass@123', employeeCode: user?.employeeCode ?? '', designation: user?.designation ?? '' });
  const [emailTouched, setEmailTouched] = useState(!!user);
  /** Company username convention: first.last@oneinsure.com (middle names ignored). */
  const suggest = (name: string) => { const p = name.toLowerCase().replace(/[^a-z\s]/g, '').split(/\s+/).filter(Boolean); return p.length ? `${p.length > 1 ? `${p[0]}.${p[p.length - 1]}` : p[0]}@oneinsure.com` : ''; };
  const [err, setErr] = useState<string | null>(null);
  const teams = depts.find((d) => String(d.id) === f.departmentId)?.teams ?? [];
  const managers = users.filter((u) => u.role !== 'EMPLOYEE' && u.id !== user?.id);
  const body = (confirmManagerChange?: boolean) => ({
    name: f.name, email: f.email, role: f.role, departmentId: f.departmentId ? Number(f.departmentId) : null, teamId: f.teamId ? Number(f.teamId) : null,
    managerId: f.role === 'SUPER_ADMIN' ? null : f.managerId ? Number(f.managerId) : null, canAssign: f.canAssign, canAssignCrossDept: f.canAssignCrossDept,
    employeeCode: f.employeeCode.trim() || null, designation: f.designation.trim() || null,
    ...(user ? { confirmManagerChange } : { password: f.password }),
  });
  const m = useMutation({
    mutationFn: async () => {
      try { return await api(user ? `/users/${user.id}` : '/users', { method: user ? 'PATCH' : 'POST', body: body() }); }
      catch (e) {
        if (e instanceof ApiError && e.code === 'CONFIRM_REQUIRED') {
          const i = e.details?.impact;
          if (await confirm({ title: 'Confirm manager change', message: <>{e.message}<ul className="mt-2 list-disc pl-5"><li>{i.openTasks} open task(s) in this person’s line</li><li>{i.pendingReviews} submission(s) waiting for review</li><li>{i.directReports} direct report(s) move with them</li></ul><p className="mt-2">Review authority follows the hierarchy automatically; tasks keep their original assigner.</p></>, confirmLabel: 'Change manager' }))
            return api(`/users/${user!.id}`, { method: 'PATCH', body: body(true) });
        }
        throw e;
      }
    },
    onSuccess: (r) => { if (r) { qc.invalidateQueries(); toast.success(user ? 'User updated' : 'User created'); onClose(); } },
    onError: (e) => setErr(e instanceof ApiError ? e.message : 'Could not save'),
  });
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p });
  return (
    <Modal title={user ? `Edit ${user.name}` : 'Add user'} onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={m.isPending} disabled={!f.name || !f.email || (!user && !f.password)} onClick={() => { setErr(null); m.mutate(); }}>{user ? 'Save' : 'Create user'}</Button></>}>
      <div className="space-y-3">
        {err && <div role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">{err}</div>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Full name">{(id) => <Input id={id} value={f.name} onChange={(e) => set({ name: e.target.value, ...(emailTouched ? {} : { email: suggest(e.target.value) }) })} />}</Field>
          <Field label="Username (e-mail)" hint="name.surname@oneinsure.com">{(id) => <Input id={id} type="email" value={f.email} onChange={(e) => { setEmailTouched(true); set({ email: e.target.value }); }} placeholder="name.surname@oneinsure.com" />}</Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Employee code" hint="Also works as a sign-in name">{(id) => <Input id={id} value={f.employeeCode} onChange={(e) => set({ employeeCode: e.target.value })} placeholder="e.g. 110166" />}</Field>
          <Field label="Designation">{(id) => <Input id={id} value={f.designation} onChange={(e) => set({ designation: e.target.value })} placeholder="e.g. Center Manager" />}</Field>
        </div>
        {!user && <Field label="Temporary password" hint="Default Pass@123. They must change it at first sign-in.">{(id) => <Input id={id} type="text" autoComplete="off" value={f.password} onChange={(e) => set({ password: e.target.value })} />}</Field>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Role">{(id) => <Select id={id} value={f.role} onChange={(e) => set({ role: e.target.value as Role })}>{(Object.keys(ROLE_LABEL) as Role[]).map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}</Select>}</Field>
          <Field label="Reports to" hint={f.role === 'SUPER_ADMIN' ? 'The Super Administrator has no manager.' : 'Only managers and administrators can have reports.'}>
            {(id) => <Select id={id} value={f.managerId} disabled={f.role === 'SUPER_ADMIN'} onChange={(e) => set({ managerId: e.target.value })}><option value="">— nobody (top level) —</option>{managers.map((u) => <option key={u.id} value={u.id}>{u.name} ({ROLE_LABEL[u.role]})</option>)}</Select>}
          </Field>
          <Field label="Department">{(id) => <Select id={id} value={f.departmentId} onChange={(e) => set({ departmentId: e.target.value, teamId: '' })}><option value="">—</option>{depts.filter((d) => d.isActive).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Select>}</Field>
          <Field label="Team">{(id) => <Select id={id} value={f.teamId} disabled={!teams.length} onChange={(e) => set({ teamId: e.target.value })}><option value="">—</option>{teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</Select>}</Field>
        </div>
        <div className="rounded-xl border border-line px-4 py-2">
          {f.role === 'EMPLOYEE' && <Toggle checked={f.canAssign} onChange={(v) => set({ canAssign: v })} label="May assign tasks" hint="Lets this employee create tasks for colleagues in their department." />}
          <Toggle checked={f.canAssignCrossDept} onChange={(v) => set({ canAssignCrossDept: v })} label="May assign across departments" hint="Can assign to anyone, outside their own reporting line." />
        </div>
      </div>
    </Modal>
  );
}

function DeactivateModal({ user, onClose }: { user: OrgUser; onClose: () => void }) {
  const { users } = useOrg();
  const [openTasks, setOpenTasks] = useState<'KEEP' | 'REASSIGN' | 'CANCEL'>('REASSIGN');
  const [to, setTo] = useState('');
  const [mgr, setMgr] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const qc = useQueryClient();
  const { toast } = useUi();
  const m = useMutation({
    mutationFn: () => api<any>(`/users/${user.id}/deactivate`, { body: { openTasks, reassignToId: to ? Number(to) : undefined, newManagerForReports: mgr ? Number(mgr) : undefined } }),
    onSuccess: (r) => { qc.invalidateQueries(); toast.success(`${user.name} deactivated${r.moved ? `, ${r.moved} task(s) handed over` : ''}`); onClose(); },
    onError: (e) => setErr(e instanceof ApiError ? e.message : 'Failed'),
  });
  const others = users.filter((u) => u.id !== user.id);
  return (
    <Modal title={`Deactivate ${user.name}`} onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="danger" loading={m.isPending} disabled={openTasks === 'REASSIGN' && !to} onClick={() => { setErr(null); m.mutate(); }}>Deactivate</Button></>}>
      <p className="mb-3 text-sm text-muted">They will be signed out and unable to sign in. Their history stays intact — nothing is deleted.</p>
      {err && <div role="alert" className="mb-3 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">{err}</div>}
      <fieldset className="mb-3 space-y-1">
        <legend className="mb-1 text-[13px] font-medium">Their open tasks</legend>
        {([['REASSIGN', 'Hand over to someone else'], ['CANCEL', 'Cancel them'], ['KEEP', 'Leave as they are (managers can still reassign)']] as const).map(([v, l]) => <label key={v} className="flex items-center gap-2 text-sm"><input type="radio" name="ot" checked={openTasks === v} onChange={() => setOpenTasks(v)} />{l}</label>)}
      </fieldset>
      {openTasks === 'REASSIGN' && <Field label="Hand over to" className="mb-3">{(id) => <Select id={id} value={to} onChange={(e) => setTo(e.target.value)}><option value="">Choose…</option>{others.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select>}</Field>}
      <Field label="New manager for their direct reports" hint="Required if they manage anyone.">{(id) => <Select id={id} value={mgr} onChange={(e) => setMgr(e.target.value)}><option value="">Not applicable</option>{others.filter((u) => u.role !== 'EMPLOYEE' && u.managerId !== user.id).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select>}</Field>
    </Modal>
  );
}

// ---- Departments / teams / categories ----------------------------------------------------------------------

function OrgAdmin() {
  const qc = useQueryClient();
  const { prompt, toast } = useUi();
  const depts = useQuery({ queryKey: ['departments'], queryFn: () => api<{ departments: Department[] }>('/org/departments') });
  const cats = useQuery({ queryKey: ['categories'], queryFn: () => api<{ categories: Category[] }>('/org/categories') });
  const call = useMutation({ mutationFn: (p: { path: string; method?: string; body: object }) => api(p.path, { method: p.method ?? 'POST', body: p.body }), onSuccess: () => qc.invalidateQueries(), onError: (e) => toast.error((e as Error).message) });
  const add = async (title: string, path: string, extra: object = {}) => { const n = await prompt({ title, label: 'Name', required: true, confirmLabel: 'Add', multiline: false }); if (n) call.mutate({ path, body: { name: n, ...extra } }); };
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Card title="Departments & teams" action={<Button size="sm" onClick={() => add('New department', '/org/departments')}><Plus className="size-4" />Department</Button>}>
        <ul className="divide-y divide-line">{depts.data?.departments.map((d) => (
          <li key={d.id} className="px-4 py-3">
            <div className="flex items-center gap-2"><b className={clsx(!d.isActive && 'text-muted line-through')}>{d.name}</b><span className="text-xs text-muted">{d._count?.users ?? 0} people</span>
              <Button size="sm" variant="ghost" className="ml-auto" onClick={() => add(`New team in ${d.name}`, '/org/teams', { departmentId: d.id })}>+ Team</Button>
              <Button size="sm" variant="ghost" onClick={() => call.mutate({ path: `/org/departments/${d.id}`, method: 'PATCH', body: { isActive: !d.isActive } })}>{d.isActive ? 'Archive' : 'Restore'}</Button></div>
            {d.teams.length > 0 && <div className="mt-1.5 flex flex-wrap gap-1.5">{d.teams.map((t) => <Badge key={t.id} className="bg-surface-2 text-ink">{t.name}</Badge>)}</div>}
          </li>))}</ul>
      </Card>
      <Card title="Task categories" action={<Button size="sm" onClick={() => add('New category', '/org/categories')}><Plus className="size-4" />Category</Button>}>
        <ul className="divide-y divide-line">{cats.data?.categories.map((c) => (
          <li key={c.id} className="flex items-center gap-2 px-4 py-2.5"><span className={clsx('flex-1', !c.isActive && 'text-muted line-through')}>{c.name}</span>
            <Button size="sm" variant="ghost" onClick={() => call.mutate({ path: `/org/categories/${c.id}`, method: 'PATCH', body: { isActive: !c.isActive } })}>{c.isActive ? 'Archive' : 'Restore'}</Button></li>))}</ul>
      </Card>
    </div>
  );
}

// ---- Hierarchy tree ----------------------------------------------------------------------------------------

interface TNode { id: number; name: string; email: string; role: Role; isActive: boolean; children: TNode[] }
function Node({ n, depth }: { n: TNode; depth: number }) {
  const [open, setOpen] = useState(depth < 2);
  return (
    <li>
      <div className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-surface-2" style={{ paddingLeft: depth * 20 + 8 }}>
        {n.children.length ? <button aria-label={open ? 'Collapse' : 'Expand'} aria-expanded={open} onClick={() => setOpen(!open)}>{open ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}</button> : <span className="w-4" />}
        <Avatar name={n.name} size={26} />
        <span className={clsx('text-sm font-medium', !n.isActive && 'text-muted line-through')}>{n.name}</span><span className="text-xs text-muted">{ROLE_LABEL[n.role]}</span>
        {n.children.length > 0 && <span className="ml-auto text-xs text-muted">{n.children.length} direct</span>}
      </div>
      {open && n.children.length > 0 && <ul>{n.children.map((c) => <Node key={c.id} n={c} depth={depth + 1} />)}</ul>}
    </li>
  );
}
function Hierarchy() {
  const q = useQuery({ queryKey: ['hierarchy'], queryFn: () => api<{ tree: TNode[] }>('/users/hierarchy') });
  return <Card title="Reporting hierarchy">{q.isLoading ? <div className="flex justify-center py-10"><Spinner /></div> : q.isError ? <ErrorBox error={q.error} /> : <ul className="p-2" aria-label="Organisation tree">{q.data!.tree.map((n) => <Node key={n.id} n={n} depth={0} />)}</ul>}</Card>;
}

// ---- System settings ---------------------------------------------------------------------------------------

function System() {
  const qc = useQueryClient();
  const { toast } = useUi();
  const q = useQuery({ queryKey: ['settings'], queryFn: () => api<{ settings: Settings }>('/settings') });
  const [s, setS] = useState<Settings | null>(null);
  const cur = s ?? q.data?.settings;
  const save = useMutation({ mutationFn: () => api('/settings', { method: 'PUT', body: cur }), onSuccess: () => { qc.invalidateQueries(); setS(null); toast.success('Settings saved'); }, onError: (e) => toast.error((e as Error).message) });
  const jobs = useMutation({ mutationFn: (p: string) => api<any>(`/admin/jobs/${p}`, { body: {} }), onSuccess: (r) => toast.info(JSON.stringify(r)) });
  if (!cur) return <div className="flex justify-center py-10"><Spinner /></div>;
  const set = (p: Partial<Settings>) => setS({ ...cur, ...p });
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Card title="Workflow"><div className="space-y-1 p-4">
        <Toggle checked={cur.defaultRequiresApproval} onChange={(v) => set({ defaultRequiresApproval: v })} label="Manager review by default" hint="Each task can still override this." />
        <Toggle checked={cur.autoDisposeDirect} onChange={(v) => set({ autoDisposeDirect: v })} label="Auto-dispose direct completions" hint="Tasks that don’t need approval are closed as soon as they’re completed." />
        <Toggle checked={cur.allowMultiAssign} onChange={(v) => set({ allowMultiAssign: v })} label="Allow assigning to several people at once" />
        <Field label="Default for multiple assignees" className="pt-2">{(id) => <Select id={id} value={cur.defaultAssignmentMode} onChange={(e) => set({ defaultAssignmentMode: e.target.value as Settings['defaultAssignmentMode'] })}><option value="INDEPENDENT">Each completes independently</option><option value="SHARED">Completion by one completes for all</option></Select>}</Field>
      </div></Card>
      <Card title="Time & recurrence"><div className="space-y-3 p-4">
        <Field label="Organisation time zone" hint="IANA name, e.g. Asia/Kolkata. Existing scheduled occurrences keep their original zone.">{(id) => <Input id={id} value={cur.timezone} onChange={(e) => set({ timezone: e.target.value })} />}</Field>
        <Field label="Recurrence horizon (days)" hint="How far ahead occurrences are created.">{(id) => <Input id={id} type="number" min={7} max={366} value={cur.recurrenceHorizonDays} onChange={(e) => set({ recurrenceHorizonDays: Number(e.target.value) })} />}</Field>
      </div></Card>
      <div className="flex gap-2 md:col-span-2"><Button variant="primary" loading={save.isPending} disabled={!s} onClick={() => save.mutate()}>Save settings</Button>
        <Button className="ml-auto" onClick={() => jobs.mutate('occurrences')}>Run occurrence generator</Button><Button onClick={() => jobs.mutate('reminders')}>Run reminders</Button></div>
    </div>
  );
}

// ---- Audit log ---------------------------------------------------------------------------------------------

function Audit() {
  const [f, setF] = useState({ action: '', entityType: '', from: '', to: '' });
  const [page, setPage] = useState(1);
  const q = useQuery({ queryKey: ['audit', f, page], queryFn: () => api<any>(`/admin/audit${qs({ ...f, page })}`), placeholderData: (p) => p });
  return (
    <Card title="Audit log">
      <div className="grid grid-cols-2 gap-2 p-4 md:grid-cols-4">
        <Input aria-label="Action contains" placeholder="Action, e.g. instance.dispose" value={f.action} onChange={(e) => { setF({ ...f, action: e.target.value }); setPage(1); }} />
        <Select aria-label="Entity" value={f.entityType} onChange={(e) => { setF({ ...f, entityType: e.target.value }); setPage(1); }}><option value="">Any entity</option>{['TaskInstance', 'Task', 'User', 'Department', 'Team', 'Category', 'Setting', 'Report', 'Job'].map((x) => <option key={x}>{x}</option>)}</Select>
        <Input aria-label="From" type="date" value={f.from} onChange={(e) => { setF({ ...f, from: e.target.value }); setPage(1); }} /><Input aria-label="To" type="date" value={f.to} onChange={(e) => { setF({ ...f, to: e.target.value }); setPage(1); }} />
      </div>
      {q.isLoading ? <div className="flex justify-center py-10"><Spinner /></div> : q.isError ? <ErrorBox error={q.error} /> : (
        <>
          <div className="overflow-x-auto"><table className="w-full min-w-[720px] text-sm"><thead><tr className="border-b border-line text-left text-xs text-muted"><th className="px-4 py-2 font-medium">When</th><th className="font-medium">Who</th><th className="font-medium">Action</th><th className="font-medium">Entity</th><th className="font-medium">Details</th></tr></thead>
            <tbody>{q.data.items.map((a: any) => (
              <tr key={a.id} className="border-b border-line align-top last:border-0"><td className="whitespace-nowrap px-4 py-2 text-muted">{fmtDateTime(a.createdAt)}</td><td>{a.actor?.name ?? 'System'}</td><td className="font-mono text-xs">{a.action}</td><td className="text-xs">{a.entityType} #{a.entityId}</td>
                <td className="max-w-sm break-words pr-4 font-mono text-[11px] text-muted">{JSON.stringify(a.details).slice(0, 240)}</td></tr>))}</tbody></table></div>
          <Pagination page={q.data.page} pages={q.data.pages} total={q.data.total} onPage={setPage} />
        </>
      )}
    </Card>
  );
}
