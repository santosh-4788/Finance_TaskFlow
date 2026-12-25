import { http } from './api'

// Chat calls: audio and video on our own LiveKit server; never recorded.

export type CallStatus = 'RINGING' | 'ACTIVE' | 'ENDED' | 'MISSED' | 'DECLINED' | 'FAILED'
export type CallPartState = 'RINGING' | 'ACCEPTED' | 'DECLINED' | 'MISSED' | 'BUSY' | 'LEFT' | 'CANCELLED'

export type CallParticipant = {
  id: string
  name: string
  code: string | null
  state: CallPartState
  /** False while the call has not reached any of their screens (not signed in, offline). Older API builds send nothing. */
  ringing?: boolean
  invitedUtc: string
  answeredUtc: string | null
  leftUtc: string | null
  connected: boolean
}

export type Call = {
  id: string
  type: 'DIRECT' | 'GROUP'
  /** How the call was started. Older API builds send nothing: treat as audio. */
  media?: 'AUDIO' | 'VIDEO'
  status: CallStatus
  conversationId: string | null
  conversationType: 'DIRECT' | 'GROUP'
  title: string | null
  startedBy: { id: string; name: string; code: string | null } | null
  createdUtc: string
  answeredUtc: string | null
  endedUtc: string | null
  endReason: string | null
  serverUtc: string
  participants: CallParticipant[]
}

/** Being called and the call is on their screen. Until then it is only "Calling", like WhatsApp. */
export const isRinging = (p: CallParticipant) => p.state === 'RINGING' && p.ringing !== false

export type CallConnection = { url: string; token: string; identity: string; expiresUtc: string }
export type CallWithConnection = { call: Call; connection: CallConnection | null }

export const callsApi = {
  current: () => http<{ enabled: boolean; video?: boolean; maxParticipants: number; calls?: Call[] }>('/chat/calls/current'),
  history: (p: { beforeId?: string; search?: string } = {}) => {
    const s = new URLSearchParams()
    if (p.beforeId) s.set('beforeId', p.beforeId)
    if (p.search) s.set('search', p.search)
    return http<{ items: Call[]; hasMore: boolean }>(`/chat/calls${s.toString() ? `?${s}` : ''}`)
  },
  start: (conversationId: string, video = false) => http<CallWithConnection>('/chat/calls', { method: 'POST', body: { conversationId, video } }),
  accept: (id: string) => http<CallWithConnection>(`/chat/calls/${id}/accept`, { method: 'POST', body: {} }),
  decline: (id: string) => http<void>(`/chat/calls/${id}/decline`, { method: 'POST', body: {} }),
  leave: (id: string) => http<void>(`/chat/calls/${id}/leave`, { method: 'POST', body: {} }),
  end: (id: string) => http<void>(`/chat/calls/${id}/end`, { method: 'POST', body: {} }),
  invite: (id: string, userIds: string[]) => http<Call>(`/chat/calls/${id}/invite`, { method: 'POST', body: { userIds } }),
  token: (id: string) => http<CallWithConnection>(`/chat/calls/${id}/token`, { method: 'POST', body: {} }),
}

/** The API may give the video server as a site-relative path ("/meet/"): make it a ws(s):// address on this host. */
export function resolveCallUrl(url: string) {
  if (!url.startsWith('/')) return url
  const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws'
  return `${scheme}://${window.location.host}${url === '/' ? '' : url.replace(/\/$/, '')}`
}
