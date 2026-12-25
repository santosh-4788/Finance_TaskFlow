import { memo } from 'react';
import '../pages/login.css';

/**
 * Page background inside the app: the sign-in page's tilted finance cards, but still, faded and without any words, so nothing
 * competes with the page on top. Pure decoration (hidden from screen readers). Colours are in onetask.css; only the OneTask theme shows it.
 */
type Kind = 'tasks' | 'donut' | 'bars' | 'calendar' | 'line';
const COLUMNS: Kind[][] = [
  ['line', 'tasks', 'bars', 'calendar', 'donut'],
  ['calendar', 'tasks', 'line', 'donut', 'bars'],
  ['donut', 'bars', 'tasks', 'line', 'calendar'],
  ['tasks', 'calendar', 'donut', 'tasks', 'line'],
  ['bars', 'line', 'calendar', 'donut', 'tasks'],
  ['tasks', 'donut', 'line', 'bars', 'calendar'],
];
const BARS = [0.4, 0.55, 0.48, 0.7, 0.64, 0.86];

function Shape({ kind }: { kind: Kind }) {
  switch (kind) {
    case 'tasks': return <>{['done', 'doing', 'due'].map((s) => <p key={s} className="login-task" data-state={s}><i /><em /></p>)}</>;
    case 'donut': return <div className="login-donut" />;
    case 'bars': return <div className="login-bars">{BARS.map((v, i) => <span key={i} style={{ transform: `scaleY(${v})` }} />)}</div>;
    case 'calendar': return <div className="login-cal">{Array.from({ length: 30 }, (_, i) => <span key={i} data-day={i < 17 ? 'past' : i === 17 ? 'today' : undefined} />)}</div>;
    case 'line': return <svg viewBox="0 0 300 120" className="login-line"><path pathLength={1} d="M4 100C27 100 27 80 50 80S77 88 100 88S127 52 150 52S177 60 200 60S227 24 250 24S275 14 296 14" /></svg>;
  }
}

export const AppWall = memo(function AppWall() {
  return (
    <div className="login-wall app-wall" aria-hidden>
      <div className="login-board">
        {COLUMNS.map((kinds, c) => <div key={c} className="login-col">{kinds.map((kind, i) => <div key={i} className="login-tile"><Shape kind={kind} /></div>)}</div>)}
      </div>
    </div>
  );
});
