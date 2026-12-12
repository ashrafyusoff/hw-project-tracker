import { useEffect, useState } from 'react'
import { Bot, Check, Eye, EyeOff, Loader2, PlugZap, ShieldAlert, Trash2 } from 'lucide-react'
import { Badge, Button, Card, Field, Input, Select } from '@/components/ui'
import { AiMascot } from './AiMascot'
import {
  AI_SETTINGS_EVENT,
  DEFAULT_AI_SETTINGS,
  GEMINI_MODEL_OPTIONS,
  isAiConfigured,
  loadAiSettings,
  saveAiSettings,
  type AiProviderId,
  type AiSettings,
} from '@/services/ai/aiSettings'
import { testAiConnection } from '@/services/ai/aiProvider'
import { notify } from '@/services/toastService'
import { errorMessage } from '@/utils/validation'

export function AiSettingsCard() {
  const [form, setForm] = useState<AiSettings>(() => loadAiSettings())
  const [showKey, setShowKey] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    const sync = () => setForm(loadAiSettings())
    window.addEventListener(AI_SETTINGS_EVENT, sync)
    return () => window.removeEventListener(AI_SETTINGS_EVENT, sync)
  }, [])

  const configStatus = isAiConfigured(form)

  function update<K extends keyof AiSettings>(key: K, value: AiSettings[K]) {
    setForm((prev) => ({ ...prev, [key]: value }))
    setTestResult(null)
  }

  function handleSave() {
    saveAiSettings(form)
    notify(
      `AI Assistant saved (${form.provider === 'azure' ? 'Microsoft Azure OpenAI' : 'Google Gemini'}).`,
      'ok',
    )
  }

  function handleClearKeys() {
    const cleared: AiSettings = {
      ...form,
      geminiApiKey: '',
      azureApiKey: '',
    }
    setForm(cleared)
    saveAiSettings(cleared)
    setTestResult(null)
    notify('Saved AI API keys cleared from this browser.', 'info')
  }

  async function handleTest() {
    saveAiSettings(form)
    setTesting(true)
    setTestResult(null)
    try {
      const reply = await testAiConnection(form)
      setTestResult({ ok: true, text: reply })
      notify('AI connection succeeded!', 'ok')
    } catch (err) {
      const msg = errorMessage(err)
      setTestResult({ ok: false, text: msg })
      notify(msg, 'err')
    } finally {
      setTesting(false)
    }
  }

  const providerButtons: Array<{ id: AiProviderId; label: string; sub: string }> = [
    { id: 'gemini', label: 'Google Gemini', sub: 'Trial / Personal' },
    { id: 'azure', label: 'Microsoft Azure OpenAI', sub: 'Company Standard' },
  ]

  const presetValues = GEMINI_MODEL_OPTIONS.map((o) => o.value) as readonly string[]
  const isCustomGeminiModel = !presetValues.includes(form.geminiModel)

  return (
    <Card
      title="AI Assistant (Gemini Trial / Azure OpenAI)"
      action={
        <div className="flex items-center gap-2">
          <Badge color={configStatus.ok ? 'green' : 'amber'}>
            {configStatus.ok ? (form.provider === 'azure' ? 'Azure Ready' : 'Gemini Ready') : 'Not Configured'}
          </Badge>
          <AiMascot mood={configStatus.ok ? 'idle' : 'sleeping'} size="xs" />
        </div>
      }
    >
      <div className="space-y-3">
        <p className="text-xs text-slate-500">
          Configure the built-in AI Assistant drawer. Start with <b>Google Gemini</b> for trials, then switch to{' '}
          <b>Microsoft Azure OpenAI</b> once IT approves your deployment — no code changes required. Keys are stored
          locally in this browser only.
        </p>

        {/* Provider Switcher */}
        <div className="grid sm:grid-cols-2 gap-2">
          {providerButtons.map((p) => {
            const active = form.provider === p.id
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => update('provider', p.id)}
                className={`flex items-center justify-between rounded-xl border px-3 py-2.5 text-left transition-all ${
                  active
                    ? 'border-blue-400 bg-blue-50 ring-1 ring-blue-400/40'
                    : 'border-slate-200 bg-slate-50 hover:bg-slate-100'
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <Bot className={`h-4 w-4 shrink-0 ${active ? 'text-primary' : 'text-slate-400'}`} />
                  <div className="min-w-0">
                    <div className={`text-xs font-semibold truncate ${active ? 'text-blue-900' : 'text-slate-800'}`}>
                      {p.label}
                    </div>
                    <div className={`text-[11px] truncate ${active ? 'text-blue-700' : 'text-slate-500'}`}>
                      {p.sub}
                    </div>
                  </div>
                </div>
                {active && <Check className="h-4 w-4 text-primary shrink-0" />}
              </button>
            )
          })}
        </div>

        {/* Provider-specific fields */}
        {form.provider === 'gemini' ? (
          <div className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/60 p-3">
            <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] text-amber-900">
              <ShieldAlert className="h-3.5 w-3.5 shrink-0 mt-0.5" />
              <span>
                <b>Free Tier tip:</b> Create a free key at{' '}
                <a
                  href="https://aistudio.google.com/apikey"
                  target="_blank"
                  rel="noreferrer"
                  className="underline font-semibold hover:text-primary"
                >
                  aistudio.google.com/apikey
                </a>{' '}
                (works with both modern <b>AQ.</b> and legacy <b>AIzaSy...</b> keys — no billing required). Use sample
                data during trials, then switch to Azure OpenAI for real NPI data.
              </span>
            </div>

            <div className="grid sm:grid-cols-2 gap-2.5">
              <Field label="Gemini API Key" required>
                <div className="relative">
                  <Input
                    type={showKey ? 'text' : 'password'}
                    value={form.geminiApiKey}
                    onChange={(e) => update('geminiApiKey', e.target.value)}
                    placeholder="AIzaSy... or AQ...."
                    className="pr-9"
                  />
                  <button
                    type="button"
                    onClick={() => setShowKey((s) => !s)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                    aria-label={showKey ? 'Hide API key' : 'Show API key'}
                  >
                    {showKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                </div>
              </Field>

              <Field label="Gemini Model">
                <Select
                  value={isCustomGeminiModel ? '__custom__' : form.geminiModel}
                  onChange={(e) => {
                    if (e.target.value === '__custom__') update('geminiModel', '')
                    else update('geminiModel', e.target.value)
                  }}
                  options={[
                    ...GEMINI_MODEL_OPTIONS,
                    { value: '__custom__', label: 'Custom model ID…' },
                  ]}
                />
              </Field>
            </div>

            {isCustomGeminiModel && (
              <Field label="Custom Gemini Model ID">
                <Input
                  value={form.geminiModel}
                  onChange={(e) => update('geminiModel', e.target.value)}
                  placeholder="e.g. gemini-3.5-flash-lite"
                />
              </Field>
            )}
          </div>
        ) : (
          <div className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/60 p-3">
            <div className="rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-2 text-[11px] text-blue-900">
              <b>Azure OpenAI / AI Foundry:</b> Enter the Endpoint URL, Deployment Name, API Version, and API Key
              provided by your IT team. Uses the standard OpenAI tool-calling API.
            </div>

            <div className="grid sm:grid-cols-2 gap-2.5">
              <Field label="Azure Endpoint URL" required>
                <Input
                  value={form.azureEndpoint}
                  onChange={(e) => update('azureEndpoint', e.target.value)}
                  placeholder="https://your-company-ai.openai.azure.com"
                />
              </Field>
              <Field label="Deployment Name" required>
                <Input
                  value={form.azureDeployment}
                  onChange={(e) => update('azureDeployment', e.target.value)}
                  placeholder="e.g. gpt-4o-mini or gpt-4o"
                />
              </Field>
              <Field label="API Version">
                <Input
                  value={form.azureApiVersion}
                  onChange={(e) => update('azureApiVersion', e.target.value)}
                  placeholder={DEFAULT_AI_SETTINGS.azureApiVersion}
                />
              </Field>
              <Field label="Azure API Key" required>
                <div className="relative">
                  <Input
                    type={showKey ? 'text' : 'password'}
                    value={form.azureApiKey}
                    onChange={(e) => update('azureApiKey', e.target.value)}
                    placeholder="Paste Azure OpenAI API key"
                    className="pr-9"
                  />
                  <button
                    type="button"
                    onClick={() => setShowKey((s) => !s)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                    aria-label={showKey ? 'Hide API key' : 'Show API key'}
                  >
                    {showKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                </div>
              </Field>
            </div>
          </div>
        )}

        {/* Proxy option */}
        <label className="flex items-center gap-2 text-xs text-slate-600 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={form.useProxy}
            onChange={(e) => update('useProxy', e.target.checked)}
            className="rounded border-slate-300 text-primary focus:ring-primary/30"
          />
          <span>
            Route via local proxy (<code>/api/ai/chat</code>) when running <code>server.mjs</code> — avoids CORS issues
            with Azure OpenAI (auto-falls back to direct calls for Gemini dev trials).
          </span>
        </label>

        {/* Actions */}
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="primary" onClick={handleSave}>
            <Check className="h-3.5 w-3.5" /> Save AI Settings
          </Button>
          <Button onClick={() => void handleTest()} disabled={testing || !configStatus.ok}>
            {testing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <PlugZap className="h-3.5 w-3.5" />}
            {testing ? 'Testing…' : 'Test Connection'}
          </Button>
          <Button
            onClick={handleClearKeys}
            disabled={!form.geminiApiKey && !form.azureApiKey}
          >
            <Trash2 className="h-3.5 w-3.5 text-red-500" /> Clear Saved Keys
          </Button>
        </div>

        {testResult && (
          <div
            className={`rounded-xl border px-3 py-2 text-xs ${
              testResult.ok
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border-red-200 bg-red-50 text-red-700'
            }`}
          >
            <b>{testResult.ok ? 'Connection OK:' : 'Connection Failed:'}</b> {testResult.text}
          </div>
        )}
      </div>
    </Card>
  )
}
