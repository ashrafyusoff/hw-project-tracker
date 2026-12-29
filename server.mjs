import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

// Lightweight zero-dependency .env loader (does not overwrite existing process.env vars)
function loadEnvFile(envPath) {
  if (!fs.existsSync(envPath)) return
  try {
    const raw = fs.readFileSync(envPath, 'utf8')
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#')) continue
      const eqIdx = trimmed.indexOf('=')
      if (eqIdx <= 0) continue
      const key = trimmed.slice(0, eqIdx).trim()
      let val = trimmed.slice(eqIdx + 1).trim()
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1)
      }
      if (key && !(key in process.env)) {
        process.env[key] = val
      }
    }
  } catch {
    // Ignore unreadable .env
  }
}

loadEnvFile(path.join(__dirname, '.env'))

function getServerAnthropicKey() {
  return (process.env.ANTHROPIC_API_KEY || '').trim()
}

function getServerAnthropicModel() {
  return (process.env.ANTHROPIC_MODEL || '').trim() || null
}

const PORT = Number(process.env.PORT || 3001)
const HOST = '0.0.0.0'
const DIST_DIR = path.join(__dirname, 'dist')
const DATA_DIR = path.join(__dirname, 'data')
const DB_FILE = path.join(DATA_DIR, 'db.json')
const QUICK_NOTES_FILE = path.join(DATA_DIR, 'quick-notes.json')
const REMINDER_CONFIG_FILE = path.join(DATA_DIR, 'reminder-config.json')
const REMINDER_STATE_FILE = path.join(DATA_DIR, 'reminder-state.json')

const EMPTY_TABLES = {
  projects: [],
  workstreams: [],
  suppliers: [],
  projectSuppliers: [],
  tasks: [],
  milestones: [],
  quotations: [],
  petRecords: [],
  prRecords: [],
  poRecords: [],
  meetings: [],
  meetingActions: [],
  risks: [],
  issues: [],
  activityLogs: [],
}

function createEmptyDb() {
  return {
    app: 'npi-project-manager',
    version: 1,
    exportedAt: new Date().toISOString(),
    data: { ...EMPTY_TABLES },
  }
}

function ensureDbFile() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true })
  if (!fs.existsSync(DB_FILE)) {
    fs.writeFileSync(DB_FILE, JSON.stringify(createEmptyDb(), null, 2), 'utf8')
  }
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  res.end(body)
}

