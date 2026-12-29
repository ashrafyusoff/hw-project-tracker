import type { Milestone, Project, Task, Workstream } from '@/types'
import {
  addWorkingDays,
  countWorkingDays,
  formatYmdLocal,
  isWeekendDate,
  nextWorkingDay,
  parseYmdLocal,
} from './deliverableTemplateService'

export interface TaskDatePatch {
  taskId: string
  taskName: string
  oldStartDate: string
  oldDueDate: string
  newStartDate: string
  newDueDate: string
  workingDays: number
  deltaWorkingDays: number
}

export interface MilestoneDatePatch {
  milestoneId: string
  milestoneName: string
  oldDate: string
  newDate: string
  targetDate: string
  deltaWorkingDays: number
}

export interface AnchorBreach {
  kind: 'workstream' | 'project'
  entityId: string
  entityName: string
  anchorDate: string
  projectedDate: string
  slipWorkingDays: number
  sourceTaskName: string
}

export interface CascadePlan {
  root: TaskDatePatch
  cascadedTasks: TaskDatePatch[]
  cascadedMilestones: MilestoneDatePatch[]
  pullInEligibleCount: number
  breaches: AnchorBreach[]
}

export interface CascadeOptions {
  pullIn?: boolean
}

export interface TaskScheduleMetric {
  taskId: string
  floatDays: number
  isCritical: boolean
  slackLabel: string
}

/**
 * Snaps a YYYY-MM-DD date to a Mon–Fri workday.
 * `direction = 'forward'` maps Sat/Sun → Monday (default for scheduling).
 * `direction = 'backward'` maps Sat/Sun → Friday.
 */
export function snapToWorkday(ymd: string, direction: 'forward' | 'backward' = 'forward'): string {
  if (!ymd) return ymd
  const d = parseYmdLocal(ymd)
  const step = direction === 'backward' ? -1 : 1
  while (isWeekendDate(d)) d.setDate(d.getDate() + step)
  return formatYmdLocal(d)
}

/**
 * Inverse of `addWorkingDays`: given an inclusive end date and a working-day duration,
 * returns the start date on a 5-day workweek (1 working day = same workday; N = N-1 working steps back).
 */
export function subtractWorkingDays(endYmd: string, workingDays: number): string {
  const days = Math.max(1, Math.round(workingDays || 1))
  const d = parseYmdLocal(snapToWorkday(endYmd, 'backward'))
  let remaining = days - 1
  while (remaining > 0) {
    d.setDate(d.getDate() - 1)
    if (!isWeekendDate(d)) remaining--
  }
  return formatYmdLocal(d)
}

/**
 * Shifts a YYYY-MM-DD date by a signed number of working days (`deltaWd > 0` forward, `< 0` backward).
 * Never lands on Saturday or Sunday.
 */
export function addWorkingDayDelta(ymd: string, deltaWd: number): string {
  const delta = Math.round(deltaWd || 0)
  if (delta === 0) return snapToWorkday(ymd, 'forward')
  const d = parseYmdLocal(snapToWorkday(ymd, delta > 0 ? 'forward' : 'backward'))
  let remaining = Math.abs(delta)
  const step = delta > 0 ? 1 : -1
  while (remaining > 0) {
    d.setDate(d.getDate() + step)
    if (!isWeekendDate(d)) remaining--
  }
  return formatYmdLocal(d)
}

/**
 * Converts a YYYY-MM-DD date to a continuous 0-based Mon–Fri workday index
 * relative to Monday 2020-01-06. Sat/Sun map to the preceding Friday (or Monday if snapForward).
 */
function dateToWorkdayIndex(ymd: string, snapDirection: 'forward' | 'backward' = 'forward'): number {
  const snapped = snapToWorkday(ymd, snapDirection)
  const d = parseYmdLocal(snapped)
  // Epoch: Monday 2020-01-06 (local midnight)
  const epochMs = new Date(2020, 0, 6).getTime()
  const curMs = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const calDays = Math.round((curMs - epochMs) / 86400000)
  const fullWeeks = Math.floor(calDays / 7)
  const rem = ((calDays % 7) + 7) % 7 // 0=Mon..4=Fri
  return fullWeeks * 5 + Math.min(rem, 4)
}

