import type { AiSettings, ServerAiStatus } from './aiSettings'
import {
  DEFAULT_AI_SETTINGS,
  getCachedServerAiStatus,
  getEffectiveClaudeModel,
  isAiConfigured,
} from './aiSettings'

export interface AiToolSchema {
  name: string
  description: string
  parameters: {
    type: 'object'
    properties: Record<
      string,
      {
        type: 'string' | 'number' | 'boolean'
        description: string
        enum?: readonly string[]
      }
    >
    required?: string[]
  }
}

export interface AiToolCall {
  id: string
  name: string
  args: Record<string, unknown>
}

export type AiConversationMessage =
  | { role: 'user'; text: string }
  | { role: 'assistant'; text: string; toolCalls?: AiToolCall[] }
  | { role: 'tool'; toolCallId: string; name: string; result: unknown }

export interface AiModelResponse {
  text: string
  toolCalls: AiToolCall[]
}

export const ANTHROPIC_API_URL = 'https://api.anthropic.com/v1/messages'
export const ANTHROPIC_API_VERSION = '2023-06-01'

// ---------- Anthropic Claude Messages API helpers ----------

export function buildClaudeRequestBody(
  model: string,
  systemPrompt: string,
  messages: AiConversationMessage[],
  tools: AiToolSchema[],
) {
  const claudeMessages: Array<{
    role: 'user' | 'assistant'
    content: string | Array<Record<string, unknown>>
  }> = []

  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]
    if (m.role === 'user') {
      claudeMessages.push({ role: 'user', content: m.text })
    } else if (m.role === 'assistant') {
      const blocks: Array<Record<string, unknown>> = []
      if (m.text && m.text.trim()) {
        blocks.push({ type: 'text', text: m.text })
      }
      if (m.toolCalls && m.toolCalls.length > 0) {
        for (const tc of m.toolCalls) {
          blocks.push({
            type: 'tool_use',
            id: tc.id,
            name: tc.name,
            input: tc.args ?? {},
          })
        }
      }
      if (blocks.length > 0) {
        claudeMessages.push({ role: 'assistant', content: blocks })
      }
    } else if (m.role === 'tool') {
      // Group consecutive tool_result blocks into a single 'user' message as required by Anthropic
      const blocks: Array<Record<string, unknown>> = []
      let j = i
      while (j < messages.length && messages[j].role === 'tool') {
        const tm = messages[j] as Extract<AiConversationMessage, { role: 'tool' }>
        blocks.push({
          type: 'tool_result',
          tool_use_id: tm.toolCallId,
          content: typeof tm.result === 'string' ? tm.result : JSON.stringify(tm.result),
        })
        j++
      }
      i = j - 1
      claudeMessages.push({ role: 'user', content: blocks })
    }
  }

  return {
    model: model.trim() || DEFAULT_AI_SETTINGS.claudeModel,
    max_tokens: 4096,
    temperature: 0.2,
    system: systemPrompt,
    messages: claudeMessages,
    ...(tools.length > 0
      ? {
          tools: tools.map((t) => ({
            name: t.name,
            description: t.description,
            input_schema: t.parameters,
          })),
        }
      : {}),
  }
}

export function parseClaudeResponse(data: unknown): AiModelResponse {
  const payload = data as {
    content?: Array<{
      type?: string
      text?: string
      id?: string
      name?: string
      input?: Record<string, unknown>
    }>
    error?: { message?: string }
  }

  if (payload?.error?.message) {
    throw new Error(payload.error.message)
  }

  const blocks = payload?.content ?? []
  const textParts: string[] = []
  const toolCalls: AiToolCall[] = []

  blocks.forEach((b, idx) => {
    if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
      textParts.push(b.text)
    } else if (b.type === 'tool_use' && b.name) {
      toolCalls.push({
        id: b.id || `claude-call-${Date.now()}-${idx}`,
        name: b.name,
        args: (b.input && typeof b.input === 'object' ? b.input : {}) as Record<string, unknown>,
      })
    }
  })

  return {
    text: textParts.join('\n').trim(),
    toolCalls,
  }
}

// ---------- Transport (Proxy-first with direct fallback) ----------

