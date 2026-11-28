import clsx from 'clsx';
import { Check } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/**
 * A click-to-open popover rendered in a portal (so scrolling tables can't clip it), positioned under its trigger,
 * flipped above when there's no room. Closes on outside click, Escape, scroll of the page, or `close()`.
 */
export function Popover({ trigger, children, width = 240, label, onOpenChange }: {
  trigger: (p: { open: boolean; toggle: () => void; ref: (el: HTMLElement | null) => void }) => ReactNode;
  children: (close: () => void) => ReactNode;
  width?: number;
  label: string;
  onOpenChange?: (open: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number; up: boolean } | null>(null);
  const anchor = useRef<HTMLElement | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);

  const place = useCallback(() => {
    const r = anchor.current?.getBoundingClientRect();
    if (!r) return;
    const h = panel.current?.offsetHeight ?? 240;
    const up = r.bottom + h + 8 > window.innerHeight && r.top - h - 8 > 0;
    const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
    // Never off-screen: clamp into the viewport (the panel scrolls internally if it's taller than that).
    const top = Math.max(8, Math.min(up ? r.top - h - 4 : r.bottom + 4, window.innerHeight - h - 8));
    setPos({ top, left, up });
  }, [width]);

  useLayoutEffect(() => { if (open) place(); }, [open, place]);
  // Content can grow (async data, suggestion lists): keep the panel on screen.
  useEffect(() => {
    if (!open || !panel.current || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => place());
    ro.observe(panel.current);
    return () => ro.disconnect();
  }, [open, place]);
  useEffect(() => { onOpenChange?.(open); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!open) return;
    // composedPath() is captured at dispatch, so a click on something React removes during this same event
    // (e.g. picking an option from a list inside the popover) still counts as "inside".
    const onDown = (e: MouseEvent) => { const path = e.composedPath(); if (!(panel.current && path.includes(panel.current)) && !(anchor.current && path.includes(anchor.current))) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); anchor.current?.focus(); } };
    // Scrolling the page must NOT close the menu (wheel/trackpad scrolling keeps firing events after the user stops,
    // which used to close menus the moment they opened). Follow the trigger instead; close only if it leaves the screen.
    const onScroll = (e: Event) => {
      if (panel.current?.contains(e.target as Node)) return;
      const r = anchor.current?.getBoundingClientRect();
      if (!r || r.bottom < 0 || r.top > window.innerHeight) setOpen(false);
      else place();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', place);
    // focus the first item for keyboard users
    requestAnimationFrame(() => panel.current?.querySelector<HTMLElement>('[role=menuitem]:not([disabled]),[role=menuitemradio]:not([disabled]),input,button')?.focus());
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); window.removeEventListener('scroll', onScroll, true); window.removeEventListener('resize', place); };
  }, [open, close, place]);

  return (
    <>
      {trigger({ open, toggle: () => setOpen((o) => !o), ref: (el) => { anchor.current = el; } })}
      {open && createPortal(
        <div ref={panel} role="menu" aria-label={label} style={{ position: 'fixed', top: pos?.top ?? -9999, left: pos?.left ?? -9999, width, zIndex: 70 }}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
            const items = [...(panel.current?.querySelectorAll<HTMLElement>('[role^=menuitem]:not([disabled])') ?? [])];
            const i = items.indexOf(document.activeElement as HTMLElement);
            items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
            e.preventDefault();
          }}
          className="max-h-[70dvh] overflow-y-auto rounded-xl border border-line bg-solid p-1 text-sm shadow-pop anim-in">
          {children(close)}
        </div>,
        document.body,
      )}
    </>
  );
}

export function MenuItem({ children, onClick, checked, disabled, hint, danger }: { children: ReactNode; onClick?: () => void; checked?: boolean; disabled?: boolean; hint?: ReactNode; danger?: boolean }) {
  return (
    <button type="button" role={checked === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={checked} disabled={disabled} onClick={onClick}
      className={clsx('flex w-full items-start gap-2 rounded-lg px-2.5 py-1.5 text-left outline-none hover:bg-surface-2 focus-visible:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-45', danger && 'text-danger')}>
      <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center">{checked && <Check className="size-3.5 text-accent" />}</span>
      <span className="min-w-0 flex-1">{children}{hint && <span className="block text-[11px] text-muted">{hint}</span>}</span>
    </button>
  );
}

export const MenuLabel = ({ children }: { children: ReactNode }) => <div className="px-2.5 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted">{children}</div>;
export const MenuSep = () => <hr className="my-1 border-line" />;
