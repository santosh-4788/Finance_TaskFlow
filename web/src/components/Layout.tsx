import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import {
  Archive, BarChart3, Bell, FolderKanban, CalendarDays, CheckCircle2, CheckCheck, ClipboardCheck, FileEdit, Inbox, LayoutDashboard, LogOut, Menu, MessageCircle, Moon, PlayCircle, Plus, Repeat, Search, Send, Settings as Cog, Star, Sun, Trash2, Users, X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useChat } from '../chat/ChatProvider';
import { LiveBanners } from '../chat/LiveBanners';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { ROLE_LABEL, timeAgo } from '../lib/format';
import type { Notification } from '../lib/types';
import { TaskForm } from './TaskForm';
import { ThemePicker } from './ThemePicker';
import { AppWall } from './AppWall';
import { Confetti } from './Motion';
import { OneInsureLogo } from './Logo';
import { Avatar, Button, IconButton } from './ui';

type Counts = { myDay: number; assignedToMe: number; pendingReview: number; inProgress: number; overdue: number; important: number };

const useTheme = () => {
  const [dark, setDark] = useState(document.documentElement.classList.contains('dark'));
  const toggle = () => {
    const n = !dark;
    setDark(n);
    document.documentElement.classList.toggle('dark', n);
    try { localStorage.setItem('tf-theme-v2', n ? 'dark' : 'light'); } catch { /* private mode */ }
  };
  return { dark, toggle };
};

export const NewTaskContext = { open: (_title?: string) => {} };

