import { useEffect, useState } from 'react'
import { Bell, Check, Eye, EyeOff, Loader2, Mail, Send, Server } from 'lucide-react'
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
  type ReminderConfigResponse,
  type ReminderTestResponse,
} from '@/services/reminderService'
import { notify } from '@/services/toastService'
import { errorMessage } from '@/utils/validation'

export function ReminderSettingsCard() {
  const [serverOnline, setServerOnline] = useState<boolean | null>(null)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [showResendKey, setShowResendKey] = useState(false)
  const [showSmtpPass, setShowSmtpPass] = useState(false)
  const [testResult, setTestResult] = useState<ReminderTestResponse | null>(null)
  const [notifPerm, setNotifPerm] = useState<NotificationPermission | 'unsupported'>(() =>
    getBrowserNotificationPermission(),
  )

  // Form state
  const [enabled, setEnabled] = useState(false)
  const [time, setTime] = useState('17:00')
  const [weekdaysOnly, setWeekdaysOnly] = useState(true)
  const [sendAllGreen, setSendAllGreen] = useState(false)
  const [useAiSummary, setUseAiSummary] = useState(true)
  const [webhookUrl, setWebhookUrl] = useState('')
  const [resendApiKey, setResendApiKey] = useState('')
  const [resendFrom, setResendFrom] = useState('HW Tracker <onboarding@resend.dev>')
  const [recipientEmail, setRecipientEmail] = useState('')
  const [smtpHost, setSmtpHost] = useState('')
  const [smtpPort, setSmtpPort] = useState(587)
  const [smtpUser, setSmtpUser] = useState('')
  const [smtpPass, setSmtpPass] = useState('')
  const [smtpFrom, setSmtpFrom] = useState('HW Tracker <hw-tracker@localhost>')
  const [serverMeta, setServerMeta] = useState<ReminderConfigResponse | null>(null)

  function applyServerConfig(cfg: ReminderConfigResponse) {
    setServerMeta(cfg)
    setEnabled(cfg.enabled)
    setTime(cfg.time || '17:00')
    setWeekdaysOnly(cfg.weekdaysOnly)
    setSendAllGreen(cfg.sendAllGreen)
    setUseAiSummary(cfg.useAiSummary)
    setWebhookUrl(cfg.webhookUrl || '')
    setResendFrom(cfg.resendFrom || 'HW Tracker <onboarding@resend.dev>')
    setRecipientEmail(cfg.recipientEmail || '')
    setSmtpHost(cfg.smtpHost || '')
    setSmtpPort(cfg.smtpPort || 587)
    setSmtpUser(cfg.smtpUser || '')
    setSmtpFrom(cfg.smtpFrom || 'HW Tracker <hw-tracker@localhost>')
  }

  useEffect(() => {
    void fetchReminderConfig().then((cfg) => {
      if (cfg) {
        setServerOnline(true)
        applyServerConfig(cfg)
      } else {
        setServerOnline(false)
      }
    })
  }, [])

  async function handleSave() {
    if (!serverOnline) {
      notify('Start server.mjs to save automated 5:00 PM scheduler settings.', 'err')
      return
    }
    setSaving(true)
    setTestResult(null)
    try {
      const updated = await saveReminderConfig({
        enabled,
        time,
        weekdaysOnly,
        sendAllGreen,
        useAiSummary,
        webhookUrl,
        resendApiKey: resendApiKey.trim() || undefined,
        resendFrom,
        recipientEmail,
        smtpHost,
        smtpPort: Number(smtpPort) || 587,
        smtpUser,
        smtpPass: smtpPass.trim() || undefined,
        smtpFrom,
      })
      applyServerConfig(updated)
      setResendApiKey('')
      setSmtpPass('')
      notify('Proactive reminder & 5:00 PM digest settings saved.', 'ok')
    } catch (err) {
      notify(errorMessage(err), 'err')
    } finally {
      setSaving(false)
    }
  }

  async function handleSendTest() {
    if (!serverOnline) {
      notify('Start server.mjs to test server-side webhook/email dispatch.', 'err')
      return
    }
    setTesting(true)
    setTestResult(null)
    try {
      // Persist any unsaved edits first so test uses current form values
      const updated = await saveReminderConfig({
        enabled,
        time,
        weekdaysOnly,
        sendAllGreen,
        useAiSummary,
        webhookUrl,
        resendApiKey: resendApiKey.trim() || undefined,
        resendFrom,
        recipientEmail,
        smtpHost,
        smtpPort: Number(smtpPort) || 587,
        smtpUser,
        smtpPass: smtpPass.trim() || undefined,
        smtpFrom,
      })
      applyServerConfig(updated)
      setResendApiKey('')
      setSmtpPass('')

      const res = await sendTestReminder()
      setTestResult(res)
      if (res.ok) {
        notify('Test 5:00 PM reminder sent successfully!', 'ok')
      } else {
        notify(res.error || 'One or more reminder channels failed — check details below.', 'err')
      }
    } catch (err) {
      const msg = errorMessage(err)
      setTestResult({ ok: false, error: msg })
      notify(msg, 'err')
    } finally {
      setTesting(false)
    }
  }

  async function handleOpenOutlookMailto() {
    const briefing = await buildDailyBriefing()
    const url = buildMailtoDigestUrl(briefing, recipientEmail)
    window.location.href = url
  }

  async function handleEnableBrowserNotifications() {
    const perm = await requestBrowserNotificationPermission()
    setNotifPerm(perm)
    if (perm === 'granted') {
      const briefing = await buildDailyBriefing()
      sendBrowserDigestNotification(briefing)
      notify('Browser desktop notifications enabled.', 'ok')
    } else if (perm === 'denied') {
      notify('Browser notifications are blocked in browser site settings.', 'err')
    }
  }

  const hasTransport = Boolean(
    webhookUrl.trim() ||
      ((resendApiKey.trim() || serverMeta?.hasResendKey) && recipientEmail.trim()) ||
      (smtpHost.trim() && recipientEmail.trim()),
  )

  return (
    <Card
      title="Proactive Reminders & 5:00 PM Digest"
      action={
        <div className="flex items-center gap-2">
          <Badge color={enabled && serverOnline ? 'green' : serverOnline ? 'blue' : 'amber'}>
            {serverOnline === false
              ? 'Offline (mailto fallback)'
              : enabled
                ? `Active · ${time}${weekdaysOnly ? ' Mon–Fri' : ' Daily'}`
                : 'Scheduler Paused'}
          </Badge>
          <Bell className="h-4 w-4 text-slate-400" />
        </div>
      }
    >
      <div className="space-y-3">
        <p className="text-xs text-slate-500">
          Configure an automated daily <b>5:00 PM engineering digest</b> via <code>server.mjs</code> (Teams / Power
          Automate webhook, Resend REST API, or corporate SMTP), or open an instant Outlook <code>mailto:</code>{' '}
          briefing anytime without a server.
        </p>

        {serverOnline === false && (
          <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] text-amber-900">
            <Server className="h-3.5 w-3.5 shrink-0 mt-0.5 text-amber-600" />
            <span>
              <code>server.mjs</code> is not reachable from this session. In-app proactive alerts and the{' '}
              <b>Open Digest in Outlook</b> button still work; start <code>node server.mjs</code> to enable automated
              5:00 PM background delivery.
            </span>
          </div>
        )}

        {serverMeta?.lastResult && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50/80 px-2.5 py-1.5 text-[11px] text-slate-600">
            <span>
              <b>Last scheduled run:</b> {serverMeta.lastSentDate || '—'} · {serverMeta.lastResult}
            </span>
            {serverMeta.hasAiKey && (
              <Badge color="violet">Claude Haiku Callout Ready</Badge>
            )}
          </div>
        )}

        {/* Schedule Controls */}
        <div className="grid sm:grid-cols-3 gap-2.5 rounded-xl border border-slate-200 bg-slate-50/60 p-3">
          <Field label="Daily Dispatch Time (Local Server)">
            <Input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
          </Field>

          <Field label="Recipient Email(s) (Resend / SMTP / Outlook)">
            <Input
              type="text"
              value={recipientEmail}
              onChange={(e) => setRecipientEmail(e.target.value)}
              placeholder="engineer@company.com"
            />
          </Field>

          <div className="flex flex-col justify-center gap-1.5 pt-1">
            <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
                className="rounded border-slate-300 text-primary focus:ring-primary/30"
              />
              <b>Enable 5:00 PM Scheduler</b>
            </label>
            <label className="flex items-center gap-2 text-xs text-slate-600 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={weekdaysOnly}
                onChange={(e) => setWeekdaysOnly(e.target.checked)}
                className="rounded border-slate-300 text-primary focus:ring-primary/30"
              />
              <span>Weekdays only (Mon–Fri)</span>
            </label>
            <label className="flex items-center gap-2 text-xs text-slate-600 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={sendAllGreen}
                onChange={(e) => setSendAllGreen(e.target.checked)}
                className="rounded border-slate-300 text-primary focus:ring-primary/30"
              />
              <span>Send even when All Green (0 items)</span>
            </label>
          </div>
        </div>

        {/* Transport 1 & 2: Webhook + Resend */}
        <div className="grid lg:grid-cols-2 gap-2.5">
          <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/50 p-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-700">1. HTTP Webhook (MS Teams / Power Automate)</span>
              <Badge color={webhookUrl.trim() ? 'green' : 'grey'}>{webhookUrl.trim() ? 'Configured' : 'Optional'}</Badge>
            </div>
            <Field label="Incoming Webhook URL">
              <Input
                type="url"
                value={webhookUrl}
                onChange={(e) => setWebhookUrl(e.target.value)}
                placeholder="https://prod-xx.westus.logic.azure.com/..."
              />
            </Field>
            <p className="text-[11px] text-slate-400">
              Zero dependencies. Ideal for corporate intranets — Power Automate can forward the JSON payload as an
              Outlook email natively.
            </p>
          </div>

          <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/50 p-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-700">2. Resend REST API (Zero-Dep Email)</span>
              <Badge color={serverMeta?.hasResendKey || resendApiKey.trim() ? 'green' : 'grey'}>
                {serverMeta?.hasResendKey ? 'Key Saved' : 'Optional'}
              </Badge>
            </div>
            <div className="grid sm:grid-cols-2 gap-2">
              <Field label="Resend API Key">
                <div className="relative">
                  <Input
                    type={showResendKey ? 'text' : 'password'}
                    value={resendApiKey}
                    onChange={(e) => setResendApiKey(e.target.value)}
                    placeholder={serverMeta?.hasResendKey ? '•••••••• (saved on server)' : 're_...'}
                    className="pr-8"
                  />
                  <button
                    type="button"
                    onClick={() => setShowResendKey((s) => !s)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                    aria-label={showResendKey ? 'Hide key' : 'Show key'}
                  >
                    {showResendKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                </div>
              </Field>
              <Field label="From Address">
                <Input
                  value={resendFrom}
                  onChange={(e) => setResendFrom(e.target.value)}
                  placeholder="HW Tracker <onboarding@resend.dev>"
                />
              </Field>
            </div>
          </div>
        </div>

        {/* Transport 3: Corporate SMTP */}
        <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/50 p-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-700">3. Corporate SMTP Relay (Optional · requires nodemailer)</span>
            <Badge color={smtpHost.trim() ? 'green' : 'grey'}>{smtpHost.trim() ? smtpHost.trim() : 'Optional'}</Badge>
          </div>
          <div className="grid sm:grid-cols-4 gap-2">
            <Field label="SMTP Host">
              <Input value={smtpHost} onChange={(e) => setSmtpHost(e.target.value)} placeholder="smtp.company.com" />
            </Field>
            <Field label="Port">
              <Input
                type="number"
                value={smtpPort}
                onChange={(e) => setSmtpPort(Number(e.target.value) || 587)}
                placeholder="587"
              />
            </Field>
            <Field label="Username">
              <Input value={smtpUser} onChange={(e) => setSmtpUser(e.target.value)} placeholder="optional" />
            </Field>
            <Field label="Password">
              <div className="relative">
                <Input
                  type={showSmtpPass ? 'text' : 'password'}
                  value={smtpPass}
                  onChange={(e) => setSmtpPass(e.target.value)}
                  placeholder={serverMeta?.hasSmtpPass ? '•••••••• (saved)' : 'optional'}
                  className="pr-8"
                />
                <button
                  type="button"
                  onClick={() => setShowSmtpPass((s) => !s)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                  aria-label={showSmtpPass ? 'Hide password' : 'Show password'}
                >
                  {showSmtpPass ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
              </div>
            </Field>
          </div>
        </div>

        {/* Actions */}
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="primary" onClick={() => void handleSave()} disabled={saving || !serverOnline}>
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
            Save Reminder Settings
          </Button>
          <Button onClick={() => void handleSendTest()} disabled={testing || !serverOnline || !hasTransport}>
            {testing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
            {testing ? 'Sending Test…' : 'Send Test Reminder'}
          </Button>
          <Button onClick={() => void handleOpenOutlookMailto()}>
            <Mail className="h-3.5 w-3.5" /> Open Digest in Outlook (mailto:)
          </Button>
          {notifPerm !== 'unsupported' && (
            <Button onClick={() => void handleEnableBrowserNotifications()}>
              <Bell className="h-3.5 w-3.5" />
              {notifPerm === 'granted' ? 'Test Desktop Alert' : 'Enable Desktop Alerts'}
            </Button>
          )}
        </div>

        {testResult && (
          <div
            className={`rounded-xl border px-3 py-2 text-xs space-y-1 ${
              testResult.ok
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border-red-200 bg-red-50 text-red-700'
            }`}
          >
            <div className="font-semibold">
              {testResult.ok
                ? `Test reminder dispatched (${testResult.actionableCount ?? 0} actionable items${testResult.usedAiSummary ? ' · Claude summary included' : ''})`
                : testResult.error || 'Test dispatch failed'}
            </div>
            {testResult.channels && (
              <div className="flex flex-wrap gap-2 pt-0.5 text-[11px]">
                {Object.entries(testResult.channels).map(([ch, st]) => (
                  <span key={ch} className="font-medium">
                    {ch.toUpperCase()}: {st.ok ? 'OK ✓' : `Failed (${st.error || 'error'})`}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </Card>
  )
}
