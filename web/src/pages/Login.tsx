import clsx from 'clsx';
import { AlertTriangle, ArrowRight, BarChart3, BellRing, CheckCircle2, Eye, EyeOff, FolderKanban, Lock, Mail, Repeat, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { OneInsureLogo, OneInsureMark } from '../components/Logo';
import { ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';

const FEATURES = [
  { icon: FolderKanban, label: 'Projects & boards' },
  { icon: BellRing, label: 'Smart reminders' },
  { icon: Repeat, label: 'Recurring work' },
  { icon: BarChart3, label: 'Excel reports' },
];

/** Decorative preview of the app: three floating task cards (purely visual, hidden from screen readers). */
function Preview() {
  const cards = [
    { title: 'Renewal follow-ups', who: 'NI', tone: 'bg-[#1b7fd0]', status: 'In progress', sCls: 'bg-sky-400/20 text-sky-200', pct: 65, delay: '0s' },
    { title: 'Monthly claims report', who: 'AM', tone: 'bg-[#ef7d1a]', status: 'Due today', sCls: 'bg-amber-400/20 text-amber-200', pct: 30, delay: '.8s' },
    { title: 'Policy document review', who: 'PN', tone: 'bg-emerald-600', status: 'Completed', sCls: 'bg-emerald-400/20 text-emerald-200', pct: 100, delay: '1.6s' },
  ];
  return (
    <div aria-hidden className="relative mt-8 h-56 max-w-md [@media(max-height:840px)]:hidden">
      {cards.map((c, i) => (
        <div key={c.title} className="float absolute w-72 rounded-2xl border border-white/15 bg-white/[.07] p-4 shadow-2xl backdrop-blur-md"
          style={{ left: `${i * 34}px`, top: `${i * 62}px`, animationDelay: c.delay, zIndex: 3 - i }}>
          <div className="flex items-center gap-2">
            <span className={clsx('flex size-7 items-center justify-center rounded-full text-[11px] font-bold text-white', c.tone)}>{c.who}</span>
            <span className="flex-1 truncate text-sm font-semibold text-white">{c.title}</span>
            {c.pct === 100 && <CheckCircle2 className="size-4 text-emerald-300" />}
          </div>
          <div className="mt-3 flex items-center gap-2">
            <span className={clsx('rounded-full px-2 py-0.5 text-[10px] font-semibold', c.sCls)}>{c.status}</span>
            <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/10"><span className="grow-bar block h-full rounded-full bg-gradient-to-r from-[#5ec0f2] to-[#ef7d1a]" style={{ width: `${c.pct}%`, animationDelay: c.delay }} /></span>
          </div>
        </div>
      ))}
    </div>
  );
}

export default function Login() {
  const { user, signIn } = useAuth();
  const loc = useLocation();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [caps, setCaps] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [shake, setShake] = useState(0);
  const [busy, setBusy] = useState(false);
  if (user) return <Navigate to={(loc.state as any)?.from ?? '/'} replace />;

  const year = new Date().getFullYear();
  const hour = new Date().getHours();
  const hello = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';

  return (
    <div className="relative grid min-h-dvh overflow-hidden lg:h-dvh lg:grid-cols-[1.15fr_1fr]">
      {/* OneInsure brand glows (blue + orange) drifting slowly behind everything */}
      <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
        <div className="float absolute -left-40 top-1/4 size-[36rem] rounded-full bg-[#1b7fd0]/25 blur-3xl [animation-duration:9s]" />
        <div className="float absolute -right-32 -top-32 size-[30rem] rounded-full bg-[#ef7d1a]/20 blur-3xl [animation-delay:1.5s] [animation-duration:11s]" />
      </div>

      {/* Left: brand story */}
      <aside className="relative m-4 hidden h-[calc(100dvh-2rem)] min-h-0 flex-col justify-between gap-6 overflow-hidden rounded-[24px] border border-white/10 bg-[linear-gradient(155deg,#13233d_0%,#0e1626_55%,#0a101c_100%)] p-10 text-white shadow-pop lg:flex xl:px-12 [@media(max-height:700px)]:p-7">
        <div aria-hidden className="pointer-events-none absolute -right-24 -top-24 size-96 rounded-full bg-[#ef7d1a]/25 blur-3xl" />
        <div aria-hidden className="pointer-events-none absolute -bottom-32 -left-24 size-[28rem] rounded-full bg-[#1b7fd0]/30 blur-3xl" />
        <div aria-hidden className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_1px_1px,rgba(255,255,255,.07)_1px,transparent_0)] [background-size:26px_26px]" />
        <div className="anim-in relative flex items-center gap-3">
          <OneInsureLogo size="md" pill />
          <span className="h-6 w-px bg-white/25" />
          <span className="text-sm font-semibold tracking-wide text-white/90">TaskFlow</span>
        </div>
        <div className="stagger relative max-w-xl">
          <p className="eyebrow !text-white/60">Work management for OneInsure</p>
          <h2 className="mt-3 text-5xl font-bold leading-[1.08] tracking-tight [@media(max-height:760px)]:text-4xl">
            Every task.<br />
            <span className="bg-gradient-to-r from-[#5ec0f2] via-white to-[#ffc171] bg-clip-text text-transparent">On time, every time.</span>
          </h2>
          <p className="mt-4 max-w-md text-base text-white/75 [@media(max-height:700px)]:text-sm">Assign work, track projects, get reminded before deadlines, and see who is doing what — all in one place.</p>
          <ul className="mt-6 flex flex-wrap gap-2 [@media(max-height:660px)]:hidden">
            {FEATURES.map((f) => (
              <li key={f.label} className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/[.07] px-3.5 py-1.5 text-sm text-white/90 backdrop-blur">
                <f.icon className="size-4 text-[#ffc171]" />{f.label}
              </li>
            ))}
          </ul>
          <Preview />
        </div>
        <p className="relative flex items-center gap-2 text-xs text-white/55"><ShieldCheck className="size-4" />Secure internal workspace · sign in with your OneInsure work account</p>
      </aside>

      {/* Right: sign-in */}
      <main className="relative flex min-h-0 items-center justify-center overflow-y-auto p-5 sm:p-8">
        <div className="w-full max-w-[26rem] anim-in">
          <div className="mb-7 flex flex-col items-center text-center lg:hidden">
            <OneInsureLogo size="lg" pill />
            <p className="mt-3 text-sm font-semibold tracking-wide text-muted">TaskFlow</p>
          </div>

          <form key={shake} noValidate
            className={clsx('space-y-5 rounded-[22px] border border-line bg-surface p-7 shadow-pop backdrop-blur-xl sm:p-8 [@media(max-height:700px)]:space-y-3.5 [@media(max-height:700px)]:p-6', shake > 0 && 'animate-[tf-shake_.4s_ease-in-out]')}
            onSubmit={async (e) => {
              e.preventDefault();
              setErr(null);
              if (!email.trim() || !password) { setErr('Enter your username and password.'); setShake((s) => s + 1); return; }
              setBusy(true);
              try { await signIn(email.trim(), password); } catch (x) { setErr(x instanceof ApiError ? x.message : 'Could not sign in'); setShake((s) => s + 1); } finally { setBusy(false); }
            }}>
            <div className="flex items-center gap-3">
              <OneInsureMark className="size-12" />
              <div>
                <h1 className="text-2xl font-bold tracking-tight">{hello} 👋</h1>
                <p className="text-sm text-muted">Sign in to your OneInsure workspace</p>
              </div>
            </div>

            {err && <div role="alert" className="flex items-start gap-2 rounded-2xl border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-sm text-danger"><AlertTriangle className="mt-0.5 size-4 shrink-0" />{err}</div>}

            <div>
              <label htmlFor="login-email" className="mb-1.5 block text-[13px] font-medium">Username</label>
              <span className="relative block">
                <Mail className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
                <input id="login-email" type="text" inputMode="email" autoCapitalize="none" spellCheck={false} autoComplete="username" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name.surname@oneinsure.com"
                  className="h-12 w-full rounded-2xl border border-line bg-surface-2 pl-11 pr-4 text-[15px] text-ink placeholder:text-muted/70 transition focus:border-accent focus:outline-none focus:ring-4 focus:ring-accent/15" />
              </span>
            </div>

            <div>
              <label htmlFor="login-password" className="mb-1.5 block text-[13px] font-medium">Password</label>
              <span className="relative block">
                <Lock className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
                <input id="login-password" type={show ? 'text' : 'password'} autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)}
                  onKeyUp={(e) => setCaps(e.getModifierState('CapsLock'))} onKeyDown={(e) => setCaps(e.getModifierState('CapsLock'))} placeholder="••••••••"
                  className="h-12 w-full rounded-2xl border border-line bg-surface-2 pl-11 pr-12 text-[15px] text-ink placeholder:text-muted/70 transition focus:border-accent focus:outline-none focus:ring-4 focus:ring-accent/15" />
                <button type="button" onClick={() => setShow((v) => !v)} aria-label={show ? 'Hide password' : 'Show password'} title={show ? 'Hide password' : 'Show password'}
                  className="absolute right-2 top-1/2 flex size-8 -translate-y-1/2 items-center justify-center rounded-full text-muted hover:bg-surface hover:text-ink">
                  {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                </button>
              </span>
              {caps && <span className="mt-1.5 flex items-center gap-1 text-xs font-medium text-warn"><AlertTriangle className="size-3.5" />Caps Lock is on</span>}
            </div>

            <button type="submit" disabled={busy}
              className="btn-brand group flex h-12 w-full items-center justify-center gap-2 rounded-full text-[15px] font-semibold transition disabled:opacity-60">
              {busy ? <span className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden /> : null}
              {busy ? 'Signing in…' : <>Sign in<ArrowRight className="size-4 transition-transform group-hover:translate-x-1" /></>}
            </button>
          </form>

          <p className="mt-5 text-center text-[11px] text-muted [@media(max-height:600px)]:hidden">© {year} OneInsure · TaskFlow · For internal use only</p>
        </div>
      </main>
    </div>
  );
}
