import type { AiSettings } from './aiSettings'
import { isAiConfigured } from './aiSettings'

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
  /** Preserved when Gemini 2.5+ attaches a thoughtSignature to a functionCall part */
  thoughtSignature?: string
}

export type AiConversationMessage =
  | { role: 'user'; text: string }
  | { role: 'assistant'; text: string; toolCalls?: AiToolCall[] }
  | { role: 'tool'; toolCallId: string; name: string; result: unknown }

export interface AiModelResponse {
  text: string
  toolCalls: AiToolCall[]
}

// ---------- Gemini REST format helpers ----------

function toGeminiSchema(schema: AiToolSchema['parameters']) {
  const properties: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(schema.properties)) {
    properties[k] = {
      type: v.type.toUpperCase(),
      description: v.description,
      ...(v.enum ? { enum: [...v.enum] } : {}),
    }
  }
  return {
    type: 'OBJECT',
    properties,
    ...(schema.required && schema.required.length > 0 ? { required: schema.required } : {}),
  }
}

export function buildGeminiRequestBody(
  systemPrompt: string,
  messages: AiConversationMessage[],
  tools: AiToolSchema[],
) {
  const contents: Array<{ role: 'user' | 'model'; parts: Array<Record<string, unknown>> }> = []

  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]
    if (m.role === 'user') {
      contents.push({ role: 'user', parts: [{ text: m.text }] })
    } else if (m.role === 'assistant') {
      const parts: Array<Record<string, unknown>> = []
      if (m.text) parts.push({ text: m.text })
      if (m.toolCalls && m.toolCalls.length > 0) {
        for (const tc of m.toolCalls) {
          const part: Record<string, unknown> = {
            functionCall: { name: tc.name, args: tc.args ?? {} },
          }
          if (tc.thoughtSignature) {
            part.thoughtSignature = tc.thoughtSignature
          }
          parts.push(part)
        }
      }
      if (parts.length > 0) {
        contents.push({ role: 'model', parts })
      }
    } else if (m.role === 'tool') {
      // Group consecutive tool responses into a single 'user' turn for Gemini
      const parts: Array<Record<string, unknown>> = []
      let j = i
      while (j < messages.length && messages[j].role === 'tool') {
        const tm = messages[j] as Extract<AiConversationMessage, { role: 'tool' }>
        const responseObj =
          tm.result !== null && typeof tm.result === 'object' && !Array.isArray(tm.result)
            ? tm.result
            : { output: tm.result }
        parts.push({
          functionResponse: {
            name: tm.name,
            response: responseObj,
          },
        })
        j++
      }
      i = j - 1
      contents.push({ role: 'user', parts })
    }
  }

  return {
    systemInstruction: { parts: [{ text: systemPrompt }] },
    contents,
    ...(tools.length > 0
      ? {
          tools: [
            {
              functionDeclarations: tools.map((t) => ({
                name: t.name,
                description: t.description,
                parameters: toGeminiSchema(t.parameters),
              })),
            },
          ],
          toolConfig: { functionCallingConfig: { mode: 'AUTO' } },
        }
      : {}),
    generationConfig: {
      temperature: 0.2,
    },
  }
}

export function parseGeminiResponse(data: unknown): AiModelResponse {
  const payload = data as {
    candidates?: Array<{
      content?: {
        parts?: Array<{
          text?: string
          thought?: boolean
          thoughtSignature?: string
          functionCall?: { name?: string; args?: Record<string, unknown> }
        }>
      }
      finishReason?: string
    }>
    error?: { message?: string }
  }

  if (payload?.error?.message) {
    throw new Error(payload.error.message)
  }

  const parts = payload?.candidates?.[0]?.content?.parts ?? []
  const textParts: string[] = []
  const toolCalls: AiToolCall[] = []

  parts.forEach((p, idx) => {
    if (p.thought) return
    if (typeof p.text === 'string' && p.text.trim()) {
      textParts.push(p.text)
    }
    if (p.functionCall?.name) {
      toolCalls.push({
        id: `gemini-call-${Date.now()}-${idx}`,
        name: p.functionCall.name,
        args: (p.functionCall.args && typeof p.functionCall.args === 'object'
          ? p.functionCall.args
          : {}) as Record<string, unknown>,
        ...(p.thoughtSignature ? { thoughtSignature: p.thoughtSignature } : {}),
      })
    }
  })

  return {
    text: textParts.join('\n').trim(),
    toolCalls,
  }
}

// ---------- Azure OpenAI REST format helpers ----------

export function buildAzureEndpointUrl(settings: AiSettings): string {
  const base = settings.azureEndpoint.trim().replace(/\/+$/, '')
  const deployment = encodeURIComponent(settings.azureDeployment.trim())
  const apiVersion = encodeURIComponent(settings.azureApiVersion.trim() || '2024-10-21')
  // Allow user to paste either the resource root OR a full chat/completions URL
  if (/\/chat\/completions(\?|$)/i.test(base)) {
    return base.includes('api-version=') ? base : `${base}${base.includes('?') ? '&' : '?'}api-version=${apiVersion}`
  }
  return `${base}/openai/deployments/${deployment}/chat/completions?api-version=${apiVersion}`
}

