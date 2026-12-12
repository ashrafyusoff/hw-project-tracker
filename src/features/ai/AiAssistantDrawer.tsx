import { Fragment, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Database,
  Loader2,
  Mic,
  MicOff,
  Send,
  Settings,
  Square,
  Trash2,
  X,
  XCircle,
} from 'lucide-react'
import { Badge, Button } from '@/components/ui'
import { AiMascot, type MascotMood } from './AiMascot'
import { runAiAgentTurn } from '@/services/ai/aiAgent'
import {
  AI_SETTINGS_EVENT,
  getProviderLabel,
  isAiConfigured,
  loadAiSettings,
  type AiSettings,
} from '@/services/ai/aiSettings'
import { executeProposedAction, type ProposedAction } from '@/services/ai/aiTools'
import { notify } from '@/services/toastService'
import { cn, newId } from '@/utils/helpers'
import { errorMessage } from '@/utils/validation'

interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  readToolsUsed?: string[]
  proposedActions?: ProposedAction[]
  isError?: boolean
}

const STARTER_PROMPTS = [
  'Summarize my overdue tasks and upcoming deadlines this week',
  'List all active projects and their progress',
  'Add a quick reminder: Follow up with PCB supplier on lead time',
  'Add a high-priority task "Review schematic checklist" due this Friday',
]

