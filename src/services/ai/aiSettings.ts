export type AiProviderId = 'gemini' | 'azure'

export interface AiSettings {
  provider: AiProviderId
  // Google Gemini (Trial)
  geminiApiKey: string
  geminiModel: string
  // Microsoft Azure OpenAI (Company Standard)
  azureEndpoint: string
  azureDeployment: string
  azureApiVersion: string
  azureApiKey: string
  // Route through local /api/ai/chat proxy when available (recommended for Azure CORS)
  useProxy: boolean
}

export const AI_SETTINGS_STORAGE_KEY = 'npi.ai.settings'
export const AI_SETTINGS_EVENT = 'npi-ai-settings-sync'

export const GEMINI_MODEL_OPTIONS = [
  { value: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite (Free Tier · Recommended)' },
  { value: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash (Higher Reasoning)' },
] as const

const DEPRECATED_GEMINI_MODELS = new Set(['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash'])

export const DEFAULT_AI_SETTINGS: AiSettings = {
  provider: 'gemini',
  geminiApiKey: '',
  geminiModel: 'gemini-3.5-flash-lite',
  azureEndpoint: '',
  azureDeployment: '',
  azureApiVersion: '2024-10-21',
  azureApiKey: '',
  useProxy: true,
}

export function loadAiSettings(): AiSettings {
  if (typeof window === 'undefined') return { ...DEFAULT_AI_SETTINGS }
  try {
    const raw = window.localStorage.getItem(AI_SETTINGS_STORAGE_KEY)
    if (!raw) return { ...DEFAULT_AI_SETTINGS }
    const parsed = JSON.parse(raw) as Partial<AiSettings>
    const model =
      !parsed.geminiModel || DEPRECATED_GEMINI_MODELS.has(parsed.geminiModel)
        ? DEFAULT_AI_SETTINGS.geminiModel
        : parsed.geminiModel
    return {
      ...DEFAULT_AI_SETTINGS,
      ...parsed,
      geminiModel: model,
      provider: parsed.provider === 'azure' ? 'azure' : 'gemini',
    }
  } catch {
    return { ...DEFAULT_AI_SETTINGS }
  }
}

export function saveAiSettings(next: AiSettings): void {
  if (typeof window === 'undefined') return
  window.localStorage.setItem(AI_SETTINGS_STORAGE_KEY, JSON.stringify(next))
  window.dispatchEvent(new Event(AI_SETTINGS_EVENT))
}

export function isAiConfigured(settings: AiSettings): { ok: boolean; reason?: string } {
  if (settings.provider === 'gemini') {
    if (!settings.geminiApiKey.trim()) {
      return { ok: false, reason: 'Add your Google Gemini API key in Settings to start.' }
    }
    if (!settings.geminiModel.trim()) {
      return { ok: false, reason: 'Select a Gemini model in Settings.' }
    }
    return { ok: true }
  }
  if (!settings.azureEndpoint.trim()) {
    return { ok: false, reason: 'Enter your Azure OpenAI Endpoint URL in Settings.' }
  }
  if (!settings.azureDeployment.trim()) {
    return { ok: false, reason: 'Enter your Azure OpenAI Deployment Name in Settings.' }
  }
  if (!settings.azureApiKey.trim()) {
    return { ok: false, reason: 'Enter your Azure OpenAI API Key in Settings.' }
  }
  return { ok: true }
}

export function getProviderLabel(settings: AiSettings): string {
  if (settings.provider === 'azure') {
    return settings.azureDeployment ? `Azure · ${settings.azureDeployment}` : 'Azure OpenAI'
  }
  return `Gemini · ${settings.geminiModel || 'gemini-3.5-flash-lite'}`
}
