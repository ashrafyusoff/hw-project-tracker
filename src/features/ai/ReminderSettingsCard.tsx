import { useEffect, useState } from 'react'
import {
  Bell,
  BellRing,
  Check,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  Loader2,
  Mail,
  Send,
  Server,
  Webhook,
} from 'lucide-react'
import { Badge, Button, Card, Field, Input } from '@/components/ui'
import {
  buildDailyBriefing,
  buildMailtoDigestUrl,
  fetchReminderConfig,
  getBrowserNotificationPermission,
  requestBrowserNotificationPermission,
  saveReminderConfig,
  sendBrowserDigestNotification,
  sendTestReminder,
  syncQuickNotesToServer,
  type ReminderConfigResponse,
  type ReminderDeliveryMethod,
} from '@/services/reminderService'
import { notify } from '@/services/toastService'
import { errorMessage } from '@/utils/validation'

const DAY_BUTTONS: ReadonlyArray<{ day: number; label: string }> = [
  { day: 1, label: 'Mon' },
  { day: 2, label: 'Tue' },
  { day: 3, label: 'Wed' },
  { day: 4, label: 'Thu' },
  { day: 5, label: 'Fri' },
  { day: 6, label: 'Sat' },
  { day: 0, label: 'Sun' },
]

const DELIVERY_METHODS: ReadonlyArray<{
  id: ReminderDeliveryMethod
  label: string
  hint: string
  badge?: string
}> = [
  {
    id: 'webhook',
    label: 'My Outlook (Power Automate)',
    hint: 'Sends from your own work account to yourself — no password or G-Bot account needed.',
    badge: 'Recommended',
  },
  {
    id: 'smtp',
    label: 'Send to Myself (SMTP)',
    hint: 'Uses your own email SMTP or App Password (From = To) via server.mjs.',
  },
  {
    id: 'resend',
    label: 'Resend Email API',
    hint: 'Free REST email API (zero extra packages, no separate G-Bot mailbox).',
  },
  {
    id: 'manual',
    label: 'Manual Outlook / Desktop',
    hint: 'No server setup — open a pre-filled Outlook email or browser desktop alert anytime.',
  },
]

const DEFAULT_FORM: ReminderConfigResponse = {
  enabled: false,
  time: '17:00',
  weekdaysOnly: true,
  daysOfWeek: [1, 2, 3, 4, 5],
  deliveryMethod: 'webhook',
  sendAllGreen: false,
  useAiSummary: true,
  webhookUrl: '',
  resendFrom: 'HW Tracker <onboarding@resend.dev>',
  recipientEmail: '',
  smtpHost: '',
  smtpPort: 587,
  smtpUser: '',
  smtpFrom: 'HW Tracker <hw-tracker@localhost>',
  hasResendKey: false,
  hasEnvResendKey: false,
  hasSmtpPass: false,
  hasEnvSmtpPass: false,
  hasAiKey: false,
  lastSentDate: null,
  lastSentAt: null,
  lastResult: null,
}