async function sendViaProxy(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  signal?: AbortSignal,
): Promise<{ handled: boolean; ok: boolean; status: number; data: unknown; rawText: string }> {
  try {
    const res = await fetch('/api/ai/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, headers, body }),
      signal,
    })
    // 404/500/502/503/504 without JSON from Vite dev server means local server.mjs proxy isn't running — allow fallback
    if (res.status === 404 || res.status === 500 || res.status === 502 || res.status === 503 || res.status === 504) {
      const contentType = res.headers.get('content-type') || ''
      if (!contentType.includes('application/json')) {
        return { handled: false, ok: false, status: res.status, data: null, rawText: '' }
      }
    }
    const rawText = await res.text()
    let data: unknown = null
    try {
      data = JSON.parse(rawText)
    } catch {
      data = null
    }
    return { handled: true, ok: res.ok, status: res.status, data, rawText }
  } catch (err) {
    if (signal?.aborted) throw err
    return { handled: false, ok: false, status: 0, data: null, rawText: '' }
  }
}

async function sendRequest(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  useProxy: boolean,
  requireProxy: boolean,
  signal?: AbortSignal,
): Promise<unknown> {
  if (useProxy || requireProxy) {
    const proxied = await sendViaProxy(url, headers, body, signal)
    if (proxied.handled) {
      if (!proxied.ok) {
        const msg = extractErrorMessage(proxied.data, proxied.rawText, proxied.status)
        throw new Error(msg)
      }
      return proxied.data
    }
    if (requireProxy) {
      throw new Error(
        'Could not reach local /api/ai/chat proxy for the server .env Claude API key. Make sure "node server.mjs" (or start-app.bat) is running.',
      )
    }
  }

  // Fallback to direct browser fetch (Anthropic supports CORS when this header is sent)
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'anthropic-dangerous-direct-browser-access': 'true',
        ...headers,
      },
      body: JSON.stringify(body),
      signal,
    })
    const rawText = await res.text()
    let data: unknown = null
    try {
      data = JSON.parse(rawText)
    } catch {
      data = null
    }
    if (!res.ok) {
      throw new Error(extractErrorMessage(data, rawText, res.status))
    }
    return data
  } catch (err) {
    if (signal?.aborted) throw err
    if (err instanceof TypeError) {
      throw new Error(
        'Could not reach Anthropic Claude API from the browser (network/CORS error). Make sure "node server.mjs" (or start-app.bat) is running so requests route through the local proxy.',
      )
    }
    throw err
  }
}

function extractErrorMessage(data: unknown, rawText: string, status: number): string {
  const obj = data as { error?: { message?: string } | string; message?: string } | null
  if (typeof obj?.error === 'string' && obj.error) return obj.error
  if (typeof obj?.error === 'object' && obj?.error?.message) return obj.error.message
  if (obj?.message) return obj.message
  if (rawText) return `Claude API error (${status}): ${rawText.slice(0, 220)}`
  return `Claude API request failed with HTTP ${status}.`
}

// ---------- Unified Public API ----------

export async function callAiModel(
  settings: AiSettings,
  systemPrompt: string,
  messages: AiConversationMessage[],
  tools: AiToolSchema[],
  signal?: AbortSignal,
  serverStatus: ServerAiStatus = getCachedServerAiStatus(),
): Promise<AiModelResponse> {
  const check = isAiConfigured(settings, serverStatus)
  if (!check.ok) {
    throw new Error(check.reason || 'Claude API is not configured.')
  }

  const useServerKey = check.source === 'server'
  const headers: Record<string, string> = {
    'anthropic-version': ANTHROPIC_API_VERSION,
  }
  if (!useServerKey) {
    headers['x-api-key'] = settings.claudeApiKey.trim()
  }

  const model = getEffectiveClaudeModel(settings, serverStatus)
  const body = buildClaudeRequestBody(model, systemPrompt, messages, tools)
  const data = await sendRequest(ANTHROPIC_API_URL, headers, body, settings.useProxy, useServerKey, signal)
  return parseClaudeResponse(data)
}

export async function testAiConnection(
  settings: AiSettings,
  serverStatus: ServerAiStatus = getCachedServerAiStatus(),
): Promise<string> {
  const response = await callAiModel(
    settings,
    'You are a connectivity test responder. Reply with "OK" and your model name in one short sentence.',
    [{ role: 'user', text: 'Ping' }],
    [],
    undefined,
    serverStatus,
  )
  return response.text || 'Connected to Claude successfully!'
}
