import { PageHeader } from '../components/PageHeader';
import { AppWall } from '../components/AppWall';
import { useState } from 'react';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { Button, Field, Input, useUi } from '../components/ui';

/** Used both as the forced first-login screen and inside Settings. */
export function ChangePasswordForm({ onDone }: { onDone?: () => void }) {
  const { refresh } = useAuth();
  const { toast } = useUi();
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const mismatch = again && next !== again;
  return (
    <form
      className="space-y-3"
      onSubmit={async (e) => {
        e.preventDefault();
        if (next !== again) return setErr('The new passwords do not match');
        setErr(null);
        setBusy(true);
        try {
          await api('/auth/change-password', { body: { currentPassword: cur, newPassword: next } });
          toast.success('Password changed');
          setCur(''); setNext(''); setAgain('');
          await refresh();
          onDone?.();
        } catch (x) { setErr(x instanceof ApiError ? x.message : 'Could not change the password'); } finally { setBusy(false); }
      }}
    >
      {err && <div role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">{err}</div>}
      <Field label="Current password">{(id) => <Input id={id} type="password" autoComplete="current-password" required value={cur} onChange={(e) => setCur(e.target.value)} />}</Field>
      <Field label="New password" hint="At least 8 characters, with a letter and a number.">{(id) => <Input id={id} type="password" autoComplete="new-password" required minLength={8} value={next} onChange={(e) => setNext(e.target.value)} />}</Field>
      <Field label="Repeat new password" error={mismatch ? 'Passwords do not match' : null}>{(id) => <Input id={id} type="password" autoComplete="new-password" required value={again} onChange={(e) => setAgain(e.target.value)} />}</Field>
      <Button type="submit" variant="primary" loading={busy}>Change password</Button>
    </form>
  );
}

export default function ForcedChangePassword() {
  const { user, signOut } = useAuth();
  return (
    <div className="flex min-h-dvh items-center justify-center p-4">
      <AppWall />
      <div className="w-full max-w-sm rounded-[22px] border border-line bg-surface p-7 shadow-pop anim-in">
        <p className="eyebrow">Welcome</p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight">Choose a new password</h1>
        <p className="mb-4 mt-1 text-sm text-muted">Hi {user?.name}, you need to set your own password before continuing.</p>
        <ChangePasswordForm />
        <button onClick={signOut} className="mt-4 text-xs text-muted underline">Sign out</button>
      </div>
    </div>
  );
}