// Minimal safe inline formatting (**bold** and `code`) without raw HTML injection
function renderInline(line: string) {
  const tokens = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g)
  return tokens.map((tok, i) => {
    if (tok.startsWith('**') && tok.endsWith('**') && tok.length > 4) {
      return <strong key={i} className="font-semibold text-slate-900">{tok.slice(2, -2)}</strong>
    }
    if (tok.startsWith('`') && tok.endsWith('`') && tok.length > 2) {
      return (
        <code key={i} className="rounded bg-slate-200/70 px-1 py-0.5 text-[11px] font-medium">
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
              <span className="mt-1.5 h-1 w-1 rounded-full bg-primary shrink-0" />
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
  const [settings, setSettings] = useState<AiSettings>(() => loadAiSettings())
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [listening, setListening] = useState(false)
  const [happyFlash, setHappyFlash] = useState(false)
  const [launcherHover, setLauncherHover] = useState(false)
  const [executingIds, setExecutingIds] = useState<Record<string, boolean>>({})

  const abortRef = useRef<AbortController | null>(null)
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null)
  const happyTimerRef = useRef<number | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)

  const speechSupported = !!getSpeechRecognitionCtor()
  const configStatus = isAiConfigured(settings)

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
    }
  }, [])

  // Keep provider settings synced with SettingsPage
  useEffect(() => {
    const sync = () => setSettings(loadAiSettings())
    window.addEventListener(AI_SETTINGS_EVENT, sync)
    return () => window.removeEventListener(AI_SETTINGS_EVENT, sync)
  }, [])

  // Keyboard shortcut: Ctrl+Shift+A to toggle, Esc to close
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'a') {
        e.preventDefault()
        setOpen((o) => !o)
      } else if (e.key === 'Escape' && open) {
        setOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open])

  // Auto-scroll chat to bottom
  useEffect(() => {
    if (!open) return
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' })
  }, [messages, busy, open])

  // Focus input when opened
  useEffect(() => {
    if (open) {
      setTimeout(() => inputRef.current?.focus(), 80)
    }
  }, [open])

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

  function updateActionState(
    messageId: string,
    actionId: string,
    patch: Partial<Pick<ProposedAction, 'status' | 'errorMessage'>>,
  ) {
    setMessages((prev) =>
      prev.map((m) =>
        m.id !== messageId
          ? m
          : {
              ...m,
              proposedActions: m.proposedActions?.map((a) => (a.id === actionId ? { ...a, ...patch } : a)),
            },
      ),
    )
  }

  async function handleConfirmAction(messageId: string, action: ProposedAction) {
    if (action.status !== 'pending') return
    setExecutingIds((prev) => ({ ...prev, [action.id]: true }))
    try {
      const resultMsg = await executeProposedAction(action)
      updateActionState(messageId, action.id, { status: 'confirmed', errorMessage: undefined })
      triggerHappy()
      notify(`${resultMsg} (Ctrl+Z to undo)`, 'ok', 3200)
    } catch (err) {
      const msg = errorMessage(err)
      updateActionState(messageId, action.id, { status: 'error', errorMessage: msg })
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
    updateActionState(messageId, actionId, { status: 'cancelled' })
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

    const userMsg: ChatMessage = { id: newId(), role: 'user', text: trimmed }
    const history = messages
      .filter((m) => !m.isError)
      .map((m) => ({ role: m.role, text: m.text }))

    setMessages((prev) => [...prev, userMsg])
    if (!overrideText) setInput('')
    setBusy(true)

    const controller = new AbortController()
    abortRef.current = controller

    try {
      const result = await runAiAgentTurn(latestSettings, history, trimmed, controller.signal)
      setMessages((prev) => [
        ...prev,
        {
          id: newId(),
          role: 'assistant',
          text: result.reply,
          readToolsUsed: result.readToolsUsed,
          proposedActions: result.proposedActions,
        },
      ])
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') {
        setMessages((prev) => [
          ...prev,
          { id: newId(), role: 'assistant', text: 'Request cancelled.', isError: true },
        ])
      } else {
        setMessages((prev) => [
          ...prev,
          { id: newId(), role: 'assistant', text: errorMessage(err), isError: true },
        ])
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

  return (
    <>
      {/* Fixed Bottom-Right Launcher Button */}
      {!open && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          onMouseEnter={() => setLauncherHover(true)}
          onMouseLeave={() => setLauncherHover(false)}
          title="Open HW Buddy AI Assistant (Ctrl+Shift+A)"
          className="group fixed bottom-5 right-5 z-40 inline-flex items-center gap-2.5 rounded-full liquid-glass pl-2.5 pr-4 py-2 text-xs font-semibold text-slate-800 shadow-lg ring-2 ring-orange-400/50 hover:ring-orange-500 hover:shadow-xl transition-all duration-150 active:scale-[0.97]"
        >
          <AiMascot
            mood={configStatus.ok ? (launcherHover ? 'happy' : 'idle') : 'sleeping'}
            size="md"
            waving={configStatus.ok && launcherHover}
            showSparkles={configStatus.ok}
          />
          <div className="flex flex-col items-start leading-tight">
            <span className="text-sm font-bold text-slate-800 group-hover:text-orange-600 transition-colors">
              HW Buddy
            </span>
            <span className="text-[11px] font-medium text-slate-500">
              {configStatus.ok ? 'Online · AI Assistant' : 'Sleeping · Setup Key'}
            </span>
          </div>
          <span
            className={cn(
              'h-2.5 w-2.5 rounded-full ml-0.5',
              configStatus.ok ? 'bg-emerald-500 animate-pulse' : 'bg-amber-400',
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
          'fixed top-3 bottom-3 right-3 z-50 flex w-[430px] max-w-[calc(100vw-24px)] flex-col rounded-2xl liquid-glass overflow-hidden transition-all duration-200',
          open
            ? 'translate-x-0 opacity-100 pointer-events-auto'
            : 'translate-x-[110%] opacity-0 pointer-events-none',
        )}
      >
        {/* Header */}
        <header className="flex items-center justify-between gap-2 px-4 py-2.5 liquid-card-header shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <AiMascot mood={mascotMood} size="sm" />
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-slate-900 leading-tight truncate">HW Buddy · AI Assistant</h2>
              <button
                type="button"
                onClick={openSettings}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 hover:text-primary transition-colors truncate max-w-[210px]"
                title="Click to switch between Gemini & Azure OpenAI in Settings"
              >
                <span
                  className={cn(
                    'h-1.5 w-1.5 rounded-full shrink-0',
                    configStatus.ok ? 'bg-emerald-500' : 'bg-amber-500',
                  )}
                />
                <span className="truncate">{getProviderLabel(settings)}</span>
              </button>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={openSettings}
              className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-200/60 hover:text-slate-800 transition-colors"
              title="AI Settings (Gemini / Azure OpenAI)"
              aria-label="AI Settings"
            >
              <Settings className="h-4 w-4" />
            </button>
            {messages.length > 0 && (
              <button
                type="button"
                onClick={() => setMessages([])}
                className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-200/60 hover:text-red-600 transition-colors"
                title="Clear conversation"
                aria-label="Clear conversation"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-200/60 hover:text-slate-800 transition-colors"
              title="Close (Esc)"
              aria-label="Close AI Assistant"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </header>

        {/* Messages Area */}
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
                <Settings className="h-3.5 w-3.5" /> Configure Gemini / Azure in Settings
              </Button>
            </div>
          )}

          {messages.length === 0 ? (
            <div className="space-y-3 pt-1">
              <div
                className={cn(
                  'flex items-center gap-3.5 rounded-2xl border p-3.5 text-xs transition-colors',
                  configStatus.ok
                    ? 'border-blue-200 bg-blue-50/40 text-slate-600'
                    : 'border-slate-200 bg-slate-50/80 text-slate-600',
                )}
              >
                <button
                  type="button"
                  onClick={() => {
                    if (configStatus.ok) triggerHappy()
                  }}
                  title={configStatus.ok ? 'Click to say hi to HW Buddy!' : 'Add an API key in Settings to wake HW Buddy'}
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
                    {configStatus.ok ? 'Hi! I’m HW Buddy — Awake & Ready!' : 'Zzz… Add an API key to wake me up!'}
                  </div>
                  <p className="text-[11px] leading-relaxed">
                    {configStatus.ok
                      ? 'Ask me to summarize projects & overdue items, or add/update tasks, milestones, deliverables, and quick notes. Every change shows a Confirm / Cancel card first!'
                      : 'Once you add your Gemini (or Azure OpenAI) API key in Settings, I’ll wake up and help you manage your projects, tasks, and milestones.'}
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
                    className="w-full text-left rounded-xl border border-slate-200 bg-white/90 hover:bg-blue-50/70 hover:border-blue-300 px-3 py-2 text-xs text-slate-700 transition-colors disabled:opacity-50"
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
                    <div className="inline-flex items-center gap-1 rounded-full bg-slate-100 border border-slate-200 px-2.5 py-0.5 text-[10px] font-medium text-slate-500">
                      <Database className="h-3 w-3 text-primary" />
                      <span>Checked: {m.readToolsUsed.join(', ')}</span>
                    </div>
                  )}

                  {/* Message bubble */}
                  <div
                    className={cn(
                      'max-w-[92%] rounded-2xl px-3.5 py-2.5 shadow-sm',
                      m.role === 'user'
                        ? 'bg-primary text-white text-xs leading-relaxed rounded-br-md'
                        : m.isError
                          ? 'bg-red-50 border border-red-200 text-red-700 text-xs rounded-bl-md'
                          : 'bg-slate-50 border border-slate-200 rounded-bl-md',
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
            <div className="inline-flex items-center gap-2 rounded-2xl rounded-bl-md bg-slate-50 border border-slate-200 px-3 py-2 text-xs text-slate-500">
              <AiMascot mood="thinking" size="xs" />
              <span>Thinking &amp; checking workspace…</span>
            </div>
          )}
        </div>

        {/* Composer Footer */}
        <footer className="border-t border-slate-200 p-3 shrink-0 bg-white/70">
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
                  ? 'Ask anything or say "Add a task for Project X due Friday"…'
                  : 'Configure Gemini or Azure in Settings first…'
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
                  className="flex h-8 w-8 items-center justify-center rounded-full bg-primary text-white hover:bg-primary-hover shadow-sm disabled:opacity-40 disabled:pointer-events-none"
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
