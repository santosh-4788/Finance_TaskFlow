import clsx from 'clsx';
import { AlertTriangle, CheckCircle2, ChevronLeft, ChevronRight, Info, Loader2, X } from 'lucide-react';
import { createContext, forwardRef, useCallback, useContext, useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { createPortal } from 'react-dom';
import { initials } from '../lib/format';

// ---- Buttons -----------------------------------------------------------------------------------------------

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'success'; size?: 'sm' | 'md'; loading?: boolean };
export const Button = forwardRef<HTMLButtonElement, BtnProps>(function Button({ variant = 'secondary', size = 'md', loading, className, children, disabled, type = 'button', ...p }, ref) {
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      className={clsx(
        'inline-flex items-center justify-center gap-1.5 rounded-[11px] font-medium tracking-[-.005em] transition-all active:scale-[.97] disabled:opacity-50 disabled:active:scale-100 select-none whitespace-nowrap',
        size === 'sm' ? 'h-8 px-3.5 text-[13px]' : 'h-9 px-4 text-[13.5px]',
        variant === 'primary' && 'btn-brand',
        variant === 'success' && 'bg-ok text-ok-ink hover:brightness-110',
        variant === 'secondary' && 'btn-plain text-ink',
        variant === 'ghost' && 'text-ink hover:bg-surface-2',
        variant === 'danger' && 'bg-danger text-danger-ink hover:brightness-110',
        className,
      )}
      {...p}
    >
      {loading && <Loader2 className="size-4 animate-spin" aria-hidden />}
      {children}
    </button>
  );
});

export function IconButton({ label, className, children, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button type="button" aria-label={label} title={label} className={clsx('inline-flex size-8 items-center justify-center rounded-full text-muted transition-all hover:bg-surface-2 hover:text-ink active:scale-95', className)} {...p}>
      {children}
    </button>
  );
}

// ---- Form fields -------------------------------------------------------------------------------------------

const inputCls = 'mac-field w-full rounded-[10px] px-3 text-[13.5px] text-ink placeholder:text-muted/70 transition-[box-shadow,border-color] focus:outline-none disabled:opacity-60';

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...p }, ref) {
  return <input ref={ref} className={clsx(inputCls, 'h-9', className)} {...p} />;
});
export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea({ className, ...p }, ref) {
  return <textarea ref={ref} className={clsx(inputCls, 'py-2 min-h-[84px] resize-y', className)} {...p} />;
});
export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(function Select({ className, children, ...p }, ref) {
  return (
    <select ref={ref} className={clsx(inputCls, 'h-9 pr-8', className)} {...p}>
      {children}
    </select>
  );
});

export function Field({ label, hint, error, children, className }: { label: ReactNode; hint?: ReactNode; error?: string | null; children: (id: string) => ReactNode; className?: string }) {
  const id = useId();
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1.5 block text-[12.5px] font-semibold text-ink/80">{label}</label>
      {children(id)}
      {hint && !error && <p className="mt-1 text-xs text-muted">{hint}</p>}
      {error && <p role="alert" className="mt-1 text-xs text-danger">{error}</p>}
    </div>
  );
}

export function Toggle({ checked, onChange, label, hint, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; hint?: ReactNode; disabled?: boolean }) {
  return (
    <label className={clsx('flex items-start gap-3 py-1.5', disabled ? 'opacity-60' : 'cursor-pointer')}>
      <button type="button" role="switch" aria-checked={checked} disabled={disabled} onClick={() => onChange(!checked)} className={clsx('ios-switch relative h-[24px] w-[40px] shrink-0 rounded-full transition-colors duration-200', checked && 'is-on')}>
        <span className={clsx('absolute top-[2px] size-5 rounded-full bg-white shadow-[0_2px_6px_rgba(0,0,0,.18),0_0_0_.5px_rgba(0,0,0,.06)] transition-all duration-200', checked ? 'left-[18px]' : 'left-[2px]')} />
      </button>
      <span className="text-sm leading-5">
        {label}
        {hint && <span className="block text-xs text-muted">{hint}</span>}
      </span>
    </label>
  );
}

// ---- Misc display ------------------------------------------------------------------------------------------

