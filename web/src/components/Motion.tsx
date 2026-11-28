/** Small, dependency-free motion helpers: count-up numbers, progress ring, confetti burst, shimmer placeholders. */
import { useEffect, useRef, useState } from 'react';

const reduced = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** Counts from 0 to `value` once (or from the previous value when it changes). */
export function CountUp({ value, duration = 800 }: { value: number; duration?: number }) {
  const [shown, setShown] = useState(reduced() ? value : 0);
  const from = useRef(0);
  useEffect(() => {
    if (reduced()) { setShown(value); return; }
    const start = performance.now(), a = from.current, b = value;
    let raf = 0;
    const tick = (t: number) => {
      const k = Math.min(1, (t - start) / duration);
      const eased = 1 - Math.pow(1 - k, 3);
      setShown(Math.round(a + (b - a) * eased));
      if (k < 1) raf = requestAnimationFrame(tick);
      else from.current = b;
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, duration]);
  return <span className="tabular-nums">{shown}</span>;
}

/** Circular progress that draws itself in. */
export function ProgressRing({ value, total, size = 76, stroke = 8, label }: { value: number; total: number; size?: number; stroke?: number; label?: string }) {
  const r = (size - stroke) / 2;
  const len = 2 * Math.PI * r;
  const pct = total ? Math.min(1, value / total) : 0;
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }} role="img" aria-label={label ?? `${value} of ${total} done`}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--line)" strokeWidth={stroke} />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--accent)" strokeWidth={stroke} strokeLinecap="round"
          strokeDasharray={len} strokeDashoffset={len * (1 - pct)} className="ring-anim" style={{ ['--len' as string]: `${len}` }} />
      </svg>
      <span className="absolute inset-0 flex flex-col items-center justify-center leading-none">
        <span className="text-lg font-bold"><CountUp value={Math.round(pct * 100)} />%</span>
      </span>
    </div>
  );
}

/** Fire a short confetti burst (e.g. after completing a task). */
export const celebrate = (x?: number, y?: number) => window.dispatchEvent(new CustomEvent('tf:celebrate', { detail: { x, y } }));

const COLORS = ['var(--accent)', 'var(--gold)', '#f472b6', '#60a5fa', '#34d399', '#fbbf24'];
/** Mount once (in the layout). Renders 26 CSS-animated pieces from the given point, then cleans up. */
export function Confetti() {
  const [bursts, setBursts] = useState<{ id: number; x: number; y: number }[]>([]);
  useEffect(() => {
    const h = (e: Event) => {
      if (reduced()) return;
      const d = (e as CustomEvent).detail ?? {};
      const id = Date.now() + Math.random();
      setBursts((b) => [...b, { id, x: d.x ?? window.innerWidth / 2, y: d.y ?? window.innerHeight / 3 }]);
      setTimeout(() => setBursts((b) => b.filter((x) => x.id !== id)), 1300);
    };
    window.addEventListener('tf:celebrate', h);
    return () => window.removeEventListener('tf:celebrate', h);
  }, []);
  return (
    <>
      {bursts.map((b) => Array.from({ length: 26 }, (_, i) => {
        const angle = (i / 26) * Math.PI * 2;
        const dist = 90 + ((i * 37) % 80);
        return (
          <span key={`${b.id}-${i}`} aria-hidden className="confetti-piece"
            style={{ left: b.x, top: b.y, background: COLORS[i % COLORS.length], ['--dx' as string]: `${Math.cos(angle) * dist}px`, ['--dy' as string]: `${Math.sin(angle) * dist + 60}px`, ['--rot' as string]: `${(i * 47) % 360}deg` }} />
        );
      }))}
    </>
  );
}

/** Shimmering placeholder rows while a list loads. */
export function SkeletonRows({ rows = 6 }: { rows?: number }) {
  return (
    <ul aria-label="Loading" className="space-y-0">
      {Array.from({ length: rows }, (_, i) => (
        <li key={i} className="flex items-center gap-3 border-b border-line px-4 py-3.5">
          <span className="skeleton size-5 rounded-full" />
          <span className="flex-1 space-y-2"><span className="skeleton block h-3.5 w-2/3" /><span className="skeleton block h-2.5 w-1/3" /></span>
          <span className="skeleton h-5 w-16 rounded-full" />
        </li>
      ))}
    </ul>
  );
}