export function ReminderSettingsCard() {
  const [form, setForm] = useState<ReminderConfigResponse>(DEFAULT_FORM)
  const [serverReachable, setServerReachable] = useState<boolean | null>(null)
  const [resendApiKeyInput, setResendApiKeyInput] = useState('')
  const [smtpPassInput, setSmtpPassInput] = useState('')
  const [sendToMyself, setSendToMyself] = useState(true)
  const [showResendKey, setShowResendKey] = useState(false)
  const [showSmtpPass, setShowSmtpPass] = useState(false)
  const [showGuide, setShowGuide] = useState(false)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testBanner, setTestBanner] = useState<{ ok: boolean; text: string } | null>(null)
  const [notifPerm, setNotifPerm] = useState<NotificationPermission | 'unsupported'>(() =>
    getBrowserNotificationPermission(),
  )

  useEffect(() => {
    void fetchReminderConfig().then((cfg) => {
      if (cfg) {
        setForm({
          ...DEFAULT_FORM,
          ...cfg,
          daysOfWeek:
            Array.isArray(cfg.daysOfWeek) && cfg.daysOfWeek.length > 0
              ? cfg.daysOfWeek
              : cfg.weekdaysOnly === false
                ? [0, 1, 2, 3, 4, 5, 6]
                : [1, 2, 3, 4, 5],
          deliveryMethod: cfg.deliveryMethod || 'webhook',
        })
        setServerReachable(true)
      } else {
        setServerReachable(false)
      }
    })
  }, [])

  function update<K extends keyof ReminderConfigResponse>(key: K, value: ReminderConfigResponse[K]) {
    setForm((prev) => ({ ...prev, [key]: value }))
    setTestBanner(null)
  }

  function toggleDay(day: number) {
    setForm((prev) => {
      const exists = prev.daysOfWeek.includes(day)
      if (exists && prev.daysOfWeek.length === 1) {
        notify('Select at least one day of the week.', 'info')
        return prev
      }
      const next = exists
        ? prev.daysOfWeek.filter((d) => d !== day)
        : [...prev.daysOfWeek, day].sort((a, b) => a - b)
      return { ...prev, daysOfWeek: next }
    })
    setTestBanner(null)
  }

  function setDayPreset(days: number[]) {
    setForm((prev) => ({ ...prev, daysOfWeek: days }))
    setTestBanner(null)
  }

  async function handleSave() {
    setSaving(true)
    setTestBanner(null)
    try {
      await syncQuickNotesToServer()
      const effectiveSmtpUser =
        form.deliveryMethod === 'smtp' && sendToMyself && form.recipientEmail.trim()
          ? form.recipientEmail.trim()
          : form.smtpUser.trim()
      const effectiveSmtpFrom =
        form.deliveryMethod === 'smtp' && sendToMyself && form.recipientEmail.trim()
          ? form.recipientEmail.trim()
          : form.smtpFrom.trim()

      const saved = await saveReminderConfig({
        enabled: form.enabled,
        time: form.time,
        daysOfWeek: form.daysOfWeek,
        deliveryMethod: form.deliveryMethod,
        sendAllGreen: form.sendAllGreen,
        useAiSummary: form.useAiSummary,
        webhookUrl: form.webhookUrl,
        resendFrom: form.resendFrom,
        recipientEmail: form.recipientEmail,
        smtpHost: form.smtpHost,
        smtpPort: form.smtpPort,
        smtpUser: effectiveSmtpUser,
        smtpFrom: effectiveSmtpFrom,
        ...(resendApiKeyInput.trim() ? { resendApiKey: resendApiKeyInput.trim() } : {}),
        ...(smtpPassInput.trim() ? { smtpPass: smtpPassInput.trim() } : {}),
      })
      setForm({ ...DEFAULT_FORM, ...saved })
      setResendApiKeyInput('')
      setSmtpPassInput('')
      setServerReachable(true)
      notify('Reminder settings saved.', 'ok')
    } catch (err) {
      notify(errorMessage(err), 'err')
    } finally {
      setSaving(false)
    }
  }

  async function handleSendTest() {
    setTesting(true)
    setTestBanner(null)
    try {
      await handleSave()
      const res = await sendTestReminder()
      if (res.ok) {
        const okChannels = Object.entries(res.channels ?? {})
          .filter(([, v]) => v.ok)
          .map(([k]) => k)
          .join(', ')
        const text = `Test digest sent via ${okChannels || form.deliveryMethod} (${res.actionableCount ?? 0} actionable items${res.usedAiSummary ? ' · includes Claude AI summary' : ''}).`
        setTestBanner({ ok: true, text })
        notify(text, 'ok')
      } else {
        const detail =
          res.error ||
          Object.entries(res.channels ?? {})
            .map(([k, v]) => `${k}: ${v.error || 'failed'}`)
            .join(' · ') ||
          'Failed to send test reminder.'
        setTestBanner({ ok: false, text: detail })
        notify(detail, 'err')
      }
    } catch (err) {
      const msg = errorMessage(err)
      setTestBanner({ ok: false, text: msg })
      notify(msg, 'err')
    } finally {
      setTesting(false)
    }
  }

  async function handleOpenOutlook() {
    const briefing = await buildDailyBriefing()
    const url = buildMailtoDigestUrl(briefing, form.recipientEmail)
    window.location.href = url
    notify('Opened daily digest in your default email app.', 'ok')
  }

  async function handleEnableDesktopAlerts() {
    const perm = await requestBrowserNotificationPermission()
    setNotifPerm(perm)
    if (perm === 'granted') {
      const briefing = await buildDailyBriefing()
      sendBrowserDigestNotification(briefing)
      notify('Browser desktop notifications enabled!', 'ok')
    } else {
      notify('Desktop notifications were blocked or unsupported in this browser.', 'info')
    }
  }

  const activeMethodMeta = DELIVERY_METHODS.find((m) => m.id === form.deliveryMethod) ?? DELIVERY_METHODS[0]
  const selectedDaysSummary = DAY_BUTTONS.filter((d) => form.daysOfWeek.includes(d.day))
    .map((d) => d.label)
    .join(', ')

  return (
    <Card
      title="Reminders & Daily Email Digest"
      action={
        <div className="flex items-center gap-2">
          <Badge color={form.enabled && form.deliveryMethod !== 'manual' ? 'green' : 'slate'}>
            {form.enabled && form.deliveryMethod !== 'manual' ? `Active · ${form.time}` : 'Paused'}
          </Badge>
          <Bell className="h-4 w-4 text-slate-400" />
        </div>
      }
    >
      <div className="space-y-4">
        {serverReachable === false && (
          <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-900">
            <Server className="h-3.5 w-3.5 shrink-0 mt-0.5" />
            <span>
              <code>server.mjs</code> is not running right now. Start <b>HW Tracker</b> (<code>start-app.bat</code>) for
              automated scheduled emails, or use <b>Open in Outlook</b> anytime.
            </span>
          </div>
        )}

        {/* Step 1: Schedule (When to Send) */}
        <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/60 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-xs font-bold text-slate-800">1. Schedule</div>
              <p className="text-[11px] text-slate-500">
                Choose the time and exact days (Mon–Sun) G-Bot sends your wrap-up &amp; tomorrow-prep digest.
              </p>
            </div>
            <label className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={form.enabled}
                onChange={(e) => update('enabled', e.target.checked)}
                className="rounded border-slate-300 text-primary focus:ring-primary/30"
              />
              Enable Scheduled Reminder
            </label>
          </div>

          <div className="grid sm:grid-cols-[180px_1fr] gap-3 items-start">
            <Field label="Send Time (Local PC)">
              <Input
                type="time"
                value={form.time}
                onChange={(e) => update('time', e.target.value || '17:00')}
              />
            </Field>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-medium text-slate-600">Days to Send</label>
                <div className="flex items-center gap-2 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setDayPreset([1, 2, 3, 4, 5])}
                    className="text-primary hover:underline font-medium"
                  >
                    Weekdays
                  </button>
                  <span className="text-slate-300">·</span>
                  <button
                    type="button"
                    onClick={() => setDayPreset([0, 1, 2, 3, 4, 5, 6])}
                    className="text-primary hover:underline font-medium"
                  >
                    Every day
                  </button>
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {DAY_BUTTONS.map(({ day, label }) => {
                  const active = form.daysOfWeek.includes(day)
                  return (
                    <button
                      key={day}
                      type="button"
                      onClick={() => toggleDay(day)}
                      aria-pressed={active}
                      className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                        active
                          ? 'bg-primary text-white border-primary shadow-sm'
                          : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      {label}
                    </button>
                  )
                })}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 pt-1 text-xs text-slate-600">
            <label className="inline-flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={form.sendAllGreen}
                onChange={(e) => update('sendAllGreen', e.target.checked)}
                className="rounded border-slate-300 text-primary focus:ring-primary/30"
              />
              Send even when All Green (0 overdue/due items)
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={form.useAiSummary}
                onChange={(e) => update('useAiSummary', e.target.checked)}
                className="rounded border-slate-300 text-primary focus:ring-primary/30"
              />
              Include 3-bullet G-Bot AI summary {form.hasAiKey ? '(Claude .env ready)' : '(needs .env key)'}
            </label>
          </div>
        </div>

        {/* Step 2: Delivery Method (Single Active View) */}
        <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/60 p-3.5">
          <div>
            <div className="text-xs font-bold text-slate-800">2. Who Sends &amp; Delivery Method</div>
            <p className="text-[11px] text-slate-500">
              <b>No separate G-Bot email account needed</b> — pick one method below to send from your own account to
              yourself.
            </p>
          </div>

          <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-2">
            {DELIVERY_METHODS.map((m) => {
              const selected = form.deliveryMethod === m.id
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => update('deliveryMethod', m.id)}
                  className={`text-left rounded-xl border px-3 py-2 transition-colors ${
                    selected
                      ? 'border-primary bg-primary-soft/60 ring-1 ring-primary/30'
                      : 'border-slate-200 bg-white hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className={`text-xs font-bold ${selected ? 'text-primary' : 'text-slate-800'}`}>
                      {m.label}
                    </span>
                  </div>
                  {m.badge && (
                    <span className="mt-1 inline-block rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">
                      {m.badge}
                    </span>
                  )}
                </button>
              )
            })}
          </div>

          <p className="text-[11px] text-slate-600">{activeMethodMeta.hint}</p>

          {/* Active Method Fields Only */}
          {form.deliveryMethod === 'webhook' && (
            <div className="space-y-2.5 rounded-xl border border-slate-200 bg-white p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                  <Webhook className="h-3.5 w-3.5 text-primary" /> Power Automate / MS Teams Webhook URL
                </span>
                <button
                  type="button"
                  onClick={() => setShowGuide((g) => !g)}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-primary hover:underline"
                >
                  {showGuide ? (
                    <>
                      Hide 3-step setup <ChevronUp className="h-3.5 w-3.5" />
                    </>
                  ) : (
                    <>
                      How to connect my Outlook (3 steps) <ChevronDown className="h-3.5 w-3.5" />
                    </>
                  )}
                </button>
              </div>

              <Input
                value={form.webhookUrl}
                onChange={(e) => update('webhookUrl', e.target.value)}
                placeholder="https://prod-xx.westus.logic.azure.com/workflows/..."
              />

              {showGuide && (
                <ol className="list-decimal list-inside space-y-1 rounded-lg border border-blue-200 bg-blue-50/80 px-3 py-2 text-[11px] text-blue-900">
                  <li>
                    Open <b>Power Automate</b> → Create an <b>Instant cloud flow</b> with trigger{' '}
                    <b>“When an HTTP request is received”</b>.
                  </li>
                  <li>
                    Add action <b>Office 365 Outlook → Send an email (V2)</b>: set <b>To</b> = your own email,{' '}
                    <b>Subject</b> = <code>triggerBody()?['title']</code>, <b>Body</b> ={' '}
                    <code>triggerBody()?['html']</code>.
                  </li>
                  <li>
                    Save the flow, copy the generated <b>HTTP POST URL</b>, and paste it above. Emails will send from
                    your own account to yourself — zero passwords stored here.
                  </li>
                </ol>
              )}
            </div>
          )}

          {form.deliveryMethod === 'smtp' && (
            <div className="space-y-2.5 rounded-xl border border-slate-200 bg-white p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                  <Server className="h-3.5 w-3.5 text-primary" /> SMTP Email Settings
                </span>
                <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={sendToMyself}
                    onChange={(e) => setSendToMyself(e.target.checked)}
                    className="rounded border-slate-300 text-primary focus:ring-primary/30"
                  />
                  Send to myself (use my email for From &amp; To)
                </label>
              </div>

              <div className="grid sm:grid-cols-2 gap-2.5">
                <Field label={sendToMyself ? 'Your Email (From & To)' : 'Recipient Email(s)'} required>
                  <Input
                    value={form.recipientEmail}
                    onChange={(e) => update('recipientEmail', e.target.value)}
                    placeholder="you@company.com"
                  />
                </Field>
                <Field label="SMTP Host" required>
                  <Input
                    value={form.smtpHost}
                    onChange={(e) => update('smtpHost', e.target.value)}
                    placeholder="smtp.office365.com or smtp.gmail.com"
                  />
                </Field>
                <Field label="SMTP Port">
                  <Input
                    type="number"
                    value={String(form.smtpPort || 587)}
                    onChange={(e) => update('smtpPort', Number(e.target.value) || 587)}
                  />
                </Field>
                <Field label="SMTP Password / App Password">
                  <div className="relative">
                    <Input
                      type={showSmtpPass ? 'text' : 'password'}
                      value={smtpPassInput}
                      onChange={(e) => setSmtpPassInput(e.target.value)}
                      placeholder={form.hasSmtpPass ? '•••••••• (saved on server)' : 'App password'}
                      className="pr-8"
                    />
                    <button
                      type="button"
                      onClick={() => setShowSmtpPass((s) => !s)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                      aria-label={showSmtpPass ? 'Hide password' : 'Show password'}
                    >
                      {showSmtpPass ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                </Field>
                {!sendToMyself && (
                  <>
                    <Field label="SMTP Username">
                      <Input
                        value={form.smtpUser}
                        onChange={(e) => update('smtpUser', e.target.value)}
                        placeholder="sender@company.com"
                      />
                    </Field>
                    <Field label="From Address">
                      <Input
                        value={form.smtpFrom}
                        onChange={(e) => update('smtpFrom', e.target.value)}
                        placeholder="HW Tracker <sender@company.com>"
                      />
                    </Field>
                  </>
                )}
              </div>
              <p className="text-[11px] text-slate-500">
                Requires <code>npm install nodemailer</code> once on the host PC.
              </p>
            </div>
          )}

          {form.deliveryMethod === 'resend' && (
            <div className="space-y-2.5 rounded-xl border border-slate-200 bg-white p-3">
              <div className="grid sm:grid-cols-2 gap-2.5">
                <Field label="Your Email (Recipient)" required>
                  <Input
                    value={form.recipientEmail}
                    onChange={(e) => update('recipientEmail', e.target.value)}
                    placeholder="you@company.com"
                  />
                </Field>
                <Field label="Resend API Key" required>
                  <div className="relative">
                    <Input
                      type={showResendKey ? 'text' : 'password'}
                      value={resendApiKeyInput}
                      onChange={(e) => setResendApiKeyInput(e.target.value)}
                      placeholder={form.hasResendKey ? '•••••••• (saved on server)' : 're_...'}
                      className="pr-8"
                    />
                    <button
                      type="button"
                      onClick={() => setShowResendKey((s) => !s)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                      aria-label={showResendKey ? 'Hide API key' : 'Show API key'}
                    >
                      {showResendKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                </Field>
              </div>
              <Field label="From Address (optional)">
                <Input
                  value={form.resendFrom}
                  onChange={(e) => update('resendFrom', e.target.value)}
                  placeholder="HW Tracker <onboarding@resend.dev>"
                />
              </Field>
            </div>
          )}

          {form.deliveryMethod === 'manual' && (
            <div className="space-y-2.5 rounded-xl border border-slate-200 bg-white p-3">
              <Field label="Your Email (pre-filled in Outlook To field)">
                <Input
                  value={form.recipientEmail}
                  onChange={(e) => update('recipientEmail', e.target.value)}
                  placeholder="you@company.com"
                />
              </Field>
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="primary" onClick={() => void handleOpenOutlook()}>
                  <Mail className="h-3.5 w-3.5" /> Open Today&apos;s Digest in Outlook
                </Button>
                <Button
                  onClick={() => void handleEnableDesktopAlerts()}
                  disabled={notifPerm === 'unsupported'}
                >
                  <BellRing className="h-3.5 w-3.5" />
                  {notifPerm === 'granted' ? 'Desktop Alerts On' : 'Enable Desktop Alerts'}
                </Button>
              </div>
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary" onClick={() => void handleSave()} disabled={saving}>
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
              Save Reminder Settings
            </Button>
            {form.deliveryMethod !== 'manual' && (
              <Button onClick={() => void handleSendTest()} disabled={testing || serverReachable === false}>
                {testing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                {testing ? 'Sending…' : 'Send Test Now'}
              </Button>
            )}
            <Button onClick={() => void handleOpenOutlook()}>
              <Mail className="h-3.5 w-3.5" /> Preview in Outlook
            </Button>
          </div>
          <span className="text-[11px] text-slate-500">
            Schedule: <b>{selectedDaysSummary || 'None'}</b> at <b>{form.time}</b>
          </span>
        </div>

        {form.lastResult && (
          <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-[11px] text-slate-600">
            <b>Last scheduled run ({form.lastSentDate || '—'}):</b> {form.lastResult}
          </div>
        )}

        {testBanner && (
          <div
            className={`rounded-xl border px-3 py-2 text-xs ${
              testBanner.ok
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border-red-200 bg-red-50 text-red-700'
            }`}
          >
            <b>{testBanner.ok ? 'Test Sent:' : 'Test Failed:'}</b> {testBanner.text}
          </div>
        )}
      </div>
    </Card>
  )
}
