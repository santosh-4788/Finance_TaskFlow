import { lazy, Suspense } from 'react'
import { useChat } from './ChatProvider'

const MessageAlerts = lazy(() => import('./MessageAlerts'))

/** New-message banners on every page; loaded only for people with Chat. */
export function LiveBanners() {
  if (!useChat().enabled) return null
  return (
    <Suspense fallback={null}>
      <div className="ios pointer-events-none fixed inset-x-2 top-[max(0.5rem,env(safe-area-inset-top))] z-[67] flex flex-col items-stretch gap-2 sm:inset-x-auto sm:right-3 sm:items-end">
        <MessageAlerts />
      </div>
    </Suspense>
  )
}
