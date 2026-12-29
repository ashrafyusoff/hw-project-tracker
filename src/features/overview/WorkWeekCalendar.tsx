import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { AlertTriangle, ArrowLeftRight, ArrowRight, Calendar, CalendarDays, Check, CheckSquare, ChevronDown, ChevronLeft, ChevronRight, ClipboardPaste, Copy, GripVertical, Link2, Plus, Scissors, Star, X } from 'lucide-react'
import type { Milestone, Priority, Project, Task, Workstream } from '@/types'
import { Badge, Button, Card } from '@/components/ui'
import { usePersistedState } from '@/hooks/usePersistedState'
import {
  duplicateTaskToDate,
  linkTaskAfter,
  pushTaskAfter,
  rescheduleTask,
  swapTaskDates,
  updateTask,
  type CascadeResult,
} from '@/services/taskService'
import { computeProjectScheduleMetrics, wouldCreateCycle, type TaskScheduleMetric } from '@/services/scheduleService'
import { duplicateMilestoneToDate, rescheduleMilestone } from '@/services/milestoneService'
import { notify, type ToastAction } from '@/services/toastService'
import { undoLastAction } from '@/services/undoService'
import { TaskFormBody } from '@/features/tasks/TaskForm'
import { MilestoneFormBody } from '@/features/tasks/MilestoneForm'
import { cn, todayStr } from '@/utils/helpers'

const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'] as const
const MINI_DAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'] as const

export function toYmd(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export function parseYmd(s: string): Date {
  const [y, m, d] = s.split('-').map(Number)
  return new Date(y, m - 1, d)
}

export function addDays(d: Date, n: number): Date {
  const out = new Date(d)
  out.setDate(out.getDate() + n)
  return out
}

/** Returns the Monday of the week for `d`. */
export function getMondayOfWeek(d: Date): Date {
  const copy = new Date(d.getFullYear(), d.getMonth(), d.getDate())
  const day = copy.getDay() // 0 = Sun, 1 = Mon, ..., 6 = Sat
  const diff = day === 0 ? -6 : 1 - day
  copy.setDate(copy.getDate() + diff)
  return copy
}

/** ISO 8601 week number (1..53) */
export function getIsoWeek(d: Date): number {
  const date = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()))
  const dayNum = date.getUTCDay() || 7
  date.setUTCDate(date.getUTCDate() + 4 - dayNum)
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1))
  return Math.ceil(((date.getTime() - yearStart.getTime()) / 86400000 + 1) / 7)
}

/** Maps any date (including Sat/Sun) into the 5-day workweek (Sat/Sun snap to Friday of that workweek). */
function snapToWorkdayYmd(ymd: string): string {
  const d = parseYmd(ymd)
  const dow = d.getDay()
  if (dow === 6) return toYmd(addDays(d, -1))
  if (dow === 0) return toYmd(addDays(d, -2))
  return ymd
}

/** Builds a calendar grid for the given month.
 *  `hideEndOverflow`: blanks out days after the last day of `month` (used at the end of the 1st mini calendar).
 *  `hideStartOverflow`: blanks out days before the 1st day of `month` (used at the beginning of the 2nd mini calendar).
 */
function buildMiniMonthWeeks(year: number, month: number, opts: { hideStartOverflow?: boolean; hideEndOverflow?: boolean }) {
  const firstOfMonth = new Date(year, month, 1)
  const lastOfMonth = new Date(year, month + 1, 0)
  const startMonday = getMondayOfWeek(firstOfMonth)
  const rows: {
    ww: number
    monday: Date
    mondayYmd: string
    days: { date: Date; ymd: string; dayNum: number; inMonth: boolean; isWeekday: boolean; hidden: boolean }[]
  }[] = []

  let cur = startMonday
  while (cur <= lastOfMonth) {
    const monday = new Date(cur)
    const ww = getIsoWeek(monday)
    const days = Array.from({ length: 7 }, (_, i) => {
      const d = addDays(monday, i)
      const beforeMonth = d < firstOfMonth
      const afterMonth = d > lastOfMonth
      const hidden = !!(opts.hideStartOverflow && beforeMonth) || !!(opts.hideEndOverflow && afterMonth)
      return {
        date: d,
        ymd: toYmd(d),
        dayNum: d.getDate(),
        inMonth: d.getMonth() === month,
        isWeekday: i < 5,
        hidden,
      }
    })
    rows.push({ ww, monday, mondayYmd: toYmd(monday), days })
    cur = addDays(cur, 7)
  }
  return {
    title: firstOfMonth.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }),
    rows,
  }
}

interface ItemRef {
  kind: 'task' | 'milestone'
  id: string
  name: string
}

interface ClipboardItem extends ItemRef {
  mode: 'copy' | 'cut'
}

interface TaskDropMenuState {
  draggedTask: Task
  targetTask: Task
  targetYmd: string
  ww: number
  x: number
  y: number
}

const PRIORITY_ORDER: Record<Priority, number> = {
  Critical: 0,
  High: 1,
  Medium: 2,
  Low: 3,
}

const PRIORITY_ITEMS: { priority: Priority; boxCls: string; cardCls: string }[] = [
  {
    priority: 'Critical',
    boxCls: 'bg-red-500 border-red-700',
    cardCls: 'border-red-400 bg-red-100/90 text-red-950',
  },
  {
    priority: 'High',
    boxCls: 'bg-amber-400 border-amber-600',
    cardCls: 'border-amber-400 bg-amber-100/90 text-amber-950',
  },
  {
    priority: 'Medium',
    boxCls: 'bg-blue-500 border-blue-700',
    cardCls: 'border-blue-400 bg-blue-100/90 text-blue-950',
  },
  {
    priority: 'Low',
    boxCls: 'bg-slate-300 border-slate-500',
    cardCls: 'border-slate-300 bg-slate-100 text-slate-900',
  },
]

const PRIORITY_CARD_STYLE: Record<Priority, string> = {
  Critical: PRIORITY_ITEMS[0].cardCls,
  High: PRIORITY_ITEMS[1].cardCls,
  Medium: PRIORITY_ITEMS[2].cardCls,
  Low: PRIORITY_ITEMS[3].cardCls,
}

function isTaskOverdue(t: Task, today: string): boolean {
  return t.status !== 'Completed' && t.status !== 'Cancelled' && !!t.dueDate && t.dueDate < today
}

// Completed tasks are green, Cancelled tasks are dark grey; active tasks are coloured by priority
function taskCardStyle(t: Task): string {
  if (t.status === 'Completed') return 'border-emerald-400 bg-emerald-100/90 text-emerald-950'
  if (t.status === 'Cancelled') return 'border-slate-500 bg-slate-600 text-slate-100 dark:border-slate-600 dark:bg-slate-700/95 dark:text-slate-200'
  return PRIORITY_CARD_STYLE[t.priority] ?? PRIORITY_CARD_STYLE.Medium
}

function milestoneCardStyle(): string {
  return 'border-purple-500 bg-purple-100/95 text-purple-950'
}

function milestoneVarianceLabel(m: Milestone): string {
  if (!m.targetDate || !m.actualDate || m.actualDate === m.targetDate) return ''
  const t = parseYmd(m.targetDate).getTime()
  const a = parseYmd(m.actualDate).getTime()
  const diffDays = Math.round((a - t) / 86400000)
  if (diffDays < 0) return `Pull-in ${Math.abs(diffDays)}d`
  if (diffDays > 0) return `Delay ${diffDays}d`
  return ''
}

