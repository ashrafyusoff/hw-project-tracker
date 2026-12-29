import { db } from '@/database/db'
import type { Task } from '@/types'
import { clampProgress, newId, nowIso, todayStr } from '@/utils/helpers'
import { ValidationError, checkDateOrder, requireText } from '@/utils/validation'
import { logActivity } from './activityService'
import { addWorkingDays, countWorkingDays, nextWorkingDay } from './deliverableTemplateService'
import {
  computeCascadePlan,
  snapToWorkday,
  subtractWorkingDays,
  wouldCreateCycle,
  type AnchorBreach,
  type CascadeOptions,
  type CascadePlan,
} from './scheduleService'
import { linkSupplierToProject } from './supplierService'

export type TaskInput = Omit<Task, 'id' | 'createdAt' | 'updatedAt' | 'isSample'>

export interface CascadeResult {
  plan: CascadePlan
  movedCount: number
  cascadedTaskCount: number
  cascadedMilestoneCount: number
  pullInEligibleCount: number
  breaches: AnchorBreach[]
}

function validate(i: TaskInput) {
  requireText(i.name, 'Task name')
  if (!i.projectId) throw new ValidationError('Please choose a project.')
  checkDateOrder(i.startDate, i.dueDate, 'start date', 'due date')
  checkDateOrder(i.startDate, i.completionDate, 'start date', 'completion date')
  if (i.startTime && i.endTime && i.endTime <= i.startTime) {
    throw new ValidationError('End time must be after start time.')
  }
}

// A completed task gets 100% and a completion date automatically.
function normalise(i: TaskInput): TaskInput {
  const out = { ...i, name: i.name.trim(), progress: clampProgress(i.progress) }
  if (out.status === 'Completed') {
    out.progress = 100
    if (!out.completionDate) out.completionDate = todayStr()
  }
  return out
}

function getTaskDuration(t: Pick<Task, 'startDate' | 'dueDate' | 'workingDays'>): number {
  if (typeof t.workingDays === 'number' && t.workingDays >= 1) return Math.round(t.workingDays)
  if (t.startDate && t.dueDate && t.dueDate >= t.startDate) return countWorkingDays(t.startDate, t.dueDate)
  return 1
}

export async function createTask(input: TaskInput) {
  const withStart = { ...input, startDate: input.startDate || todayStr() }
  validate(withStart)
  const data = normalise(withStart)
  const now = nowIso()
  const id = newId()
  await db.transaction('rw', [db.tasks, db.projectSuppliers, db.activityLogs], async () => {
    await db.tasks.add({ ...data, id, createdAt: now, updatedAt: now })
    if (data.supplierId) await linkSupplierToProject(data.projectId, data.supplierId)
    await logActivity('Task', id, data.projectId, 'Created', `Task "${data.name}" created`)
  })
}

export async function updateTask(id: string, input: TaskInput) {
  validate(input)
  const data = normalise(input)
  const old = await db.tasks.get(id)
  if (!old) throw new ValidationError('Task no longer exists.')
  if (data.dependsOnTaskId) {
    const allTasks = await db.tasks.toArray()
    if (wouldCreateCycle(id, data.dependsOnTaskId, allTasks)) {
      throw new ValidationError('Circular dependency detected. Choose a different predecessor.')
    }
  }
  await db.transaction('rw', [db.tasks, db.projectSuppliers, db.activityLogs], async () => {
    await db.tasks.update(id, { ...data, updatedAt: nowIso() })
    if (data.supplierId) await linkSupplierToProject(data.projectId, data.supplierId)
    const changed = old.status !== data.status
    await logActivity(
      'Task',
      id,
      data.projectId,
      changed ? 'Status Changed' : 'Updated',
      changed ? `Task "${data.name}" status: ${old.status} → ${data.status}` : `Task "${data.name}" updated`,
    )
  })
}

export async function deleteTask(id: string) {
  const t = await db.tasks.get(id)
  if (!t) return
  await db.transaction('rw', [db.tasks, db.milestones, db.meetingActions, db.activityLogs], async () => {
    // Meeting action items keep existing but lose their link to the deleted task.
    await db.meetingActions.where('taskId').equals(id).modify({ taskId: '' })
    // Clear dangling dependsOnTaskId references on downstream tasks & milestones.
    const dependentTasks = await db.tasks.filter((x) => x.dependsOnTaskId === id).toArray()
    for (const dep of dependentTasks) {
      await db.tasks.update(dep.id, { dependsOnTaskId: '', updatedAt: nowIso() })
    }
    const dependentMilestones = await db.milestones.filter((m) => m.dependsOnTaskId === id).toArray()
    for (const ms of dependentMilestones) {
      await db.milestones.update(ms.id, { dependsOnTaskId: '', updatedAt: nowIso() })
    }
    await db.tasks.delete(id)
    await logActivity('Task', id, t.projectId, 'Deleted', `Task "${t.name}" deleted`)
  })
}