/** Signed working-day difference from `fromYmd` to `toYmd` (positive if `toYmd > fromYmd`). */
export function workingDayDiff(fromYmd: string, toYmd: string): number {
  if (!fromYmd || !toYmd) return 0
  return dateToWorkdayIndex(toYmd, 'forward') - dateToWorkdayIndex(fromYmd, 'forward')
}

/**
 * Returns true if setting `taskId.dependsOnTaskId = candidatePredecessorId`
 * would create a self-dependency or cycle in the dependency graph.
 */
export function wouldCreateCycle(
  taskId: string,
  candidatePredecessorId: string,
  allTasks: Pick<Task, 'id' | 'dependsOnTaskId'>[],
): boolean {
  if (!candidatePredecessorId) return false
  if (candidatePredecessorId === taskId) return true
  const byId = new Map(allTasks.map((t) => [t.id, t]))
  const visited = new Set<string>([taskId])
  let cur: string | undefined = candidatePredecessorId
  while (cur) {
    if (visited.has(cur)) return true
    visited.add(cur)
    cur = byId.get(cur)?.dependsOnTaskId || undefined
  }
  return false
}

function getEffectiveWorkingDays(t: Pick<Task, 'startDate' | 'dueDate' | 'workingDays'>): number {
  if (typeof t.workingDays === 'number' && t.workingDays >= 1) return Math.round(t.workingDays)
  if (t.startDate && t.dueDate && t.dueDate >= t.startDate) {
    return countWorkingDays(t.startDate, t.dueDate)
  }
  return 1
}

function isTaskInactive(t: Pick<Task, 'status'>): boolean {
  return t.status === 'Completed' || t.status === 'Cancelled'
}

/**
 * Computes a complete Finish-to-Start cascade plan when moving `rootTaskId` to `newDueDate`.
 * - Preserves each task's `workingDays` duration on a 5-day workweek (never lands on Sat/Sun).
 * - Automatically pushes downstream dependent tasks & linked milestones on delay.
 * - On pull-in (earlier move), leaves downstream tasks untouched unless `options.pullIn === true`,
 *   while reporting `pullInEligibleCount` so the UI can offer a 1-click "Pull in N dependents" action.
 * - Detects Hard-Anchor Breaches against `workstream.targetDate` and `project.revisedDate || project.baselineDate`.
 */