export function Layout() {
  const { user, signOut, isSupervisor, canCreate, hierarchyRole } = useAuth();
  const [drawer, setDrawer] = useState(false);
  const [formOpen, setFormOpen] = useState<{ title: string; draftId?: number; projectId?: number; parentId?: number } | null>(null);
  const [search, setSearch] = useState('');
  const nav = useNavigate();
  const loc = useLocation();
  const { dark, toggle } = useTheme();
  const counts = useQuery({ queryKey: ['counts'], queryFn: () => api<Counts>('/instances/counts'), refetchInterval: 60_000 });
  useEffect(() => setDrawer(false), [loc.pathname]);

  // Anything below can open the task form: pages dispatch this event (keeps Layout the single owner of the modal).
  useEffect(() => {
    const h = (e: Event) => { const d = (e as CustomEvent).detail ?? {}; setFormOpen({ title: d.title ?? '', draftId: d.draftId, projectId: d.projectId, parentId: d.parentId }); };
    window.addEventListener('tf:new-task', h);
    return () => window.removeEventListener('tf:new-task', h);
  }, []);
  // "n" opens a new task when not typing in a field
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (e.key === 'n' && !e.ctrlKey && !e.metaKey && !e.altKey && canCreate && !/INPUT|TEXTAREA|SELECT/.test(el.tagName) && !el.isContentEditable && !document.querySelector('[role=dialog]')) { e.preventDefault(); setFormOpen({ title: '' }); }
    };
    document.addEventListener('keydown', h);
    return () => document.removeEventListener('keydown', h);
  }, [canCreate]);

  const c = counts.data;
  const chat = useChat();
  // Grouped in the order people work: today -> projects -> my own tasks -> managing others -> insights.
  // (Important / Planned were dropped: they duplicated Assigned to Me with a priority / date filter.)
  const reviews = isSupervisor || hierarchyRole !== 'TME';
  const items: { to: string; label: string; icon: typeof Sun; badge?: number; show?: boolean; section?: string }[] = [
    { to: '/tasks/my-day', label: 'My Day', icon: Sun, badge: c?.myDay },
    { to: '/projects', label: 'Projects & Tasks', icon: FolderKanban },
    { to: '/chat', label: 'Chat', icon: MessageCircle, badge: chat.unread, show: chat.enabled },
    { to: '/tasks/assigned-to-me', label: 'Assigned to Me', icon: Inbox, badge: c?.assignedToMe, section: 'My work' },
    { to: '/tasks/in-progress', label: 'In Progress', icon: PlayCircle, badge: c?.inProgress, section: 'My work' },
    { to: '/tasks/completed', label: 'Completed', icon: CheckCircle2, section: 'My work' },
    { to: '/recurring', label: 'Recurring Tasks', icon: Repeat, section: 'My work' },
    { to: '/tasks/disposed', label: 'Archive', icon: Archive, section: 'My work' },
    { to: '/tasks/pending-review', label: 'Pending My Review', icon: ClipboardCheck, badge: c?.pendingReview, show: reviews, section: 'Team' },
    { to: '/tasks/team', label: 'Team Tasks', icon: Users, show: isSupervisor || hierarchyRole !== 'TME', section: 'Team' },
    { to: '/tasks/assigned-by-me', label: 'Assigned by Me', icon: Send, show: canCreate, section: 'Team' },
    { to: '/drafts', label: 'Drafts', icon: FileEdit, show: canCreate, section: 'Team' },
    { to: '/deleted', label: 'Deleted Items', icon: Trash2, show: canCreate || user?.role === 'SUPER_ADMIN', section: 'Team' },
    { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard, section: 'Insights' },
    { to: '/reports', label: 'Reports', icon: BarChart3, show: isSupervisor, section: 'Insights' },
    { to: '/settings', label: 'Settings', icon: Cog, section: 'Insights' },
  ];

  return (
    <div className="safe-x safe-t safe-b flex h-dvh overflow-hidden">
      <AppWall />
      {drawer && <div className="fixed inset-0 z-30 bg-black/40 lg:hidden" onClick={() => setDrawer(false)} aria-hidden />}
      <aside className={clsx('fixed inset-y-0 left-0 z-40 flex w-72 max-w-[85vw] flex-col drawer-safe border-r border-line bg-sidebar transition-transform max-lg:bg-solid lg:static lg:m-2.5 lg:mr-0 lg:w-[248px] lg:translate-x-0 lg:rounded-[22px] lg:border lg:shadow-card', drawer ? 'translate-x-0' : '-translate-x-full')} aria-label="Primary">
        <div className="flex h-16 items-center gap-2.5 px-4">
          <OneInsureLogo size="sm" pill className="!px-2.5 !shadow-none ring-1 ring-line" />
          <span className="text-[13px] font-semibold leading-[1.2]">OneTask<span className="ot-team block font-medium">Finance</span></span>
          <IconButton label="Close menu" className="ml-auto lg:hidden" onClick={() => setDrawer(false)}><X className="size-4" /></IconButton>
        </div>
        <nav className="flex-1 space-y-px overflow-y-auto px-2.5 pb-4">
          {items.filter((i) => i.show !== false).map((i, idx, shown) => (
            <div key={i.to}>
              {i.section && i.section !== shown[idx - 1]?.section && <div className="mx-2.5 mb-1 mt-4 text-[11px] font-semibold text-muted/90">{i.section}</div>}
              <NavLink to={i.to} className={({ isActive }) => clsx('mac-nav relative flex items-center gap-2.5 rounded-[9px] px-2.5 py-[7px] text-[13.5px] transition-colors', isActive ? 'is-active font-medium' : 'text-ink/90 hover:bg-surface-2')}>
                {({ isActive }) => (<>
                  <i.icon className="mac-nav-icon size-[17px] shrink-0" strokeWidth={2} aria-hidden />
                  <span className="flex-1 truncate">{i.label}</span>
                  {!!i.badge && <span className={clsx('flex min-w-5 items-center justify-center rounded-full px-1.5 text-[11px] font-semibold leading-5 tabular-nums', i.to.includes('review') ? 'bg-danger text-danger-ink' : isActive ? 'bg-white/25 text-current' : 'text-muted')}>{i.badge > 99 ? '99+' : i.badge}</span>}
                </>)}
              </NavLink>
            </div>
          ))}
        </nav>
        {!!c?.overdue && (
          <button onClick={() => nav('/tasks/assigned-to-me?overdue=true')} className="mx-2.5 mb-2.5 rounded-xl bg-danger-soft px-3 py-2 text-left text-[13px] font-medium text-danger">
            {c.overdue} overdue task{c.overdue === 1 ? '' : 's'}
          </button>
        )}
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="mac-toolbar relative z-20 flex h-14 shrink-0 items-center gap-2.5 px-3 sm:h-[68px] sm:px-5 sm:pt-3 sm:pb-1">
          <IconButton label="Open menu" className="lg:hidden" onClick={() => setDrawer(true)}><Menu className="size-5" /></IconButton>
          <form role="search" className="relative max-w-xl flex-1" onSubmit={(e) => { e.preventDefault(); if (search.trim()) nav(`/tasks/all?q=${encodeURIComponent(search.trim())}`); }}>
            <Search className="pointer-events-none absolute left-3 top-1/2 size-[15px] -translate-y-1/2 text-muted" aria-hidden />
            <input aria-label="Search tasks by title, ID, description or person" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search tasks, IDs, people…"
              className="mac-search h-9 w-full rounded-[10px] pl-9 pr-16 text-[13.5px] placeholder:text-muted focus:outline-none" />
            <kbd className="pointer-events-none absolute right-2 top-1/2 hidden -translate-y-1/2 rounded-md border border-line px-1.5 text-[10.5px] font-medium leading-5 text-muted sm:block">Enter</kbd>
          </form>
          <div className="ml-auto flex items-center gap-2">
            {canCreate && <span className="hidden sm:block"><Button variant="primary" onClick={() => setFormOpen({ title: '' })} className="!h-9 !px-4" title="New task (N)"><Plus className="size-4" />New task</Button></span>}
            {canCreate && <IconButton label="New task" className="btn-brand !size-9 sm:hidden" onClick={() => setFormOpen({ title: '' })}><Plus className="size-5" /></IconButton>}
            <Bell_ />
            <IconButton label={dark ? 'Switch to light theme' : 'Switch to dark theme'} onClick={toggle} className="!size-9 max-sm:!hidden">{dark ? <Sun className="size-[18px]" /> : <Moon className="size-[18px]" />}</IconButton>
            <UserMenu name={user!.name} role={ROLE_LABEL[user!.role]} onSignOut={signOut} dark={dark} onToggleTheme={toggle} />
          </div>
        </header>
        <main className="min-h-0 flex-1 overflow-hidden"><Outlet /></main>
      </div>
      <LiveBanners />
      <Confetti />
      {formOpen && <TaskForm initialTitle={formOpen.title} draftId={formOpen.draftId} initialProjectId={formOpen.projectId} initialParentId={formOpen.parentId} onClose={() => setFormOpen(null)} />}
    </div>
  );
}