export async function rescheduleTask(
  id: string,
  newDueDate: string,
  newStartTime?: string,
  newEndTime?: string,
  options?: CascadeOptions & { cascade?: boolean },
): Promise<CascadeResult | null> {
  const old = await db.tasks.get(id)
  if (!old) throw new ValidationError('Task no longer exists.')
  const snappedDue = snapToWorkday(newDueDate, 'forward')
  const timeChanged =
    (newStartTime !== undefined && newStartTime !== old.startTime) ||
    (newEndTime !== undefined && newEndTime !== old.endTime)
  if (old.dueDate === snappedDue && !timeChanged && !options?.pullIn) return null

  const [allTasks, allMilestones, workstreams, projects] = await Promise.all([
    db.tasks.toArray(),
    db.milestones.toArray(),
    db.workstreams.toArray(),
    db.projects.toArray(),
  ])

  const plan = computeCascadePlan(id, snappedDue, allTasks, allMilestones, workstreams, projects, {
    pullIn: options?.pullIn,
  })
  if (options?.cascade === false) {
    plan.cascadedTasks = []
    plan.cascadedMilestones = []
  }

  const now = nowIso()
  const rootPatch: Partial<Task> = {
    dueDate: plan.root.newDueDate,
    startDate: plan.root.newStartDate,
    workingDays: plan.root.workingDays,
    updatedAt: now,
  }
  if (newStartTime !== undefined) rootPatch.startTime = newStartTime
  if (newEndTime !== undefined) rootPatch.endTime = newEndTime

  await db.transaction('rw', [db.tasks, db.milestones, db.activityLogs], async () => {
    await db.tasks.update(id, rootPatch)
    for (const ct of plan.cascadedTasks) {
      await db.tasks.update(ct.taskId, {
        startDate: ct.newStartDate,
        dueDate: ct.newDueDate,
        workingDays: ct.workingDays,
        updatedAt: now,
      })
    }
    for (const cm of plan.cascadedMilestones) {
      await db.milestones.update(cm.milestoneId, {
        actualDate: cm.newDate,
        updatedAt: now,
      })
    }
    const timeSuffix = newStartTime && newEndTime ? ` (${newStartTime}–${newEndTime})` : ''
    const cascadeSuffix =
      plan.cascadedTasks.length + plan.cascadedMilestones.length > 0
        ? ` (+${plan.cascadedTasks.length} task${plan.cascadedTasks.length === 1 ? '' : 's'}${
            plan.cascadedMilestones.length > 0 ? `, ${plan.cascadedMilestones.length} milestone${plan.cascadedMilestones.length === 1 ? '' : 's'}` : ''
          } cascaded)`
        : ''
    await logActivity(
      'Task',
      id,
      old.projectId,
      'Updated',
      `Task "${old.name}" rescheduled to ${plan.root.newDueDate}${timeSuffix}${cascadeSuffix}`,
    )
  })

  return {
    plan,
    movedCount: 1 + plan.cascadedTasks.length + plan.cascadedMilestones.length,
    cascadedTaskCount: plan.cascadedTasks.length,
    cascadedMilestoneCount: plan.cascadedMilestones.length,
    pullInEligibleCount: plan.pullInEligibleCount,
    breaches: plan.breaches,
  }
}

