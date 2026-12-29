import { db } from '@/database/db'
import { isArchivedProject, type Milestone, type PoRecord, type Priority, type Project, type Supplier, type Task, type Workstream } from '@/types'
import { todayStr } from '@/utils/helpers'

export const REMINDER_SNOOZE_KEY = 'npi.reminders.snoozedDate'
export const REMINDER_SYNC_EVENT = 'npi-reminder-sync'
export const GBOT_OPEN_EVENT = 'npi-gbot-open'
const QUICK_NOTES_KEY = 'npi.overview.quickNotes'

export interface QuickNoteSnapshot {
  id: string
  text: string
  done: boolean
  createdAt?: string
}

export interface DigestItem {
  id: string
  kind: 'task' | 'milestone' | 'deliverable' | 'win' | 'note'
  projectId?: string
  code: string
  title: string
  dueDate: string
  tag: string
  severity: 'red' | 'amber' | 'blue' | 'green'
}

export interface DigestSection {
  items: DigestItem[]
  total: number
  moreCount: number
}

export type ReminderUrgency = 'red' | 'amber' | 'none'

export interface DailyBriefing {
  today: string
  isFriday: boolean
  nextSectionTitle: string
  urgentCount: number
  overdueCount: number
  dueTodayCount: number
  actionableCount: number
  urgency: ReminderUrgency
  closeOut: DigestSection
  mustWin: DigestSection
  hwRadar: DigestSection
  wins: DigestSection
  quickNotes: DigestSection
}

export type ReminderDeliveryMethod = 'webhook' | 'smtp' | 'resend' | 'manual'

export interface ReminderConfigResponse {
  enabled: boolean
  time: string
  weekdaysOnly: boolean
  daysOfWeek: number[]
  deliveryMethod: ReminderDeliveryMethod
  sendAllGreen: boolean
  useAiSummary: boolean
  webhookUrl: string
  resendFrom: string
  recipientEmail: string
  smtpHost: string
  smtpPort: number
  smtpUser: string
  smtpFrom: string
  hasResendKey: boolean
  hasEnvResendKey: boolean
  hasSmtpPass: boolean
  hasEnvSmtpPass: boolean
  hasAiKey: boolean
  lastSentDate: string | null
  lastSentAt: string | null
  lastResult: string | null
}

export interface ReminderConfigUpdate {
  enabled?: boolean
  time?: string
  weekdaysOnly?: boolean
  daysOfWeek?: number[]
  deliveryMethod?: ReminderDeliveryMethod
  sendAllGreen?: boolean
  useAiSummary?: boolean
  webhookUrl?: string
  resendApiKey?: string
  clearResendKey?: boolean
  resendFrom?: string
  recipientEmail?: string
  smtpHost?: string
  smtpPort?: number
  smtpUser?: string
  smtpPass?: string
  clearSmtpPass?: boolean
  smtpFrom?: string
}

export interface ReminderTestResponse {
  ok: boolean
  configuredChannels?: number
  channels?: Record<string, { ok: boolean; status?: number; error?: string }>
  actionableCount?: number
  usedAiSummary?: boolean
  sentAt?: string
  error?: string
}

const PRIORITY_RANK: Record<Priority, number> = {
  Critical: 0,
  High: 1,
  Medium: 2,
  Low: 3,
}

function pad2(n: number) {
  return String(n).padStart(2, '0')
}

