import { ThemePicker } from '../components/ThemePicker';
import { PageHeader } from '../components/PageHeader';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { Activity, Building2, ChevronDown, ChevronRight, KeyRound, MessageCircle, MessageCircleOff, MoreHorizontal, Pencil, Plus, Search, ShieldCheck, UserCheck, UserX, Users } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Avatar, Badge, Button, Card, ErrorBox, Field, Input, Modal, Pagination, Select, Spinner, Tabs, Toggle, useUi } from '../components/ui';
import { api, ApiError, qs } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fmtDateTime, ROLE_LABEL, timeAgo } from '../lib/format';
import type { Category, Department, OrgUser, Role, Settings } from '../lib/types';
import { ChangePasswordForm } from './ChangePassword';

type Tab = 'account' | 'users' | 'org' | 'hierarchy' | 'system' | 'audit';

export default function SettingsPage() {
  const { isSuper, isSupervisor, user, hierarchyRole } = useAuth();
  const tabs: { id: Tab; label: string }[] = [
    { id: 'account', label: 'Account' },
    ...(isSuper ? [{ id: 'users' as Tab, label: 'Users' }, { id: 'org' as Tab, label: 'Departments & categories' }] : []),
    ...(isSupervisor || hierarchyRole !== 'TME' ? [{ id: 'hierarchy' as Tab, label: 'Hierarchy' }] : []),
    ...(isSuper ? [{ id: 'system' as Tab, label: 'System' }, { id: 'audit' as Tab, label: 'Audit log' }] : []),
  ];
  const [tab, setTab] = useState<Tab>(() => { const t = new URLSearchParams(window.location.search).get('tab'); return tabs.some((x) => x.id === t) ? (t as Tab) : 'account'; });
  return (
    <div className="h-full overflow-y-auto"><div className={clsx('mx-auto space-y-4 p-4 sm:p-6', tab === 'users' ? 'max-w-7xl' : 'max-w-5xl')}>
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

const ROLE_STYLE: Record<Role, { cls: string; dot: string }> = {
  SUPER_ADMIN: { cls: 'bg-accent-soft text-accent ring-accent/20', dot: 'bg-accent' },
  ADMIN: { cls: 'bg-warn-soft text-warn ring-warn/20', dot: 'bg-warn' },
  MANAGER: { cls: 'bg-ok-soft text-ok ring-ok/20', dot: 'bg-ok' },
  EMPLOYEE: { cls: 'bg-surface-2 text-muted ring-line', dot: 'bg-muted' },
};
const DAY = 86_400_000;

function StatTile({ icon: Icon, label, value, hint, tone }: { icon: typeof Users; label: string; value: number; hint: string; tone: string }) {
  return (
    <div className="relative overflow-hidden rounded-2xl border border-line bg-surface p-4 shadow-sm">
      <div className={clsx('pointer-events-none absolute -right-6 -top-6 size-24 rounded-full opacity-60 blur-2xl', tone)} />
      <div className="relative flex items-start justify-between gap-3">
        <div>
          <div className="text-xs font-medium uppercase tracking-wide text-muted">{label}</div>
          <div className="mt-1 text-3xl font-semibold tabular-nums tracking-tight">{value}</div>
          <div className="mt-0.5 text-xs text-muted">{hint}</div>
        </div>
        <span className={clsx('grid size-10 shrink-0 place-items-center rounded-xl', tone)}><Icon className="size-5" /></span>
      </div>
    </div>
  );
}

/** "⋯" menu for the less frequent, more serious row actions. */
function RowMenu({ items }: { items: { label: string; icon: typeof Users; danger?: boolean; onClick: () => void }[] }) {
  // Fixed position (from the button) so the scrolling table never clips the menu.
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null);
  const open = !!pos;
  const setOpen = (v: boolean) => {
    if (!v) return setPos(null);
    const r = ref.current!.getBoundingClientRect();
    const below = window.innerHeight - r.bottom > 110;
    setPos({ top: below ? r.bottom + 4 : r.top - 4 - 88, right: window.innerWidth - r.right });
  };
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setPos(null); };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setPos(null);
    const off = () => setPos(null);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    window.addEventListener('scroll', off, true);
    window.addEventListener('resize', off);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); window.removeEventListener('scroll', off, true); window.removeEventListener('resize', off); };
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <button type="button" aria-label="More actions" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}
        className="grid size-8 place-items-center rounded-lg text-muted transition hover:bg-surface-2 hover:text-ink">
        <MoreHorizontal className="size-4" />
      </button>
      {pos && (
        <div role="menu" style={{ top: pos.top, right: pos.right }} className="fixed z-50 w-48 overflow-hidden rounded-xl border border-line bg-surface p-1 shadow-lg">
          {items.map((it) => (
            <button key={it.label} role="menuitem" type="button" onClick={() => { setOpen(false); it.onClick(); }}
              className={clsx('flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm transition hover:bg-surface-2', it.danger && 'text-danger hover:bg-danger-soft')}>
              <it.icon className="size-4" />{it.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function UsersAdmin() {
  const [q, setQ] = useState('');
  const [active, setActive] = useState<'true' | 'false' | ''>('true');
  const [role, setRole] = useState<Role | ''>('');
  const [edit, setEdit] = useState<OrgUser | 'new' | null>(null);
  const [deact, setDeact] = useState<OrgUser | null>(null);
  const { prompt, toast } = useUi();
  const qc = useQueryClient();
  // Everyone in one request: filters, counts and search are instant on the client.
  const users = useQuery({ queryKey: ['users', 'admin-all'], queryFn: () => api<{ users: OrgUser[] }>('/users') });
  const act = useMutation({ mutationFn: (p: { path: string; body?: object }) => api(p.path, { body: p.body ?? {} }), onSuccess: () => qc.invalidateQueries(), onError: (e) => toast.error((e as Error).message) });

  const patch = useMutation({ mutationFn: (p: { path: string; body: object }) => api(p.path, { method: 'PATCH', body: p.body }), onSuccess: () => qc.invalidateQueries(), onError: (e) => toast.error((e as Error).message) });

  const all = users.data?.users ?? [];
  const now = Date.now();
  const stats = {
    total: all.length,
    active: all.filter((u) => u.isActive).length,
    admins: all.filter((u) => u.isActive && (u.role === 'SUPER_ADMIN' || u.role === 'ADMIN')).length,
    recent: all.filter((u) => u.isActive && u.lastLoginAt && now - new Date(u.lastLoginAt).getTime() < 7 * DAY).length,
  };
  const term = q.trim().toLowerCase();
  const byStatus = all.filter((u) => (active === '' ? true : String(u.isActive) === active));
  const shown = byStatus
    .filter((u) => !role || u.role === role)
    .filter((u) => !term || [u.name, u.email, u.employeeCode ?? '', u.designation ?? '', u.department?.name ?? ''].some((s) => s.toLowerCase().includes(term)));
  const count = (s: 'true' | 'false' | '') => all.filter((u) => (s === '' ? true : String(u.isActive) === s)).length;

  const resetPassword = async (u: OrgUser) => {
    const p = await prompt({ title: `Reset password for ${u.name}`, label: 'Temporary password', hint: 'Min 8 characters with a letter and a number. They must change it at next sign-in.', required: true, confirmLabel: 'Reset' });
    if (p) act.mutate({ path: `/users/${u.id}/reset-password`, body: { password: p } }, { onSuccess: () => toast.success('Password reset') });
  };
  const setChat = (u: OrgUser) => patch.mutate({ path: `/users/${u.id}`, body: { canChat: !u.canChat } }, { onSuccess: () => toast.success(u.canChat ? `${u.name} no longer has chat` : `${u.name} can now use chat`) });
  const lastSeen = (u: OrgUser) => {
    if (!u.lastLoginAt) return { text: 'Never signed in', dot: 'bg-line' };
    const age = now - new Date(u.lastLoginAt).getTime();
    return { text: timeAgo(u.lastLoginAt), dot: age < DAY ? 'bg-ok' : age < 7 * DAY ? 'bg-warn' : 'bg-muted' };
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile icon={Users} label="People" value={stats.total} hint="Accounts in OneTask" tone="bg-accent-soft text-accent" />
        <StatTile icon={UserCheck} label="Active" value={stats.active} hint={`${stats.total - stats.active} deactivated`} tone="bg-ok-soft text-ok" />
        <StatTile icon={ShieldCheck} label="Administrators" value={stats.admins} hint="Super admins & admins" tone="bg-warn-soft text-warn" />
        <StatTile icon={Activity} label="Seen this week" value={stats.recent} hint="Signed in within 7 days" tone="bg-surface-2 text-ink" />
      </div>

      <section className="overflow-hidden rounded-2xl border border-line bg-surface shadow-sm">
        <header className="flex flex-wrap items-center gap-3 border-b border-line bg-gradient-to-r from-accent-soft/60 via-surface to-surface px-5 py-4">
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-semibold tracking-tight">People directory</h2>
            <p className="text-xs text-muted">Manage accounts, roles, reporting lines and access.</p>
          </div>
          <Button variant="primary" onClick={() => setEdit('new')}><Plus className="size-4" />Add user</Button>
        </header>

        <div className="flex flex-wrap items-center gap-2 border-b border-line px-5 py-3">
          <div className="relative w-full sm:w-72">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
            <Input aria-label="Search users" placeholder="Search name, e-mail, code, department…" className="!pl-9" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <div role="radiogroup" aria-label="Account status" className="inline-flex rounded-xl bg-surface-2 p-1 text-sm">
            {([['true', 'Active'], ['false', 'Inactive'], ['', 'All']] as const).map(([v, l]) => (
              <button key={l} type="button" role="radio" aria-checked={active === v} onClick={() => setActive(v)}
                className={clsx('rounded-lg px-3 py-1 font-medium transition', active === v ? 'bg-surface text-ink shadow-sm' : 'text-muted hover:text-ink')}>
                {l} <span className="ml-0.5 text-xs tabular-nums text-muted">{count(v)}</span>
              </button>
            ))}
          </div>
          <div className="flex flex-wrap gap-1.5 sm:ml-auto">
            {(['', 'SUPER_ADMIN', 'ADMIN', 'MANAGER', 'EMPLOYEE'] as const).map((r) => (
              <button key={r || 'all'} type="button" aria-pressed={role === r} onClick={() => setRole(r)}
                className={clsx('rounded-full px-2.5 py-1 text-xs font-medium ring-1 transition', role === r ? 'bg-ink text-surface ring-ink' : 'text-muted ring-line hover:text-ink')}>
                {r ? ROLE_LABEL[r] : 'All roles'} <span className="tabular-nums opacity-70">{r ? byStatus.filter((u) => u.role === r).length : byStatus.length}</span>
              </button>
            ))}
          </div>
        </div>

        {users.isLoading ? <div className="flex justify-center py-14"><Spinner /></div> : users.isError ? <div className="p-4"><ErrorBox error={users.error} /></div> : !shown.length ? (
          <div className="flex flex-col items-center gap-2 px-6 py-14 text-center">
            <span className="grid size-12 place-items-center rounded-2xl bg-surface-2 text-muted"><Search className="size-5" /></span>
            <p className="font-medium">No one matches</p><p className="text-sm text-muted">Try a different search or filter.</p>
          </div>
        ) : (
          <div className="overflow-x-auto"><table className="w-full min-w-[680px] text-sm">
            <thead><tr className="bg-surface-2/50 text-left text-[11px] font-semibold uppercase tracking-wider text-muted">
              <th className="py-2.5 pl-5 pr-3">Person</th><th className="px-3">Role &amp; department</th><th className="px-3">Reports to</th><th className="px-3">Last seen</th><th className="w-24 pr-4"><span className="sr-only">Actions</span></th>
            </tr></thead>
            <tbody className="divide-y divide-line">{shown.map((u) => {
              const seen = lastSeen(u);
              return (
                <tr key={u.id} className={clsx('group transition hover:bg-surface-2/40', !u.isActive && 'opacity-60')}>
                  <td className="py-3 pl-5 pr-3">
                    <div className="flex items-center gap-3">
                      <span className="relative shrink-0 rounded-full ring-2 ring-surface"><Avatar name={u.name} size={38} /><span className={clsx('absolute -bottom-0.5 -right-0.5 size-3 rounded-full ring-2 ring-surface', u.isActive ? ROLE_STYLE[u.role].dot : 'bg-line')} /></span>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5"><span className="truncate font-semibold">{u.name}</span>{!u.isActive && <Badge className="bg-surface-2 text-muted">Inactive</Badge>}</div>
                        <div className="truncate text-xs text-muted">{u.email}</div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5">
                          {u.designation && <span className="rounded-md bg-accent-soft px-1.5 py-0.5 text-[11px] font-medium text-accent">{u.designation}</span>}
                          {u.employeeCode && <span className="rounded-md border border-line px-1.5 py-0.5 font-mono text-[11px] text-muted">#{u.employeeCode}</span>}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="px-3">
                    <span className={clsx('inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-medium ring-1', ROLE_STYLE[u.role].cls)}><span className={clsx('size-1.5 rounded-full', ROLE_STYLE[u.role].dot)} />{ROLE_LABEL[u.role]}</span>
                    {u.canAssign && u.role === 'EMPLOYEE' && <span className="mt-1 block text-[11px] text-muted">Can assign tasks</span>}
                    {u.canChat && <span className="mt-1 flex items-center gap-1 text-[11px] font-medium text-accent"><MessageCircle className="size-3" />Chat and calls</span>}
                    {u.department && <span className="mt-1.5 flex items-center gap-1.5 text-xs text-muted"><Building2 className="size-3.5" />{u.department.name}</span>}
                  </td>
                  <td className="px-3">{u.manager ? <span className="inline-flex items-center gap-2 whitespace-nowrap"><Avatar name={u.manager.name} size={22} />{u.manager.name}</span> : <span className="text-muted">—</span>}</td>
                  <td className="px-3"><span className="inline-flex items-center gap-2 whitespace-nowrap text-sm" title={u.lastLoginAt ? fmtDateTime(u.lastLoginAt) : undefined}><span className={clsx('size-2 rounded-full', seen.dot)} /><span className={u.lastLoginAt ? '' : 'text-muted'}>{seen.text}</span></span></td>
                  <td className="pr-4">
                    <div className="flex items-center justify-end gap-1">
                      <button type="button" aria-label={`Edit ${u.name}`} title="Edit" onClick={() => setEdit(u)}
                        className="grid size-8 place-items-center rounded-lg text-muted transition hover:bg-accent-soft hover:text-accent"><Pencil className="size-4" /></button>
                      <RowMenu items={[
                        { label: 'Reset password', icon: KeyRound, onClick: () => resetPassword(u) },
                        ...(u.canChat === undefined ? [] : [{ label: u.canChat ? 'Remove chat access' : 'Give chat access', icon: u.canChat ? MessageCircleOff : MessageCircle, onClick: () => setChat(u) }]),
                        u.isActive
                          ? { label: 'Deactivate', icon: UserX, danger: true, onClick: () => setDeact(u) }
                          : { label: 'Reactivate', icon: UserCheck, onClick: () => act.mutate({ path: `/users/${u.id}/activate` }, { onSuccess: () => toast.success('User reactivated') }) },
                      ]} />
                    </div>
                  </td>
                </tr>
              );
            })}</tbody>
          </table></div>
        )}
        {users.data && <footer className="border-t border-line px-5 py-2.5 text-xs text-muted">Showing {shown.length} of {all.length} people</footer>}
      </section>
      {edit && <UserModal user={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
      {deact && <DeactivateModal user={deact} onClose={() => setDeact(null)} />}
    </div>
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
  const [f, setF] = useState({ name: user?.name ?? '', email: user?.email ?? '', role: (user?.role ?? 'EMPLOYEE') as Role, departmentId: String(user?.departmentId ?? ''), teamId: String(user?.teamId ?? ''), managerId: String(user?.managerId ?? ''), canAssign: user?.canAssign ?? false, canAssignCrossDept: user?.canAssignCrossDept ?? false, canChat: user?.canChat ?? false, password: user ? '' : 'Pass@123', employeeCode: user?.employeeCode ?? '', designation: user?.designation ?? '' });
  // Chat can be given once it is switched on for the app.
  const chatOn = users.some((u) => u.canChat !== undefined);
  const [emailTouched, setEmailTouched] = useState(!!user);
  /** Company username convention: first.last@oneinsure.com (middle names ignored). */
  const suggest = (name: string) => { const p = name.toLowerCase().replace(/[^a-z\s]/g, '').split(/\s+/).filter(Boolean); return p.length ? `${p.length > 1 ? `${p[0]}.${p[p.length - 1]}` : p[0]}@oneinsure.com` : ''; };
  const [err, setErr] = useState<string | null>(null);
  const teams = depts.find((d) => String(d.id) === f.departmentId)?.teams ?? [];
  const managers = users.filter((u) => u.role !== 'EMPLOYEE' && u.id !== user?.id);
  const body = (confirmManagerChange?: boolean) => ({
    name: f.name, email: f.email, role: f.role, departmentId: f.departmentId ? Number(f.departmentId) : null, teamId: f.teamId ? Number(f.teamId) : null,
    managerId: f.role === 'SUPER_ADMIN' ? null : f.managerId ? Number(f.managerId) : null, canAssign: f.canAssign, canAssignCrossDept: f.canAssignCrossDept, ...(chatOn ? { canChat: f.canChat } : {}),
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
          {chatOn && <Toggle checked={f.canChat} onChange={(v) => set({ canChat: v })} label="Chat and calls" hint="Shows the Chat menu, with messages, files, and audio and video calls." />}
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

interface TNode { id: number; name: string; email: string; role: Role; isActive: boolean; level?: 'T1' | 'T2' | 'T3'; children: TNode[] }
const LEVEL = {
  T1: { label: 'T1 · Team Manager', cls: 'bg-accent-soft text-accent' },
  T2: { label: 'T2 · Team Leader', cls: 'bg-warn-soft text-warn' },
  T3: { label: 'T3 · Team Member', cls: 'bg-surface-2 text-muted' },
} as const;
const countLevels = (n: TNode, acc = { T2: 0, T3: 0 }) => {
  for (const c of n.children) { if (c.level === 'T2' || c.level === 'T3') acc[c.level]++; countLevels(c, acc); }
  return acc;
};
function Node({ n, depth }: { n: TNode; depth: number }) {
  const [open, setOpen] = useState(depth < 2);
  const under = n.level === 'T1' ? countLevels(n) : null;
  return (
    <li>
      <div className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-surface-2" style={{ paddingLeft: depth * 20 + 8 }}>
        {n.children.length ? <button aria-label={open ? 'Collapse' : 'Expand'} aria-expanded={open} onClick={() => setOpen(!open)}>{open ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}</button> : <span className="w-4" />}
        <Avatar name={n.name} size={26} />
        <span className={clsx('text-sm font-medium', !n.isActive && 'text-muted line-through')}>{n.name}</span>{n.level && <span className={clsx('rounded-full px-2 py-0.5 text-[11px] font-medium', LEVEL[n.level].cls)}>{LEVEL[n.level].label}</span>}<span className="text-xs text-muted">{ROLE_LABEL[n.role]}</span>
        {n.children.length > 0 && <span className="ml-auto text-xs text-muted">{under && (under.T2 || under.T3) ? `${under.T2} Team Leader${under.T2 === 1 ? '' : 's'} · ${under.T3} Team Member${under.T3 === 1 ? '' : 's'}` : `${n.children.length} direct`}</span>}
      </div>
      {open && n.children.length > 0 && <ul>{n.children.map((c) => <Node key={c.id} n={c} depth={depth + 1} />)}</ul>}
    </li>
  );
}
type Person = { id: number; name: string };
interface HProject { id: number; name: string; owner: Person; leads: Person[]; members: Person[] }

function Lvl({ l }: { l: keyof typeof LEVEL }) {
  return <span className={clsx('shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium', LEVEL[l].cls)}>{LEVEL[l].label}</span>;
}
function PersonRow({ p, l, pad }: { p: Person; l: keyof typeof LEVEL; pad: number }) {
  return <li className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-surface-2" style={{ paddingLeft: pad }}><Avatar name={p.name} size={24} /><span className="min-w-0 truncate text-sm font-medium">{p.name}</span><Lvl l={l} /></li>;
}

/** One project's team: T1 (owner) -> T2 (Team Leaders) -> T3 (Team Members, managed by those leaders). */
function ProjectTeam({ p }: { p: HProject }) {
  return (
    <Card title={p.name}>
      <ul className="p-2">
        <PersonRow p={p.owner} l="T1" pad={8} />
        {p.leads.map((l) => <PersonRow key={`l${l.id}`} p={l} l="T2" pad={32} />)}
        {p.members.length > 0 && (
          <>
            {p.leads.length > 0 && <li className="px-2 pt-1 text-[11px] text-muted" style={{ paddingLeft: 56 }}>Team Members under {p.leads.map((l) => l.name).join(', ')}</li>}
            {p.members.map((m) => <PersonRow key={`m${m.id}`} p={m} l="T3" pad={p.leads.length ? 56 : 32} />)}
          </>
        )}
        {!p.leads.length && !p.members.length && <li className="px-2 py-1 text-xs text-muted" style={{ paddingLeft: 32 }}>No team members yet.</li>}
      </ul>
    </Card>
  );
}

/** Everyone's level in each project they belong to (one person can be T2 in one project and T3 in another). */
function ByPerson({ projects }: { projects: HProject[] }) {
  const map = new Map<number, { p: Person; roles: { l: keyof typeof LEVEL; project: string }[] }>();
  const add = (p: Person, l: keyof typeof LEVEL, project: string) => {
    const e = map.get(p.id) ?? { p, roles: [] };
    e.roles.push({ l, project });
    map.set(p.id, e);
  };
  for (const pr of projects) { add(pr.owner, 'T1', pr.name); pr.leads.forEach((x) => add(x, 'T2', pr.name)); pr.members.forEach((x) => add(x, 'T3', pr.name)); }
  const rows = [...map.values()].sort((a, b) => a.p.name.localeCompare(b.p.name));
  return (
    <Card title="Each person’s level, project by project">
      <div className="overflow-x-auto"><table className="w-full min-w-[560px] text-sm">
        <thead><tr className="border-b border-line text-left text-xs text-muted"><th className="p-2">Person</th><th className="p-2">Level in each project</th></tr></thead>
        <tbody>
          {rows.map(({ p, roles }) => (
            <tr key={p.id} className="border-b border-line/60 align-top">
              <td className="p-2"><span className="flex items-center gap-2"><Avatar name={p.name} size={22} /><span className="font-medium">{p.name}</span></span></td>
              <td className="p-2"><div className="flex flex-wrap gap-1.5">{roles.map((r, i) => <span key={i} className="inline-flex items-center gap-1 rounded-lg border border-line px-1.5 py-0.5 text-xs"><Lvl l={r.l} /><span className="text-muted">{r.project}</span></span>)}</div></td>
            </tr>
          ))}
        </tbody>
      </table></div>
    </Card>
  );
}

function Hierarchy() {
  const q = useQuery({ queryKey: ['hierarchy'], queryFn: () => api<{ tree: TNode[]; projects: HProject[] }>('/users/hierarchy') });
  const [view, setView] = useState<'projects' | 'people' | 'reporting'>('projects');
  if (q.isLoading) return <div className="flex justify-center py-10"><Spinner /></div>;
  if (q.isError) return <ErrorBox error={q.error} />;
  const { tree, projects } = q.data!;
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted">T1 Team Manager → T2 Team Leader → T3 Team Member. Levels are per project: someone can lead one project and be a Team Member under another Team Leader in a different project.</p>
      <Tabs tabs={[{ id: 'projects', label: 'By project' }, { id: 'people', label: 'By person' }, { id: 'reporting', label: 'Reporting lines' }]} value={view} onChange={(v) => setView(v as typeof view)} />
      {view === 'projects' && (projects.length ? <div className="grid gap-3 lg:grid-cols-2">{projects.map((p) => <ProjectTeam key={p.id} p={p} />)}</div> : <p className="text-sm text-muted">No projects you manage yet.</p>)}
      {view === 'people' && <ByPerson projects={projects} />}
      {view === 'reporting' && <Card title="Reporting lines"><ul className="p-2" aria-label="Organisation tree">{tree.map((n) => <Node key={n.id} n={n} depth={0} />)}</ul></Card>}
    </div>
  );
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
