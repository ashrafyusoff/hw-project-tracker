import { Fragment, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Database,
  History,
  Loader2,
  MessageSquare,
  Mic,
  MicOff,
  Plus,
  Send,
  Settings,
  Square,
  SquarePen,
  Trash2,
  X,
  XCircle,
} from 'lucide-react'
import { Badge, Button } from '@/components/ui'
import { AiMascot, type MascotMood } from './AiMascot'
import { runAiAgentTurn } from '@/services/ai/aiAgent'
import {
  deriveSessionTitle,
  formatRelativeTime,
  loadActiveSessionId,
  loadChatSessions,
  saveActiveSessionId,
  saveChatSessions,
  type AiChatMessage,
  type AiChatSession,
} from '@/services/ai/aiChatStore'
import {
  AI_SERVER_STATUS_EVENT,
  AI_SETTINGS_EVENT,
  fetchServerAiStatus,
  getCachedServerAiStatus,
  getProviderLabel,
  isAiConfigured,
  loadAiSettings,
  type AiSettings,
  type ServerAiStatus,
} from '@/services/ai/aiSettings'
import { executeProposedAction, type ProposedAction } from '@/services/ai/aiTools'
import { notify } from '@/services/toastService'
import { cn, newId, nowIso } from '@/utils/helpers'
import { errorMessage } from '@/utils/validation'

const STARTER_PROMPTS = [
  'Summarize my overdue tasks and upcoming deadlines this week',
  'List all active projects and their progress',
  'Add a quick task: Follow up with PCB supplier on lead time',
  'Add a high-priority task "Review schematic checklist" due this Friday',
]

const LAUNCHER_POS_KEY = 'npi.ai.launcherPos'
const ORB_SIZE = 56
const ORB_MARGIN = 12
const DRAG_THRESHOLD = 6

function clampLauncherPos(x: number, y: number): { x: number; y: number } {
  if (typeof window === 'undefined') return { x, y }
  const maxX = Math.max(ORB_MARGIN, window.innerWidth - ORB_SIZE - ORB_MARGIN)
  const maxY = Math.max(ORB_MARGIN, window.innerHeight - ORB_SIZE - ORB_MARGIN)
  return {
    x: Math.min(maxX, Math.max(ORB_MARGIN, Math.round(x))),
    y: Math.min(maxY, Math.max(ORB_MARGIN, Math.round(y))),
  }
}

function loadLauncherPos(): { x: number; y: number } {
  if (typeof window === 'undefined') return { x: 20, y: 20 }
  const fallback = clampLauncherPos(window.innerWidth - ORB_SIZE - 20, window.innerHeight - ORB_SIZE - 20)
  try {
    const raw = window.localStorage.getItem(LAUNCHER_POS_KEY)
    if (!raw) return fallback
    const parsed = JSON.parse(raw) as { x?: unknown; y?: unknown }
    if (typeof parsed.x === 'number' && typeof parsed.y === 'number') {
      return clampLauncherPos(parsed.x, parsed.y)
    }
    return fallback
  } catch {
    return fallback
  }
}

// Minimal safe inline formatting (**bold** and `code`) without raw HTML injection
function renderInline(line: string) {
  const tokens = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g)
  return tokens.map((tok, i) => {
    if (tok.startsWith('**') && tok.endsWith('**') && tok.length > 4) {
      return <strong key={i} className="font-semibold text-slate-900">{tok.slice(2, -2)}</strong>
    }
    if (tok.startsWith('`') && tok.endsWith('`') && tok.length > 2) {
      return (
        <code key={i} className="inline-block whitespace-nowrap rounded-md chip-inline-code px-1.5 py-0.5 text-[11px] font-semibold">
          {tok.slice(1, -1)}
        </code>
      )
    }
    return <Fragment key={i}>{tok}</Fragment>
  })
}

function FormattedText({ text }: { text: string }) {
  const lines = text.split('\n')
  return (
    <div className="space-y-1 text-xs leading-relaxed text-slate-700 break-words">
      {lines.map((raw, idx) => {
        const trimmed = raw.trim()
        if (!trimmed) return <div key={idx} className="h-1" />
        if (/^[-*•]\s+/.test(trimmed)) {
          return (
            <div key={idx} className="flex items-start gap-1.5 pl-1">
              <span className="mt-1.5 h-1.5 w-1.5 rounded-full bg-[#e86a4a] shrink-0" />
              <span>{renderInline(trimmed.replace(/^[-*•]\s+/, ''))}</span>
            </div>
          )
        }
        return <p key={idx}>{renderInline(raw)}</p>
      })}
    </div>
  )
}