/** Swaps due dates between two tasks while preserving each task's 5-day workweek duration. */
export async function swapTaskDates(taskAId: string, taskBId: string): Promise<void> {
  if (taskAId === taskBId) return
  const [a, b] = await Promise.all([db.tasks.get(taskAId), db.tasks.get(taskBId)])
  if (!a || !b) throw new ValidationError('One of the tasks no longer exists.')

  const aTargetDue = snapToWorkday(b.dueDate || b.startDate || todayStr(), 'forward')
  const bTargetDue = snapToWorkday(a.dueDate || a.startDate || todayStr(), 'forward')
  const aDur = getTaskDuration(a)
  const bDur = getTaskDuration(b)
  const aNewStart = subtractWorkingDays(aTargetDue, aDur)
  const bNewStart = subtractWorkingDays(bTargetDue, bDur)
  const now = nowIso()

  await db.transaction('rw', [db.tasks, db.activityLogs], async () => {
    await db.tasks.update(a.id, { startDate: aNewStart, dueDate: aTargetDue, workingDays: aDur, updatedAt: now })
    await db.tasks.update(b.id, { startDate: bNewStart, dueDate: bTargetDue, workingDays: bDur, updatedAt: now })
    await logActivity('Task', a.id, a.projectId, 'Updated', `Swapped dates between "${a.name}" (${aTargetDue}) and "${b.name}" (${bTargetDue})`)
  })
}

/**
 * Sets `taskId` to depend on `predecessorId` (Finish-to-Start), reschedules `taskId` to start
 * on `nextWorkingDay(predecessor.dueDate)`, and cascades `taskId`'s downstream dependents atomically.
 */
export async function linkTaskAfter(taskId: string, predecessorId: string): Promise<CascadeResult> {
  if (taskId === predecessorId) {
    throw new ValidationError('A task cannot depend on itself.')
  }
  const [allTasks, allMilestones, workstreams, projects] = await Promise.all([
    db.tasks.toArray(),
    db.milestones.toArray(),
    db.workstreams.toArray(),
    db.projects.toArray(),
  ])
  const task = allTasks.find((t) => t.id === taskId)
  const pred = allTasks.find((t) => t.id === predecessorId)
  if (!task || !pred) throw new ValidationError('Task or predecessor no longer exists.')
  if (wouldCreateCycle(taskId, predecessorId, allTasks)) {
    throw new ValidationError('Cannot link: this would create a circular dependency.')
  }

  const predDue = snapToWorkday(pred.dueDate || pred.startDate || todayStr(), 'forward')
  const dur = getTaskDuration(task)
  const newStart = nextWorkingDay(predDue)
  const newDue = addWorkingDays(newStart, dur)

  const simulatedTasks = allTasks.map((t) =>
    t.id === taskId ? { ...t, dependsOnTaskId: predecessorId } : t,
  )
  const plan = computeCascadePlan(taskId, newDue, simulatedTasks, allMilestones, workstreams, projects)
  const now = nowIso()

  await db.transaction('rw', [db.tasks, db.milestones, db.activityLogs], async () => {
    await db.tasks.update(taskId, {
      dependsOnTaskId: predecessorId,
      startDate: plan.root.newStartDate,
      dueDate: plan.root.newDueDate,
      workingDays: plan.root.workingDays,
      updatedAt: now,
    })
    for (const ct of plan.cascadedTasks) {
      await db.tasks.update(ct.taskId, {
        startDate: ct.newStartDate,
        dueDate: ct.newDueDate,
        workingDays: ct.workingDays,
        updatedAt: now,
      })
    }
    for (const cm of plan.cascadedMilestones) {
      await db.milestones.update(cm.milestoneId, {
        actualDate: cm.newDate,
        updatedAt: now,
      })
    }
    await logActivity(
      'Task',
      taskId,
      task.projectId,
      'Updated',
      `Linked "${task.name}" after "${pred.name}" (${plan.root.newStartDate} → ${plan.root.newDueDate})`,
    )
  })

  return {
    plan,
    movedCount: 1 + plan.cascadedTasks.length + plan.cascadedMilestones.length,
    cascadedTaskCount: plan.cascadedTasks.length,
    cascadedMilestoneCount: plan.cascadedMilestones.length,
    pullInEligibleCount: plan.pullInEligibleCount,
    breaches: plan.breaches,
  }
}

/**
 * Places `draggedTaskId` onto `targetTaskId`'s due date and pushes `targetTaskId`
 * (and its downstream dependents) to start on `nextWorkingDay(draggedTask.newDueDate)`.
 */