function addDaysLocal(ymd: string, delta: number): string {
  const [y, m, d] = ymd.split('-').map(Number)
  const dt = new Date(y, (m || 1) - 1, d || 1)
  dt.setDate(dt.getDate() + delta)
  return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`
}

export function readLocalQuickNotes(): QuickNoteSnapshot[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = window.localStorage.getItem(QUICK_NOTES_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as QuickNoteSnapshot[]) : []
  } catch {
    return []
  }
}

function capSection(items: DigestItem[], limit = 3): DigestSection {
  return {
    items: items.slice(0, limit),
    total: items.length,
    moreCount: Math.max(0, items.length - limit),
  }
}

export function computeDailyBriefingFromData(input: {
  projects: Project[]
  workstreams: Workstream[]
  tasks: Task[]
  milestones: Milestone[]
  poRecords: PoRecord[]
  suppliers: Supplier[]
  quickNotes: QuickNoteSnapshot[]
  today?: string
}): DailyBriefing {
  const today = input.today || todayStr()
  const [y, m, d] = today.split('-').map(Number)
  const todayDate = new Date(y, (m || 1) - 1, d || 1)
  const isFriday = todayDate.getDay() === 5
  const nextStart = isFriday ? addDaysLocal(today, 3) : addDaysLocal(today, 1)
  const nextEnd = isFriday ? addDaysLocal(today, 7) : addDaysLocal(today, 1)
  const next5End = addDaysLocal(today, 5)

  const projMap = new Map(input.projects.map((p) => [p.id, p]))
  const supMap = new Map(input.suppliers.map((s) => [s.id, s]))
  const activeProjIds = new Set(input.projects.filter((p) => !isArchivedProject(p)).map((p) => p.id))
  const activeNpiProjIds = new Set(
    input.projects.filter((p) => !isArchivedProject(p) && !p.isNonNpi).map((p) => p.id),
  )

  // 1. Close Out / Slipping Today
  const closeOutRaw: Array<DigestItem & { prioRank: number }> = []
  let overdueCount = 0
  let dueTodayCount = 0

  for (const t of input.tasks) {
    if (!activeProjIds.has(t.projectId)) continue
    if (t.status === 'Completed' || t.status === 'Cancelled' || !t.dueDate) continue
    if (t.dueDate <= today) {
      const isOverdue = t.dueDate < today
      if (isOverdue) overdueCount++
      else dueTodayCount++
      const p = projMap.get(t.projectId)
      closeOutRaw.push({
        id: `task-${t.id}`,
        kind: 'task',
        projectId: t.projectId,
        code: p?.code ?? '',
        title: t.name,
        dueDate: t.dueDate,
        tag: isOverdue ? 'OVERDUE' : 'DUE TODAY',
        severity: isOverdue ? 'red' : 'amber',
        prioRank: PRIORITY_RANK[t.priority] ?? 2,
      })
    }
  }

  for (const ms of input.milestones) {
    if (!activeProjIds.has(ms.projectId)) continue
    if (ms.status === 'Completed' || !ms.targetDate) continue
    const dt = ms.actualDate || ms.targetDate
    if (dt <= today) {
      const isOverdue = dt < today
      if (isOverdue) overdueCount++
      else dueTodayCount++
      const p = projMap.get(ms.projectId)
      closeOutRaw.push({
        id: `ms-${ms.id}`,
        kind: 'milestone',
        projectId: ms.projectId,
        code: p?.code ?? '',
        title: `Milestone: ${ms.name}`,
        dueDate: dt,
        tag: isOverdue ? 'OVERDUE' : 'DUE TODAY',
        severity: isOverdue ? 'red' : 'amber',
        prioRank: 1,
      })
    }
  }

  closeOutRaw.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.prioRank - b.prioRank)

  // 2. Tomorrow's Top 3 Must-Win (Friday previews next week)
  const mustWinRaw: Array<DigestItem & { prioRank: number }> = []
  for (const t of input.tasks) {
    if (!activeProjIds.has(t.projectId)) continue
    if (t.status === 'Completed' || t.status === 'Cancelled' || !t.dueDate) continue
    if (t.dueDate >= nextStart && t.dueDate <= nextEnd) {
      const p = projMap.get(t.projectId)
      mustWinRaw.push({
        id: `next-task-${t.id}`,
        kind: 'task',
        projectId: t.projectId,
        code: p?.code ?? '',
        title: t.name,
        dueDate: t.dueDate,
        tag: t.priority,
        severity: t.priority === 'Critical' ? 'red' : t.priority === 'High' ? 'amber' : 'blue',
        prioRank: PRIORITY_RANK[t.priority] ?? 2,
      })
    }
  }

  for (const ms of input.milestones) {
    if (!activeProjIds.has(ms.projectId)) continue
    if (ms.status === 'Completed' || !ms.targetDate) continue
    const dt = ms.actualDate || ms.targetDate
    if (dt >= nextStart && dt <= nextEnd) {
      const p = projMap.get(ms.projectId)
      mustWinRaw.push({
        id: `next-ms-${ms.id}`,
        kind: 'milestone',
        projectId: ms.projectId,
        code: p?.code ?? '',
        title: `Milestone: ${ms.name}`,
        dueDate: dt,
        tag: 'MILESTONE',
        severity: 'amber',
        prioRank: 1,
      })
    }
  }

  mustWinRaw.sort((a, b) => a.prioRank - b.prioRank || a.dueDate.localeCompare(b.dueDate))

  // 3. HW & Vendor Radar Next 5d
  const radarRaw: Array<DigestItem & { rank: number }> = []
  let lateRadarCount = 0
  for (const w of input.workstreams) {
    if (!activeNpiProjIds.has(w.projectId)) continue
    if (w.status === 'Completed') continue
    const p = projMap.get(w.projectId)
    const po = input.poRecords.find(
      (r) =>
        r.workstreamId === w.id ||
        (!r.workstreamId && r.projectId === w.projectId && r.supplierId === w.supplierId),
    )
    const deliveryStatus = po?.deliveryStatus || 'Not Started'
    if (deliveryStatus === 'Delivered') continue
    const sup = supMap.get(w.supplierId || po?.supplierId || '')
    const exp = po?.expectedDelivery || w.targetDate || ''
    const missingPo = !po?.number
    const dueSoonOrLate = Boolean(exp && exp <= next5End)
    const isDelayed = w.status === 'Delayed'
    if (missingPo || dueSoonOrLate || isDelayed) {
      const isLate = isDelayed || Boolean(exp && exp < today)
      if (isLate) lateRadarCount++
      const tag = isDelayed
        ? 'Delayed'
        : exp && exp < today
          ? `Late (${exp})`
          : dueSoonOrLate
            ? `ETA ${exp}`
            : 'Pending PO #'
      radarRaw.push({
        id: `ws-${w.id}`,
        kind: 'deliverable',
        projectId: w.projectId,
        code: p?.code ?? '',
        title: `${w.name || w.category}${sup ? ` · ${sup.name}` : ''}`,
        dueDate: exp || '—',
        tag,
        severity: isLate ? 'red' : 'amber',
        rank: isLate ? 0 : dueSoonOrLate ? 1 : 2,
      })
    }
  }
  radarRaw.sort((a, b) => a.rank - b.rank || a.dueDate.localeCompare(b.dueDate))

  // 4. Wins Closed Today + Open Quick Tasks
  const winsRaw: DigestItem[] = []
  for (const t of input.tasks) {
    if (t.status === 'Completed' && (t.completionDate === today || t.updatedAt?.slice(0, 10) === today)) {
      const p = projMap.get(t.projectId)
      winsRaw.push({
        id: `win-t-${t.id}`,
        kind: 'win',
        projectId: t.projectId,
        code: p?.code ?? '',
        title: t.name,
        dueDate: today,
        tag: 'DONE',
        severity: 'green',
      })
    }
  }
  for (const ms of input.milestones) {
    if (ms.status === 'Completed' && (ms.actualDate === today || ms.updatedAt?.slice(0, 10) === today)) {
      const p = projMap.get(ms.projectId)
      winsRaw.push({
        id: `win-m-${ms.id}`,
        kind: 'win',
        projectId: ms.projectId,
        code: p?.code ?? '',
        title: `Milestone: ${ms.name}`,
        dueDate: today,
        tag: 'DONE',
        severity: 'green',
      })
    }
  }

  const notesRaw: DigestItem[] = input.quickNotes
    .filter((n) => !n.done && n.text.trim())
    .map((n) => ({
      id: `note-${n.id}`,
      kind: 'note',
      code: '',
      title: n.text.trim(),
      dueDate: n.createdAt || today,
      tag: 'QUICK',
      severity: 'blue',
    }))

  const closeOut = capSection(closeOutRaw)
  const mustWin = capSection(mustWinRaw)
  const hwRadar = capSection(radarRaw)
  const wins = capSection(winsRaw)
  const quickNotes = capSection(notesRaw)

  const urgentCount = overdueCount + dueTodayCount + lateRadarCount
  const urgency: ReminderUrgency =
    overdueCount > 0 || lateRadarCount > 0 ? 'red' : dueTodayCount > 0 || hwRadar.total > 0 ? 'amber' : 'none'

  return {
    today,
    isFriday,
    nextSectionTitle: isFriday ? "Next Week's Top 3 Must-Win" : "Tomorrow's Top 3 Must-Win",
    urgentCount,
    overdueCount,
    dueTodayCount,
    actionableCount: closeOut.total + mustWin.total + hwRadar.total + quickNotes.total,
    urgency,
    closeOut,
    mustWin,
    hwRadar,
    wins,
    quickNotes,
  }
}

export async function buildDailyBriefing(today?: string): Promise<DailyBriefing> {
  const [projects, workstreams, tasks, milestones, poRecords, suppliers] = await Promise.all([
    db.projects.toArray(),
    db.workstreams.toArray(),
    db.tasks.toArray(),
    db.milestones.toArray(),
    db.poRecords.toArray(),
    db.suppliers.toArray(),
  ])
  return computeDailyBriefingFromData({
    projects,
    workstreams,
    tasks,
    milestones,
    poRecords,
    suppliers,
    quickNotes: readLocalQuickNotes(),
    today,
  })
}

export function formatDigestPlainText(briefing: DailyBriefing): string {
  const lines: string[] = [`HW Tracker — Daily 5:00 PM Briefing (${briefing.today})`, '']

  const pushSec = (heading: string, sec: DigestSection, formatLine: (i: DigestItem) => string) => {
    lines.push(`${heading} (${sec.total}):`)
    if (sec.items.length === 0) {
      lines.push('  • All clear')
    } else {
      for (const item of sec.items) lines.push(`  • ${formatLine(item)}`)
      if (sec.moreCount > 0) lines.push(`  • +${sec.moreCount} more`)
    }
    lines.push('')
  }

  pushSec(
    '1. Close Out / Slipping Today',
    briefing.closeOut,
    (i) => `[${i.tag}] ${i.code ? `${i.code} · ` : ''}${i.title} (Due ${i.dueDate})`,
  )
  pushSec(
    `2. ${briefing.nextSectionTitle}`,
    briefing.mustWin,
    (i) => `[${i.tag}] ${i.code ? `${i.code} · ` : ''}${i.title} (${i.dueDate})`,
  )
  pushSec(
    '3. HW & Vendor Radar (Next 5d)',
    briefing.hwRadar,
    (i) => `[${i.tag}] ${i.code ? `${i.code} · ` : ''}${i.title}`,
  )

  lines.push(`4. Wins Closed Today (${briefing.wins.total}) & Open Quick Tasks (${briefing.quickNotes.total}):`)
  if (briefing.wins.items.length === 0 && briefing.quickNotes.items.length === 0) {
    lines.push('  • None logged today')
  } else {
    for (const w of briefing.wins.items) lines.push(`  • [WIN] ${w.code ? `${w.code} · ` : ''}${w.title}`)
    if (briefing.wins.moreCount > 0) lines.push(`  • +${briefing.wins.moreCount} more wins`)
    for (const n of briefing.quickNotes.items) lines.push(`  • [QUICK] ${n.title}`)
    if (briefing.quickNotes.moreCount > 0) lines.push(`  • +${briefing.quickNotes.moreCount} more quick tasks`)
  }

  return lines.join('\n')
}

export function buildMailtoDigestUrl(briefing: DailyBriefing, recipientEmail = ''): string {
  const subject = `HW Tracker 5:00 PM Briefing — ${briefing.today} (${briefing.closeOut.total} due/overdue)`
  const body = formatDigestPlainText(briefing)
  const to = recipientEmail.trim()
  return `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`
}

// ---------- Snooze Helpers ----------

export function isBriefingSnoozedToday(): boolean {
  if (typeof window === 'undefined') return false
  try {
    return window.localStorage.getItem(REMINDER_SNOOZE_KEY) === todayStr()
  } catch {
    return false
  }
}

export function snoozeBriefingToday(): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(REMINDER_SNOOZE_KEY, todayStr())
    window.dispatchEvent(new Event(REMINDER_SYNC_EVENT))
  } catch {
    // ignore storage errors
  }
}

export function clearBriefingSnooze(): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.removeItem(REMINDER_SNOOZE_KEY)
    window.dispatchEvent(new Event(REMINDER_SYNC_EVENT))
  } catch {
    // ignore storage errors
  }
}

export function openGbotDrawer(opts?: { showBriefing?: boolean; prompt?: string }): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent(GBOT_OPEN_EVENT, { detail: opts ?? {} }))
}

// ---------- Browser Notification Helper ----------

export function getBrowserNotificationPermission(): NotificationPermission | 'unsupported' {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported'
  return window.Notification.permission
}

export async function requestBrowserNotificationPermission(): Promise<NotificationPermission | 'unsupported'> {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported'
  if (window.Notification.permission === 'granted') return 'granted'
  try {
    return await window.Notification.requestPermission()
  } catch {
    return window.Notification.permission
  }
}

export function sendBrowserDigestNotification(briefing: DailyBriefing): boolean {
  if (typeof window === 'undefined' || !('Notification' in window)) return false
  if (window.Notification.permission !== 'granted') return false
  const body =
    briefing.closeOut.total > 0
      ? `${briefing.closeOut.total} item(s) due/overdue today · ${briefing.hwRadar.total} HW radar alert(s).`
      : `${briefing.mustWin.total} upcoming must-win item(s) · ${briefing.quickNotes.total} open quick task(s).`
  new window.Notification(`HW Tracker Daily Briefing (${briefing.today})`, {
    body,
    icon: '/favicon.svg',
  })
  return true
}

// ---------- Server Sync & API Helpers ----------

let quickNotesSyncTimer: number | null = null

export async function syncQuickNotesToServer(notes?: QuickNoteSnapshot[]): Promise<boolean> {
  if (typeof fetch === 'undefined') return false
  const payload = notes ?? readLocalQuickNotes()
  try {
    const res = await fetch('/api/quick-notes', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ notes: payload }),
    })
    return res.ok
  } catch {
    return false
  }
}

export function scheduleQuickNotesSync(): void {
  if (typeof window === 'undefined') return
  if (quickNotesSyncTimer !== null) window.clearTimeout(quickNotesSyncTimer)
  quickNotesSyncTimer = window.setTimeout(() => {
    void syncQuickNotesToServer()
  }, 400)
}

export async function fetchReminderConfig(): Promise<ReminderConfigResponse | null> {
  try {
    const res = await fetch('/api/reminders/config', { cache: 'no-store' })
    if (!res.ok) return null
    const ct = res.headers.get('content-type') || ''
    if (!ct.includes('application/json')) return null
    return (await res.json()) as ReminderConfigResponse
  } catch {
    return null
  }
}

export async function saveReminderConfig(update: ReminderConfigUpdate): Promise<ReminderConfigResponse> {
  const res = await fetch('/api/reminders/config', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(update),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data?.error || `Failed to save reminder settings (HTTP ${res.status})`)
  return data as ReminderConfigResponse
}

export async function sendTestReminder(): Promise<ReminderTestResponse> {
  await syncQuickNotesToServer()
  const res = await fetch('/api/reminders/send-test', { method: 'POST' })
  const data = (await res.json().catch(() => ({}))) as ReminderTestResponse
  if (!res.ok && !data.channels) {
    throw new Error(data?.error || `Test reminder failed (HTTP ${res.status})`)
  }
  return data
}