export function buildAzureRequestBody(
  systemPrompt: string,
  messages: AiConversationMessage[],
  tools: AiToolSchema[],
) {
  const openAiMessages: Array<Record<string, unknown>> = [{ role: 'system', content: systemPrompt }]

  for (const m of messages) {
    if (m.role === 'user') {
      openAiMessages.push({ role: 'user', content: m.text })
    } else if (m.role === 'assistant') {
      const msg: Record<string, unknown> = {
        role: 'assistant',
        content: m.text || null,
      }
      if (m.toolCalls && m.toolCalls.length > 0) {
        msg.tool_calls = m.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: {
            name: tc.name,
            arguments: JSON.stringify(tc.args ?? {}),
          },
        }))
      }
      openAiMessages.push(msg)
    } else if (m.role === 'tool') {
      openAiMessages.push({
        role: 'tool',
        tool_call_id: m.toolCallId,
        content: JSON.stringify(m.result),
      })
    }
  }

  return {
    messages: openAiMessages,
    temperature: 0.2,
    ...(tools.length > 0
      ? {
          tools: tools.map((t) => ({
            type: 'function',
            function: {
              name: t.name,
              description: t.description,
              parameters: t.parameters,
            },
          })),
          tool_choice: 'auto',
        }
      : {}),
  }
}

export function parseAzureResponse(data: unknown): AiModelResponse {
  const payload = data as {
    choices?: Array<{
      message?: {
        content?: string | null
        tool_calls?: Array<{
          id?: string
          function?: { name?: string; arguments?: string }
        }>
      }
    }>
    error?: { message?: string }
  }

  if (payload?.error?.message) {
    throw new Error(payload.error.message)
  }

  const msg = payload?.choices?.[0]?.message
  const text = (msg?.content ?? '').trim()
  const toolCalls: AiToolCall[] = (msg?.tool_calls ?? [])
    .filter((tc) => !!tc.function?.name)
    .map((tc, idx) => {
      let parsedArgs: Record<string, unknown> = {}
      if (tc.function?.arguments) {
        try {
          const parsed = JSON.parse(tc.function.arguments)
          if (parsed && typeof parsed === 'object') parsedArgs = parsed as Record<string, unknown>
        } catch {
          parsedArgs = {}
        }
      }
      return {
        id: tc.id || `azure-call-${Date.now()}-${idx}`,
        name: tc.function!.name!,
        args: parsedArgs,
      }
    })

  return { text, toolCalls }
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
  provider: 'gemini' | 'azure',
  signal?: AbortSignal,
): Promise<unknown> {
  if (useProxy) {
    const proxied = await sendViaProxy(url, headers, body, signal)
    if (proxied.handled) {
      if (!proxied.ok) {
        const msg = extractErrorMessage(proxied.data, proxied.rawText, proxied.status)
        throw new Error(msg)
      }
      return proxied.data
    }
  }

  // Fallback to direct browser fetch
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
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
    if (err instanceof TypeError && provider === 'azure') {
      throw new Error(
        'Could not reach Azure OpenAI directly from the browser (likely CORS or corporate proxy). Run "node server.mjs" (or start-app.bat) so requests route through the local proxy.',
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
  if (rawText) return `AI API error (${status}): ${rawText.slice(0, 220)}`
  return `AI API request failed with HTTP ${status}.`
}

// ---------- Unified Public API ----------

export async function callAiModel(
  settings: AiSettings,
  systemPrompt: string,
  messages: AiConversationMessage[],
  tools: AiToolSchema[],
  signal?: AbortSignal,
): Promise<AiModelResponse> {
  const check = isAiConfigured(settings)
  if (!check.ok) {
    throw new Error(check.reason || 'AI provider is not configured.')
  }

  if (settings.provider === 'gemini') {
    const apiKey = settings.geminiApiKey.trim()
    const model = encodeURIComponent(settings.geminiModel.trim() || 'gemini-3.5-flash-lite')
    // Google AI Studio issues both modern "AQ." keys and legacy "AIza..." keys for the Gemini Developer API (free tier)
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`
    const headers = { 'x-goog-api-key': apiKey }
    const body = buildGeminiRequestBody(systemPrompt, messages, tools)
    const data = await sendRequest(url, headers, body, settings.useProxy, 'gemini', signal)
    return parseGeminiResponse(data)
  }

  // Microsoft Azure OpenAI
  const url = buildAzureEndpointUrl(settings)
  const headers = { 'api-key': settings.azureApiKey.trim() }
  const body = buildAzureRequestBody(systemPrompt, messages, tools)
  const data = await sendRequest(url, headers, body, settings.useProxy, 'azure', signal)
  return parseAzureResponse(data)
}

export async function testAiConnection(settings: AiSettings): Promise<string> {
  const response = await callAiModel(
    settings,
    'You are a connectivity test responder. Reply with "OK" and your model name in one short sentence.',
    [{ role: 'user', text: 'Ping' }],
    [],
  )
  return response.text || 'Connected successfully!'
}
