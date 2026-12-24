import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { Search, X } from 'lucide-react';
import { useId, useMemo, useRef, useState } from 'react';
import { api } from '../lib/api';
import { Avatar } from './ui';

interface PU { id: number; name: string; email: string; role: string; departmentId: number | null; projectRole?: 'OWNER' | 'LEAD' | 'MEMBER' }
const PROLE = { OWNER: 'T1 · Team Manager', LEAD: 'T2 · Team Leader', MEMBER: 'T3 · Team Member' } as const;

/** Search-as-you-type picker over the people the signed-in user is allowed to assign to (server-filtered). */
/** `inline` renders the suggestions in the flow (for use inside popovers, where a floating list would be clipped). */
/** `projectId` limits the list to who this user may assign inside that project (project hierarchy). */
export function UserPicker({ value, onChange, multi = true, exclude = [], placeholder = 'Search people…', id, inline, projectId }: { value: number[]; onChange: (ids: number[]) => void; multi?: boolean; exclude?: number[]; placeholder?: string; id?: string; inline?: boolean; projectId?: number | null }) {
  const { data } = useQuery({ queryKey: projectId ? ['assignable', projectId] : ['assignable'], queryFn: () => api<{ users: PU[] }>(`/users/assignable${projectId ? `?projectId=${projectId}` : ''}`), staleTime: 60_000 });
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const lid = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const users = data?.users ?? [];
  const byId = useMemo(() => new Map(users.map((u) => [u.id, u])), [users]);
  const options = useMemo(() => users.filter((u) => !value.includes(u.id) && !exclude.includes(u.id) && (u.name + ' ' + u.email).toLowerCase().includes(q.toLowerCase())).slice(0, 30), [users, value, exclude, q]);

  const add = (uid: number) => { onChange(multi ? [...value, uid] : [uid]); setQ(''); setOpen(false); setHi(0); if (multi) inputRef.current?.focus(); };
  const showInput = multi || value.length === 0;

  return (
    <div className="relative">
      <div className={clsx('flex min-h-10 flex-wrap items-center gap-1.5 rounded-lg border border-line bg-surface px-2 py-1 focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/25')} onClick={() => inputRef.current?.focus()}>
        {value.map((uid) => {
          const u = byId.get(uid);
          return (
            <span key={uid} className="inline-flex items-center gap-1.5 rounded-full bg-accent-soft py-0.5 pl-0.5 pr-1.5 text-xs font-medium text-accent">
              <Avatar name={u?.name ?? '?'} size={20} />
              {u?.name ?? `User ${uid}`}
              <button type="button" aria-label={`Remove ${u?.name}`} onClick={(e) => { e.stopPropagation(); onChange(value.filter((x) => x !== uid)); }} className="rounded-full p-0.5 hover:bg-accent/20"><X className="size-3" /></button>
            </span>
          );
        })}
        {showInput && (
          <div className="flex min-w-[8rem] flex-1 items-center gap-1.5">
            {value.length === 0 && <Search className="size-4 text-muted" aria-hidden />}
            <input
              ref={inputRef} id={id} role="combobox" autoComplete="off" autoCorrect="off" spellCheck={false} name={`people-search-${lid}`} aria-expanded={open} aria-controls={lid} aria-autocomplete="list"
              value={q} placeholder={value.length ? '' : placeholder}
              onChange={(e) => { setQ(e.target.value); setOpen(true); setHi(0); }}
              onFocus={() => { setOpen(true); if (inline) setTimeout(() => listRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 30); }}
              onBlur={() => setTimeout(() => setOpen(false), 120)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setHi((h) => Math.min(h + 1, options.length - 1)); }
                else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(h - 1, 0)); }
                else if (e.key === 'Enter' && open && options[hi]) { e.preventDefault(); add(options[hi].id); }
                else if (e.key === 'Backspace' && !q && value.length) onChange(value.slice(0, -1));
                else if (e.key === 'Escape' && open) { e.stopPropagation(); e.nativeEvent.stopImmediatePropagation(); setOpen(false); }
              }}
              className="h-8 w-full bg-transparent text-sm outline-none placeholder:text-muted/70"
              style={{ outline: 'none', boxShadow: 'none' }}
            />
          </div>
        )}
      </div>
      {open && (
        <ul ref={listRef} id={lid} role="listbox" className={clsx('mt-1 w-full overflow-auto rounded-xl border border-line bg-solid p-1', inline ? 'max-h-44' : 'absolute z-30 max-h-60 shadow-xl')}>
          {options.length === 0 && <li className="px-3 py-2 text-sm text-muted">{users.length ? 'No matching people' : projectId ? 'No one in this project you can assign to' : 'No one available to assign to'}</li>}
          {options.map((u, i) => (
            <li key={u.id} role="option" aria-selected={i === hi} onMouseDown={(e) => { e.preventDefault(); add(u.id); }} onMouseEnter={() => setHi(i)}
              className={clsx('flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm', i === hi && 'bg-surface-2')}>
              <Avatar name={u.name} size={24} />
              <span className="flex-1 truncate">{u.name}</span>
              <span className="text-xs text-muted">{u.projectRole ? PROLE[u.projectRole] : u.email}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
