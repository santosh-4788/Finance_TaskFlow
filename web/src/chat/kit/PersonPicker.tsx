import { useEffect, useState } from 'react'
import { Search } from 'lucide-react'
import { chatApi, type ChatPerson } from '../api'
import { Avatar } from './Avatar'
import { Group, Sheet } from './Sheet'

export function PersonPicker({ onPick, onClose }: { onPick: (p: ChatPerson) => void; onClose: () => void }) {
  const [term, setTerm] = useState('')
  const [items, setItems] = useState<ChatPerson[] | null>(null)
  useEffect(() => {
    const t = window.setTimeout(() => chatApi.people(term.trim()).then(setItems, () => setItems([])), term ? 300 : 0)
    return () => window.clearTimeout(t)
  }, [term])
  return (
    <Sheet title="Choose a colleague" onClose={onClose} testId="person-picker">
      <label className="ios-search mt-1"><Search className="size-[17px]" /><input autoFocus value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Search colleagues" aria-label="Search colleagues" /></label>
      <Group>
        {items === null && <p className="px-4 py-3 text-[15px] text-[var(--ios-gray)]">Loading…</p>}
        {items?.length === 0 && <p className="px-4 py-3 text-[15px] text-[var(--ios-gray)]">No colleagues found.</p>}
        {items?.slice(0, 30).map((p) => (
          <button key={p.id} type="button" onClick={() => onPick(p)} className="ios-pressable flex w-full items-center gap-3 px-4 py-2 text-left" data-testid="person-option">
            <Avatar name={p.name} userId={p.id} size={34} />
            <span className="min-w-0">
              <span className="block truncate text-[16px]">{p.name}</span>
              <span className="block truncate text-[13px] text-[var(--ios-gray)]">{[p.code, p.designation].filter(Boolean).join(' · ')}</span>
            </span>
          </button>
        ))}
      </Group>
    </Sheet>
  )
}
