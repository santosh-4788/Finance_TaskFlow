import { useEffect, useRef, useState, type CSSProperties } from 'react';

/**
 * Decoration on the sign-in page (hidden from screen readers): a tilted wall of finance cards that drifts slowly while tasks get
 * ticked off and bars move. Every name and figure is a made-up sample, nothing is read from the database. Only the calendar is real.
 */
type Kind = 'today' | 'approvals' | 'payouts' | 'collections' | 'calendar' | 'cash';
const COLUMNS: Kind[][] = [
  ['cash', 'today', 'collections', 'calendar', 'payouts'],
  ['calendar', 'approvals', 'cash', 'today', 'collections'],
  ['payouts', 'collections', 'today', 'cash', 'approvals'],
  ['today', 'calendar', 'payouts', 'approvals', 'cash'],
  ['collections', 'cash', 'calendar', 'payouts', 'today'],
  ['approvals', 'payouts', 'cash', 'collections', 'calendar'],
];
const TASKS = { today: ['Insurer recon', 'GST filing', 'Vendor payments'], approvals: ['Commission batch', 'Travel claims', 'TDS challan'] };
const BARS = [[40, 55, 48, 70, 64, 86], [52, 46, 62, 58, 78, 92], [46, 64, 56, 80, 70, 98], [58, 50, 72, 66, 84, 76]];

function Tasks({ names, step }: { names: string[]; step: number }) {
  const done = step % (names.length + 1);
  return <>{names.map((name, i) => {
    const state = i < done ? 'done' : i === done ? 'doing' : 'due';
    return <p key={name} className="login-task" data-state={state}><i>✓</i>{name}<em>{state === 'done' ? 'Done' : state === 'doing' ? 'In progress' : 'Due today'}</em></p>;
  })}</>;
}

function Calendar({ now }: { now: Date }) {
  const today = now.getDate();
  const days = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  return <div className="login-cal">{Array.from({ length: days }, (_, i) => <span key={i} data-day={i + 1 < today ? 'past' : i + 1 === today ? 'today' : undefined}>{i + 1}</span>)}</div>;
}

function Tile({ kind, step, now }: { kind: Kind; step: number; now: Date }) {
  switch (kind) {
    case 'today': return <div className="login-tile"><b>Today</b><Tasks names={TASKS.today} step={step} /></div>;
    case 'approvals': return <div className="login-tile"><b>Approvals</b><Tasks names={TASKS.approvals} step={step + 2} /></div>;
    case 'payouts': return <div className="login-tile"><b>Payouts</b><div className="login-donut" /></div>;
    case 'calendar': return <div className="login-tile"><b>Month-end close</b><Calendar now={now} /></div>;
    case 'collections': return <div className="login-tile"><b>Collections</b><div className="login-bars">{BARS[step % BARS.length].map((v, i) => <span key={i} style={{ '--v': v / 100 } as CSSProperties} />)}</div></div>;
    case 'cash': return <div className="login-tile"><b>Cash flow</b><svg viewBox="0 0 300 120" className="login-line"><path pathLength={1} d="M4 100C27 100 27 80 50 80S77 88 100 88S127 52 150 52S177 60 200 60S227 24 250 24S275 14 296 14" /></svg></div>;
  }
}

export function LoginBoard({ now }: { now: Date }) {
  const wall = useRef<HTMLDivElement>(null);
  const [step, setStep] = useState(1);
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const tick = window.setInterval(() => { if (!document.hidden) setStep((s) => s + 1); }, 2800);
    const lean = (e: PointerEvent) => {
      wall.current?.style.setProperty('--lean-x', `${((0.5 - e.clientX / window.innerWidth) * 2.4).toFixed(2)}em`);
      wall.current?.style.setProperty('--lean-y', `${((0.5 - e.clientY / window.innerHeight) * 2.4).toFixed(2)}em`);
    };
    const mouse = window.matchMedia('(hover: hover)').matches;
    if (mouse) window.addEventListener('pointermove', lean, { passive: true });
    return () => { window.clearInterval(tick); window.removeEventListener('pointermove', lean); };
  }, []);
  return (
    <div className="login-wall" ref={wall} aria-hidden>
      <div className="login-board">
        {COLUMNS.map((kinds, c) => (
          <div key={c} className="login-col">
            {/* twice the same set, so the drift can start over without a jump */}
            {[...kinds, ...kinds].map((kind, i) => <Tile key={i} kind={kind} step={step + c} now={now} />)}
          </div>
        ))}
      </div>
    </div>
  );
}