export const openNewTask = (title = '', draftId?: number, place: { projectId?: number; parentId?: number } = {}) => window.dispatchEvent(new CustomEvent('tf:new-task', { detail: { title, draftId, ...place } }));

function UserMenu({ name, role, onSignOut, dark, onToggleTheme }: { name: string; role: string; onSignOut: () => void; dark: boolean; onToggleTheme: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const nav = useNavigate();
  useEffect(() => {
    const h = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, []);
  return (
    <div ref={ref} className="relative">
      <button aria-label="Account menu" aria-expanded={open} onClick={() => setOpen(!open)} className="rounded-full p-0.5 hover:bg-surface-2"><Avatar name={name} size={30} /></button>
      {open && (
        <div className="mac-menu absolute right-0 top-11 z-40 w-64 rounded-[14px] bg-solid p-1.5 shadow-pop anim-in" role="menu">
          <div className="px-3 py-2"><div className="truncate text-sm font-semibold">{name}</div><div className="text-xs text-muted">{role}</div></div>
          <hr className="my-1 border-line" />
          <div className="px-3 pt-1 text-[11px] font-semibold uppercase tracking-wide text-muted">Colour theme</div>
          <ThemePicker compact />
          <hr className="my-1 border-line" />
          <button role="menuitem" className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm hover:bg-surface-2" onClick={() => { setOpen(false); nav('/settings'); }}><Cog className="size-4" />Settings & password</button>
          <button role="menuitem" className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm hover:bg-surface-2" onClick={() => { onToggleTheme(); setOpen(false); }}>{dark ? <Sun className="size-4" /> : <Moon className="size-4" />}{dark ? 'Light mode' : 'Dark mode'}</button>
          <button role="menuitem" className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm hover:bg-surface-2" onClick={onSignOut}><LogOut className="size-4" />Sign out</button>
        </div>
      )}
    </div>
  );
}

function Bell_() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const nav = useNavigate();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['notifs'], queryFn: () => api<{ items: Notification[]; unread: number }>('/notifications?limit=30'), refetchInterval: 30_000 });
  // Chat and calls push new bell entries straight away.
  useEffect(() => {
    const h = () => void qc.invalidateQueries({ queryKey: ['notifs'] });
    window.addEventListener('tf:notifs', h);
    return () => window.removeEventListener('tf:notifs', h);
  }, [qc]);
  const readAll = useMutation({ mutationFn: () => api('/notifications/read-all', { method: 'POST', body: {} }), onSuccess: () => qc.invalidateQueries({ queryKey: ['notifs'] }) });
  const readOne = useMutation({ mutationFn: (id: number) => api(`/notifications/${id}/read`, { method: 'POST', body: {} }), onSuccess: () => qc.invalidateQueries({ queryKey: ['notifs'] }) });
  useEffect(() => {
    const h = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, []);
  const unread = q.data?.unread ?? 0;
  return (
    <div ref={ref} className="relative">
      <IconButton label={unread ? `Notifications, ${unread} unread` : 'Notifications'} aria-expanded={open} onClick={() => setOpen(!open)} className="relative !size-9">
        <Bell className="size-[18px]" />
        {unread > 0 && <span className="absolute right-1 top-1 flex min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[10px] font-bold leading-4 text-danger-ink">{unread > 99 ? '99+' : unread}</span>}
      </IconButton>
      {open && (
        <div className="mac-menu fixed inset-x-2 top-14 z-40 max-h-[75dvh] overflow-hidden rounded-[16px] bg-solid shadow-pop anim-in sm:absolute sm:inset-x-auto sm:right-0 sm:top-11 sm:w-96">
          <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
            <h2 className="text-sm font-semibold">Notifications</h2>
            <button className="text-xs font-medium text-accent hover:underline disabled:opacity-50" disabled={!unread} onClick={() => readAll.mutate()}>Mark all read</button>
          </div>
          <ul className="max-h-[60dvh] overflow-y-auto">
            {q.data?.items.length === 0 && <li className="px-4 py-10 text-center text-sm text-muted">You’re all caught up.</li>}
            {q.data?.items.map((n) => (
              <li key={n.id}>
                <button
                  className={clsx('flex w-full gap-3 border-b border-line px-4 py-3 text-left hover:bg-surface-2', !n.readAt && 'bg-accent-soft/40')}
                  onClick={() => { if (!n.readAt) readOne.mutate(n.id); setOpen(false); if (n.link) nav(n.link); else if (n.instanceId) nav(`/tasks/all?task=${n.instanceId}`); }}
                >
                  <span className={clsx('mt-1.5 size-2 shrink-0 rounded-full', n.readAt ? 'bg-transparent' : 'bg-accent')} aria-hidden />
                  <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{n.title}</span><span className="line-clamp-2 text-xs text-muted">{n.body}</span><span className="text-[11px] text-muted">{timeAgo(n.createdAt)}</span></span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
