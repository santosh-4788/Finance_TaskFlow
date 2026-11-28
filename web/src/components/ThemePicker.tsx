import clsx from 'clsx';
import { Check } from 'lucide-react';
import { PALETTES, usePalette } from '../lib/appearance';

/** Colour palette swatches. `compact` = small round dots (menus); otherwise labelled cards (Settings). */
export function ThemePicker({ compact }: { compact?: boolean }) {
  const [current, set] = usePalette();
  return (
    <div role="radiogroup" aria-label="Colour theme" className={compact ? 'flex flex-wrap gap-2 px-3 py-2' : 'grid grid-cols-2 gap-3 sm:grid-cols-3'}>
      {PALETTES.map((p) => {
        const on = p.id === current;
        const bg = `radial-gradient(circle at 85% 10%, ${p.swatch[1]}, transparent 60%), linear-gradient(160deg, ${p.swatch[0]}, #0a0a0f)`;
        return compact ? (
          <button key={p.id} role="radio" aria-checked={on} aria-label={p.name} title={p.name} onClick={() => set(p.id)}
            className={clsx('relative size-8 rounded-full ring-offset-2 ring-offset-[var(--surface-solid)] transition', on ? 'ring-2 ring-accent' : 'hover:scale-110')} style={{ background: bg }}>
            {on && <Check className="absolute inset-0 m-auto size-4 text-white" />}
          </button>
        ) : (
          <button key={p.id} role="radio" aria-checked={on} onClick={() => set(p.id)}
            className={clsx('overflow-hidden rounded-2xl border text-left transition', on ? 'border-accent ring-2 ring-accent/40' : 'border-line hover:-translate-y-0.5')}>
            <span className="relative block h-16" style={{ background: bg }}>
              <span className="absolute bottom-2 left-2 h-2 w-10 rounded-full" style={{ background: p.swatch[2] }} />
              <span className="absolute bottom-2 left-14 h-2 w-6 rounded-full bg-white/80" />
              {on && <span className="absolute right-2 top-2 flex size-6 items-center justify-center rounded-full bg-white text-black"><Check className="size-3.5" /></span>}
            </span>
            <span className="block px-3 py-2 text-sm font-medium">{p.name}</span>
          </button>
        );
      })}
    </div>
  );
}
