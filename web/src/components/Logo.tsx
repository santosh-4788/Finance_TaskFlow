import clsx from 'clsx';

/** The official lettering, cut from the logo on www.oneinsure.com (assets/cmn/logo-primary.png). To change the logo, replace this file. */
const LOGO_SRC = new URL('../assets/oneinsure-logo.png', import.meta.url).href;

const IMG = { sm: 'h-5', md: 'h-[27px]', lg: 'h-10' } as const;
const PILL = { sm: 'px-3.5 py-1.5', md: 'px-5 py-2.5', lg: 'px-7 py-3.5' } as const;

/** OneInsure logo. `pill` puts it on the white rounded plate it has on the company website. */
export function OneInsureLogo({ size = 'md', pill, className }: { size?: keyof typeof IMG; pill?: boolean; className?: string }) {
  return (
    <span className={clsx('inline-flex shrink-0 items-center', pill && 'rounded-full bg-white shadow-lg', pill && PILL[size], className)}>
      <img src={LOGO_SRC} alt="OneInsure" width={504} height={81} className={clsx('w-auto max-w-none select-none', IMG[size])} />
    </span>
  );
}
