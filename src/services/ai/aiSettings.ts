export type AiProviderId = 'claude'

export interface AiSettings {
  provider: AiProviderId
  // Anthropic Claude (optional browser override if server .env ANTHROPIC_API_KEY is set)
  claudeApiKey: string
  claudeModel: string
  // Full Control mode: execute AI actions immediately across the website (Ctrl+Z to undo)
  fullControl: boolean
  // Route through local /api/ai/chat proxy when running server.mjs (avoids browser CORS & supports .env key)
  useProxy: boolean
}

export interface ServerAiStatus {
  hasServerKey: boolean
  defaultModel: string | null
}

export const AI_SETTINGS_STORAGE_KEY = 'npi.ai.settings'
export const AI_SETTINGS_EVENT = 'npi-ai-settings-sync'
export const AI_SERVER_STATUS_EVENT = 'npi-ai-server-status-sync'

export const CLAUDE_MODEL_OPTIONS = [
  { value: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6 (Recommended · Balanced)' },
  { value: 'claude-opus-4-6', label: 'Claude Opus 4.6 (Most Capable)' },
  { value: 'claude-haiku-4-5', label: 'Claude Haiku 4.5 (Fastest · Low Cost)' },
] as const

export const DEFAULT_AI_SETTINGS: AiSettings = {
  provider: 'claude',
  claudeApiKey: '',
  claudeModel: 'claude-sonnet-4-6',
  fullControl: true,
  useProxy: true,
}

let cachedServerStatus: ServerAiStatus = {
  hasServerKey: false,
  defaultModel: null,
}

export function getCachedServerAiStatus(): ServerAiStatus {
  return cachedServerStatus
}

export function setCachedServerAiStatus(next: ServerAiStatus): void {
  cachedServerStatus = {
    hasServerKey: Boolean(next.hasServerKey),
    defaultModel: typeof next.defaultModel === 'string' && next.defaultModel.trim() ? next.defaultModel.trim() : null,
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(AI_SERVER_STATUS_EVENT))
  }
}

export async function fetchServerAiStatus(): Promise<ServerAiStatus> {
  if (typeof window === 'undefined' || typeof fetch === 'undefined') {
    return cachedServerStatus
  }
  try {
    const res = await fetch('/api/ai/status', { cache: 'no-store' })
    if (!res.ok) return cachedServerStatus
    const contentType = res.headers.get('content-type') || ''
    if (!contentType.includes('application/json')) return cachedServerStatus
    const data = (await res.json()) as Partial<ServerAiStatus>
    const status: ServerAiStatus = {
      hasServerKey: Boolean(data?.hasServerKey),
      defaultModel:
        typeof data?.defaultModel === 'string' && data.defaultModel.trim() ? data.defaultModel.trim() : null,
    }
    setCachedServerAiStatus(status)
    return status
  } catch {
    return cachedServerStatus
  }
}

export function loadAiSettings(): AiSettings {
  if (typeof window === 'undefined') return { ...DEFAULT_AI_SETTINGS }
  try {
    const raw = window.localStorage.getItem(AI_SETTINGS_STORAGE_KEY)
    if (!raw) return { ...DEFAULT_AI_SETTINGS }
    const parsed = JSON.parse(raw) as Partial<AiSettings>
    return {
      provider: 'claude',
      claudeApiKey: typeof parsed.claudeApiKey === 'string' ? parsed.claudeApiKey : '',
      claudeModel:
        typeof parsed.claudeModel === 'string' && parsed.claudeModel.trim()
          ? parsed.claudeModel.trim()
          : DEFAULT_AI_SETTINGS.claudeModel,
      fullControl: typeof parsed.fullControl === 'boolean' ? parsed.fullControl : true,
      useProxy: typeof parsed.useProxy === 'boolean' ? parsed.useProxy : true,
    }
  } catch {
    return { ...DEFAULT_AI_SETTINGS }
  }
}

export function saveAiSettings(next: AiSettings): void {
  if (typeof window === 'undefined') return
  const normalized: AiSettings = {
    ...DEFAULT_AI_SETTINGS,
    ...next,
    provider: 'claude',
  }
  window.localStorage.setItem(AI_SETTINGS_STORAGE_KEY, JSON.stringify(normalized))
  window.dispatchEvent(new Event(AI_SETTINGS_EVENT))
}

export function getEffectiveClaudeModel(
  settings: AiSettings,
  serverStatus: ServerAiStatus = cachedServerStatus,
): string {
  const browserModel = settings.claudeModel.trim()
  if (browserModel && browserModel !== DEFAULT_AI_SETTINGS.claudeModel) {
    return browserModel
  }
  if (serverStatus.defaultModel) {
    return serverStatus.defaultModel
  }
  return browserModel || DEFAULT_AI_SETTINGS.claudeModel
}

export function isAiConfigured(
  settings: AiSettings,
  serverStatus: ServerAiStatus = cachedServerStatus,
): { ok: boolean; source?: 'browser' | 'server'; reason?: string } {
  const hasBrowserKey = Boolean(settings.claudeApiKey.trim())
  const hasServerKey = Boolean(settings.useProxy && serverStatus.hasServerKey)

  if (!hasBrowserKey && !hasServerKey) {
    return {
      ok: false,
      reason: 'Add your Anthropic Claude API key in Settings (or set ANTHROPIC_API_KEY in .env) to start.',
    }
  }
  if (!getEffectiveClaudeModel(settings, serverStatus)) {
    return { ok: false, reason: 'Select or enter a Claude model in Settings.' }
  }
  return {
    ok: true,
    source: hasBrowserKey ? 'browser' : 'server',
  }
}

export function getProviderLabel(
  settings: AiSettings,
  serverStatus: ServerAiStatus = cachedServerStatus,
): string {
  const model = getEffectiveClaudeModel(settings, serverStatus)
  return `Claude · ${model}`
}