export function Badge({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={clsx('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium leading-4', className)}>{children}</span>;
}

const AV = ['#3d6fd6', '#7457d4', '#c04c88', '#cf7330', '#1f9670', '#14898a', '#5361c8', '#a8792a'];
export function Avatar({ name, size = 28 }: { name: string; size?: number }) {
  const c = AV[[...name].reduce((s, ch) => s + ch.charCodeAt(0), 0) % AV.length];
  return (
    <span className="inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-white" style={{ width: size, height: size, background: `linear-gradient(140deg, color-mix(in srgb, ${c} 72%, #ffffff), ${c} 60%)`, boxShadow: 'inset 0 1px 0 rgba(255,255,255,.25), 0 0 0 1px rgba(0,0,0,.06)', fontSize: size * 0.4, letterSpacing: '.02em' }} title={name} aria-hidden>
      {initials(name)}
    </span>
  );
}

export const Spinner = ({ className }: { className?: string }) => <Loader2 className={clsx('animate-spin text-muted', className ?? 'size-5')} aria-label="Loading" />;

export function Empty({ icon, title, hint, action }: { icon?: ReactNode; title: string; hint?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-16 text-center anim-in">
      {icon && <div className="float mb-3 flex size-14 items-center justify-center rounded-2xl bg-accent-soft text-accent">{icon}</div>}
      <h3 className="text-base font-semibold">{title}</h3>
      {hint && <p className="mt-1 max-w-sm text-sm text-muted">{hint}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function ErrorBox({ error, retry }: { error: unknown; retry?: () => void }) {
  return (
    <div role="alert" className="m-4 flex items-start gap-3 rounded-xl border border-danger/30 bg-danger-soft p-4 text-sm text-danger">
      <AlertTriangle className="mt-0.5 size-4 shrink-0" />
      <div className="flex-1">{(error as Error)?.message ?? 'Something went wrong'}</div>
      {retry && <button onClick={retry} className="font-medium underline">Retry</button>}
    </div>
  );
}

export function Card({ title, action, children, className }: { title?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={clsx('mac-card rounded-[18px]', className)}>
      {(title || action) && (
        <header className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
          <h2 className="text-[14px] font-semibold tracking-[-.01em]">{title}</h2>
          {action}
        </header>
      )}
      {children}
    </section>
  );
}

export function Pagination({ page, pages, total, onPage }: { page: number; pages: number; total: number; onPage: (p: number) => void }) {
  if (pages <= 1) return <div className="px-4 py-3 text-xs text-muted">{total} item{total === 1 ? '' : 's'}</div>;
  return (
    <nav aria-label="Pagination" className="flex items-center justify-between gap-2 px-4 py-3 text-sm">
      <span className="text-xs text-muted">{total} items</span>
      <div className="flex items-center gap-1">
        <IconButton label="Previous page" disabled={page <= 1} onClick={() => onPage(page - 1)}><ChevronLeft className="size-4" /></IconButton>
        <span className="px-2 text-xs text-muted">Page {page} of {pages}</span>
        <IconButton label="Next page" disabled={page >= pages} onClick={() => onPage(page + 1)}><ChevronRight className="size-4" /></IconButton>
      </div>
    </nav>
  );
}

// ---- Modal -------------------------------------------------------------------------------------------------

export function Modal({ title, onClose, children, footer, wide, side }: { title: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean; side?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const prev = useRef<Element | null>(null);
  useEffect(() => {
    prev.current = document.activeElement;
    const el = ref.current!;
    const first = el.querySelector<HTMLElement>('[data-autofocus], input:not([type=hidden]), textarea, select, button:not([data-close])');
    (first ?? el).focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); onClose(); }
      if (e.key === 'Tab') {
        const f = [...el.querySelectorAll<HTMLElement>('a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])')].filter((x) => x.offsetParent !== null);
        if (!f.length) return;
        const a = f[0], z = f[f.length - 1];
        if (e.shiftKey && document.activeElement === a) { e.preventDefault(); z.focus(); }
        else if (!e.shiftKey && document.activeElement === z) { e.preventDefault(); a.focus(); }
      }
    };
    document.addEventListener('keydown', onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = overflow; (prev.current as HTMLElement | null)?.focus?.(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Rendered at the top of the page (portal), so animated / transformed parents can never trap or overlap a dialog.
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/30 backdrop-blur-[6px] sm:items-center sm:p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : undefined} tabIndex={-1}
        className={clsx('mac-sheet flex max-h-[92dvh] w-full flex-col bg-solid shadow-pop outline-none sheet-in', side ? 'sm:max-w-2xl' : wide ? 'sm:max-w-3xl' : 'sm:max-w-lg', 'rounded-t-[22px] max-sm:pb-[env(safe-area-inset-bottom)] sm:rounded-[22px]')}>
        <header className="flex items-center justify-between gap-3 border-b border-line px-5 py-3.5">
          <h2 className="text-[17px] font-semibold tracking-[-.02em]">{title}</h2>
          <IconButton label="Close" data-close onClick={onClose} className="!size-7 bg-surface-2 text-muted"><X className="size-3.5" strokeWidth={2.5} /></IconButton>
        </header>
        <div className="flex-1 overflow-y-auto px-5 py-5">{children}</div>
        {footer && <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-5 py-3.5">{footer}</footer>}
      </div>
    </div>,
    document.body,

  );
}

// ---- Toasts + promise dialogs ------------------------------------------------------------------------------

type ToastT = { id: number; kind: 'success' | 'error' | 'info'; text: string };
interface PromptOpts { title: string; label?: string; hint?: string; required?: boolean; confirmLabel?: string; danger?: boolean; placeholder?: string; multiline?: boolean; message?: ReactNode }
interface ConfirmOpts { title: string; message?: ReactNode; confirmLabel?: string; danger?: boolean }
interface UiCtx {
  toast: { success: (t: string) => void; error: (t: string) => void; info: (t: string) => void };
  prompt: (o: PromptOpts) => Promise<string | null>;
  confirm: (o: ConfirmOpts) => Promise<boolean>;
}
const Ui = createContext<UiCtx>(null as any);
export const useUi = () => useContext(Ui);

export function UiProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastT[]>([]);
  const [dlg, setDlg] = useState<null | { kind: 'prompt'; o: PromptOpts; res: (v: string | null) => void } | { kind: 'confirm'; o: ConfirmOpts; res: (v: boolean) => void }>(null);
  const [text, setText] = useState('');

  const push = useCallback((kind: ToastT['kind'], t: string) => {
    const id = Date.now() + Math.random();
    setToasts((x) => [...x.slice(-3), { id, kind, text: t }]);
    setTimeout(() => setToasts((x) => x.filter((y) => y.id !== id)), kind === 'error' ? 7000 : 3500);
  }, []);

  const api: UiCtx = {
    toast: { success: (t) => push('success', t), error: (t) => push('error', t), info: (t) => push('info', t) },
    prompt: (o) => new Promise((res) => { setText(''); setDlg({ kind: 'prompt', o, res }); }),
    confirm: (o) => new Promise((res) => setDlg({ kind: 'confirm', o, res })),
  };
  const closeDlg = (v: any) => { dlg && (dlg.res as any)(v); setDlg(null); };
  const canSubmit = dlg?.kind === 'prompt' ? !dlg.o.required || text.trim().length > 0 : true;

  return (
    <Ui.Provider value={api}>
      {children}
      <div className="pointer-events-none fixed inset-x-0 bottom-[max(1rem,calc(env(safe-area-inset-bottom)+.5rem))] z-[60] flex flex-col items-center gap-2 px-4" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} role="status" className={clsx('pointer-events-auto flex max-w-md items-center gap-2 rounded-full px-4 py-2.5 text-[13.5px] font-medium shadow-lg sheet-in', t.kind === 'error' ? 'bg-danger text-danger-ink' : 'bg-solid border border-line text-ink shadow-pop')}>
            {t.kind === 'success' ? <CheckCircle2 className="size-4 shrink-0" /> : t.kind === 'error' ? <AlertTriangle className="size-4 shrink-0" /> : <Info className="size-4 shrink-0" />}
            {t.text}
          </div>
        ))}
      </div>
      {dlg && (
        <Modal
          title={dlg.o.title}
          onClose={() => closeDlg(dlg.kind === 'prompt' ? null : false)}
          footer={
            <>
              <Button onClick={() => closeDlg(dlg.kind === 'prompt' ? null : false)}>Cancel</Button>
              <Button variant={dlg.o.danger ? 'danger' : 'primary'} disabled={!canSubmit} onClick={() => closeDlg(dlg.kind === 'prompt' ? text.trim() : true)}>{dlg.o.confirmLabel ?? 'Confirm'}</Button>
            </>
          }
        >
          {dlg.o.message && <div className="mb-3 text-sm text-muted">{dlg.o.message}</div>}
          {dlg.kind === 'prompt' && (
            <Field label={dlg.o.label ?? 'Remarks'} hint={dlg.o.hint}>
              {(id) => <Textarea id={id} data-autofocus value={text} onChange={(e) => setText(e.target.value)} placeholder={dlg.o.placeholder} maxLength={2000}
                onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && canSubmit) closeDlg(text.trim()); }} />}
            </Field>
          )}
        </Modal>
      )}
    </Ui.Provider>
  );
}

export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: { id: T; label: string }[]; value: T; onChange: (t: T) => void }) {
  return (
    <div role="tablist" className="seg-track inline-flex max-w-full gap-0.5 overflow-x-auto rounded-full p-[3px]">
      {tabs.map((t) => (
        <button key={t.id} role="tab" aria-selected={value === t.id} onClick={() => onChange(t.id)}
          className={clsx('whitespace-nowrap rounded-full px-4 py-1.5 text-[13px] font-medium transition-all', value === t.id ? 'seg-on' : 'text-muted hover:text-ink')}>
          {t.label}
        </button>
      ))}
    </div>
  );
}