export function WorkWeekCalendar({
  tasks,
  milestones,
  projects,
  workstreams = [],
  baseMonday: controlledMonday,
  onBaseMondayChange,
}: {
  tasks: Task[]
  milestones: Milestone[]
  projects: Project[]
  workstreams?: Workstream[]
  baseMonday?: Date
  onBaseMondayChange?: (d: Date) => void
}) {
  const today = todayStr()
  // Start at current week's Monday by default; Prev/Next jumps by 1 month
  const [internalMonday, setInternalMonday] = useState<Date>(() => getMondayOfWeek(parseYmd(today)))
  const baseMonday = controlledMonday ?? internalMonday
  const setBaseMonday = (updater: Date | ((prev: Date) => Date)) => {
    const next = typeof updater === 'function' ? updater(baseMonday) : updater
    setInternalMonday(next)
    onBaseMondayChange?.(next)
  }
  // Customizable number of weeks (1..10, default 4) — saved in localStorage
  const [weeksToShow, setWeeksToShow] = usePersistedState<number>('npi.calendar.weeksToShow', 4)
  const clampedWeeks = Math.max(4, Math.min(10, weeksToShow))
  const [filterProject, setFilterProject] = usePersistedState<string>('npi.calendar.filterProject', '')
  const [miniCalOpen, setMiniCalOpen] = usePersistedState<boolean>('npi.calendar.miniCalendarOpen', true)
  const [selectedPriorities, setSelectedPriorities] = useState<Priority[]>([])
  const [selectedStatuses, setSelectedStatuses] = useState<('Completed' | 'Cancelled')[]>([])
  const [filterMilestone, setFilterMilestone] = useState(false)
  const [dragOverCell, setDragOverCell] = useState<string>('')
  const [dragOverTaskId, setDragOverTaskId] = useState<string>('')
  const [draggingId, setDraggingId] = useState<string>('')
  const [draggingKind, setDraggingKind] = useState<'task' | 'milestone' | ''>('')
  const [taskDropMenu, setTaskDropMenu] = useState<TaskDropMenuState | null>(null)
  const [selectedItem, setSelectedItem] = useState<ItemRef | null>(null)
  const [selectedDay, setSelectedDay] = useState<string>('')
  const [clipboard, setClipboard] = useState<ClipboardItem | null>(null)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [newItemKind, setNewItemKind] = useState<'task' | 'milestone'>('task')
  const [drawerTarget, setDrawerTarget] = useState<
    { kind: 'task'; task: Task } | { kind: 'new-task'; dueDate: string } | { kind: 'milestone'; milestone: Milestone } | null
  >(null)

  const scheduleMetrics = useMemo(
    () => computeProjectScheduleMetrics(tasks, workstreams, projects),
    [tasks, workstreams, projects],
  )

  const showToast = (msg: string) => {
    notify(msg, 'ok')
  }

  const triggerUndo = () => {
    void undoLastAction().then(({ undone, label }) => {
      notify(undone ? `Undone: ${label}` : 'Nothing to undo', 'info', 2200)
    })
  }

  function notifyCascadeResult(baseMsg: string, result: CascadeResult | null, onPullIn?: () => Promise<void>) {
    const parts = [baseMsg]
    if (result) {
      const totalCascaded = result.cascadedTaskCount + result.cascadedMilestoneCount
      if (totalCascaded > 0) {
        const detail = [
          result.cascadedTaskCount > 0 ? `${result.cascadedTaskCount} task${result.cascadedTaskCount === 1 ? '' : 's'}` : '',
          result.cascadedMilestoneCount > 0 ? `${result.cascadedMilestoneCount} milestone${result.cascadedMilestoneCount === 1 ? '' : 's'}` : '',
        ].filter(Boolean).join(', ')
        parts.push(`+${detail} cascaded`)
      }
      if (result.breaches.length > 0) {
        const b = result.breaches[0]
        parts.push(`Breaches ${b.entityName} (+${b.slipWorkingDays}d)`)
      }
    }
    const actions: ToastAction[] = [{ label: 'Undo', onClick: triggerUndo }]
    if (result && result.pullInEligibleCount > 0 && onPullIn) {
      actions.unshift({
        label: `Pull in ${result.pullInEligibleCount} dependent${result.pullInEligibleCount === 1 ? '' : 's'}`,
        onClick: () => { void onPullIn() },
      })
    }
    notify(parts.join(' · '), result?.breaches.length ? 'err' : 'ok', undefined, actions)
  }

  function renderSlackPill(metric?: TaskScheduleMetric) {
    if (!metric) return null
    const isSlip = metric.floatDays < 0
    const isCrit = metric.floatDays === 0
    const label = isSlip ? `${metric.floatDays}d` : isCrit ? 'CRIT' : `+${metric.floatDays}d`
    const tip = isSlip
      ? `Slipping ${Math.abs(metric.floatDays)} working day(s) past target/baseline`
      : isCrit
        ? 'Critical Path (0 working days slack)'
        : `${metric.floatDays} working day(s) of schedule slack`
    return (
      <span
        title={tip}
        className={cn(
          'inline-flex items-center rounded px-1 py-0 text-[9px] font-bold leading-[14px] shrink-0',
          isSlip && 'bg-red-600 text-white',
          isCrit && 'bg-rose-600/90 text-white',
          !isSlip && !isCrit && 'bg-white/75 text-slate-700 border border-slate-300/80 dark:bg-slate-900/55 dark:text-slate-200 dark:border-slate-600',
        )}
      >
        {label}
      </span>
    )
  }

  function openTaskDrawer(t: Task) {
    setDrawerTarget({ kind: 'task', task: t })
    setDrawerOpen(true)
  }

  function openNewTaskDrawer(dueDate = '') {
    if (dueDate) setSelectedDay(dueDate)
    setNewItemKind('task')
    setDrawerTarget({ kind: 'new-task', dueDate })
    setDrawerOpen(true)
  }

  function openMilestoneDrawer(m: Milestone) {
    setDrawerTarget({ kind: 'milestone', milestone: m })
    setDrawerOpen(true)
  }

  function closeDrawer() {
    setDrawerOpen(false)
  }

  function togglePriorityFilter(p: Priority) {
    setSelectedPriorities((prev) => (prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p]))
  }

  function toggleStatusFilter(s: 'Completed' | 'Cancelled') {
    setSelectedStatuses((prev) => (prev.includes(s) ? prev.filter((x) => x !== s) : [...prev, s]))
  }

  const hasAnyFilter = selectedPriorities.length > 0 || selectedStatuses.length > 0 || filterMilestone
  const isTaskDimmed = (t: Task) => {
    if (!hasAnyFilter) return false
    if (t.status === 'Completed' || t.status === 'Cancelled') {
      if (selectedStatuses.includes(t.status)) return false
      if (selectedStatuses.length > 0) return true
    } else if (selectedStatuses.length > 0 && selectedPriorities.length === 0) {
      return true
    }
    if (selectedPriorities.length > 0) {
      if (t.status === 'Completed' || t.status === 'Cancelled') return !selectedStatuses.includes(t.status)
      return !selectedPriorities.includes(t.priority)
    }
    return true
  }
  const isMilestoneDimmed = hasAnyFilter && !filterMilestone

  async function handleStatusBoxClick(status: 'Completed' | 'Cancelled') {
    if (!selectedItem) {
      showToast(`Select a task first, then click the box to mark it ${status}`)
      return
    }
    if (selectedItem.kind !== 'task') {
      showToast('Select a task to change its status')
      return
    }
    const targetTask = tasks.find((t) => t.id === selectedItem.id)
    if (!targetTask) return
    if (targetTask.status === status) {
      showToast(`"${targetTask.name}" is already ${status}`)
      return
    }
    await updateTask(targetTask.id, {
      ...targetTask,
      status,
      completionDate: status === 'Completed' ? todayStr() : targetTask.completionDate,
      progress: status === 'Completed' ? 100 : targetTask.progress,
    })
    showToast(`Marked "${targetTask.name}" as ${status}`)
  }

  async function handlePriorityBoxClick(p: Priority) {
    if (!selectedItem) {
      showToast('Select a task first, then click a priority box to change its priority')
      return
    }
    if (selectedItem.kind !== 'task') {
      showToast('Milestones do not have a priority field')
      return
    }
    const targetTask = tasks.find((t) => t.id === selectedItem.id)
    if (!targetTask) return
    if (targetTask.priority === p) {
      showToast(`"${targetTask.name}" is already ${p} priority`)
      return
    }
    await updateTask(targetTask.id, { ...targetTask, priority: p })
    showToast(`Updated "${targetTask.name}" priority to ${p}`)
  }

  // Navigate by 1 full month (snapped to the Monday of that week)
  function shiftMonth(deltaMonths: number) {
    setBaseMonday((prev) => {
      const target = new Date(prev.getFullYear(), prev.getMonth() + deltaMonths, prev.getDate())
      return getMondayOfWeek(target)
    })
  }

  // Navigate by 1 week (used in Weekly Hours view)
  function shiftWeek(deltaWeeks: number) {
    setBaseMonday((prev) => addDays(prev, deltaWeeks * 7))
  }

  function goToCurrentWeek() {
    setBaseMonday(getMondayOfWeek(parseYmd(today)))
  }

  const weeks = useMemo(() => {
    const count = Math.max(1, Math.min(10, weeksToShow))
    return Array.from({ length: count }, (_, wIdx) => {
      const monday = addDays(baseMonday, wIdx * 7)
      const ww = getIsoWeek(monday)
      const days = Array.from({ length: 5 }, (__, dIdx) => {
        const dateObj = addDays(monday, dIdx)
        const ymd = toYmd(dateObj)
        return {
          ymd,
          dayName: DAY_NAMES[dIdx],
          dayLabel: dateObj.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' }),
          isToday: ymd === today,
        }
      })
      return {
        ww,
        year: monday.getFullYear(),
        mondayYmd: toYmd(monday),
        fridayLabel: days[4].dayLabel,
        mondayLabel: days[0].dayLabel,
        days,
      }
    })
  }, [baseMonday, weeksToShow, today])

  // Set of Mondays currently displayed in the workweek schedule (for highlighting in the mini calendar)
  const displayedMondays = useMemo(() => new Set(weeks.map((w) => w.mondayYmd)), [weeks])

  // Set of exact dates that have tasks or milestones on the calendar (excluding overdue tasks moved to the basket)
  const busyDates = useMemo(() => {
    const s = new Set<string>()
    for (const t of tasks) {
      if (!t.dueDate || isTaskOverdue(t, today)) continue
      if (filterProject && t.projectId !== filterProject) continue
      s.add(t.dueDate)
    }
    for (const m of milestones) {
      const msDate = m.actualDate || m.targetDate
      if (msDate && (!filterProject || m.projectId === filterProject)) s.add(msDate)
    }
    return s
  }, [tasks, milestones, filterProject, today])

  // Build 2 stacked mini-months anchored on the Thursday of the first displayed workweek
  const miniMonths = useMemo(() => {
    const anchor = addDays(baseMonday, 3)
    const y1 = anchor.getFullYear()
    const m1 = anchor.getMonth()
    const next = new Date(y1, m1 + 1, 1)
    return [
      buildMiniMonthWeeks(y1, m1, { hideEndOverflow: true }),
      buildMiniMonthWeeks(next.getFullYear(), next.getMonth(), { hideStartOverflow: true }),
    ]
  }, [baseMonday])

  const projectDevice = (pid: string) => {
    const p = projects.find((x) => x.id === pid)
    return p?.deviceName || p?.name || ''
  }

  const deliverableName = (wsId: string) => {
    const w = workstreams.find((x) => x.id === wsId)
    if (!w) return ''
    return w.category === 'Others' && w.name !== 'Others' ? `Others (${w.name})` : w.name || w.category
  }

  const itemSubtitle = (pid: string, wsId: string) => {
    const dev = projectDevice(pid)
    const deliv = deliverableName(wsId)
    return [dev, deliv].filter(Boolean).join(' · ') || '—'
  }

  // Overdue Basket: incomplete tasks past their due date, sorted by priority by default
  const overdueTasks = useMemo(() => {
    return tasks
      .filter((t) => (!filterProject || t.projectId === filterProject) && isTaskOverdue(t, today))
      .sort((a, b) => (PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority]) || a.dueDate.localeCompare(b.dueDate))
  }, [tasks, filterProject, today])

  const itemsByDay = useMemo(() => {
    const map = new Map<string, { tasks: Task[]; milestones: Milestone[] }>()
    for (const t of tasks) {
      if (!t.dueDate || isTaskOverdue(t, today)) continue
      if (filterProject && t.projectId !== filterProject) continue
      const key = snapToWorkdayYmd(t.dueDate)
      const bucket = map.get(key) ?? { tasks: [], milestones: [] }
      bucket.tasks.push(t)
      map.set(key, bucket)
    }
    for (const bucket of map.values()) {
      bucket.tasks.sort((a, b) => PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority])
    }
    for (const m of milestones) {
      const msDate = m.actualDate || m.targetDate
      if (!msDate) continue
      if (filterProject && m.projectId !== filterProject) continue
      const key = snapToWorkdayYmd(msDate)
      const bucket = map.get(key) ?? { tasks: [], milestones: [] }
      bucket.milestones.push(m)
      map.set(key, bucket)
    }
    return map
  }, [tasks, milestones, filterProject, today])

  function handleCopy(item: ItemRef) {
    setClipboard({ ...item, mode: 'copy' })
    showToast(`Copied "${item.name}" — click Paste on any date`)
  }

  function handleCut(item: ItemRef) {
    setClipboard({ ...item, mode: 'cut' })
    showToast(`Cut "${item.name}" — click Paste on any date to move it`)
  }

  async function handlePaste(targetYmd: string, ww?: number) {
    if (!clipboard) return
    const wwLabel = ww ? `WW${String(ww).padStart(2, '0')} (${targetYmd})` : targetYmd
    try {
      if (clipboard.mode === 'cut') {
        if (clipboard.kind === 'task') {
          const movedId = clipboard.id
          const movedName = clipboard.name
          const res = await rescheduleTask(movedId, targetYmd)
          notifyCascadeResult(
            `Moved "${movedName}" → ${wwLabel}`,
            res,
            res
              ? async () => {
                  const pulled = await rescheduleTask(movedId, res.plan.root.newDueDate, undefined, undefined, { pullIn: true })
                  notifyCascadeResult(`Pulled in dependents of "${movedName}"`, pulled)
                }
              : undefined,
          )
        } else {
          await rescheduleMilestone(clipboard.id, targetYmd)
          notify(`Moved "${clipboard.name}" to ${wwLabel}`, 'ok', undefined, [{ label: 'Undo', onClick: triggerUndo }])
        }
        setClipboard(null)
      } else {
        if (clipboard.kind === 'task') await duplicateTaskToDate(clipboard.id, targetYmd)
        else await duplicateMilestoneToDate(clipboard.id, targetYmd)
        notify(`Pasted copy of "${clipboard.name}" to ${wwLabel}`, 'ok', undefined, [{ label: 'Undo', onClick: triggerUndo }])
      }
    } catch {
      // ignore if deleted
    }
  }

  // Keyboard shortcuts: Escape closes popover/drawer or clears selection/clipboard; Ctrl+C, Ctrl+X on selected item; Ctrl+V on selected day
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (taskDropMenu) {
          e.preventDefault()
          setTaskDropMenu(null)
          return
        }
        if (drawerOpen) {
          e.preventDefault()
          closeDrawer()
          return
        }
        if (selectedItem || clipboard || selectedDay) {
          e.preventDefault()
          setSelectedItem(null)
          setClipboard(null)
          setSelectedDay('')
          return
        }
      }
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c' && selectedItem) {
        e.preventDefault()
        handleCopy(selectedItem)
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'x' && selectedItem) {
        e.preventDefault()
        handleCut(selectedItem)
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v' && clipboard && selectedDay) {
        e.preventDefault()
        void handlePaste(selectedDay)
      }
    }
    const onWindowClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null
      if (!target) return
      if (taskDropMenu && !target.closest('[data-task-drop-menu]')) {
        setTaskDropMenu(null)
      }
      // Keep selection & drawer open when clicking inside the slide-over drawer
      if (target.closest('[data-overview-drawer], [data-task-drop-menu]')) return
      if (!target.closest('[data-calendar-item], [data-priority-box]')) {
        setSelectedItem(null)
      }
      if (!target.closest('[data-calendar-item], [data-priority-box], [data-calendar-day], [data-add-task-btn]')) {
        setSelectedDay('')
        if (drawerOpen) {
          closeDrawer()
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('click', onWindowClick)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('click', onWindowClick)
    }
  })

  function onDragStart(e: React.DragEvent, payload: ItemRef) {
    e.dataTransfer.setData('application/json', JSON.stringify(payload))
    e.dataTransfer.effectAllowed = 'move'
    setDraggingId(payload.id)
    setDraggingKind(payload.kind)
    setTaskDropMenu(null)
  }

  function onDragEnd() {
    setDraggingId('')
    setDraggingKind('')
    setDragOverCell('')
    setDragOverTaskId('')
  }

  async function onDropOnDay(e: React.DragEvent, targetYmd: string, ww: number) {
    e.preventDefault()
    setDragOverCell('')
    setDragOverTaskId('')
    setDraggingId('')
    setDraggingKind('')
    const raw = e.dataTransfer.getData('application/json')
    if (!raw) return
    try {
      const payload = JSON.parse(raw) as ItemRef
      if (payload.kind === 'task') {
        const res = await rescheduleTask(payload.id, targetYmd)
        if (res) {
          notifyCascadeResult(
            `Moved "${payload.name}" → WW${String(ww).padStart(2, '0')} (${res.plan.root.newDueDate})`,
            res,
            async () => {
              const pulled = await rescheduleTask(payload.id, res.plan.root.newDueDate, undefined, undefined, { pullIn: true })
              notifyCascadeResult(`Pulled in dependents of "${payload.name}"`, pulled)
            },
          )
        }
      } else if (payload.kind === 'milestone') {
        await rescheduleMilestone(payload.id, targetYmd)
        notify(`Milestone moved to WW${String(ww).padStart(2, '0')} (${targetYmd})`, 'ok', undefined, [
          { label: 'Undo', onClick: triggerUndo },
        ])
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to reschedule item', 'err')
    }
  }

  function onDropTaskOnTask(e: React.DragEvent, targetTask: Task, targetYmd: string, ww: number) {
    e.preventDefault()
    e.stopPropagation()
    setDragOverCell('')
    setDragOverTaskId('')
    setDraggingId('')
    setDraggingKind('')
    const raw = e.dataTransfer.getData('application/json')
    if (!raw) return
    try {
      const payload = JSON.parse(raw) as ItemRef
      if (payload.kind !== 'task' || payload.id === targetTask.id) return
      const draggedTask = tasks.find((t) => t.id === payload.id)
      if (!draggedTask) return
      const menuW = 276
      const menuH = 248
      const x = Math.max(12, Math.min(e.clientX + 8, window.innerWidth - menuW - 12))
      const y = Math.max(12, Math.min(e.clientY + 8, window.innerHeight - menuH - 12))
      setTaskDropMenu({ draggedTask, targetTask, targetYmd, ww, x, y })
    } catch {
      // ignore invalid drag payload
    }
  }

  async function executeDropAction(action: 'push' | 'swap' | 'link' | 'same-day') {
    if (!taskDropMenu) return
    const { draggedTask, targetTask, targetYmd, ww } = taskDropMenu
    setTaskDropMenu(null)
    try {
      if (action === 'push') {
        const res = await pushTaskAfter(draggedTask.id, targetTask.id)
        notifyCascadeResult(`Placed "${draggedTask.name}" & pushed "${targetTask.name}"`, res)
      } else if (action === 'swap') {
        await swapTaskDates(draggedTask.id, targetTask.id)
        notify(`Swapped dates: "${draggedTask.name}" ⇄ "${targetTask.name}"`, 'ok', undefined, [
          { label: 'Undo', onClick: triggerUndo },
        ])
      } else if (action === 'link') {
        const res = await linkTaskAfter(draggedTask.id, targetTask.id)
        notifyCascadeResult(`Linked "${draggedTask.name}" after "${targetTask.name}"`, res)
      } else {
        const res = await rescheduleTask(draggedTask.id, targetYmd)
        if (res) {
          notifyCascadeResult(
            `Moved "${draggedTask.name}" → WW${String(ww).padStart(2, '0')} (${res.plan.root.newDueDate})`,
            res,
            async () => {
              const pulled = await rescheduleTask(draggedTask.id, res.plan.root.newDueDate, undefined, undefined, { pullIn: true })
              notifyCascadeResult(`Pulled in dependents of "${draggedTask.name}"`, pulled)
            },
          )
        }
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Action failed', 'err')
    }
  }

  async function handleDropTaskAtTime(taskId: string, targetYmd: string, startTime: string, endTime: string, ww: number) {
    setDragOverCell('')
    setDraggingId('')
    try {
      await rescheduleTask(taskId, targetYmd, startTime, endTime)
      showToast(`Task moved to WW${String(ww).padStart(2, '0')} (${targetYmd} ${startTime}–${endTime})`)
    } catch {
      // ignore if deleted
    }
  }

  async function handleDropMilestone(milestoneId: string, targetYmd: string, ww: number) {
    setDragOverCell('')
    setDraggingId('')
    try {
      await rescheduleMilestone(milestoneId, targetYmd)
      showToast(`Milestone moved to WW${String(ww).padStart(2, '0')} (${targetYmd})`)
    } catch {
      // ignore if deleted
    }
  }

  const rangeLabel = `${weeks[0].mondayLabel} – ${weeks[weeks.length - 1].fridayLabel} ${weeks[weeks.length - 1].year}`

  return (
    <Card className="xl:col-span-3">
      {/* Row 1: Title | Row 2: Project filter, Weeks, Month navigation, Add Task on Selected Date, Date range */}
      <header className="-mx-3 -mt-3 mb-2.5 px-3.5 py-2.5 liquid-card-header space-y-1.5">
        <h2 className="text-sm font-semibold text-slate-800 tracking-tight">Workweek Schedule — Tasks & Milestones</h2>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={filterProject}
            onChange={(e) => setFilterProject(e.target.value)}
            className="h-8 rounded-full liquid-glass-pill px-3.5 text-xs font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-primary/30"
          >
            <option value="">All projects</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>{p.code} – {p.name}</option>
            ))}
          </select>

          <label className="inline-flex h-8 items-center gap-1.5 rounded-full liquid-glass-pill px-3.5 text-xs text-slate-700">
            <span className="font-medium">Weeks:</span>
            <input
              type="number"
              min={4}
              max={10}
              value={clampedWeeks}
              onChange={(e) => setWeeksToShow(Math.max(4, Math.min(10, Number(e.target.value) || 4)))}
              className="weeks-pill-input w-8 bg-transparent border-0 p-0 text-xs font-bold text-slate-800 text-center focus:outline-none"
            />
            <span className="text-[11px] text-slate-500">(4–10)</span>
          </label>

          <div className="flex items-center gap-1.5">
            <Button size="sm" onClick={() => shiftMonth(-1)} title="Previous month"><ChevronLeft className="h-3.5 w-3.5" /> Prev Month</Button>
            <Button size="sm" onClick={goToCurrentWeek}>Current Week</Button>
            <Button size="sm" onClick={() => shiftMonth(1)} title="Next month">Next Month <ChevronRight className="h-3.5 w-3.5" /></Button>
          </div>

          <Button
            size="sm"
            variant="primary"
            data-add-task-btn
            onClick={() => openNewTaskDrawer(selectedDay)}
            title={selectedDay ? `Add a new task or milestone on ${selectedDay}` : 'Add a new task or milestone'}
          >
            <Plus className="h-3.5 w-3.5" /> {selectedDay ? `Add Task (${selectedDay})` : 'Add Task'}
          </Button>

          <span className="text-xs text-slate-600 font-semibold ml-auto">{rangeLabel}</span>
        </div>
      </header>
      {/* Priority Colour Legend (click box = set selected task priority; click word = filter/dim) + Instructions */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Priority:</span>
          {PRIORITY_ITEMS.map(({ priority, boxCls }) => {
            const isActive = selectedPriorities.includes(priority)
            const isDimmed = hasAnyFilter && !isActive
            return (
              <span key={priority} className="inline-flex items-center gap-1.5">
                <button
                  type="button"
                  data-priority-box
                  onClick={() => void handlePriorityBoxClick(priority)}
                  title={
                    selectedItem?.kind === 'task'
                      ? `Click colour box to set "${selectedItem.name}" to ${priority}`
                      : `Select a task, then click to set priority to ${priority}`
                  }
                  className={cn(
                    'h-3.5 w-3.5 rounded-sm border transition-transform hover:scale-110 cursor-pointer',
                    boxCls,
                    selectedItem?.kind === 'task' && 'ring-1 ring-offset-1 ring-slate-400',
                  )}
                />
                <button
                  type="button"
                  onClick={() => togglePriorityFilter(priority)}
                  title={`Click word to ${isActive ? 'remove' : 'filter'} ${priority} priority`}
                  className={cn(
                    'cursor-pointer rounded px-1 py-0.5 transition-all select-none',
                    isActive && 'bg-slate-800 text-white font-semibold',
                    !isActive && isDimmed && 'opacity-40 hover:opacity-80',
                    !isActive && !isDimmed && 'hover:bg-slate-100 font-medium text-slate-700',
                  )}
                >
                  {priority}
                </button>
              </span>
            )
          })}
          <span className="text-slate-300">|</span>
          <button
            type="button"
            onClick={() => setFilterMilestone((v) => !v)}
            title={`Click to ${filterMilestone ? 'unfilter' : 'filter'} milestones`}
            className={cn(
              'inline-flex items-center gap-1.5 cursor-pointer rounded px-1.5 py-0.5 transition-all select-none',
              filterMilestone && 'bg-purple-700 text-white font-semibold',
              !filterMilestone && isMilestoneDimmed && 'opacity-40 hover:opacity-80',
              !filterMilestone && !isMilestoneDimmed && 'hover:bg-slate-100 font-medium text-slate-700',
            )}
          >
            <span className="inline-flex items-center justify-center h-3.5 w-3.5 rounded-sm bg-purple-100 border border-purple-500">
              <Star className="h-2.5 w-2.5 text-amber-500 fill-amber-400" />
            </span>
            Milestone
          </button>
          <span className="text-slate-300">|</span>
          {(
            [
              { status: 'Completed' as const, boxCls: 'bg-emerald-500 border-emerald-700', activeCls: 'bg-emerald-700 text-white font-semibold' },
              { status: 'Cancelled' as const, boxCls: 'bg-slate-600 border-slate-700', activeCls: 'bg-slate-700 text-white font-semibold' },
            ]
          ).map(({ status, boxCls, activeCls }) => {
            const isActive = selectedStatuses.includes(status)
            const isDimmed = hasAnyFilter && !isActive
            return (
              <span key={status} className="inline-flex items-center gap-1.5">
                <button
                  type="button"
                  data-priority-box
                  onClick={() => void handleStatusBoxClick(status)}
                  title={
                    selectedItem?.kind === 'task'
                      ? `Click colour box to mark "${selectedItem.name}" as ${status}`
                      : `Select a task, then click to mark it ${status}`
                  }
                  className={cn(
                    'h-3.5 w-3.5 rounded-sm border transition-transform hover:scale-110 cursor-pointer',
                    boxCls,
                    selectedItem?.kind === 'task' && 'ring-1 ring-offset-1 ring-slate-400',
                  )}
                />
                <button
                  type="button"
                  onClick={() => toggleStatusFilter(status)}
                  title={`Click word to ${isActive ? 'remove' : 'filter'} ${status} tasks`}
                  className={cn(
                    'cursor-pointer rounded px-1 py-0.5 transition-all select-none',
                    isActive && activeCls,
                    !isActive && isDimmed && 'opacity-40 hover:opacity-80',
                    !isActive && !isDimmed && 'hover:bg-slate-100 font-medium text-slate-700',
                  )}
                >
                  {status}
                </button>
              </span>
            )
          })}
          {hasAnyFilter && (
            <button
              type="button"
              onClick={() => { setSelectedPriorities([]); setSelectedStatuses([]); setFilterMilestone(false) }}
              className="text-[11px] text-primary hover:underline font-medium"
            >
              Show all
            </button>
          )}
        </div>
        <span className="text-slate-500">Single-click date/item to select · Double-click date to add task or item to edit · Drag & drop to move.</span>
      </div>

      {/* Split Layout: Left Compact Mini Calendar + Overdue Basket | Right 5-Day Workweek Schedule */}
      <div className="relative flex flex-col lg:block -mx-3 -mb-3 border-t border-slate-200">
        {/* LEFT: Compact 2-Month Mini Calendar (collapsible) + Overdue Basket (matches right calendar height on desktop) */}
        <aside className="w-full lg:absolute lg:inset-y-0 lg:left-0 lg:w-[205px] flex flex-col bg-slate-50/70 text-slate-700 p-2 border-b lg:border-b-0 lg:border-r border-slate-200 select-none">
          <div className="shrink-0">
            <button
              type="button"
              onClick={() => setMiniCalOpen((v) => !v)}
              aria-expanded={miniCalOpen}
              title={miniCalOpen ? 'Hide mini calendar' : 'Show mini calendar'}
              className="w-full flex items-center justify-between gap-1.5 rounded-lg px-1.5 py-1 text-left text-[11px] font-semibold text-slate-700 hover:bg-slate-200/70 transition-colors"
            >
              <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
                <Calendar className="h-3.5 w-3.5 text-primary shrink-0" />
                <span className="truncate">{miniCalOpen ? 'Mini Calendar' : miniMonths[0]?.title ?? 'Mini Calendar'}</span>
              </span>
              {miniCalOpen ? (
                <ChevronDown className="h-3.5 w-3.5 text-slate-500 shrink-0" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 text-slate-500 shrink-0" />
              )}
            </button>

            {miniCalOpen && (
              <div className="mt-1">
                {miniMonths.map((month, mIdx) => (
                  <div key={month.title} className={cn(mIdx > 0 && 'mt-2 pt-2 border-t border-slate-200')}>
                    <div className="flex items-center justify-between mb-1 px-1">
                      {mIdx === 0 ? (
                        <button
                          onClick={() => shiftMonth(-1)}
                          className="p-0.5 rounded hover:bg-slate-200 text-slate-600"
                          title="Previous month"
                        >
                          <ChevronLeft className="h-3.5 w-3.5" />
                        </button>
                      ) : <span className="w-4" />}
                      <span className="text-[11px] font-bold tracking-wide text-slate-800">{month.title}</span>
                      {mIdx === 0 ? (
                        <button
                          onClick={() => shiftMonth(1)}
                          className="p-0.5 rounded hover:bg-slate-200 text-slate-600"
                          title="Next month"
                        >
                          <ChevronRight className="h-3.5 w-3.5" />
                        </button>
                      ) : <span className="w-4" />}
                    </div>

                    {/* Column header: # | MO TU WE TH FR SA SU */}
                    <div className="grid grid-cols-8 text-[9px] font-semibold text-slate-500 text-center pb-0.5 border-b border-slate-200">
                      <span className="border-r border-slate-200">#</span>
                      {MINI_DAYS.map((d) => <span key={d}>{d}</span>)}
                    </div>

                    {/* Week rows */}
                    <div className="mt-0.5 space-y-0">
                      {month.rows.map((row) => {
                        const isDisplayedWeek = displayedMondays.has(row.mondayYmd)
                        return (
                          <div
                            key={row.mondayYmd}
                            onClick={() => setBaseMonday(row.monday)}
                            title={`Click to start schedule at WW${String(row.ww).padStart(2, '0')} (${row.mondayYmd})`}
                            className="grid grid-cols-8 items-center text-center text-[10px] cursor-pointer group"
                          >
                            {/* Workweek number column */}
                            <span
                              className={cn(
                                'py-0.5 border-r border-slate-200 text-[9px] font-medium',
                                isDisplayedWeek ? 'bg-blue-100 text-blue-800 font-bold rounded-l border-y border-l border-blue-300' : 'text-slate-400 group-hover:text-slate-700',
                              )}
                            >
                              {row.ww}
                            </span>

                            {/* 7 days of the week; MO..FR highlighted when this workweek is displayed */}
                            {row.days.map((d, dIdx) => {
                              if (d.hidden) {
                                return <span key={d.ymd} className="py-0.5" />
                              }
                              const isToday = d.ymd === today
                              const inWorkweekHighlight = isDisplayedWeek && d.isWeekday
                              const hasItems = busyDates.has(d.ymd)
                              const isFirstHighlighted = inWorkweekHighlight && (dIdx === 0 || row.days[dIdx - 1]?.hidden)
                              const isLastHighlighted = inWorkweekHighlight && (dIdx === 4 || row.days[dIdx + 1]?.hidden)
                              return (
                                <span
                                  key={d.ymd}
                                  className={cn(
                                    'py-0.5 transition-colors',
                                    inWorkweekHighlight && 'bg-blue-100/75 border-y border-blue-300 text-slate-800 font-medium',
                                    isFirstHighlighted && 'border-l border-blue-300',
                                    isLastHighlighted && 'rounded-r border-r border-blue-300',
                                    !inWorkweekHighlight && 'group-hover:bg-slate-200/70',
                                    !d.inMonth && !inWorkweekHighlight && !isToday && 'text-slate-400',
                                    d.inMonth && !inWorkweekHighlight && !isToday && 'text-slate-700',
                                    hasItems && !isToday && 'font-bold text-slate-900',
                                    isToday && '!bg-blue-600 !text-white font-semibold rounded dark:!bg-sky-400 dark:!text-slate-950 dark:font-bold dark:ring-1 dark:ring-sky-200',
                                  )}
                                >
                                  {d.dayNum}
                                </span>
                              )
                            })}
                          </div>
                        )
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Overdue Basket (below mini calendar, expands to match right calendar height & scrolls) */}
          <div className="flex-1 min-h-0 flex flex-col mt-2.5 pt-2 border-t border-slate-200">
            <div className="flex items-center justify-between gap-1 mb-1.5 shrink-0">
              <div className="flex items-center gap-1.5 text-xs font-bold text-red-700">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                <span>Overdue Basket</span>
              </div>
              <span className="inline-flex h-5 min-w-[20px] items-center justify-center rounded-full border border-red-300 bg-red-800/85 px-1.5 text-[11px] font-bold text-red-50 shadow-sm dark:border-red-500/40 dark:bg-red-900/75 dark:text-red-200">
                {overdueTasks.length}
              </span>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto space-y-1.5 pr-0.5 max-h-72 lg:max-h-none">
              {overdueTasks.length === 0 ? (
                <p className="text-[11px] text-slate-400 text-center py-4">No overdue tasks</p>
              ) : (
                overdueTasks.map((t) => {
                  const ref: ItemRef = { kind: 'task', id: t.id, name: t.name }
                  const isCut = clipboard?.mode === 'cut' && clipboard.id === t.id
                  const isSelected = selectedItem?.id === t.id
                  const dimmed = isTaskDimmed(t)
                  return (
                    <div
                      key={t.id}
                      data-calendar-item
                      draggable
                      onDragStart={(e) => onDragStart(e, ref)}
                      onDragEnd={onDragEnd}
                      onClick={(e) => { e.stopPropagation(); setSelectedItem(ref) }}
                      onDoubleClick={(e) => { e.stopPropagation(); setSelectedItem(ref); openTaskDrawer(t) }}
                      title={`Overdue Task: ${t.name}\nDevice: ${projectDevice(t.projectId) || '—'}\nDeliverable: ${deliverableName(t.workstreamId) || '—'}\nDue: ${t.dueDate}\nDrag to calendar or double-click to edit`}
                      className={cn(
                        'group relative cursor-grab active:cursor-grabbing rounded-xl border px-2.5 py-1.5 text-[11px] shadow-sm transition-all select-none min-w-0',
                        taskCardStyle(t),
                        isSelected && 'ring-2 ring-primary',
                        dimmed && 'opacity-25 saturate-50',
                        (draggingId === t.id || isCut) && 'opacity-45 border-dashed',
                      )}
                    >
                      <div className="flex items-start gap-1 min-w-0">
                        <GripVertical className="h-3 w-3 shrink-0 opacity-50 group-hover:opacity-90 mt-0.5" />
                        <div className="min-w-0 flex-1">
                          <p className="font-semibold truncate leading-tight">
                            {(() => {
                              const d = deliverableName(t.workstreamId).trim()
                              return d ? `${d.slice(0, 10)}.${t.name}` : t.name
                            })()}
                          </p>
                          <p className="text-[10px] opacity-80 truncate leading-tight mt-0.5">
                            {itemSubtitle(t.projectId, t.workstreamId)}
                          </p>
                        </div>
                        <div className="hidden group-hover:flex items-center gap-0.5 shrink-0 bg-white/90 rounded px-1 py-0.5 shadow-sm" onClick={(e) => e.stopPropagation()}>
                          <button onClick={() => handleCopy(ref)} title="Copy task" className="p-0.5 hover:text-primary"><Copy className="h-3 w-3" /></button>
                          <button onClick={() => handleCut(ref)} title="Cut task to move" className="p-0.5 hover:text-primary"><Scissors className="h-3 w-3" /></button>
                        </div>
                      </div>
                    </div>
                  )
                })
              )}
            </div>
          </div>
        </aside>

        {/* RIGHT: 5-Day Workweek Schedule */}
        <div className="lg:ml-[205px] overflow-x-auto">
          <div className="min-w-[660px]">
            {/* 5-day Workweek Header */}
            <div className="grid grid-cols-[96px_repeat(5,minmax(0,1fr))] bg-slate-100 border-b border-slate-200 text-xs font-semibold text-slate-700">
              <div className="px-2.5 py-1.5 border-r border-slate-200">Workweek</div>
              {DAY_NAMES.map((day) => (
                <div key={day} className="px-2.5 py-1.5 border-r last:border-r-0 border-slate-200">{day}</div>
              ))}
            </div>

            {/* Workweek Rows */}
            {weeks.map((week) => (
              <div key={week.mondayYmd} className="grid grid-cols-[96px_repeat(5,minmax(0,1fr))] border-b last:border-b-0 border-slate-200">
                {/* Workweek Label Cell */}
                <div
                  onDragOver={(e) => { e.preventDefault(); setDragOverCell(`ww-${week.mondayYmd}`) }}
                  onDragLeave={() => setDragOverCell('')}
                  onDrop={(e) => onDropOnDay(e, week.mondayYmd, week.ww)}
                  className={cn(
                    'p-2 border-r border-slate-200 bg-slate-50 flex flex-col justify-between transition-colors',
                    dragOverCell === `ww-${week.mondayYmd}` && 'bg-primary-soft ring-2 ring-inset ring-primary',
                  )}
                >
                  <div>
                    <span className="inline-flex items-center rounded bg-slate-800 px-1.5 py-0.5 text-[11px] font-bold text-white">
                      WW{String(week.ww).padStart(2, '0')}
                    </span>
                    <p className="text-[10px] text-slate-600 font-medium mt-1 leading-tight">{week.mondayLabel} – {week.fridayLabel}</p>
                  </div>
                  {clipboard ? (
                    <button
                      onClick={() => handlePaste(week.mondayYmd, week.ww)}
                      className="mt-1 inline-flex h-[18px] items-center justify-center gap-0.5 rounded-full bg-primary px-1.5 py-0 text-[9.5px] leading-none font-medium text-white hover:bg-primary-hover"
                      title="Paste onto Monday of this workweek"
                    >
                      <ClipboardPaste className="h-2.5 w-2.5" /> Paste
                    </button>
                  ) : (
                    <span className="mt-1 inline-flex h-[18px] items-center text-[9px] text-slate-400">Drop → Mon</span>
                  )}
                </div>

                {/* 5 Days (Mon - Fri) */}
                {week.days.map((day) => {
                  const bucket = itemsByDay.get(day.ymd)
                  const dayTasks = bucket?.tasks ?? []
                  const dayMilestones = bucket?.milestones ?? []
                  const totalDayItems = dayMilestones.length + dayTasks.length
                  const isTwoColMatrix = totalDayItems > 4
                  const isScrollableDay = totalDayItems > 8
                  const isOver = dragOverCell === day.ymd
                  const isSelectedDay = selectedDay === day.ymd
                  return (
                    <div
                      key={day.ymd}
                      data-calendar-day
                      onClick={() => {
                        setSelectedDay(day.ymd)
                        if (drawerOpen && drawerTarget?.kind === 'new-task') {
                          setDrawerTarget({ kind: 'new-task', dueDate: day.ymd })
                        }
                      }}
                      onDoubleClick={() => openNewTaskDrawer(day.ymd)}
                      onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (dragOverCell !== day.ymd) setDragOverCell(day.ymd) }}
                      onDragLeave={() => setDragOverCell((c) => (c === day.ymd ? '' : c))}
                      onDrop={(e) => onDropOnDay(e, day.ymd, week.ww)}
                      className={cn(
                        'min-h-[90px] p-1.5 border-r last:border-r-0 border-slate-200 flex flex-col gap-1 transition-colors min-w-0',
                        day.isToday ? 'bg-blue-50/50' : 'bg-white',
                        isSelectedDay && 'ring-1 ring-inset ring-primary/60',
                        isOver && 'bg-primary-soft ring-2 ring-inset ring-primary',
                      )}
                    >
                      <div className="flex h-[20px] items-center justify-between gap-1 text-[11px] mb-0.5 border-b border-slate-100 pb-0.5 shrink-0">
                        <span
                          onDoubleClick={(e) => { e.stopPropagation(); openNewTaskDrawer(day.ymd) }}
                          title="Double-click date to add task on this day"
                          className={cn('font-medium cursor-pointer hover:text-primary truncate leading-none', day.isToday ? 'text-primary font-bold' : 'text-slate-600')}
                        >
                          {day.dayLabel}
                          {totalDayItems > 0 && (
                            <span className="ml-1 text-[10px] font-normal text-slate-400">({totalDayItems})</span>
                          )}
                        </span>
                        <div className="flex items-center gap-1 shrink-0">
                          {isSelectedDay && (
                            <button
                              type="button"
                              onClick={(e) => { e.stopPropagation(); openNewTaskDrawer(day.ymd) }}
                              title={`Add task on ${day.dayLabel}`}
                              className="inline-flex h-[16px] items-center gap-0.5 rounded-full bg-primary/10 hover:bg-primary text-primary hover:text-white px-1.5 py-0 text-[9.5px] leading-none font-semibold transition-colors"
                            >
                              <Plus className="h-2.5 w-2.5" /> Task
                            </button>
                          )}
                          {day.isToday && <Badge color="blue">Today</Badge>}
                          {clipboard && (
                            <button
                              onClick={(e) => { e.stopPropagation(); void handlePaste(day.ymd, week.ww) }}
                              className="inline-flex h-[16px] items-center gap-0.5 rounded-full bg-primary/10 hover:bg-primary text-primary hover:text-white px-1.5 py-0 text-[9.5px] leading-none font-medium transition-colors"
                              title={`Paste "${clipboard.name}" onto ${day.dayLabel}`}
                            >
                              <ClipboardPaste className="h-2.5 w-2.5" /> Paste
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Items container: >4 items splits into a 2x4 matrix; >8 items caps height at 4 rows and scrolls */}
                      <div
                        className={cn(
                          isTwoColMatrix ? 'grid grid-cols-2 gap-1.5 auto-rows-min' : 'flex flex-col gap-1.5',
                          isScrollableDay && 'max-h-[224px] overflow-y-auto pr-0.5',
                        )}
                      >
                        {/* Milestones on this day */}
                        {dayMilestones.map((m) => {
                          const ref: ItemRef = { kind: 'milestone', id: m.id, name: m.name }
                          const isCut = clipboard?.mode === 'cut' && clipboard.id === m.id
                          const isSelected = selectedItem?.id === m.id
                          const variance = milestoneVarianceLabel(m)
                          const msSubtitle = [projectDevice(m.projectId), variance].filter(Boolean).join(' · ') || '—'
                          return (
                            <div
                              key={m.id}
                              data-calendar-item
                              draggable
                              onDragStart={(e) => onDragStart(e, ref)}
                              onDragEnd={onDragEnd}
                              onClick={(e) => { e.stopPropagation(); setSelectedItem(ref); setSelectedDay(day.ymd) }}
                              onDoubleClick={(e) => { e.stopPropagation(); setSelectedItem(ref); setSelectedDay(day.ymd); openMilestoneDrawer(m) }}
                              title={`Milestone: ${m.name}\nDevice: ${projectDevice(m.projectId) || '—'}\nTarget Date: ${m.targetDate}${m.actualDate ? `\nActual Date: ${m.actualDate}` : ''}${variance ? `\n${variance}` : ''}\nSingle-click to select · Double-click to edit`}
                              className={cn(
                                'group relative cursor-grab active:cursor-grabbing rounded-xl border shadow-sm transition-all select-none min-w-0',
                                isTwoColMatrix ? 'px-2 py-1 text-[11px]' : 'px-2.5 py-1.5 text-xs',
                                milestoneCardStyle(),
                                isSelected && 'ring-2 ring-primary',
                                isMilestoneDimmed && 'opacity-25 saturate-50',
                                (draggingId === m.id || isCut) && 'opacity-45 border-dashed',
                              )}
                            >
                              <div className="flex items-start gap-1 min-w-0">
                                {!isTwoColMatrix && <GripVertical className="h-3.5 w-3.5 shrink-0 opacity-50 group-hover:opacity-90 mt-0.5" />}
                                <Star className="h-3.5 w-3.5 shrink-0 mt-0.5 text-amber-500 fill-amber-400" />
                                <div className="min-w-0 flex-1">
                                  <p className="font-semibold truncate leading-tight">{m.name}</p>
                                  <p className="text-[10px] opacity-80 truncate leading-tight mt-0.5">{msSubtitle}</p>
                                </div>
                                <div className="hidden group-hover:flex items-center gap-0.5 shrink-0 bg-white/90 rounded px-1 py-0.5 shadow-sm" onClick={(e) => e.stopPropagation()}>
                                  <button onClick={() => handleCopy(ref)} title="Copy milestone" className="p-0.5 hover:text-primary"><Copy className="h-3 w-3" /></button>
                                  <button onClick={() => handleCut(ref)} title="Cut milestone to move" className="p-0.5 hover:text-primary"><Scissors className="h-3 w-3" /></button>
                                </div>
                              </div>
                            </div>
                          )
                        })}

                        {/* Tasks on this day */}
                        {dayTasks.map((t) => {
                          const ref: ItemRef = { kind: 'task', id: t.id, name: t.name }
                          const isCut = clipboard?.mode === 'cut' && clipboard.id === t.id
                          const isSelected = selectedItem?.id === t.id
                          const dimmed = isTaskDimmed(t)
                          const isDropTarget = dragOverTaskId === t.id && draggingKind === 'task' && draggingId !== t.id
                          const metric = scheduleMetrics.get(t.id)
                          return (
                            <div
                              key={t.id}
                              data-calendar-item
                              draggable
                              onDragStart={(e) => onDragStart(e, ref)}
                              onDragEnd={onDragEnd}
                              onDragOver={(e) => {
                                if (draggingKind === 'task' && draggingId && draggingId !== t.id) {
                                  e.preventDefault()
                                  e.stopPropagation()
                                  e.dataTransfer.dropEffect = 'move'
                                  if (dragOverTaskId !== t.id) setDragOverTaskId(t.id)
                                  if (dragOverCell) setDragOverCell('')
                                }
                              }}
                              onDragLeave={(e) => {
                                if (dragOverTaskId === t.id && !e.currentTarget.contains(e.relatedTarget as Node | null)) {
                                  setDragOverTaskId('')
                                }
                              }}
                              onDrop={(e) => {
                                if (draggingKind === 'task' && draggingId && draggingId !== t.id) {
                                  onDropTaskOnTask(e, t, day.ymd, week.ww)
                                }
                              }}
                              onClick={(e) => { e.stopPropagation(); setSelectedItem(ref); setSelectedDay(day.ymd) }}
                              onDoubleClick={(e) => { e.stopPropagation(); setSelectedItem(ref); setSelectedDay(day.ymd); openTaskDrawer(t) }}
                              title={`Task: ${t.name}\nDevice: ${projectDevice(t.projectId) || '—'}\nDeliverable: ${deliverableName(t.workstreamId) || '—'}\nDue: ${t.dueDate}${metric ? `\nSchedule Slack: ${metric.slackLabel}` : ''}\nSingle-click to select · Double-click to edit · Drop another task here for actions`}
                              className={cn(
                                'group relative cursor-grab active:cursor-grabbing rounded-xl border shadow-sm transition-all select-none min-w-0',
                                isTwoColMatrix ? 'px-2 py-1 text-[11px]' : 'px-2.5 py-1.5 text-xs',
                                taskCardStyle(t),
                                isSelected && 'ring-2 ring-primary',
                                isDropTarget && 'ring-2 ring-indigo-500 ring-offset-1 border-dashed scale-[1.02] z-10',
                                dimmed && 'opacity-25 saturate-50',
                                (draggingId === t.id || isCut) && 'opacity-45 border-dashed',
                              )}
                            >
                              {isDropTarget && (
                                <span className="pointer-events-none absolute -top-2 right-1.5 rounded-full bg-indigo-600 px-1.5 py-0 text-[9px] font-bold text-white shadow">
                                  Drop for actions
                                </span>
                              )}
                              <div className="flex items-start gap-1 min-w-0">
                                {!isTwoColMatrix && <GripVertical className="h-3.5 w-3.5 shrink-0 opacity-50 group-hover:opacity-90 mt-0.5" />}
                                <CheckSquare className="h-3 w-3 shrink-0 mt-0.5" />
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-1 min-w-0">
                                    <p className="font-semibold truncate leading-tight flex-1 min-w-0">
                                      {(() => {
                                        const d = deliverableName(t.workstreamId).trim()
                                        return d ? `${d.slice(0, 10)}.${t.name}` : t.name
                                      })()}
                                    </p>
                                    {renderSlackPill(metric)}
                                  </div>
                                  <p className="text-[10px] opacity-80 truncate leading-tight mt-0.5">
                                    {itemSubtitle(t.projectId, t.workstreamId)}
                                  </p>
                                </div>
                                <div className="hidden group-hover:flex items-center gap-0.5 shrink-0 bg-white/90 rounded px-1 py-0.5 shadow-sm" onClick={(e) => e.stopPropagation()}>
                                  <button onClick={() => handleCopy(ref)} title="Copy task" className="p-0.5 hover:text-primary"><Copy className="h-3 w-3" /></button>
                                  <button onClick={() => handleCut(ref)} title="Cut task to move" className="p-0.5 hover:text-primary"><Scissors className="h-3 w-3" /></button>
                                </div>
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    </div>
                  )
                })}
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Anchored Task-on-Task Drop Quick Action Popover */}
      {taskDropMenu && createPortal(
        (() => {
          const { draggedTask, targetTask, targetYmd, x, y } = taskDropMenu
          const isCrossProject = draggedTask.projectId !== targetTask.projectId
          const isCyclic = !isCrossProject && wouldCreateCycle(draggedTask.id, targetTask.id, tasks)
          const linkDisabled = isCrossProject || isCyclic
          const linkReason = isCrossProject
            ? 'Tasks belong to different projects'
            : isCyclic
              ? 'Would create a circular dependency'
              : `Schedule "${draggedTask.name}" to start the next workday after "${targetTask.name}"`
          return (
            <div
              data-task-drop-menu
              style={{ left: x, top: y }}
              className="fixed z-[85] w-[276px] rounded-2xl liquid-glass border border-slate-200/80 dark:border-slate-700/80 shadow-2xl p-2.5 text-xs select-none"
            >
              <div className="flex items-start justify-between gap-2 pb-2 mb-1.5 border-b border-slate-200/70 dark:border-slate-700/70">
                <div className="min-w-0">
                  <p className="text-[10px] font-bold uppercase tracking-wide text-slate-400">Task-on-Task Action</p>
                  <p className="text-[11px] font-semibold text-slate-800 dark:text-slate-100 truncate mt-0.5" title={`${draggedTask.name} → ${targetTask.name}`}>
                    {draggedTask.name} → {targetTask.name}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setTaskDropMenu(null)}
                  className="p-0.5 rounded-full text-slate-400 hover:text-slate-700 hover:bg-slate-200/70"
                  title="Cancel (Esc)"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="flex flex-col gap-1">
                <button
                  type="button"
                  onClick={() => void executeDropAction('push')}
                  className="flex items-center gap-2 w-full rounded-xl px-2.5 py-1.5 text-left hover:bg-primary/10 text-slate-800 dark:text-slate-100 transition-colors cursor-pointer"
                >
                  <ArrowRight className="h-3.5 w-3.5 text-amber-600 shrink-0" />
                  <div className="min-w-0">
                    <p className="font-semibold leading-tight truncate">Push &quot;{targetTask.name}&quot; Out (Ripple)</p>
                    <p className="text-[10px] text-slate-500 truncate">Take slot &amp; shift target + dependents</p>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => void executeDropAction('swap')}
                  className="flex items-center gap-2 w-full rounded-xl px-2.5 py-1.5 text-left hover:bg-primary/10 text-slate-800 dark:text-slate-100 transition-colors cursor-pointer"
                >
                  <ArrowLeftRight className="h-3.5 w-3.5 text-sky-600 shrink-0" />
                  <div className="min-w-0">
                    <p className="font-semibold leading-tight truncate">Swap Dates</p>
                    <p className="text-[10px] text-slate-500 truncate">Exchange schedules, keep durations</p>
                  </div>
                </button>
                <button
                  type="button"
                  disabled={linkDisabled}
                  title={linkReason}
                  onClick={() => void executeDropAction('link')}
                  className={cn(
                    'flex items-center gap-2 w-full rounded-xl px-2.5 py-1.5 text-left transition-colors',
                    linkDisabled
                      ? 'opacity-45 cursor-not-allowed text-slate-400'
                      : 'hover:bg-primary/10 text-slate-800 dark:text-slate-100 cursor-pointer',
                  )}
                >
                  <Link2 className="h-3.5 w-3.5 text-indigo-600 shrink-0" />
                  <div className="min-w-0">
                    <p className="font-semibold leading-tight truncate">Link Dependency (After Target)</p>
                    <p className="text-[10px] text-slate-500 truncate">
                      {linkDisabled ? linkReason : 'Finish-to-Start next workday'}
                    </p>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => void executeDropAction('same-day')}
                  className="flex items-center gap-2 w-full rounded-xl px-2.5 py-1.5 text-left hover:bg-primary/10 text-slate-800 dark:text-slate-100 transition-colors cursor-pointer"
                >
                  <CalendarDays className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                  <div className="min-w-0">
                    <p className="font-semibold leading-tight truncate">Move to Same Day ({targetYmd})</p>
                    <p className="text-[10px] text-slate-500 truncate">Stack together on this date</p>
                  </div>
                </button>
              </div>
            </div>
          )
        })(),
        document.body,
      )}

      {/* Portal to document.body: Dual-Island Slide-Over Panel matching the Sidebar's 2 islands, extended to the right */}
      {createPortal(
        <>
          <aside
            data-overview-drawer
            aria-hidden={!drawerOpen}
            className={cn(
              'fixed inset-y-0 left-0 z-50 w-full max-w-md flex flex-col gap-3 p-3 transition-transform duration-300 ease-in-out pointer-events-none',
              drawerOpen ? 'translate-x-0' : '-translate-x-full',
            )}
          >
            {/* Island 1: Top Header Island (same h-12 rounded-full capsule style as "HW Tracker" sidebar island, extended right) */}
            <div className="pointer-events-auto flex h-12 items-center justify-between rounded-full liquid-glass shadow-xl px-4 shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="flex h-7 w-7 items-center justify-center rounded-full bg-primary/10 ring-1 ring-primary/20 shrink-0">
                  {drawerTarget?.kind === 'milestone' || (drawerTarget?.kind === 'new-task' && newItemKind === 'milestone') ? (
                    <Star className="h-3.5 w-3.5 text-amber-500 fill-amber-400" />
                  ) : (
                    <CheckSquare className="h-3.5 w-3.5 text-primary" />
                  )}
                </div>
                <h3 className="text-sm font-bold text-slate-900 truncate leading-tight">
                  {drawerTarget?.kind === 'milestone'
                    ? 'Edit Milestone'
                    : drawerTarget?.kind === 'new-task'
                      ? `${newItemKind === 'milestone' ? 'Add Milestone' : 'Add Task'}${drawerTarget.dueDate ? ` (${drawerTarget.dueDate})` : ''}`
                      : 'Edit Task'}
                </h3>
              </div>
              <button
                type="button"
                onClick={closeDrawer}
                className="flex h-7 w-7 items-center justify-center rounded-full text-slate-500 hover:text-slate-800 hover:bg-slate-200/70 transition-colors"
                title="Close"
                aria-label="Close edit panel"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Island 2: Content Island (same rounded-3xl style as Workspace sidebar island, extended right) */}
            <div className="pointer-events-auto flex-1 flex flex-col rounded-3xl liquid-glass shadow-2xl overflow-hidden min-h-0">
              {drawerTarget?.kind === 'new-task' && (
                <div className="flex items-center gap-2 px-4 pt-3.5 pb-1 shrink-0">
                  <span className="text-xs font-semibold text-slate-500 mr-1">Type:</span>
                  <Button
                    type="button"
                    variant={newItemKind === 'task' ? 'primary' : 'secondary'}
                    onClick={() => setNewItemKind('task')}
                  >
                    <CheckSquare className="h-3.5 w-3.5" /> Task {newItemKind === 'task' && <Check className="h-3.5 w-3.5 ml-0.5" />}
                  </Button>
                  <Button
                    type="button"
                    variant={newItemKind === 'milestone' ? 'primary' : 'secondary'}
                    onClick={() => setNewItemKind('milestone')}
                  >
                    <Star className="h-3.5 w-3.5 text-amber-400 fill-amber-400" /> Milestone {newItemKind === 'milestone' && <Check className="h-3.5 w-3.5 ml-0.5" />}
                  </Button>
                </div>
              )}

              <div className="p-4 overflow-y-auto flex-1">
                {drawerTarget?.kind === 'task' && (
                  <TaskFormBody
                    key={`drawer-task-${drawerTarget.task.id}-${drawerTarget.task.updatedAt}`}
                    task={drawerTarget.task}
                    compact
                    onClose={closeDrawer}
                  />
                )}
                {drawerTarget?.kind === 'new-task' && newItemKind === 'task' && (
                  <TaskFormBody
                    key={`drawer-new-task-${filterProject}`}
                    defaultProjectId={filterProject}
                    defaultDueDate={drawerTarget.dueDate || undefined}
                    compact
                    onClose={closeDrawer}
                  />
                )}
                {drawerTarget?.kind === 'new-task' && newItemKind === 'milestone' && (
                  <MilestoneFormBody
                    key={`drawer-new-ms-${filterProject}`}
                    defaultProjectId={filterProject}
                    defaultTargetDate={drawerTarget.dueDate || undefined}
                    compact
                    onClose={closeDrawer}
                  />
                )}
                {drawerTarget?.kind === 'milestone' && (
                  <MilestoneFormBody
                    key={`drawer-ms-${drawerTarget.milestone.id}-${drawerTarget.milestone.updatedAt}`}
                    milestone={drawerTarget.milestone}
                    compact
                    onClose={closeDrawer}
                  />
                )}
              </div>
            </div>
          </aside>
        </>,
        document.body,
      )}
    </Card>
  )
}