export async function pushTaskAfter(draggedTaskId: string, targetTaskId: string): Promise<CascadeResult> {
  if (draggedTaskId === targetTaskId) {
    throw new ValidationError('Cannot push a task onto itself.')
  }
  const [allTasks, allMilestones, workstreams, projects] = await Promise.all([
    db.tasks.toArray(),
    db.milestones.toArray(),
    db.workstreams.toArray(),
    db.projects.toArray(),
  ])
  const dragged = allTasks.find((t) => t.id === draggedTaskId)
  const target = allTasks.find((t) => t.id === targetTaskId)
  if (!dragged || !target) throw new ValidationError('Task no longer exists.')

  const slotDue = snapToWorkday(target.dueDate || target.startDate || todayStr(), 'forward')
  const draggedDur = getTaskDuration(dragged)
  const draggedNewStart = subtractWorkingDays(slotDue, draggedDur)

  const targetDur = getTaskDuration(target)
  const targetNewStart = nextWorkingDay(slotDue)
  const targetNewDue = addWorkingDays(targetNewStart, targetDur)

  // Cascade targetTaskId's downstream chain from its pushed dueDate
  const simulatedTasks = allTasks.map((t) =>
    t.id === draggedTaskId
      ? { ...t, startDate: draggedNewStart, dueDate: slotDue, workingDays: draggedDur }
      : t,
  )
  const targetPlan = computeCascadePlan(
    targetTaskId,
    targetNewDue,
    simulatedTasks,
    allMilestones,
    workstreams,
    projects,
  )

  const now = nowIso()
  await db.transaction('rw', [db.tasks, db.milestones, db.activityLogs], async () => {
    await db.tasks.update(draggedTaskId, {
      startDate: draggedNewStart,
      dueDate: slotDue,
      workingDays: draggedDur,
      updatedAt: now,
    })
    await db.tasks.update(targetTaskId, {
      startDate: targetPlan.root.newStartDate,
      dueDate: targetPlan.root.newDueDate,
      workingDays: targetPlan.root.workingDays,
      updatedAt: now,
    })
    for (const ct of targetPlan.cascadedTasks) {
      if (ct.taskId === draggedTaskId) continue
      await db.tasks.update(ct.taskId, {
        startDate: ct.newStartDate,
        dueDate: ct.newDueDate,
        workingDays: ct.workingDays,
        updatedAt: now,
      })
    }
    for (const cm of targetPlan.cascadedMilestones) {
      await db.milestones.update(cm.milestoneId, {
        actualDate: cm.newDate,
        updatedAt: now,
      })
    }
    await logActivity(
      'Task',
      draggedTaskId,
      dragged.projectId,
      'Updated',
      `Moved "${dragged.name}" to ${slotDue} and pushed "${target.name}" to ${targetPlan.root.newDueDate} (+${targetPlan.cascadedTasks.length} cascaded)`,
    )
  })

  return {
    plan: targetPlan,
    movedCount: 2 + targetPlan.cascadedTasks.length + targetPlan.cascadedMilestones.length,
    cascadedTaskCount: 1 + targetPlan.cascadedTasks.length,
    cascadedMilestoneCount: targetPlan.cascadedMilestones.length,
    pullInEligibleCount: targetPlan.pullInEligibleCount,
    breaches: targetPlan.breaches,
  }
}

export async function duplicateTaskToDate(id: string, newDueDate: string) {
  const old = await db.tasks.get(id)
  if (!old) throw new ValidationError('Task no longer exists.')
  const snappedDue = snapToWorkday(newDueDate, 'forward')
  const dur = getTaskDuration(old)
  const startDate = subtractWorkingDays(snappedDue, dur)
  const now = nowIso()
  const newTaskId = newId()
  const copyName = `${old.name} (Copy)`
  await db.transaction('rw', [db.tasks, db.activityLogs], async () => {
    await db.tasks.add({
      ...old,
      id: newTaskId,
      name: copyName,
      startDate,
      dueDate: snappedDue,
      workingDays: dur,
      dependsOnTaskId: '',
      completionDate: '',
      status: old.status === 'Completed' ? 'In Progress' : old.status,
      progress: old.status === 'Completed' ? 0 : old.progress,
      isSample: false,
      createdAt: now,
      updatedAt: now,
    })
    await logActivity('Task', newTaskId, old.projectId, 'Created', `Task "${copyName}" copied to ${snappedDue}`)
  })
}

export const emptyTask = (projectId = ''): TaskInput => ({
  projectId,
  workstreamId: '',
  name: '',
  assignee: '',
  supplierId: '',
  startDate: todayStr(),
  dueDate: '',
  startTime: '09:00',
  endTime: '10:00',
  completionDate: '',
  priority: 'Medium',
  status: 'Not Started',
  progress: 0,
  remarks: '',
})