export function computeCascadePlan(
  rootTaskId: string,
  newDueDate: string,
  allTasks: Task[],
  allMilestones: Milestone[] = [],
  workstreams: Workstream[] = [],
  projects: Project[] = [],
  options: CascadeOptions = {},
): CascadePlan {
  const rootTask = allTasks.find((t) => t.id === rootTaskId)
  if (!rootTask) {
    throw new Error(`Task ${rootTaskId} not found`)
  }

  const snappedDue = snapToWorkday(newDueDate, 'forward')
  const rootDur = getEffectiveWorkingDays(rootTask)
  const rootNewStart = subtractWorkingDays(snappedDue, rootDur)
  const rootOldDue = rootTask.dueDate || snappedDue
  const rootOldStart = rootTask.startDate || rootOldDue

  const rootPatch: TaskDatePatch = {
    taskId: rootTask.id,
    taskName: rootTask.name,
    oldStartDate: rootOldStart,
    oldDueDate: rootOldDue,
    newStartDate: rootNewStart,
    newDueDate: snappedDue,
    workingDays: rootDur,
    deltaWorkingDays: workingDayDiff(rootOldDue, snappedDue),
  }

  // Build adjacency map: predecessorId -> dependent tasks
  const childrenByPred = new Map<string, Task[]>()
  for (const t of allTasks) {
    if (!t.dependsOnTaskId) continue
    const list = childrenByPred.get(t.dependsOnTaskId) ?? []
    list.push(t)
    childrenByPred.set(t.dependsOnTaskId, list)
  }

  const effectiveDue = new Map<string, string>()
  for (const t of allTasks) {
    if (t.dueDate) effectiveDue.set(t.id, t.dueDate)
  }
  effectiveDue.set(rootTask.id, snappedDue)

  const cascadedTasks: TaskDatePatch[] = []
  const movedTaskIds = new Set<string>([rootTask.id])
  const visited = new Set<string>([rootTask.id])
  const pullInEligibleIds = new Set<string>()

  // Helper to collect active descendants when pull-in is eligible but not requested
  const collectActiveDescendants = (startId: string) => {
    const q = [startId]
    const seen = new Set<string>([startId])
    while (q.length > 0) {
      const cur = q.shift()!
      const kids = childrenByPred.get(cur) ?? []
      for (const k of kids) {
        if (seen.has(k.id) || visited.has(k.id)) continue
        seen.add(k.id)
        if (!isTaskInactive(k)) {
          pullInEligibleIds.add(k.id)
          q.push(k.id)
        }
      }
    }
  }

  const queue: string[] = [rootTask.id]
  while (queue.length > 0) {
    const predId = queue.shift()!
    const predNewDue = effectiveDue.get(predId)
    if (!predNewDue) continue
    const earliestStart = nextWorkingDay(predNewDue)
    const children = childrenByPred.get(predId) ?? []

    for (const child of children) {
      if (visited.has(child.id)) continue
      if (isTaskInactive(child)) continue

      const childDur = getEffectiveWorkingDays(child)
      const childOldStart = child.startDate || child.dueDate || ''
      const childOldDue = child.dueDate || child.startDate || ''

      const needsPush = !childOldStart || earliestStart > childOldStart
      const canPullIn = !!childOldStart && earliestStart < childOldStart

      if (needsPush || (canPullIn && options.pullIn === true)) {
        const childNewStart = earliestStart
        const childNewDue = addWorkingDays(childNewStart, childDur)
        visited.add(child.id)
        if (childNewStart !== childOldStart || childNewDue !== childOldDue) {
          effectiveDue.set(child.id, childNewDue)
          movedTaskIds.add(child.id)
          cascadedTasks.push({
            taskId: child.id,
            taskName: child.name,
            oldStartDate: childOldStart,
            oldDueDate: childOldDue,
            newStartDate: childNewStart,
            newDueDate: childNewDue,
            workingDays: childDur,
            deltaWorkingDays: workingDayDiff(childOldDue, childNewDue),
          })
          queue.push(child.id)
        }
      } else if (canPullIn) {
        pullInEligibleIds.add(child.id)
        collectActiveDescendants(child.id)
      }
    }
  }

  // Cascade linked milestones (explicit dependsOnTaskId, or legacy "Delivered" milestone linked to terminal task of same workstream)
  const cascadedMilestones: MilestoneDatePatch[] = []
  const terminalTaskByWorkstream = new Map<string, Task>()
  const hasSameWorkstreamSuccessor = new Set<string>()
  for (const t of allTasks) {
    if (t.dependsOnTaskId && t.workstreamId) {
      const pred = allTasks.find((x) => x.id === t.dependsOnTaskId)
      if (pred && pred.workstreamId === t.workstreamId) {
        hasSameWorkstreamSuccessor.add(pred.id)
      }
    }
  }
  for (const t of allTasks) {
    if (!t.workstreamId || hasSameWorkstreamSuccessor.has(t.id)) continue
    const existing = terminalTaskByWorkstream.get(t.workstreamId)
    if (!existing || (t.dueDate || '') > (existing.dueDate || '')) {
      terminalTaskByWorkstream.set(t.workstreamId, t)
    }
  }

  for (const m of allMilestones) {
    if (m.status === 'Completed') continue
    let predTaskId = m.dependsOnTaskId || ''
    if (!predTaskId && m.workstreamId && m.name.trim().toLowerCase() === 'delivered') {
      predTaskId = terminalTaskByWorkstream.get(m.workstreamId)?.id ?? ''
    }
    if (!predTaskId || !movedTaskIds.has(predTaskId)) continue
    const predNewDue = effectiveDue.get(predTaskId)
    if (!predNewDue) continue

    const mOldDate = m.actualDate || m.targetDate || ''
    const mNewDate = nextWorkingDay(predNewDue)
    const needsPush = !mOldDate || mNewDate > mOldDate
    const canPullIn = !!mOldDate && mNewDate < mOldDate

    if (needsPush || (canPullIn && options.pullIn === true)) {
      if (mNewDate !== mOldDate) {
        cascadedMilestones.push({
          milestoneId: m.id,
          milestoneName: m.name,
          oldDate: mOldDate,
          newDate: mNewDate,
          targetDate: m.targetDate,
          deltaWorkingDays: workingDayDiff(mOldDate, mNewDate),
        })
      }
    }
  }

  // Detect Hard-Anchor Breaches (Workstream targetDate, Project revisedDate || baselineDate)
  const wsById = new Map(workstreams.map((w) => [w.id, w]))
  const projById = new Map(projects.map((p) => [p.id, p]))
  const taskById = new Map(allTasks.map((t) => [t.id, t]))
  const breachMap = new Map<string, AnchorBreach>()

  const checkBreach = (
    kind: 'workstream' | 'project',
    entityId: string,
    entityName: string,
    anchorDate: string,
    projectedDate: string,
    sourceTaskName: string,
  ) => {
    if (!anchorDate || !projectedDate || projectedDate <= anchorDate) return
    const slipWorkingDays = workingDayDiff(anchorDate, projectedDate)
    if (slipWorkingDays <= 0) return
    const key = `${kind}:${entityId}`
    const prev = breachMap.get(key)
    if (!prev || projectedDate > prev.projectedDate) {
      breachMap.set(key, {
        kind,
        entityId,
        entityName,
        anchorDate,
        projectedDate,
        slipWorkingDays,
        sourceTaskName,
      })
    }
  }

  const allMovedTasks = [rootPatch, ...cascadedTasks]
  for (const patch of allMovedTasks) {
    const t = taskById.get(patch.taskId)
    if (!t) continue
    if (t.workstreamId) {
      const ws = wsById.get(t.workstreamId)
      if (ws?.targetDate) {
        checkBreach('workstream', ws.id, ws.name || ws.category, ws.targetDate, patch.newDueDate, patch.taskName)
      }
    }
    const proj = projById.get(t.projectId)
    const projAnchor = proj?.revisedDate || proj?.baselineDate || ''
    if (proj && projAnchor) {
      checkBreach('project', proj.id, `${proj.code} ${proj.name}`.trim(), projAnchor, patch.newDueDate, patch.taskName)
    }
  }

  for (const mp of cascadedMilestones) {
    const m = allMilestones.find((x) => x.id === mp.milestoneId)
    if (!m) continue
    if (m.workstreamId) {
      const ws = wsById.get(m.workstreamId)
      if (ws?.targetDate) {
        checkBreach('workstream', ws.id, ws.name || ws.category, ws.targetDate, mp.newDate, mp.milestoneName)
      }
    }
    const proj = projById.get(m.projectId)
    const projAnchor = proj?.revisedDate || proj?.baselineDate || ''
    if (proj && projAnchor) {
      checkBreach('project', proj.id, `${proj.code} ${proj.name}`.trim(), projAnchor, mp.newDate, mp.milestoneName)
    }
  }

  return {
    root: rootPatch,
    cascadedTasks,
    cascadedMilestones,
    pullInEligibleCount: pullInEligibleIds.size,
    breaches: Array.from(breachMap.values()),
  }
}

