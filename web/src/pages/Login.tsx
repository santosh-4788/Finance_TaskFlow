import { AlertTriangle, ArrowRight, Eye, EyeOff, Lock, UserRound } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { OneInsureLogo } from '../components/Logo';
import { ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { LoginBoard } from './LoginBoard';
import './login.css';

export default function Login() {
  const { user, signIn } = useAuth();
  const loc = useLocation();
  const form = useRef<HTMLFormElement>(null);
  const [now, setNow] = useState(() => new Date());
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [caps, setCaps] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { const t = window.setInterval(() => setNow(new Date()), 60_000); return () => window.clearInterval(t); }, []);
  if (user) return <Navigate to={(loc.state as any)?.from ?? '/'} replace />;

  const hour = now.getHours();
  const hello = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  const fail = (message: string) => {
    setErr(message);
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches)
      form.current?.animate([0, -8, 7, -5, 3, 0].map((x) => ({ transform: `translateX(${x}px)` })), { duration: 400, easing: 'ease-in-out' });
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr(null);
    if (!email.trim() || !password) return fail('Enter your username and password.');
    setBusy(true);
    try { await signIn(email.trim(), password); } catch (x) { fail(x instanceof ApiError ? x.message : 'Could not sign in'); } finally { setBusy(false); }
  };
  const capsCheck = (e: KeyboardEvent) => setCaps(e.getModifierState('CapsLock'));

  return (
    <div className="login-page">
      <LoginBoard now={now} />
      <header className="login-brand"><OneInsureLogo size="md" pill /><span>OneTask <span className="login-team">Finance</span></span></header>
      <main className="login-main">
        <div className="login-panel">
          <h1 className="login-title">{hello}</h1>
          <p className="login-sub">Sign in to the Finance team workspace.</p>

          <form ref={form} noValidate className="login-form" onSubmit={submit}>
            {err && <div role="alert" className="login-error"><AlertTriangle aria-hidden />{err}</div>}
            <div>
              <label htmlFor="login-email" className="login-label">Username or employee code</label>
              <span className="login-field">
                <UserRound aria-hidden />
                <input id="login-email" type="text" inputMode="email" autoCapitalize="none" spellCheck={false} autoComplete="username" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)}
                  placeholder="name.surname@oneinsure.com" className="login-input" />
              </span>
            </div>
            <div>
              <label htmlFor="login-password" className="login-label">Password</label>
              <span className="login-field">
                <Lock aria-hidden />
                <input id="login-password" type={show ? 'text' : 'password'} autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)}
                  onKeyUp={capsCheck} onKeyDown={capsCheck} className="login-input login-input-pass" />
                <button type="button" onClick={() => setShow((v) => !v)} aria-label={show ? 'Hide password' : 'Show password'} title={show ? 'Hide password' : 'Show password'} className="login-eye">
                  {show ? <EyeOff className="size-[18px]" /> : <Eye className="size-[18px]" />}
                </button>
              </span>
              {caps && <span className="login-caps"><AlertTriangle className="size-3.5" aria-hidden />Caps Lock is on</span>}
            </div>
            <button type="submit" disabled={busy} className="login-submit">
              {busy ? <><span className="login-spin" aria-hidden />Signing in…</> : <>Sign in<ArrowRight aria-hidden /></>}
            </button>
          </form>

          <p className="login-help"><b>Forgot your password?</b>Ask your OneTask administrator to reset it.</p>
        </div>
      </main>
      <footer className="login-foot">© {now.getFullYear()} OneInsure</footer>
    </div>
  );
}
