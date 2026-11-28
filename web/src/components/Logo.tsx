import clsx from 'clsx';

/* ------------------------------------------------------------------ *
 * SINGLE PLACE TO SWAP THE ONEINSURE LOGO
 * ------------------------------------------------------------------
 * Drop the official file into `web/public/brand/` and point LOGO_SRC at it:
 *
 *     const LOGO_SRC: string | null = '/brand/oneinsure-logo.png';
 *
 * The login page and the sidebar render through these components, so that one
 * line is the only change needed. While LOGO_SRC is null a vector wordmark in the
 * brand colours (blue "One", orange "Insure") is drawn instead - the same stand-in
 * the OneInsure D-Reports app uses.
 * ------------------------------------------------------------------ */
const LOGO_SRC: string | null = null;

const WORD = { sm: 'text-xl', md: 'text-[1.75rem]', lg: 'text-[2.6rem]' } as const;
const IMG = { sm: 'h-6', md: 'h-8', lg: 'h-12' } as const;
const PILL = { sm: 'px-3 py-1', md: 'px-4 py-1.5', lg: 'px-6 py-2.5' } as const;

/** OneInsure wordmark. `pill` puts it on a white plate (for dark backgrounds). */
export function OneInsureLogo({ size = 'md', pill, className }: { size?: keyof typeof WORD; pill?: boolean; className?: string }) {
  const mark = LOGO_SRC ? (
    <img src={LOGO_SRC} alt="OneInsure" className={clsx('w-auto object-contain', IMG[size])} />
  ) : (
    <span role="img" aria-label="OneInsure" className={clsx('block select-none font-extrabold leading-none tracking-[-0.02em]', WORD[size])}>
      <span className="bg-gradient-to-b from-[#5ec0f2] to-[#1b7fd0] bg-clip-text text-transparent">One</span>
      <span className="bg-gradient-to-b from-[#ffc171] to-[#ef7d1a] bg-clip-text text-transparent">Insure</span>
    </span>
  );
  if (!pill) return <span className={clsx('inline-flex items-center', className)}>{mark}</span>;
  return <span className={clsx('inline-flex items-center rounded-full bg-white shadow-lg ring-1 ring-white/20', PILL[size], className)}>{mark}</span>;
}

/** Square OneInsure mark (ring + bar) for tight spots like the sidebar. */
export function OneInsureMark({ className }: { className?: string }) {
  return (
    <span role="img" aria-label="OneInsure" className={clsx('inline-flex shrink-0 items-center justify-center rounded-2xl bg-white shadow-card', className ?? 'size-11')}>
      <svg viewBox="0 0 64 64" className="size-[62%]" aria-hidden="true">
        <defs>
          <linearGradient id="oi-b" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#5ec0f2" /><stop offset="1" stopColor="#1b7fd0" /></linearGradient>
          <linearGradient id="oi-o" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#ffc171" /><stop offset="1" stopColor="#ef7d1a" /></linearGradient>
        </defs>
        <circle cx="24" cy="32" r="15" fill="none" stroke="url(#oi-b)" strokeWidth="9" />
        <rect x="46" y="17" width="9" height="30" rx="4.5" fill="url(#oi-o)" />
      </svg>
    </span>
  );
}