function readRequestBody(req, maxBytes = 25 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    req.on('data', (chunk) => {
      total += chunk.length
      if (total > maxBytes) {
        reject(new Error('Payload too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function writeJsonAtomic(filePath, obj) {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true })
  const tmpFile = `${filePath}.tmp`
  fs.writeFileSync(tmpFile, JSON.stringify(obj, null, 2), 'utf8')
  fs.renameSync(tmpFile, filePath)
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback
    return JSON.parse(fs.readFileSync(filePath, 'utf8'))
  } catch {
    return fallback
  }
}

function pad2(n) {
  return String(n).padStart(2, '0')
}

function localYmd(d = new Date()) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

function localHm(d = new Date()) {
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

function addDaysYmd(ymd, delta) {
  const [y, m, d] = ymd.split('-').map(Number)
  const dt = new Date(y, (m || 1) - 1, d || 1)
  dt.setDate(dt.getDate() + delta)
  return localYmd(dt)
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function parseBoolEnv(val, fallback) {
  if (val === undefined || val === null || val === '') return fallback
  return String(val).trim().toLowerCase() === 'true' || String(val).trim() === '1'
}

function normalizeDaysOfWeek(input, weekdaysOnlyFallback = true) {
  if (Array.isArray(input)) {
    const clean = Array.from(
      new Set(input.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6)),
    ).sort((a, b) => a - b)
    if (clean.length > 0) return clean
  }
  return weekdaysOnlyFallback ? [1, 2, 3, 4, 5] : [0, 1, 2, 3, 4, 5, 6]
}

const VALID_DELIVERY_METHODS = new Set(['webhook', 'smtp', 'resend', 'manual'])

function loadReminderConfig() {
  const defaultWeekdaysOnly = parseBoolEnv(process.env.REMINDER_WEEKDAYS_ONLY, true)
  const envDefaults = {
    enabled: parseBoolEnv(process.env.REMINDER_ENABLED, false),
    time: (process.env.REMINDER_TIME || '17:00').trim() || '17:00',
    weekdaysOnly: defaultWeekdaysOnly,
    daysOfWeek: defaultWeekdaysOnly ? [1, 2, 3, 4, 5] : [0, 1, 2, 3, 4, 5, 6],
    deliveryMethod: 'webhook',
    sendAllGreen: parseBoolEnv(process.env.REMINDER_SEND_ALL_GREEN, false),
    useAiSummary: true,
    webhookUrl: (process.env.REMINDER_WEBHOOK_URL || '').trim(),
    resendApiKey: (process.env.RESEND_API_KEY || '').trim(),
    resendFrom: (process.env.RESEND_FROM || 'HW Tracker <onboarding@resend.dev>').trim(),
    recipientEmail: (process.env.REMINDER_TO || '').trim(),
    smtpHost: (process.env.SMTP_HOST || '').trim(),
    smtpPort: Number(process.env.SMTP_PORT || 587) || 587,
    smtpUser: (process.env.SMTP_USER || '').trim(),
    smtpPass: (process.env.SMTP_PASS || '').trim(),
    smtpFrom: (process.env.SMTP_FROM || 'HW Tracker <hw-tracker@localhost>').trim(),
  }
  const saved = readJsonSafe(REMINDER_CONFIG_FILE, {})
  const merged = { ...envDefaults }
  for (const [k, v] of Object.entries(saved || {})) {
    if (v === undefined || v === null) continue
    if ((k === 'resendApiKey' || k === 'smtpPass') && v === '') continue
    merged[k] = v
  }
  if (!/^\d{2}:\d{2}$/.test(String(merged.time || ''))) merged.time = '17:00'
  merged.smtpPort = Number(merged.smtpPort) || 587
  merged.daysOfWeek = normalizeDaysOfWeek(saved?.daysOfWeek, merged.weekdaysOnly !== false)
  merged.weekdaysOnly =
    merged.daysOfWeek.length === 5 &&
    [1, 2, 3, 4, 5].every((d) => merged.daysOfWeek.includes(d))
  if (!VALID_DELIVERY_METHODS.has(merged.deliveryMethod)) {
    merged.deliveryMethod = merged.webhookUrl
      ? 'webhook'
      : merged.smtpHost
        ? 'smtp'
        : merged.resendApiKey
          ? 'resend'
          : 'webhook'
  }
  return merged
}

function loadReminderState() {
  return readJsonSafe(REMINDER_STATE_FILE, {
    lastSentDate: null,
    lastSentAt: null,
    lastResult: null,
  })
}

function sanitizeReminderConfigForClient(cfg, state) {
  return {
    enabled: Boolean(cfg.enabled),
    time: cfg.time || '17:00',
    weekdaysOnly: cfg.weekdaysOnly !== false,
    daysOfWeek: normalizeDaysOfWeek(cfg.daysOfWeek, cfg.weekdaysOnly !== false),
    deliveryMethod: VALID_DELIVERY_METHODS.has(cfg.deliveryMethod) ? cfg.deliveryMethod : 'webhook',
    sendAllGreen: Boolean(cfg.sendAllGreen),
    useAiSummary: cfg.useAiSummary !== false,
    webhookUrl: cfg.webhookUrl || '',
    resendFrom: cfg.resendFrom || 'HW Tracker <onboarding@resend.dev>',
    recipientEmail: cfg.recipientEmail || '',
    smtpHost: cfg.smtpHost || '',
    smtpPort: Number(cfg.smtpPort) || 587,
    smtpUser: cfg.smtpUser || '',
    smtpFrom: cfg.smtpFrom || 'HW Tracker <hw-tracker@localhost>',
    hasResendKey: Boolean(cfg.resendApiKey),
    hasEnvResendKey: Boolean((process.env.RESEND_API_KEY || '').trim()),
    hasSmtpPass: Boolean(cfg.smtpPass),
    hasEnvSmtpPass: Boolean((process.env.SMTP_PASS || '').trim()),
    hasAiKey: Boolean(getServerAnthropicKey()),
    lastSentDate: state?.lastSentDate || null,
    lastSentAt: state?.lastSentAt || null,
    lastResult: state?.lastResult || null,
  }
}

function readQuickNotesFile() {
  const raw = readJsonSafe(QUICK_NOTES_FILE, [])
  return Array.isArray(raw) ? raw : []
}

const PRIORITY_RANK = { Critical: 0, High: 1, Medium: 2, Low: 3 }

function buildServerDigest(dbObj, quickNotes = []) {
  const data = dbObj?.data || {}
  const projects = Array.isArray(data.projects) ? data.projects : []
  const workstreams = Array.isArray(data.workstreams) ? data.workstreams : []
  const tasks = Array.isArray(data.tasks) ? data.tasks : []
  const milestones = Array.isArray(data.milestones) ? data.milestones : []
  const pos = Array.isArray(data.poRecords) ? data.poRecords : []
  const suppliers = Array.isArray(data.suppliers) ? data.suppliers : []

  const now = new Date()
  const today = localYmd(now)
  const dow = now.getDay() // 0 Sun .. 5 Fri .. 6 Sat
  const isFriday = dow === 5
  const nextWindowStart = isFriday ? addDaysYmd(today, 3) : addDaysYmd(today, 1)
  const nextWindowEnd = isFriday ? addDaysYmd(today, 7) : addDaysYmd(today, 1)
  const next5End = addDaysYmd(today, 5)

  const projMap = new Map(projects.map((p) => [p.id, p]))
  const supMap = new Map(suppliers.map((s) => [s.id, s]))
  const activeProjIds = new Set(projects.filter((p) => !p.isArchived).map((p) => p.id))
  const activeNpiProjIds = new Set(projects.filter((p) => !p.isArchived && !p.isNonNpi).map((p) => p.id))

  // 1. Close Out / Slipping Today (overdue + due today)
  const slippingItems = []
  for (const t of tasks) {
    if (!activeProjIds.has(t.projectId)) continue
    if (t.status === 'Completed' || t.status === 'Cancelled' || !t.dueDate) continue
    if (t.dueDate <= today) {
      const p = projMap.get(t.projectId)
      slippingItems.push({
        kind: 'task',
        code: p?.code || '',
        title: t.name,
        dueDate: t.dueDate,
        priority: t.priority || 'Medium',
        tag: t.dueDate < today ? 'OVERDUE' : 'DUE TODAY',
      })
    }
  }
  for (const m of milestones) {
    if (!activeProjIds.has(m.projectId)) continue
    if (m.status === 'Completed' || !m.targetDate) continue
    const dt = m.actualDate || m.targetDate
    if (dt <= today) {
      const p = projMap.get(m.projectId)
      slippingItems.push({
        kind: 'milestone',
        code: p?.code || '',
        title: `Milestone: ${m.name}`,
        dueDate: dt,
        priority: 'High',
        tag: dt < today ? 'OVERDUE' : 'DUE TODAY',
      })
    }
  }
  slippingItems.sort(
    (a, b) =>
      a.dueDate.localeCompare(b.dueDate) ||
      (PRIORITY_RANK[a.priority] ?? 2) - (PRIORITY_RANK[b.priority] ?? 2),
  )

  // 2. Tomorrow's Top 3 Must-Win (Friday previews next week)
  const nextItems = []
  for (const t of tasks) {
    if (!activeProjIds.has(t.projectId)) continue
    if (t.status === 'Completed' || t.status === 'Cancelled' || !t.dueDate) continue
    if (t.dueDate >= nextWindowStart && t.dueDate <= nextWindowEnd) {
      const p = projMap.get(t.projectId)
      nextItems.push({
        kind: 'task',
        code: p?.code || '',
        title: t.name,
        dueDate: t.dueDate,
        priority: t.priority || 'Medium',
        tag: t.priority || 'Medium',
      })
    }
  }
  for (const m of milestones) {
    if (!activeProjIds.has(m.projectId)) continue
    if (m.status === 'Completed' || !m.targetDate) continue
    const dt = m.actualDate || m.targetDate
    if (dt >= nextWindowStart && dt <= nextWindowEnd) {
      const p = projMap.get(m.projectId)
      nextItems.push({
        kind: 'milestone',
        code: p?.code || '',
        title: `Milestone: ${m.name}`,
        dueDate: dt,
        priority: 'High',
        tag: 'MILESTONE',
      })
    }
  }
  nextItems.sort(
    (a, b) =>
      (PRIORITY_RANK[a.priority] ?? 2) - (PRIORITY_RANK[b.priority] ?? 2) ||
      a.dueDate.localeCompare(b.dueDate),
  )

  // 3. HW & Vendor Radar Next 5d
  const radarItems = []
  for (const w of workstreams) {
    if (!activeNpiProjIds.has(w.projectId)) continue
    if (w.status === 'Completed') continue
    const p = projMap.get(w.projectId)
    const po = pos.find((r) => r.workstreamId === w.id || (!r.workstreamId && r.projectId === w.projectId && r.supplierId === w.supplierId))
    const sup = supMap.get(w.supplierId || po?.supplierId || '')
    const deliveryStatus = po?.deliveryStatus || 'Not Started'
    if (deliveryStatus === 'Delivered') continue
    const exp = po?.expectedDelivery || w.targetDate || ''
    const missingPo = !po?.number
    const dueSoonOrLate = Boolean(exp && exp <= next5End)
    const isDelayed = w.status === 'Delayed'
    if (missingPo || dueSoonOrLate || isDelayed) {
      const reason = isDelayed
        ? 'Delayed'
        : exp && exp < today
          ? `Delivery late (${exp})`
          : dueSoonOrLate
            ? `ETA ${exp}`
            : 'Pending PO #'
      radarItems.push({
        code: p?.code || '',
        title: `${w.name || w.category}${sup ? ` · ${sup.name}` : ''}`,
        dueDate: exp || '—',
        tag: reason,
        rank: isDelayed || (exp && exp < today) ? 0 : dueSoonOrLate ? 1 : 2,
      })
    }
  }
  radarItems.sort((a, b) => a.rank - b.rank || a.dueDate.localeCompare(b.dueDate))

  // 4. Wins Closed Today + Open Quick Tasks
  const winsToday = []
  for (const t of tasks) {
    if (t.status === 'Completed' && (t.completionDate === today || String(t.updatedAt || '').slice(0, 10) === today)) {
      const p = projMap.get(t.projectId)
      winsToday.push({ code: p?.code || '', title: t.name, tag: 'DONE' })
    }
  }
  for (const m of milestones) {
    if (m.status === 'Completed' && (m.actualDate === today || String(m.updatedAt || '').slice(0, 10) === today)) {
      const p = projMap.get(m.projectId)
      winsToday.push({ code: p?.code || '', title: `Milestone: ${m.name}`, tag: 'DONE' })
    }
  }
  const openQuickNotes = quickNotes
    .filter((n) => n && !n.done && String(n.text || '').trim())
    .map((n) => ({ text: String(n.text).trim() }))

  const cap = (arr) => ({ items: arr.slice(0, 3), total: arr.length, moreCount: Math.max(0, arr.length - 3) })

  const closeOut = cap(slippingItems)
  const mustWin = cap(nextItems)
  const hwRadar = cap(radarItems)
  const wins = cap(winsToday)
  const notes = cap(openQuickNotes)

  return {
    today,
    isFriday,
    nextSectionTitle: isFriday ? "Next Week's Top 3 Must-Win" : "Tomorrow's Top 3 Must-Win",
    actionableCount: closeOut.total + mustWin.total + hwRadar.total + notes.total,
    closeOut,
    mustWin,
    hwRadar,
    wins,
    quickNotes: notes,
  }
}

async function maybeGenerateAiSummary(digest, cfg) {
  const apiKey = getServerAnthropicKey()
  if (!apiKey || cfg.useAiSummary === false) return null
  try {
    const prompt = [
      `Today is ${digest.today}. You are G-Bot for HW Tracker (semiconductor HW NPI project management).`,
      'Write exactly 3 concise, action-oriented executive bullets (max 18 words each, no markdown headers) summarizing the highest-risk items for an engineer at 5:00 PM:',
      JSON.stringify({
        closeOut: digest.closeOut,
        mustWin: digest.mustWin,
        hwRadar: digest.hwRadar,
        openQuickNotes: digest.quickNotes,
      }),
    ].join('\n')
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: 'claude-haiku-4-5-20251001',
        max_tokens: 220,
        messages: [{ role: 'user', content: prompt }],
      }),
      signal: AbortSignal.timeout(10000),
    })
    if (!res.ok) return null
    const json = await res.json()
    const text = Array.isArray(json?.content)
      ? json.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim()
      : ''
    return text || null
  } catch {
    return null
  }
}

function formatDigestText(digest, aiSummary) {
  const lines = [`HW Tracker — Daily 5:00 PM Briefing (${digest.today})`, '']
  if (aiSummary) {
    lines.push('G-Bot Executive Callout:', aiSummary, '')
  }
  const addSection = (title, sec, fmt) => {
    lines.push(`${title} (${sec.total}):`)
    if (sec.items.length === 0) {
      lines.push('  • All clear')
    } else {
      for (const item of sec.items) lines.push(`  • ${fmt(item)}`)
      if (sec.moreCount > 0) lines.push(`  • +${sec.moreCount} more`)
    }
    lines.push('')
  }
  addSection('1. Close Out / Slipping Today', digest.closeOut, (i) => `[${i.tag}] ${i.code ? `${i.code} · ` : ''}${i.title} (Due ${i.dueDate})`)
  addSection(`2. ${digest.nextSectionTitle}`, digest.mustWin, (i) => `[${i.tag}] ${i.code ? `${i.code} · ` : ''}${i.title} (${i.dueDate})`)
  addSection('3. HW & Vendor Radar (Next 5d)', digest.hwRadar, (i) => `[${i.tag}] ${i.code ? `${i.code} · ` : ''}${i.title}`)
  lines.push(`4. Wins Closed Today (${digest.wins.total}) & Open Quick Tasks (${digest.quickNotes.total}):`)
  if (digest.wins.items.length === 0 && digest.quickNotes.items.length === 0) {
    lines.push('  • None logged today')
  } else {
    for (const w of digest.wins.items) lines.push(`  • [WIN] ${w.code ? `${w.code} · ` : ''}${w.title}`)
    if (digest.wins.moreCount > 0) lines.push(`  • +${digest.wins.moreCount} more wins`)
    for (const n of digest.quickNotes.items) lines.push(`  • [QUICK] ${n.text}`)
    if (digest.quickNotes.moreCount > 0) lines.push(`  • +${digest.quickNotes.moreCount} more quick tasks`)
  }
  return lines.join('\n')
}

function formatDigestHtml(digest, aiSummary) {
  const renderList = (sec, fmt) => {
    if (sec.items.length === 0) return '<p style="margin:4px 0;color:#64748b;font-size:13px;">All clear ✓</p>'
    const lis = sec.items.map((i) => `<li style="margin:4px 0;font-size:13px;color:#1e293b;">${fmt(i)}</li>`).join('')
    const more = sec.moreCount > 0 ? `<li style="margin:4px 0;font-size:12px;color:#64748b;">+${sec.moreCount} more in HW Tracker</li>` : ''
    return `<ul style="margin:6px 0 0 18px;padding:0;">${lis}${more}</ul>`
  }
  const aiBlock = aiSummary
    ? `<div style="background:#fff7ed;border:1px solid #fed7aa;border-radius:10px;padding:12px;margin-bottom:16px;">
         <div style="font-weight:700;font-size:13px;color:#9a3412;margin-bottom:6px;">G-Bot Executive Callout</div>
         <div style="font-size:13px;color:#431407;white-space:pre-line;">${escapeHtml(aiSummary)}</div>
       </div>`
    : ''
  return `
  <div style="font-family:Inter,Segoe UI,Arial,sans-serif;max-width:640px;margin:0 auto;padding:20px;background:#f8fafc;color:#0f172a;">
    <div style="background:#0f172a;color:#ffffff;padding:16px 20px;border-radius:12px 12px 0 0;">
      <div style="font-size:16px;font-weight:700;">HW Tracker — Daily 5:00 PM Briefing</div>
      <div style="font-size:12px;color:#cbd5e1;margin-top:2px;">${escapeHtml(digest.today)} · ${digest.actionableCount} actionable item(s)</div>
    </div>
    <div style="background:#ffffff;border:1px solid #e2e8f0;border-top:none;border-radius:0 0 12px 12px;padding:18px 20px;">
      ${aiBlock}
      <h3 style="margin:0 0 4px;font-size:14px;color:#b91c1c;">1. Close Out / Slipping Today (${digest.closeOut.total})</h3>
      ${renderList(digest.closeOut, (i) => `<b>[${escapeHtml(i.tag)}]</b> ${i.code ? `<code>${escapeHtml(i.code)}</code> · ` : ''}${escapeHtml(i.title)} <span style="color:#64748b;">(Due ${escapeHtml(i.dueDate)})</span>`)}
      <h3 style="margin:16px 0 4px;font-size:14px;color:#1d4ed8;">2. ${escapeHtml(digest.nextSectionTitle)} (${digest.mustWin.total})</h3>
      ${renderList(digest.mustWin, (i) => `<b>[${escapeHtml(i.tag)}]</b> ${i.code ? `<code>${escapeHtml(i.code)}</code> · ` : ''}${escapeHtml(i.title)} <span style="color:#64748b;">(${escapeHtml(i.dueDate)})</span>`)}
      <h3 style="margin:16px 0 4px;font-size:14px;color:#b45309;">3. HW &amp; Vendor Radar — Next 5 Days (${digest.hwRadar.total})</h3>
      ${renderList(digest.hwRadar, (i) => `<b>[${escapeHtml(i.tag)}]</b> ${i.code ? `<code>${escapeHtml(i.code)}</code> · ` : ''}${escapeHtml(i.title)}`)}
      <h3 style="margin:16px 0 4px;font-size:14px;color:#047857;">4. Wins Closed Today (${digest.wins.total}) &amp; Open Quick Tasks (${digest.quickNotes.total})</h3>
      ${
        digest.wins.items.length === 0 && digest.quickNotes.items.length === 0
          ? '<p style="margin:4px 0;color:#64748b;font-size:13px;">None logged today.</p>'
          : `<ul style="margin:6px 0 0 18px;padding:0;">
              ${digest.wins.items.map((w) => `<li style="margin:4px 0;font-size:13px;"><b>[WIN]</b> ${w.code ? `<code>${escapeHtml(w.code)}</code> · ` : ''}${escapeHtml(w.title)}</li>`).join('')}
              ${digest.wins.moreCount > 0 ? `<li style="margin:4px 0;font-size:12px;color:#64748b;">+${digest.wins.moreCount} more wins</li>` : ''}
              ${digest.quickNotes.items.map((n) => `<li style="margin:4px 0;font-size:13px;"><b>[QUICK]</b> ${escapeHtml(n.text)}</li>`).join('')}
              ${digest.quickNotes.moreCount > 0 ? `<li style="margin:4px 0;font-size:12px;color:#64748b;">+${digest.quickNotes.moreCount} more quick tasks</li>` : ''}
             </ul>`
      }
      <p style="margin:18px 0 0;font-size:11px;color:#94a3b8;border-top:1px solid #f1f5f9;padding-top:10px;">Sent automatically by HW Tracker (${escapeHtml(os.hostname())}).</p>
    </div>
  </div>`
}

async function dispatchReminderDigest(cfg, digest, { isTest = false } = {}) {
  const aiSummary = await maybeGenerateAiSummary(digest, cfg)
  const subject = `${isTest ? '[TEST] ' : ''}HW Tracker 5:00 PM Briefing — ${digest.today} (${digest.closeOut.total} due/overdue)`
  const textBody = formatDigestText(digest, aiSummary)
  const htmlBody = formatDigestHtml(digest, aiSummary)
  const channels = {}
  const recipients = String(cfg.recipientEmail || '')
    .split(/[,;]/)
    .map((s) => s.trim())
    .filter(Boolean)

  const method = VALID_DELIVERY_METHODS.has(cfg.deliveryMethod) ? cfg.deliveryMethod : 'webhook'

  // 1. HTTP Webhook (Teams / Power Automate / Slack)
  if (method === 'webhook' && cfg.webhookUrl) {
    try {
      const res = await fetch(cfg.webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: subject,
          summary: subject,
          text: textBody,
          html: htmlBody,
          aiSummary,
          digest,
        }),
        signal: AbortSignal.timeout(12000),
      })
      channels.webhook = res.ok
        ? { ok: true, status: res.status }
        : { ok: false, error: `HTTP ${res.status}: ${(await res.text()).slice(0, 160)}` }
    } catch (err) {
      channels.webhook = { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  // 2. Resend REST API (Zero-dep)
  if (method === 'resend' && cfg.resendApiKey && recipients.length > 0) {
    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.resendApiKey}`,
        },
        body: JSON.stringify({
          from: cfg.resendFrom || 'HW Tracker <onboarding@resend.dev>',
          to: recipients,
          subject,
          html: htmlBody,
          text: textBody,
        }),
        signal: AbortSignal.timeout(12000),
      })
      const respText = await res.text()
      channels.resend = res.ok
        ? { ok: true, status: res.status }
        : { ok: false, error: `HTTP ${res.status}: ${respText.slice(0, 180)}` }
    } catch (err) {
      channels.resend = { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  // 3. SMTP via dynamic nodemailer import (optional)
  if (method === 'smtp' && cfg.smtpHost && recipients.length > 0) {
    try {
      const nodemailerMod = await import('nodemailer')
      const nodemailer = nodemailerMod.default || nodemailerMod
      const transporter = nodemailer.createTransport({
        host: cfg.smtpHost,
        port: Number(cfg.smtpPort) || 587,
        secure: Number(cfg.smtpPort) === 465,
        auth: cfg.smtpUser ? { user: cfg.smtpUser, pass: cfg.smtpPass || '' } : undefined,
      })
      await transporter.sendMail({
        from: cfg.smtpFrom || cfg.smtpUser || 'HW Tracker <hw-tracker@localhost>',
        to: recipients.join(', '),
        subject,
        text: textBody,
        html: htmlBody,
      })
      channels.smtp = { ok: true }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      channels.smtp = {
        ok: false,
        error: msg.includes('ERR_MODULE_NOT_FOUND') || msg.includes('Cannot find package')
          ? 'nodemailer is not installed. Run "npm install nodemailer" on the host PC to enable SMTP.'
          : msg,
      }
    }
  }

  const channelKeys = Object.keys(channels)
  const anyOk = channelKeys.some((k) => channels[k]?.ok)
  return {
    ok: channelKeys.length > 0 && anyOk,
    configuredChannels: channelKeys.length,
    channels,
    actionableCount: digest.actionableCount,
    usedAiSummary: Boolean(aiSummary),
    sentAt: new Date().toISOString(),
  }
}

let reminderTickRunning = false
async function runScheduledReminderCheck() {
  if (reminderTickRunning) return
  reminderTickRunning = true
  try {
    const cfg = loadReminderConfig()
    if (!cfg.enabled || cfg.deliveryMethod === 'manual') return
    const now = new Date()
    const dow = now.getDay()
    const activeDays = normalizeDaysOfWeek(cfg.daysOfWeek, cfg.weekdaysOnly !== false)
    if (!activeDays.includes(dow)) return
    const today = localYmd(now)
    const hm = localHm(now)
    if (hm < (cfg.time || '17:00')) return
    const state = loadReminderState()
    if (state.lastSentDate === today) return

    ensureDbFile()
    const dbObj = readJsonSafe(DB_FILE, createEmptyDb())
    const quickNotes = readQuickNotesFile()
    const digest = buildServerDigest(dbObj, quickNotes)

    if (digest.actionableCount === 0 && !cfg.sendAllGreen) {
      writeJsonAtomic(REMINDER_STATE_FILE, {
        lastSentDate: today,
        lastSentAt: new Date().toISOString(),
        lastResult: 'Skipped (0 actionable items · all green)',
      })
      return
    }

    const res = await dispatchReminderDigest(cfg, digest, { isTest: false })
    const summary =
      res.configuredChannels === 0
        ? 'No transport configured (add Webhook, Resend, or SMTP)'
        : res.ok
          ? `Sent via ${Object.entries(res.channels).filter(([, v]) => v.ok).map(([k]) => k).join(', ')}`
          : `Failed: ${Object.entries(res.channels).map(([k, v]) => `${k}: ${v.error || 'err'}`).join('; ')}`
    writeJsonAtomic(REMINDER_STATE_FILE, {
      lastSentDate: today,
      lastSentAt: res.sentAt,
      lastResult: summary,
    })
    console.log(`[Reminder Scheduler] ${today} ${hm} — ${summary}`)
  } catch (err) {
    console.error('[Reminder Scheduler] Error:', err)
  } finally {
    reminderTickRunning = false
  }
}

ensureDbFile()

const server = http.createServer(async (req, res) => {
  const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`)
  const pathname = decodeURIComponent(reqUrl.pathname)

  // Health check
  if (req.method === 'GET' && pathname === '/api/health') {
    return sendJson(res, 200, {
      ok: true,
      hostname: os.hostname(),
      port: PORT,
      dbPath: DB_FILE,
    })
  }

  // Server AI configuration status (never exposes the actual secret key)
  if (req.method === 'GET' && pathname === '/api/ai/status') {
    return sendJson(res, 200, {
      hasServerKey: Boolean(getServerAnthropicKey()),
      defaultModel: getServerAnthropicModel(),
    })
  }

  // Read database JSON
  if (req.method === 'GET' && pathname === '/api/db') {
    try {
      ensureDbFile()
      const raw = fs.readFileSync(DB_FILE, 'utf8')
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      })
      return res.end(raw)
    } catch (err) {
      return sendJson(res, 500, { error: String(err) })
    }
  }

  // Save database JSON atomically
  if (req.method === 'PUT' && pathname === '/api/db') {
    try {
      const raw = await readRequestBody(req)
      const parsed = JSON.parse(raw)
      if (!parsed || parsed.app !== 'npi-project-manager' || !parsed.data) {
        return sendJson(res, 400, { error: 'Invalid database payload' })
      }
      ensureDbFile()
      const tmpFile = `${DB_FILE}.tmp`
      fs.writeFileSync(tmpFile, JSON.stringify(parsed, null, 2), 'utf8')
      fs.renameSync(tmpFile, DB_FILE)
      return sendJson(res, 200, { ok: true, savedAt: new Date().toISOString() })
    } catch (err) {
      return sendJson(res, 500, { error: String(err) })
    }
  }

  // Quick notes sync (so server-side 5:00 PM digests include open Quick Tasks)
  if (req.method === 'GET' && pathname === '/api/quick-notes') {
    return sendJson(res, 200, { notes: readQuickNotesFile() })
  }

  if (req.method === 'PUT' && pathname === '/api/quick-notes') {
    try {
      const raw = await readRequestBody(req, 2 * 1024 * 1024)
      const parsed = JSON.parse(raw)
      const notes = Array.isArray(parsed?.notes) ? parsed.notes : Array.isArray(parsed) ? parsed : null
      if (!notes) return sendJson(res, 400, { error: 'Expected { notes: [...] } array' })
      writeJsonAtomic(QUICK_NOTES_FILE, notes)
      return sendJson(res, 200, { ok: true, count: notes.length })
    } catch (err) {
      return sendJson(res, 500, { error: String(err) })
    }
  }

  // Reminder scheduler configuration (secrets are never exposed back to the browser)
  if (req.method === 'GET' && pathname === '/api/reminders/config') {
    const cfg = loadReminderConfig()
    const state = loadReminderState()
    return sendJson(res, 200, sanitizeReminderConfigForClient(cfg, state))
  }

  if (req.method === 'PUT' && pathname === '/api/reminders/config') {
    try {
      const raw = await readRequestBody(req, 256 * 1024)
      const body = JSON.parse(raw)
      const existing = readJsonSafe(REMINDER_CONFIG_FILE, {})
      const next = { ...existing }
      if (typeof body.enabled === 'boolean') next.enabled = body.enabled
      if (typeof body.time === 'string' && /^\d{2}:\d{2}$/.test(body.time.trim())) next.time = body.time.trim()
      if (typeof body.weekdaysOnly === 'boolean') next.weekdaysOnly = body.weekdaysOnly
      if (Array.isArray(body.daysOfWeek)) {
        next.daysOfWeek = normalizeDaysOfWeek(body.daysOfWeek, true)
      }
      if (typeof body.deliveryMethod === 'string' && VALID_DELIVERY_METHODS.has(body.deliveryMethod)) {
        next.deliveryMethod = body.deliveryMethod
      }
      if (typeof body.sendAllGreen === 'boolean') next.sendAllGreen = body.sendAllGreen
      if (typeof body.useAiSummary === 'boolean') next.useAiSummary = body.useAiSummary
      if (typeof body.webhookUrl === 'string') next.webhookUrl = body.webhookUrl.trim()
      if (typeof body.resendFrom === 'string') next.resendFrom = body.resendFrom.trim()
      if (typeof body.recipientEmail === 'string') next.recipientEmail = body.recipientEmail.trim()
      if (typeof body.smtpHost === 'string') next.smtpHost = body.smtpHost.trim()
      if (body.smtpPort !== undefined) next.smtpPort = Number(body.smtpPort) || 587
      if (typeof body.smtpUser === 'string') next.smtpUser = body.smtpUser.trim()
      if (typeof body.smtpFrom === 'string') next.smtpFrom = body.smtpFrom.trim()

      if (body.clearResendKey) {
        delete next.resendApiKey
      } else if (typeof body.resendApiKey === 'string' && body.resendApiKey.trim()) {
        next.resendApiKey = body.resendApiKey.trim()
      }

      if (body.clearSmtpPass) {
        delete next.smtpPass
      } else if (typeof body.smtpPass === 'string' && body.smtpPass.trim()) {
        next.smtpPass = body.smtpPass.trim()
      }

      writeJsonAtomic(REMINDER_CONFIG_FILE, next)
      const merged = loadReminderConfig()
      const state = loadReminderState()
      return sendJson(res, 200, sanitizeReminderConfigForClient(merged, state))
    } catch (err) {
      return sendJson(res, 500, { error: String(err) })
    }
  }

  // Send a test 5:00 PM reminder immediately via all configured transports
  if (req.method === 'POST' && pathname === '/api/reminders/send-test') {
    try {
      const cfg = loadReminderConfig()
      ensureDbFile()
      const dbObj = readJsonSafe(DB_FILE, createEmptyDb())
      const quickNotes = readQuickNotesFile()
      const digest = buildServerDigest(dbObj, quickNotes)
      const result = await dispatchReminderDigest(cfg, digest, { isTest: true })
      if (result.configuredChannels === 0) {
        return sendJson(res, 400, {
          ...result,
          error: 'No delivery transport configured. Add a Webhook URL, Resend API Key + Recipient Email, or SMTP Host + Recipient Email first.',
        })
      }
      return sendJson(res, result.ok ? 200 : 502, result)
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) })
    }
  }

  // AI Proxy endpoint (avoids browser CORS issues for Anthropic Claude API)
  if (req.method === 'POST' && pathname === '/api/ai/chat') {
    try {
      const raw = await readRequestBody(req, 5 * 1024 * 1024)
      const parsed = JSON.parse(raw)
      const targetUrl = typeof parsed?.url === 'string' ? parsed.url.trim() : ''
      if (!targetUrl || !targetUrl.startsWith('https://')) {
        return sendJson(res, 400, { error: 'Invalid AI target URL. Only https:// endpoints are allowed.' })
      }
      const allowedHeaders = { 'Content-Type': 'application/json' }
      if (parsed?.headers && typeof parsed.headers === 'object') {
        for (const [k, v] of Object.entries(parsed.headers)) {
          const lower = k.toLowerCase()
          if (typeof v === 'string' && v.trim() && ['x-api-key', 'anthropic-version', 'authorization'].includes(lower)) {
            allowedHeaders[k] = v.trim()
          }
        }
      }
      // Inject server-side ANTHROPIC_API_KEY from .env when targeting Anthropic and client didn't send a key
      const hasClientKey = Object.keys(allowedHeaders).some((k) => k.toLowerCase() === 'x-api-key')
      if (targetUrl.startsWith('https://api.anthropic.com/') && !hasClientKey) {
        const serverKey = getServerAnthropicKey()
        if (!serverKey) {
          return sendJson(res, 400, {
            error: 'No Claude API key provided. Add ANTHROPIC_API_KEY in .env or enter your key in Settings.',
          })
        }
        allowedHeaders['x-api-key'] = serverKey
      }
      const upstream = await fetch(targetUrl, {
        method: 'POST',
        headers: allowedHeaders,
        body: JSON.stringify(parsed?.body ?? {}),
      })
      const text = await upstream.text()
      res.writeHead(upstream.status, {
        'Content-Type': upstream.headers.get('content-type') || 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      })
      return res.end(text)
    } catch (err) {
      return sendJson(res, 502, { error: `AI proxy error: ${err instanceof Error ? err.message : String(err)}` })
    }
  }

  // Serve static files from dist/
  if (req.method === 'GET' || req.method === 'HEAD') {
    const safePath = path.normalize(pathname).replace(/^(\.\.[/\\])+/, '')
    let filePath = path.join(DIST_DIR, safePath === '/' || safePath === '\\' ? 'index.html' : safePath)

    if (!filePath.startsWith(DIST_DIR)) {
      res.writeHead(403)
      return res.end('Forbidden')
    }

    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      // SPA fallback to dist/index.html
      filePath = path.join(DIST_DIR, 'index.html')
    }

    if (!fs.existsSync(filePath)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
      return res.end('Production build not found. Run "npm run build" first.')
    }

    const ext = path.extname(filePath).toLowerCase()
    const mime = MIME_TYPES[ext] || 'application/octet-stream'
    res.writeHead(200, {
      'Content-Type': mime,
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable',
    })
    if (req.method === 'HEAD') return res.end()
    return fs.createReadStream(filePath).pipe(res)
  }

  res.writeHead(405)
  res.end('Method Not Allowed')
})

server.listen(PORT, HOST, () => {
  const pcName = os.hostname()
  console.log(`HW Tracker server running:`)
  console.log(`  Local:   http://localhost:${PORT}`)
  console.log(`  Network: http://${pcName}:${PORT}`)
  console.log(`  DB File: ${DB_FILE}`)
  const rCfg = loadReminderConfig()
  console.log(
    `  Reminders: ${rCfg.enabled ? `enabled (${rCfg.time}${rCfg.weekdaysOnly ? ' Mon-Fri' : ' daily'})` : 'disabled (enable in Settings or .env)'}`,
  )
  setInterval(() => {
    void runScheduledReminderCheck()
  }, 60_000)
  // Run an initial check 5s after startup in case server booted right after scheduled time
  setTimeout(() => {
    void runScheduledReminderCheck()
  }, 5_000)
})
