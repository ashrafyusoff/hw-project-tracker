import type { ProposedAction } from './aiTools'

export interface AiChatMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  readToolsUsed?: string[]
  proposedActions?: ProposedAction[]
  isError?: boolean
  createdAt?: string
}

export interface AiChatSession {
  id: string
  title: string
  createdAt: string
  updatedAt: string
  messages: AiChatMessage[]
}

export const AI_CHAT_SESSIONS_KEY = 'npi.ai.chatSessions'
export const AI_ACTIVE_SESSION_KEY = 'npi.ai.activeSessionId'

const MAX_SESSIONS = 30
const MAX_MESSAGES_PER_SESSION = 100

export function deriveSessionTitle(firstUserMessage: string): string {
  const cleaned = firstUserMessage.replace(/\s+/g, ' ').trim()
  if (!cleaned) return 'New chat'
  return cleaned.length > 44 ? `${cleaned.slice(0, 44).trimEnd()}…` : cleaned
}

export function loadChatSessions(): AiChatSession[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = window.localStorage.getItem(AI_CHAT_SESSIONS_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return (parsed as AiChatSession[])
      .filter((s) => s && typeof s.id === 'string' && Array.isArray(s.messages))
      .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))
  } catch {
    return []
  }
}

export function saveChatSessions(sessions: AiChatSession[]): void {
  if (typeof window === 'undefined') return
  const trimmed = [...sessions]
    .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))
    .slice(0, MAX_SESSIONS)
    .map((s) => ({
      ...s,
      messages: s.messages.slice(-MAX_MESSAGES_PER_SESSION),
    }))
  try {
    window.localStorage.setItem(AI_CHAT_SESSIONS_KEY, JSON.stringify(trimmed))
  } catch {
    // If localStorage is nearly full, keep fewer older sessions and retry once
    try {
      window.localStorage.setItem(AI_CHAT_SESSIONS_KEY, JSON.stringify(trimmed.slice(0, 10)))
    } catch {
      // ignore storage quota failure
    }
  }
}

export function loadActiveSessionId(): string | null {
  if (typeof window === 'undefined') return null
  return window.localStorage.getItem(AI_ACTIVE_SESSION_KEY)
}

export function saveActiveSessionId(id: string | null): void {
  if (typeof window === 'undefined') return
  if (id) {
    window.localStorage.setItem(AI_ACTIVE_SESSION_KEY, id)
  } else {
    window.localStorage.removeItem(AI_ACTIVE_SESSION_KEY)
  }
}

export function formatRelativeTime(iso: string): string {
  if (!iso) return ''
  const diffMs = Date.now() - new Date(iso).getTime()
  if (Number.isNaN(diffMs) || diffMs < 60_000) return 'Just now'
  const mins = Math.floor(diffMs / 60_000)
  if (mins < 60) return `${mins}m ago`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  if (days === 1) return 'Yesterday'
  if (days < 7) return `${days}d ago`
  return new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' })
}