interface SpeechRecognitionLike {
  lang: string
  interimResults: boolean
  continuous: boolean
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null
  onerror: (() => void) | null
  onend: (() => void) | null
  start: () => void
  stop: () => void
}

function getSpeechRecognitionCtor(): (new () => SpeechRecognitionLike) | null {
  if (typeof window === 'undefined') return null
  const w = window as unknown as Record<string, unknown>
  return (w.SpeechRecognition || w.webkitSpeechRecognition || null) as (new () => SpeechRecognitionLike) | null
}

export function AiAssistantDrawer() {
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [confirmClearAll, setConfirmClearAll] = useState(false)
  const [settings, setSettings] = useState<AiSettings>(() => loadAiSettings())
  const [serverStatus, setServerStatus] = useState<ServerAiStatus>(() => getCachedServerAiStatus())
  const [launcherPos, setLauncherPos] = useState<{ x: number; y: number }>(() => loadLauncherPos())
  const [draggingOrb, setDraggingOrb] = useState(false)

  // Persistent multi-session chat history (saved locally in browser localStorage)
  const [sessions, setSessions] = useState<AiChatSession[]>(() => loadChatSessions())
  const [activeSessionId, setActiveSessionId] = useState<string | null>(() => {
    const saved = loadActiveSessionId()
    const list = loadChatSessions()
    if (saved && list.some((s) => s.id === saved)) return saved
    return list[0]?.id ?? null
  })

  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [listening, setListening] = useState(false)
  const [happyFlash, setHappyFlash] = useState(false)
  const [launcherHover, setLauncherHover] = useState(false)
  const [executingIds, setExecutingIds] = useState<Record<string, boolean>>({})

  const abortRef = useRef<AbortController | null>(null)
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null)
  const happyTimerRef = useRef<number | null>(null)
  const clearAllTimerRef = useRef<number | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const dragRef = useRef<{
    active: boolean
    moved: boolean
    startX: number
    startY: number
    origX: number
    origY: number
    latestX: number
    latestY: number
  } | null>(null)
  const suppressClickRef = useRef(false)

  const activeSession = sessions.find((s) => s.id === activeSessionId) ?? null
  const messages: AiChatMessage[] = activeSession?.messages ?? []

  const speechSupported = !!getSpeechRecognitionCtor()
  const configStatus = isAiConfigured(settings, serverStatus)

  const lastMessage = messages[messages.length - 1]
  const mascotMood: MascotMood = listening
    ? 'listening'
    : busy
      ? 'thinking'
      : happyFlash
        ? 'happy'
        : !configStatus.ok
          ? 'sleeping'
          : lastMessage?.isError
            ? 'error'
            : 'idle'

  function triggerHappy() {
    setHappyFlash(true)
    if (happyTimerRef.current) window.clearTimeout(happyTimerRef.current)
    happyTimerRef.current = window.setTimeout(() => setHappyFlash(false), 2600)
  }

  useEffect(() => {
    return () => {
      if (happyTimerRef.current) window.clearTimeout(happyTimerRef.current)
      if (clearAllTimerRef.current) window.clearTimeout(clearAllTimerRef.current)
    }
  }, [])

  // Persist sessions & active session ID to localStorage whenever they change
  useEffect(() => {
    saveChatSessions(sessions)
  }, [sessions])

  useEffect(() => {
    saveActiveSessionId(activeSessionId)
  }, [activeSessionId])

  // Keep provider settings & server .env status synced with SettingsPage
  useEffect(() => {
    const syncSettings = () => setSettings(loadAiSettings())
    const syncServer = () => setServerStatus(getCachedServerAiStatus())
    window.addEventListener(AI_SETTINGS_EVENT, syncSettings)
    window.addEventListener(AI_SERVER_STATUS_EVENT, syncServer)
    void fetchServerAiStatus().then(setServerStatus)
    return () => {
      window.removeEventListener(AI_SETTINGS_EVENT, syncSettings)
      window.removeEventListener(AI_SERVER_STATUS_EVENT, syncServer)
    }
  }, [])

  // Keep draggable launcher orb safely inside viewport on window resize
  useEffect(() => {
    const onResize = () => {
      setLauncherPos((prev) => clampLauncherPos(prev.x, prev.y))
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  // Keyboard shortcut: Ctrl+Shift+A to toggle, Esc to close
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'a') {
        e.preventDefault()
        setOpen((o) => !o)
      } else if (e.key === 'Escape' && open) {
        if (historyOpen) setHistoryOpen(false)
        else setOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, historyOpen])

  // Auto-scroll chat to bottom
  useEffect(() => {
    if (!open || historyOpen) return
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' })
  }, [messages.length, busy, open, historyOpen, activeSessionId])

  // Focus input when opened
  useEffect(() => {
    if (open && !historyOpen) {
      setTimeout(() => inputRef.current?.focus(), 80)
    }
  }, [open, historyOpen])

  function stopVoice() {
    recognitionRef.current?.stop()
    recognitionRef.current = null
    setListening(false)
  }

  function toggleVoice() {
    if (listening) {
      stopVoice()
      return
    }
    const Ctor = getSpeechRecognitionCtor()
    if (!Ctor) return
    const rec = new Ctor()
    rec.lang = 'en-US'
    rec.interimResults = false
    rec.continuous = false
    rec.onresult = (event) => {
      const transcript = event.results?.[0]?.[0]?.transcript?.trim()
      if (transcript) {
        setInput((prev) => (prev ? `${prev} ${transcript}` : transcript))
      }
    }
    rec.onerror = () => setListening(false)
    rec.onend = () => setListening(false)
    recognitionRef.current = rec
    setListening(true)
    rec.start()
  }

  function startNewChat() {
    if (busy) handleStop()
    setActiveSessionId(null)
    setHistoryOpen(false)
    setConfirmClearAll(false)
    setTimeout(() => inputRef.current?.focus(), 60)
  }

  function selectSession(id: string) {
    if (busy) handleStop()
    setActiveSessionId(id)
    setHistoryOpen(false)
    setConfirmClearAll(false)
  }

  function deleteSession(id: string) {
    setSessions((prev) => {
      const remaining = prev.filter((s) => s.id !== id)
      if (activeSessionId === id) {
        setActiveSessionId(remaining[0]?.id ?? null)
      }
      return remaining
    })
  }

  function handleClearAllSessions() {
    if (!confirmClearAll) {
      setConfirmClearAll(true)
      if (clearAllTimerRef.current) window.clearTimeout(clearAllTimerRef.current)
      clearAllTimerRef.current = window.setTimeout(() => setConfirmClearAll(false), 4000)
      return
    }
    if (busy) handleStop()
    setSessions([])
    setActiveSessionId(null)
    setConfirmClearAll(false)
    setHistoryOpen(false)
    notify('All G-Bot chat history cleared.', 'info', 2200)
  }

  function updateActionState(
    sessionId: string,
    messageId: string,
    actionId: string,
    patch: Partial<Pick<ProposedAction, 'status' | 'errorMessage'>>,
  ) {
    setSessions((prev) =>
      prev.map((s) =>
        s.id !== sessionId
          ? s
          : {
              ...s,
              updatedAt: nowIso(),
              messages: s.messages.map((m) =>
                m.id !== messageId
                  ? m
                  : {
                      ...m,
                      proposedActions: m.proposedActions?.map((a) => (a.id === actionId ? { ...a, ...patch } : a)),
                    },
              ),
            },
      ),
    )
  }

  async function handleConfirmAction(messageId: string, action: ProposedAction) {
    if (action.status !== 'pending' || !activeSessionId) return
    const targetSessionId = activeSessionId
    setExecutingIds((prev) => ({ ...prev, [action.id]: true }))
    try {
      const resultMsg = await executeProposedAction(action, { navigate })
      updateActionState(targetSessionId, messageId, action.id, { status: 'confirmed', errorMessage: undefined })
      triggerHappy()
      notify(`${resultMsg} (Ctrl+Z to undo)`, 'ok', 3200)
    } catch (err) {
      const msg = errorMessage(err)
      updateActionState(targetSessionId, messageId, action.id, { status: 'error', errorMessage: msg })
      notify(msg, 'err')
    } finally {
      setExecutingIds((prev) => {
        const next = { ...prev }
        delete next[action.id]
        return next
      })
    }
  }

  async function handleConfirmAll(messageId: string, actions: ProposedAction[]) {
    for (const a of actions) {
      if (a.status === 'pending') {
        await handleConfirmAction(messageId, a)
      }
    }
  }

  function handleCancelAction(messageId: string, actionId: string) {
    if (!activeSessionId) return
    updateActionState(activeSessionId, messageId, actionId, { status: 'cancelled' })
  }

  async function sendMessage(overrideText?: string) {
    const trimmed = (overrideText ?? input).trim()
    if (!trimmed || busy) return
    if (listening) stopVoice()

    const latestSettings = loadAiSettings()
    setSettings(latestSettings)
    const check = isAiConfigured(latestSettings)
    if (!check.ok) {
      notify(check.reason || 'Configure your AI provider in Settings first.', 'err')
      return
    }

    const now = nowIso()
    const userMsg: AiChatMessage = { id: newId(), role: 'user', text: trimmed, createdAt: now }
    const history = messages
      .filter((m) => !m.isError)
      .map((m) => ({ role: m.role, text: m.text }))

    let targetSessionId = activeSessionId
    if (!targetSessionId || !sessions.some((s) => s.id === targetSessionId)) {
      const newSession: AiChatSession = {
        id: newId(),
        title: deriveSessionTitle(trimmed),
        createdAt: now,
        updatedAt: now,
        messages: [userMsg],
      }
      targetSessionId = newSession.id
      setSessions((prev) => [newSession, ...prev])
      setActiveSessionId(newSession.id)
    } else {
      const sid = targetSessionId
      setSessions((prev) =>
        prev.map((s) =>
          s.id !== sid
            ? s
            : {
                ...s,
                title: s.messages.length === 0 ? deriveSessionTitle(trimmed) : s.title,
                updatedAt: now,
                messages: [...s.messages, userMsg],
              },
        ),
      )
    }

    setHistoryOpen(false)
    if (!overrideText) setInput('')
    setBusy(true)

    const controller = new AbortController()
    abortRef.current = controller

    const appendAssistantMessage = (msg: AiChatMessage) => {
      const ts = nowIso()
      setSessions((prev) =>
        prev.map((s) =>
          s.id !== targetSessionId
            ? s
            : {
                ...s,
                updatedAt: ts,
                messages: [...s.messages, { ...msg, createdAt: ts }],
              },
        ),
      )
    }

    try {
      const result = await runAiAgentTurn(latestSettings, history, trimmed, controller.signal, { navigate })
      if (result.proposedActions.some((a) => a.status === 'confirmed')) {
        triggerHappy()
      }
      appendAssistantMessage({
        id: newId(),
        role: 'assistant',
        text: result.reply,
        readToolsUsed: result.readToolsUsed,
        proposedActions: result.proposedActions,
      })
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') {
        appendAssistantMessage({
          id: newId(),
          role: 'assistant',
          text: 'Request cancelled.',
          isError: true,
        })
      } else {
        appendAssistantMessage({
          id: newId(),
          role: 'assistant',
          text: errorMessage(err),
          isError: true,
        })
      }
    } finally {
      abortRef.current = null
      setBusy(false)
    }
  }

  function handleStop() {
    abortRef.current?.abort()
  }

  function openSettings() {
    setOpen(false)
    navigate('/settings')
  }

  function handleOrbPointerDown(e: React.PointerEvent<HTMLButtonElement>) {
    if (e.button !== 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    dragRef.current = {
      active: true,
      moved: false,
      startX: e.clientX,
      startY: e.clientY,
      origX: launcherPos.x,
      origY: launcherPos.y,
      latestX: launcherPos.x,
      latestY: launcherPos.y,
    }
  }

  function handleOrbPointerMove(e: React.PointerEvent<HTMLButtonElement>) {
    const d = dragRef.current
    if (!d || !d.active) return
    const dx = e.clientX - d.startX
    const dy = e.clientY - d.startY
    if (!d.moved && Math.hypot(dx, dy) > DRAG_THRESHOLD) {
      d.moved = true
      setDraggingOrb(true)
    }
    if (d.moved) {
      const next = clampLauncherPos(d.origX + dx, d.origY + dy)
      d.latestX = next.x
      d.latestY = next.y
      setLauncherPos(next)
    }
  }

  function handleOrbPointerEnd(e: React.PointerEvent<HTMLButtonElement>) {
    const d = dragRef.current
    if (!d) return
    dragRef.current = null
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
    if (d.moved) {
      suppressClickRef.current = true
      setDraggingOrb(false)
      try {
        window.localStorage.setItem(LAUNCHER_POS_KEY, JSON.stringify({ x: d.latestX, y: d.latestY }))
      } catch {
        // Ignore storage quota errors
      }
      window.setTimeout(() => {
        suppressClickRef.current = false
      }, 0)
    }
  }

  return (
    <>
      {/* Freely Draggable Compact Floating Peach Orb Launcher */}
      {!open && (
        <button
          type="button"
          onPointerDown={handleOrbPointerDown}
          onPointerMove={handleOrbPointerMove}
          onPointerUp={handleOrbPointerEnd}
          onPointerCancel={handleOrbPointerEnd}
          onClick={() => {
            if (suppressClickRef.current) return
            setOpen(true)
          }}
          onMouseEnter={() => setLauncherHover(true)}
          onMouseLeave={() => setLauncherHover(false)}
          style={{ left: `${launcherPos.x}px`, top: `${launcherPos.y}px`, touchAction: 'none' }}
          title={
            configStatus.ok
              ? 'G-Bot · Click to open (Ctrl+Shift+A) · Drag to move'
              : 'G-Bot (Sleeping · Setup Claude API Key) · Click to open · Drag to move'
          }
          aria-label="Open G-Bot HW Assistant"
          className={cn(
            'group fixed z-40 flex h-14 w-14 items-center justify-center rounded-full chip-launcher select-none transition-transform duration-150',
            draggingOrb ? 'cursor-grabbing scale-105' : 'cursor-grab hover:scale-105 active:scale-95',
          )}
        >
          <AiMascot
            mood={configStatus.ok ? (launcherHover && !draggingOrb ? 'happy' : 'idle') : 'sleeping'}
            size="md"
            waving={configStatus.ok && launcherHover && !draggingOrb}
            showSparkles={configStatus.ok && !draggingOrb}
            trackCursor={!draggingOrb}
          />
          <span
            aria-hidden="true"
            className={cn(
              'pointer-events-none absolute bottom-0.5 right-0.5 h-3 w-3 rounded-full ring-2 ring-white dark:ring-slate-900',
              configStatus.ok ? 'bg-emerald-400' : 'bg-amber-400',
            )}
          />
        </button>
      )}

      {/* Subtle backdrop on smaller screens */}
      {open && (
        <div
          className="fixed inset-0 z-40 bg-slate-900/20 sm:bg-transparent sm:pointer-events-none"
          onClick={() => setOpen(false)}
        />
      )}

      {/* Floating Right Slide-Over Drawer */}
      <aside
        aria-label="AI Assistant Drawer"
        className={cn(
          'fixed top-3 bottom-3 right-3 z-50 flex w-[410px] max-w-[calc(100vw-24px)] flex-col rounded-2xl chip-drawer overflow-hidden transition-all duration-200',
          open
            ? 'translate-x-0 opacity-100 pointer-events-auto'
            : 'translate-x-[110%] opacity-0 pointer-events-none',
        )}
      >
        {/* Header */}
        <header className="flex items-center justify-between gap-2 px-3.5 py-2.5 chip-drawer-header shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <AiMascot mood={mascotMood} size="sm" />
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-white leading-tight truncate">G-Bot · HW Assistant</h2>
              <button
                type="button"
                onClick={openSettings}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-white/85 hover:text-white transition-colors truncate max-w-[180px]"
                title="Click to configure Claude API settings"
              >
                <span
                  className={cn(
                    'h-1.5 w-1.5 rounded-full shrink-0',
                    configStatus.ok ? 'bg-emerald-300' : 'bg-amber-300',
                  )}
                />
                <span className="truncate">{getProviderLabel(settings, serverStatus)}</span>
              </button>
            </div>
          </div>

          <div className="flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                setHistoryOpen((h) => !h)
                setConfirmClearAll(false)
              }}
              className={cn(
                'relative p-1.5 rounded-lg transition-colors',
                historyOpen ? 'bg-white/25 text-white' : 'text-white/85 hover:bg-white/15 hover:text-white',
              )}
              title={`Chat History (${sessions.length})`}
              aria-label="Chat History"
            >
              <History className="h-4 w-4" />
              {sessions.length > 0 && (
                <span className="absolute -top-0.5 -right-0.5 flex h-3.5 min-w-[14px] items-center justify-center rounded-full bg-white text-[9px] font-bold text-[#c84b31] px-1">
                  {sessions.length}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={startNewChat}
              className="p-1.5 rounded-lg text-white/85 hover:bg-white/15 hover:text-white transition-colors"
              title="New chat"
              aria-label="New chat"
            >
              <SquarePen className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={openSettings}
              className="p-1.5 rounded-lg text-white/85 hover:bg-white/15 hover:text-white transition-colors"
              title="Claude AI Settings"
              aria-label="AI Settings"
            >
              <Settings className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="p-1.5 rounded-lg text-white/85 hover:bg-white/15 hover:text-white transition-colors"
              title="Close (Esc)"
              aria-label="Close AI Assistant"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </header>

        {/* Body: either Chat History View OR Active Conversation */}
        {historyOpen ? (
          <div className="flex-1 overflow-y-auto p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <History className="h-4 w-4 text-[#e86a4a]" />
                <h3 className="text-xs font-bold text-slate-800">Saved Chats ({sessions.length})</h3>
              </div>
              <div className="flex items-center gap-1.5">
                <Button variant="primary" size="sm" onClick={startNewChat}>
                  <Plus className="h-3.5 w-3.5" /> New Chat
                </Button>
                {sessions.length > 0 && (
                  <Button
                    variant={confirmClearAll ? 'danger' : 'secondary'}
                    size="sm"
                    onClick={handleClearAllSessions}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    {confirmClearAll ? 'Confirm Clear?' : 'Clear All'}
                  </Button>
                )}
              </div>
            </div>

            {sessions.length === 0 ? (
              <div className="rounded-2xl chip-welcome-card p-6 text-center space-y-2">
                <MessageSquare className="h-7 w-7 text-[#f4845f] mx-auto" />
                <p className="text-xs font-semibold text-slate-700">No saved conversations yet</p>
                <p className="text-[11px] text-slate-500">
                  Your chats with G-Bot are saved automatically in this browser so you can revisit them anytime.
                </p>
              </div>
            ) : (
              <div className="space-y-1.5">
                {sessions.map((s) => {
                  const isActive = s.id === activeSessionId
                  return (
                    <div
                      key={s.id}
                      onClick={() => selectSession(s.id)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          selectSession(s.id)
                        }
                      }}
                      className={cn(
                        'group flex items-center justify-between gap-2 rounded-xl px-3 py-2.5 cursor-pointer transition-all',
                        isActive ? 'chip-history-item-active' : 'chip-history-item',
                      )}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <MessageSquare className="h-3.5 w-3.5 text-fuchsia-500 shrink-0" />
                          <span className="text-xs font-semibold text-slate-800 truncate">{s.title}</span>
                        </div>
                        <div className="mt-0.5 flex items-center gap-2 text-[10px] text-slate-500 pl-5">
                          <span>{s.messages.length} msg{s.messages.length === 1 ? '' : 's'}</span>
                          <span>·</span>
                          <span>{formatRelativeTime(s.updatedAt)}</span>
                          {isActive && (
                            <span className="rounded-full bg-fuchsia-500/20 px-1.5 py-0.2 text-[9px] font-bold text-fuchsia-600">
                              Active
                            </span>
                          )}
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          deleteSession(s.id)
                        }}
                        title="Delete this chat"
                        aria-label="Delete this chat"
                        className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors shrink-0"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )
                })}
              </div>
            )}

            <p className="text-[10px] text-slate-400 text-center pt-1">
              Stored locally in this browser (up to 30 chats · never uploaded to GitHub)
            </p>
          </div>
        ) : (
          <div ref={scrollRef} className="flex-1 overflow-y-auto p-3.5 space-y-3">
            {!configStatus.ok && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 space-y-2 text-xs text-amber-900">
                <div className="flex items-start gap-2">
                  <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-semibold">AI provider not configured yet</p>
                    <p className="mt-0.5 text-[11px]">{configStatus.reason}</p>
                  </div>
                </div>
                <Button variant="primary" size="sm" onClick={openSettings}>
                  <Settings className="h-3.5 w-3.5" /> Configure Claude in Settings
                </Button>
              </div>
            )}

            {messages.length === 0 ? (
              <div className="space-y-3 pt-1">
                <div className="flex items-center gap-3 rounded-2xl chip-welcome-card p-3 text-xs text-slate-600">
                  <button
                    type="button"
                    onClick={() => {
                      if (configStatus.ok) triggerHappy()
                    }}
                    title={configStatus.ok ? 'Click to say hi to G-Bot!' : 'Add an API key in Settings to wake G-Bot'}
                    className={cn('shrink-0 focus:outline-none', configStatus.ok && 'cursor-pointer')}
                  >
                    <AiMascot
                      mood={configStatus.ok ? (happyFlash ? 'happy' : 'idle') : 'sleeping'}
                      size="lg"
                      waving={configStatus.ok}
                      showSparkles={configStatus.ok}
                      showShadow
                    />
                  </button>
                  <div className="space-y-1 min-w-0">
                    <div className="font-bold text-slate-800">
                      {configStatus.ok ? 'Hi! I’m G-Bot — Awake & Ready!' : 'Zzz… Add an API key to wake me up!'}
                    </div>
                    <p className="text-[11px] leading-relaxed">
                      {configStatus.ok
                        ? settings.fullControl
                          ? 'I have full control over your projects, deliverables, tasks, milestones, suppliers, commercial records, navigation, and preferences — press Ctrl+Z anytime to undo!'
                          : 'Ask me to summarize projects & overdue items, or propose updates to projects, tasks, milestones, deliverables, suppliers, and quick notes.'
                        : 'Once you add your Anthropic Claude API key in Settings, I’ll wake up with full control to help you manage the entire workspace.'}
                    </p>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400 px-0.5">
                    Try asking
                  </p>
                  {STARTER_PROMPTS.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      disabled={!configStatus.ok || busy}
                      onClick={() => void sendMessage(prompt)}
                      className="w-full text-left rounded-xl chip-history-item px-3 py-2 text-xs text-slate-700 transition-colors disabled:opacity-50"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              messages.map((m) => {
                const pendingActions = (m.proposedActions ?? []).filter((a) => a.status === 'pending')
                return (
                  <div
                    key={m.id}
                    className={cn('flex flex-col gap-1.5', m.role === 'user' ? 'items-end' : 'items-start')}
                  >
                    {/* Read tools indicator */}
                    {m.readToolsUsed && m.readToolsUsed.length > 0 && (
                      <div className="inline-flex items-center gap-1 rounded-full chip-tool-pill px-2.5 py-0.5 text-[10px] font-medium">
                        <Database className="h-3 w-3 shrink-0" />
                        <span>Checked: {m.readToolsUsed.join(', ')}</span>
                      </div>
                    )}

                    {/* Message bubble */}
                    <div
                      className={cn(
                        'max-w-[92%] rounded-2xl px-3.5 py-2.5 shadow-sm',
                        m.role === 'user'
                          ? 'chip-user-bubble text-xs leading-relaxed rounded-br-md'
                          : m.isError
                            ? 'bg-red-50 border border-red-200 text-red-700 text-xs rounded-bl-md'
                            : 'chip-assistant-bubble rounded-bl-md',
                      )}
                    >
                      {m.role === 'user' ? (
                        <p className="whitespace-pre-wrap break-words">{m.text}</p>
                      ) : m.isError ? (
                        <div className="flex items-start gap-2">
                          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                          <span className="break-words">{m.text}</span>
                        </div>
                      ) : (
                        <FormattedText text={m.text} />
                      )}
                    </div>

                    {/* Proposed Action Confirm / Cancel Cards */}
                    {m.proposedActions && m.proposedActions.length > 0 && (
                      <div className="w-full space-y-2 pt-0.5">
                        {pendingActions.length > 1 && (
                          <div className="flex justify-end">
                            <Button
                              variant="primary"
                              size="sm"
                              onClick={() => void handleConfirmAll(m.id, m.proposedActions!)}
                            >
                              <Check className="h-3.5 w-3.5" /> Confirm All ({pendingActions.length})
                            </Button>
                          </div>
                        )}

                        {m.proposedActions.map((action) => {
                          const isExecuting = !!executingIds[action.id]
                          return (
                            <div
                              key={action.id}
                              className={cn(
                                'rounded-xl border p-3 text-xs space-y-2 shadow-sm',
                                action.status === 'confirmed'
                                  ? 'border-emerald-200 bg-emerald-50'
                                  : action.status === 'cancelled'
                                    ? 'border-slate-200 bg-slate-100 opacity-75'
                                    : action.status === 'error'
                                      ? 'border-red-200 bg-red-50'
                                      : 'border-blue-200 bg-white',
                              )}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <Badge
                                  color={
                                    action.status === 'confirmed'
                                      ? 'green'
                                      : action.status === 'cancelled'
                                        ? 'grey'
                                        : action.status === 'error'
                                          ? 'red'
                                          : 'blue'
                                  }
                                >
                                  {action.actionLabel}
                                </Badge>

                                {action.status === 'confirmed' && (
                                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700">
                                    <CheckCircle2 className="h-3.5 w-3.5" /> Saved
                                  </span>
                                )}
                                {action.status === 'cancelled' && (
                                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500">
                                    <XCircle className="h-3.5 w-3.5" /> Cancelled
                                  </span>
                                )}
                              </div>

                              <div className="space-y-1">
                                {action.fields.map((f, i) => (
                                  <div key={i} className="flex items-baseline justify-between gap-3 text-[11px]">
                                    <span className="text-slate-500 shrink-0">{f.label}</span>
                                    <span className="font-medium text-slate-800 text-right break-words">{f.value}</span>
                                  </div>
                                ))}
                              </div>

                              {action.errorMessage && (
                                <p className="rounded-lg bg-red-100 px-2 py-1 text-[11px] text-red-700">
                                  {action.errorMessage}
                                </p>
                              )}

                              {action.status === 'pending' && (
                                <div className="flex items-center justify-end gap-1.5 pt-1 border-t border-slate-100">
                                  <Button
                                    size="sm"
                                    onClick={() => handleCancelAction(m.id, action.id)}
                                    disabled={isExecuting}
                                  >
                                    Cancel
                                  </Button>
                                  <Button
                                    variant="primary"
                                    size="sm"
                                    onClick={() => void handleConfirmAction(m.id, action)}
                                    disabled={isExecuting}
                                  >
                                    {isExecuting ? (
                                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                    ) : (
                                      <Check className="h-3.5 w-3.5" />
                                    )}
                                    Confirm &amp; Save
                                  </Button>
                                </div>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )
              })
            )}

            {busy && (
              <div className="inline-flex items-center gap-2 rounded-2xl rounded-bl-md chip-assistant-bubble px-3 py-2 text-xs text-slate-500">
                <AiMascot mood="thinking" size="xs" />
                <span>Thinking &amp; checking workspace…</span>
              </div>
            )}
          </div>
        )}

        {/* Composer Footer */}
        <footer className="chip-drawer-footer p-3 shrink-0">
          <div className="flex items-end gap-1.5">
            <textarea
              ref={inputRef}
              rows={2}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  void sendMessage()
                }
              }}
              placeholder={
                configStatus.ok
                  ? 'Ask G-Bot anything — create/update/delete items, navigate pages, or switch theme…'
                  : 'Configure Claude API key in Settings first…'
              }
              disabled={busy}
              className="flex-1 resize-none rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs shadow-sm focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary"
            />
            <div className="flex flex-col gap-1.5 shrink-0">
              {speechSupported && (
                <button
                  type="button"
                  onClick={toggleVoice}
                  disabled={busy}
                  title={listening ? 'Stop voice input' : 'Voice input'}
                  aria-label={listening ? 'Stop voice input' : 'Voice input'}
                  className={cn(
                    'flex h-8 w-8 items-center justify-center rounded-full border transition-colors',
                    listening
                      ? 'bg-red-600 border-red-600 text-white animate-pulse'
                      : 'liquid-glass-pill text-slate-600 hover:text-primary',
                  )}
                >
                  {listening ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
                </button>
              )}

              {busy ? (
                <button
                  type="button"
                  onClick={handleStop}
                  title="Stop generating"
                  aria-label="Stop generating"
                  className="flex h-8 w-8 items-center justify-center rounded-full bg-red-600 text-white hover:bg-red-700 shadow-sm"
                >
                  <Square className="h-3.5 w-3.5" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void sendMessage()}
                  disabled={!input.trim() || !configStatus.ok}
                  title="Send (Enter)"
                  aria-label="Send message"
                  className="flex h-8 w-8 items-center justify-center rounded-full chip-send-btn shadow-sm disabled:opacity-40 disabled:pointer-events-none"
                >
                  <Send className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>
          <p className="mt-1.5 text-[10px] text-slate-400 flex items-center justify-between">
            <span>Enter to send · Shift+Enter new line</span>
            <span>Ctrl+Shift+A to toggle</span>
          </p>
        </footer>
      </aside>
    </>
  )
}
