import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from './api';
import { setTz } from './format';
import type { Me } from './types';

interface AuthCtx {
  user: Me | null;
  loading: boolean;
  signIn: (email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  refresh: () => Promise<void>;
  isSuper: boolean;
  isSupervisor: boolean; // can see team views / reports
  canCreate: boolean;
  /** Team Managers create projects (managers, admins, super admins). */
  canCreateProject: boolean;
  hierarchyRole: 'TM' | 'TL' | 'TME';
}

const Ctx = createContext<AuthCtx>(null as any);
export const useAuth = () => useContext(Ctx);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const qc = useQueryClient();

  const apply = useCallback((u: Me | null) => {
    if (u) setTz(u.timezone);
    setUser(u);
  }, []);

  const refresh = useCallback(async () => {
    try {
      apply((await api<{ user: Me }>('/auth/me')).user);
    } catch (e) {
      if (!(e instanceof ApiError) || e.status === 401) apply(null);
    }
  }, [apply]);

  useEffect(() => {
    refresh().finally(() => setLoading(false));
    const onUnauth = () => { apply(null); qc.clear(); };
    window.addEventListener('tf:unauthorized', onUnauth);
    return () => window.removeEventListener('tf:unauthorized', onUnauth);
  }, [refresh, apply, qc]);

  const value = useMemo<AuthCtx>(
    () => ({
      user,
      loading,
      refresh,
      signIn: async (email, password) => apply((await api<{ user: Me }>('/auth/login', { body: { email, password } })).user),
      signOut: async () => {
        await api('/auth/logout', { method: 'POST', body: {} }).catch(() => {});
        qc.clear();
        try { sessionStorage.clear(); } catch { /* storage blocked */ }
        // Full reload of the bare login page: nothing of the old session survives in memory, and the page the person
        // was on is not remembered - the next sign-in always starts on the default landing page.
        window.location.replace(`${import.meta.env.BASE_URL}login`);
      },
      isSuper: user?.role === 'SUPER_ADMIN',
      isSupervisor: !!user && (user.role !== 'EMPLOYEE' || user.canAssign),
      // Team Leaders create tasks inside their projects even without a global assign right.
      canCreate: !!user && (user.role !== 'EMPLOYEE' || user.canAssign || user.hierarchyRole === 'TL'),
      canCreateProject: !!user && user.role !== 'EMPLOYEE',
      hierarchyRole: user?.hierarchyRole ?? 'TME',
    }),
    [user, loading, refresh, apply, qc],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
