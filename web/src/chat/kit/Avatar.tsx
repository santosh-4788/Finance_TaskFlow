import { cn } from './cn'

const palette = ['#2878E5', '#0B7A79', '#7C3AED', '#1769AA', '#DB2777', '#C2410C', '#15803D', '#102A43']

export function initials(name: string) {
  const parts = name.trim().split(/\s+/)
  return ((parts[0]?.[0] ?? '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase()
}

function colorFor(name: string) {
  let h = 0
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return palette[h % palette.length]
}

/** Initials in a colour. userId is accepted so profile pictures can be added in one place later. */
export function Avatar({ name, size = 32, className, ring }: { name: string; userId?: string | null; size?: number; className?: string; ring?: boolean }) {
  return (
    <span
      title={name}
      className={cn('inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full font-semibold text-white', ring && 'ring-2 ring-surface', className)}
      style={{ width: size, height: size, fontSize: size * 0.38, background: colorFor(name) }}
    >
      {initials(name)}
    </span>
  )
}
