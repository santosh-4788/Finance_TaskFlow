import { useState } from 'react'
import { AtSign, Moon, Sun } from 'lucide-react'
import { chatApi, type ChatPreferences } from '../api'
import { errorMessage } from '../api'
import { useToast } from '../kit/Toast'
import { cn } from '../kit/cn'
import { useChat } from '../ChatProvider'
import { IosSegmented } from '../IosSegmented'
import { isQuietNow } from '../quiet'
import { Group, Row, Sheet } from '../kit/Sheet'

const DAYS = ['M', 'T', 'W', 'T', 'F', 'S', 'S']
const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

/** Quiet hours: when, which days, calls ring or stay silent, exceptions. */
export function QuietHoursSheet({ onClose }: { onClose: () => void }) {
  const chat = useChat()
  const toast = useToast()
  const p = chat.preferences
  const [v, setV] = useState({
    quietEnabled: p?.quietEnabled ?? false,
    quietStart: p?.quietStart ?? '22:00',
    quietEnd: p?.quietEnd ?? '07:00',
    quietDays: p?.quietDays ?? 127,
    quietCallPolicy: p?.quietCallPolicy ?? 'SILENT',
    quietAllowMentions: p?.quietAllowMentions ?? true,
  } as Required<Pick<ChatPreferences, 'quietEnabled' | 'quietStart' | 'quietEnd' | 'quietDays' | 'quietCallPolicy' | 'quietAllowMentions'>>)
  const [busy, setBusy] = useState(false)
  async function save() {
    setBusy(true)
    try {
      chat.setPreferences(await chatApi.preferences(v))
      toast.success(v.quietEnabled ? `Quiet hours ${v.quietStart}–${v.quietEnd}` : 'Quiet hours off')
      onClose()
    } catch (e) {
      toast.error(errorMessage(e, 'Quiet hours could not be saved.'))
    } finally {
      setBusy(false)
    }
  }
  const nowQuiet = isQuietNow({ ...(p as ChatPreferences), ...v })
  return (
    <Sheet title="Quiet Hours" onClose={onClose} onDone={() => void save()} busy={busy} testId="quiet-sheet">
      <Group className="!mt-2">
        <Row label="Quiet hours" icon={<Moon className="size-4" />} tint="#5856d6">
          <input type="checkbox" role="switch" className="chat-switch" checked={v.quietEnabled} onChange={(e) => setV({ ...v, quietEnabled: e.target.checked })} aria-label="Quiet hours" data-testid="quiet-on" />
        </Row>
      </Group>
      {v.quietEnabled && (
        <>
          <Group title="Schedule" footer={nowQuiet ? 'Quiet hours are on now.' : `Times are in the company time zone (${p?.timeZone ?? 'Asia/Kolkata'}).`}>
            <Row label="From" icon={<Moon className="size-4" />} tint="#5856d6">
              <input type="time" value={v.quietStart} onChange={(e) => setV({ ...v, quietStart: e.target.value })} className="w-[7rem] bg-transparent text-right text-[16px] text-[var(--ios-blue)] outline-none" aria-label="Quiet from" data-testid="quiet-start" />
            </Row>
            <Row label="To" icon={<Sun className="size-4" />} tint="var(--ios-orange)">
              <input type="time" value={v.quietEnd} onChange={(e) => setV({ ...v, quietEnd: e.target.value })} className="w-[7rem] bg-transparent text-right text-[16px] text-[var(--ios-blue)] outline-none" aria-label="Quiet until" data-testid="quiet-end" />
            </Row>
            <div className="flex justify-between gap-1 px-4 py-3" role="group" aria-label="Days">
              {DAYS.map((d, i) => {
                const on = ((v.quietDays >> i) & 1) === 1
                return (
                  <button
                    key={i}
                    type="button"
                    aria-pressed={on}
                    aria-label={DAY_NAMES[i]}
                    onClick={() => setV({ ...v, quietDays: v.quietDays ^ (1 << i) })}
                    className={cn('flex size-10 items-center justify-center rounded-full text-[15px] font-semibold transition-colors', on ? 'bg-[#5856d6] text-white' : 'bg-[var(--ios-fill)] text-[var(--ios-label)]')}
                  >
                    {d}
                  </button>
                )
              })}
            </div>
          </Group>
          <Group title="Calls during quiet hours">
            <div className="p-2">
              <IosSegmented label="Calls during quiet hours" value={v.quietCallPolicy} onChange={(x) => setV({ ...v, quietCallPolicy: x })} options={[{ key: 'SILENT', label: 'Show silently' }, { key: 'RING', label: 'Ring as usual' }]} />
            </div>
          </Group>
          <Group title="Allow" footer="Message sounds and browser alerts are held back during quiet hours. Popups, the bell and your messages are never lost.">
            <Row label="@Mentions" icon={<AtSign className="size-4" />} tint="var(--ios-blue)">
              <input type="checkbox" role="switch" className="chat-switch" checked={v.quietAllowMentions} onChange={(e) => setV({ ...v, quietAllowMentions: e.target.checked })} aria-label="Allow mentions" />
            </Row>
          </Group>
        </>
      )}
    </Sheet>
  )
}
