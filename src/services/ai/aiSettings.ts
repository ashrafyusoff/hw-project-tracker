export type AiProviderId = 'claude'

export interface AiSettings {
  provider: AiProviderId
  // Anthropic Claude
  claudeApiKey: string
  claudeModel: string
  // Full Control mode: execute AI actions immediately across the website (Ctrl+Z to undo)
  fullControl: boolean
  // Route through local /api/ai/chat proxy when running server.mjs (avoids browser CORS)
  useProxy: boolean
}

export const AI_SETTINGS_STORAGE_KEY = 'npi.ai.settings'
export const AI_SETTINGS_EVENT = 'npi-ai-settings-sync'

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

export function isAiConfigured(settings: AiSettings): { ok: boolean; reason?: string } {
  if (!settings.claudeApiKey.trim()) {
    return { ok: false, reason: 'Add your Anthropic Claude API key in Settings to start.' }
  }
  if (!settings.claudeModel.trim()) {
    return { ok: false, reason: 'Select or enter a Claude model in Settings.' }
  }
  return { ok: true }
}

export function getProviderLabel(settings: AiSettings): string {
  return `Claude · ${settings.claudeModel || DEFAULT_AI_SETTINGS.claudeModel}`
}