/**
 * Computes 5-day workweek Critical Path & Total Float/Slack per active task.
 * Returns a Map keyed by `taskId` with `{ taskId, floatDays, isCritical, slackLabel }`.
 */
export function computeProjectScheduleMetrics(
  tasks: Task[],
  workstreams: Workstream[] = [],
  projects: Project[] = [],
): Map<string, TaskScheduleMetric> {
  const result = new Map<string, TaskScheduleMetric>()
  const wsById = new Map(workstreams.map((w) => [w.id, w]))
  const projById = new Map(projects.map((p) => [p.id, p]))

  // Group active scheduled tasks by projectId
  const byProject = new Map<string, Task[]>()
  for (const t of tasks) {
    if (isTaskInactive(t) || !t.dueDate) continue
    const list = byProject.get(t.projectId) ?? []
    list.push(t)
    byProject.set(t.projectId, list)
  }

  for (const [projectId, projTasks] of byProject.entries()) {
    const taskMap = new Map(projTasks.map((t) => [t.id, t]))
    const childrenMap = new Map<string, string[]>()
    for (const t of projTasks) {
      if (t.dependsOnTaskId && taskMap.has(t.dependsOnTaskId)) {
        const list = childrenMap.get(t.dependsOnTaskId) ?? []
        list.push(t.id)
        childrenMap.set(t.dependsOnTaskId, list)
      }
    }

    // Topological order (Kahn's algorithm with cycle fallback)
    const inDeg = new Map<string, number>()
    for (const t of projTasks) {
      const hasPred = !!(t.dependsOnTaskId && taskMap.has(t.dependsOnTaskId))
      inDeg.set(t.id, hasPred ? 1 : 0)
    }
    const topo: string[] = []
    const q: string[] = []
    for (const [id, deg] of inDeg.entries()) {
      if (deg === 0) q.push(id)
    }
    while (q.length > 0) {
      const id = q.shift()!
      topo.push(id)
      for (const childId of childrenMap.get(id) ?? []) {
        const nextDeg = (inDeg.get(childId) ?? 1) - 1
        inDeg.set(childId, nextDeg)
        if (nextDeg === 0) q.push(childId)
      }
    }
    // Append any remaining nodes (in case of legacy cycles)
    if (topo.length < projTasks.length) {
      const inTopo = new Set(topo)
      for (const t of projTasks) {
        if (!inTopo.has(t.id)) topo.push(t.id)
      }
    }

    // Forward pass: ES & EF in workday index
    const es = new Map<string, number>()
    const ef = new Map<string, number>()
    const durMap = new Map<string, number>()
    let maxEf = -Infinity

    for (const id of topo) {
      const t = taskMap.get(id)!
      const dur = getEffectiveWorkingDays(t)
      durMap.set(id, dur)
      const scheduledDueIdx = dateToWorkdayIndex(t.dueDate, 'forward')
      const scheduledStartIdx = t.startDate
        ? dateToWorkdayIndex(t.startDate, 'forward')
        : scheduledDueIdx - dur + 1
      const predId = t.dependsOnTaskId && taskMap.has(t.dependsOnTaskId) ? t.dependsOnTaskId : ''
      const predEf = predId ? ef.get(predId) : undefined
      const earlyStart = predEf !== undefined ? Math.max(scheduledStartIdx, predEf + 1) : scheduledStartIdx
      const earlyFinish = Math.max(scheduledDueIdx, earlyStart + dur - 1)
      es.set(id, earlyStart)
      ef.set(id, earlyFinish)
      if (earlyFinish > maxEf) maxEf = earlyFinish
    }

    // Determine project finish anchor (revisedDate || baselineDate, else maxEf)
    const proj = projById.get(projectId)
    const projAnchorStr = proj?.revisedDate || proj?.baselineDate || ''
    const projectFinishIdx = projAnchorStr ? dateToWorkdayIndex(projAnchorStr, 'forward') : maxEf

    // Backward pass: LF & LS in workday index
    const lf = new Map<string, number>()
    const ls = new Map<string, number>()

    for (let i = topo.length - 1; i >= 0; i--) {
      const id = topo[i]
      const t = taskMap.get(id)!
      const dur = durMap.get(id) ?? 1

      // Local anchor: min(projectFinishIdx, workstream.targetDate if set)
      let localAnchor = projectFinishIdx
      if (t.workstreamId) {
        const ws = wsById.get(t.workstreamId)
        if (ws?.targetDate) {
          localAnchor = Math.min(localAnchor, dateToWorkdayIndex(ws.targetDate, 'forward'))
        }
      }

      const kids = childrenMap.get(id) ?? []
      let lateFinish = localAnchor
      if (kids.length > 0) {
        let minChildLs = Infinity
        for (const childId of kids) {
          const cLs = ls.get(childId)
          if (cLs !== undefined && cLs < minChildLs) minChildLs = cLs
        }
        if (Number.isFinite(minChildLs)) {
          lateFinish = Math.min(localAnchor, minChildLs - 1)
        }
      }

      const lateStart = lateFinish - dur + 1
      lf.set(id, lateFinish)
      ls.set(id, lateStart)

      const earlyFinish = ef.get(id) ?? lateFinish
      const floatDays = lateFinish - earlyFinish
      const isCritical = floatDays <= 0
      const slackLabel =
        floatDays < 0
          ? `${floatDays}d SLIP`
          : floatDays === 0
            ? '0d CRIT'
            : `+${floatDays}d`

      result.set(id, {
        taskId: id,
        floatDays,
        isCritical,
        slackLabel,
      })
    }
  }

  return result
}
