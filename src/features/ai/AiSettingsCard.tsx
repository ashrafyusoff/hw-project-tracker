import { useEffect, useState } from 'react'
import { Check, Eye, EyeOff, Loader2, PlugZap, ShieldCheck, Trash2 } from 'lucide-react'
import { Badge, Button, Card, Field, Input, Select } from '@/components/ui'
import { AiMascot } from './AiMascot'
import {
  AI_SETTINGS_EVENT,
  CLAUDE_MODEL_OPTIONS,
  isAiConfigured,
  loadAiSettings,
  saveAiSettings,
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
    notify('Claude AI Assistant settings saved.', 'ok')
  }

  function handleClearKey() {
    const cleared: AiSettings = {
      ...form,
      claudeApiKey: '',
    }
    setForm(cleared)
    saveAiSettings(cleared)
    setTestResult(null)
    notify('Saved Claude API key cleared from this browser.', 'info')
  }

  async function handleTest() {
    saveAiSettings(form)
    setTesting(true)
    setTestResult(null)
    try {
      const reply = await testAiConnection(form)
      setTestResult({ ok: true, text: reply })
      notify('Claude connection succeeded!', 'ok')
    } catch (err) {
      const msg = errorMessage(err)
      setTestResult({ ok: false, text: msg })
      notify(msg, 'err')
    } finally {
      setTesting(false)
    }
  }

  const presetValues = CLAUDE_MODEL_OPTIONS.map((o) => o.value) as readonly string[]
  const isCustomClaudeModel = !presetValues.includes(form.claudeModel)

  return (
    <Card
      title="AI Assistant (Anthropic Claude)"
      action={
        <div className="flex items-center gap-2">
          <Badge color={configStatus.ok ? 'green' : 'amber'}>
            {configStatus.ok ? 'Claude Ready' : 'Not Configured'}
          </Badge>
          <AiMascot mood={configStatus.ok ? 'idle' : 'sleeping'} size="xs" />
        </div>
      }
    >
      <div className="space-y-3">
        <p className="text-xs text-slate-500">
          Configure <b>G-Bot</b> using your <b>Anthropic Claude</b> API key. G-Bot has full control over projects,
          deliverables, tasks, milestones, suppliers, commercial records, quick notes, navigation, and workspace
          preferences. Your API key is stored locally in this browser only.
        </p>

        {/* Claude Configuration Fields */}
        <div className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/60 p-3">
          <div className="flex items-start gap-2 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-2 text-[11px] text-blue-900">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0 mt-0.5" />
            <span>
              Create or manage your Claude API key at{' '}
              <a
                href="https://console.anthropic.com/settings/keys"
                target="_blank"
                rel="noreferrer"
                className="underline font-semibold hover:text-primary"
              >
                console.anthropic.com/settings/keys
              </a>{' '}
              (keys start with <code>sk-ant-</code>).
            </span>
          </div>

          <div className="grid sm:grid-cols-2 gap-2.5">
            <Field label="Claude API Key" required>
              <div className="relative">
                <Input
                  type={showKey ? 'text' : 'password'}
                  value={form.claudeApiKey}
                  onChange={(e) => update('claudeApiKey', e.target.value)}
                  placeholder="sk-ant-api03-..."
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

            <Field label="Claude Model">
              <Select
                value={isCustomClaudeModel ? '__custom__' : form.claudeModel}
                onChange={(e) => {
                  if (e.target.value === '__custom__') update('claudeModel', '')
                  else update('claudeModel', e.target.value)
                }}
                options={[
                  ...CLAUDE_MODEL_OPTIONS,
                  { value: '__custom__', label: 'Custom model ID…' },
                ]}
              />
            </Field>
          </div>

          {isCustomClaudeModel && (
            <Field label="Custom Claude Model ID">
              <Input
                value={form.claudeModel}
                onChange={(e) => update('claudeModel', e.target.value)}
                placeholder="e.g. claude-sonnet-4-6"
              />
            </Field>
          )}
        </div>

        {/* Full Control & Proxy Options */}
        <div className="space-y-1.5">
          <label className="flex items-center gap-2 text-xs text-slate-600 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={form.fullControl}
              onChange={(e) => update('fullControl', e.target.checked)}
              className="rounded border-slate-300 text-primary focus:ring-primary/30"
            />
            <span>
              <b>Full Website Control (Auto-Execute)</b> — allow G-Bot to create, update, reschedule, archive, delete,
              navigate pages, and change preferences immediately without waiting for confirmation (press{' '}
              <code>Ctrl+Z</code> anytime to undo).
            </span>
          </label>

          <label className="flex items-center gap-2 text-xs text-slate-600 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={form.useProxy}
              onChange={(e) => update('useProxy', e.target.checked)}
              className="rounded border-slate-300 text-primary focus:ring-primary/30"
            />
            <span>
              Route via local proxy (<code>/api/ai/chat</code>) when running <code>server.mjs</code> — avoids browser
              CORS issues (auto-falls back to direct Anthropic API calls in dev mode).
            </span>
          </label>
        </div>

        {/* Actions */}
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="primary" onClick={handleSave}>
            <Check className="h-3.5 w-3.5" /> Save Claude Settings
          </Button>
          <Button onClick={() => void handleTest()} disabled={testing || !configStatus.ok}>
            {testing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <PlugZap className="h-3.5 w-3.5" />}
            {testing ? 'Testing…' : 'Test Connection'}
          </Button>
          <Button onClick={handleClearKey} disabled={!form.claudeApiKey}>
            <Trash2 className="h-3.5 w-3.5 text-red-500" /> Clear Saved Key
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
