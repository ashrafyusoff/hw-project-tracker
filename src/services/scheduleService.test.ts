import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { db } from '@/database/db'
import type { Milestone, Project, Task, Workstream } from '@/types'
import { resetAllData } from './backupService'
import { createMilestone, emptyMilestone } from './milestoneService'
import { createProject, emptyProject } from './projectService'
import {
  addWorkingDayDelta,
  computeCascadePlan,
  computeProjectScheduleMetrics,
  snapToWorkday,
  subtractWorkingDays,
  workingDayDiff,
  wouldCreateCycle,
} from './scheduleService'
import {
  createTask,
  deleteTask,
  duplicateTaskToDate,
  emptyTask,
  linkTaskAfter,
  pushTaskAfter,
  rescheduleTask,
  swapTaskDates,
  updateTask,
} from './taskService'
import { initGlobalUndo, undoLastAction } from './undoService'
import { createWorkstream, emptyWorkstream } from './workstreamService'

function makeTask(overrides: Partial<Task> & { id: string; name: string }): Task {
  return {
    projectId: 'p1',
    workstreamId: 'w1',
    assignee: '',
    supplierId: '',
    startDate: '2026-05-04', // Mon
    dueDate: '2026-05-08',   // Fri (5 working days)
    completionDate: '',
    priority: 'Medium',
    status: 'Not Started',
    progress: 0,
    workingDays: 5,
    dependsOnTaskId: '',
    remarks: '',
    createdAt: '2026-05-01T00:00:00.000Z',
    updatedAt: '2026-05-01T00:00:00.000Z',
    ...overrides,
  }
}

describe('scheduleService — 5-Day Workweek Math & Cycle Detection', () => {
  it('snaps weekend dates cleanly without touching weekdays', () => {
    // 2026-05-02 is Saturday, 2026-05-03 is Sunday, 2026-05-04 is Monday
    expect(snapToWorkday('2026-05-02', 'forward')).toBe('2026-05-04')
    expect(snapToWorkday('2026-05-03', 'forward')).toBe('2026-05-04')
    expect(snapToWorkday('2026-05-02', 'backward')).toBe('2026-05-01')
    expect(snapToWorkday('2026-05-03', 'backward')).toBe('2026-05-01')
    expect(snapToWorkday('2026-05-06', 'forward')).toBe('2026-05-06')
  })

  it('subtracts working days across weekends accurately', () => {
    // 5 working days ending Friday 2026-05-08 -> Monday 2026-05-04
    expect(subtractWorkingDays('2026-05-08', 5)).toBe('2026-05-04')
    // 5 working days ending Tuesday 2026-05-12 -> Wednesday 2026-05-06 (skips Sat 5/9 & Sun 5/10)
    expect(subtractWorkingDays('2026-05-12', 5)).toBe('2026-05-06')
    // 1 working day ending Monday 2026-05-11 -> same day
    expect(subtractWorkingDays('2026-05-11', 1)).toBe('2026-05-11')
  })

  it('shifts dates by positive and negative working-day deltas', () => {
    // Friday 2026-05-08 + 1 wd -> Monday 2026-05-11
    expect(addWorkingDayDelta('2026-05-08', 1)).toBe('2026-05-11')
    // Monday 2026-05-11 - 1 wd -> Friday 2026-05-08
    expect(addWorkingDayDelta('2026-05-11', -1)).toBe('2026-05-08')
    expect(workingDayDiff('2026-05-08', '2026-05-12')).toBe(2)
    expect(workingDayDiff('2026-05-12', '2026-05-08')).toBe(-2)
  })

  it('detects direct and transitive dependency cycles', () => {
    const tasks = [
      makeTask({ id: 'a', name: 'A', dependsOnTaskId: '' }),
      makeTask({ id: 'b', name: 'B', dependsOnTaskId: 'a' }),
      makeTask({ id: 'c', name: 'C', dependsOnTaskId: 'b' }),
    ]
    expect(wouldCreateCycle('a', 'a', tasks)).toBe(true)
    expect(wouldCreateCycle('a', 'b', tasks)).toBe(true)
    expect(wouldCreateCycle('a', 'c', tasks)).toBe(true)
    expect(wouldCreateCycle('b', 'c', tasks)).toBe(true)
    expect(wouldCreateCycle('c', 'a', tasks)).toBe(false)
    expect(wouldCreateCycle('c', '', tasks)).toBe(false)
  })
})

describe('scheduleService — Cascade Plan & Critical Path Metrics', () => {
  it('auto-pushes downstream tasks and linked milestones on delay and detects anchor breaches', () => {
    const t1 = makeTask({ id: 't1', name: 'Schematic', startDate: '2026-05-04', dueDate: '2026-05-08', workingDays: 5 })
    const t2 = makeTask({ id: 't2', name: 'Layout', startDate: '2026-05-11', dueDate: '2026-05-15', workingDays: 5, dependsOnTaskId: 't1' })
    const t3 = makeTask({ id: 't3', name: 'Fab', startDate: '2026-05-18', dueDate: '2026-05-22', workingDays: 5, dependsOnTaskId: 't2' })
    const ms: Milestone = {
      id: 'm1',
      projectId: 'p1',
      workstreamId: 'w1',
      name: 'Delivered',
      description: '',
      targetDate: '2026-05-25',
      actualDate: '',
      status: 'Not Started',
      dependsOnTaskId: 't3',
      remarks: '',
      createdAt: '2026-05-01T00:00:00.000Z',
      updatedAt: '2026-05-01T00:00:00.000Z',
    }
    const ws: Workstream = {
      id: 'w1',
      projectId: 'p1',
      name: 'PCB',
      category: 'PCB',
      supplierId: '',
      status: 'In Progress',
      progress: 0,
      startDate: '2026-05-04',
      targetDate: '2026-05-25',
      actualDate: '',
      remarks: '',
      createdAt: '2026-05-01T00:00:00.000Z',
      updatedAt: '2026-05-01T00:00:00.000Z',
    }
    const proj: Project = {
      id: 'p1',
      code: 'HRS-1',
      name: 'Alpha',
      deviceName: 'DevA',
      atePlatform: 'V93000',
      description: '',
      objectives: '',
      priority: 'High',
      status: 'In Progress',
      startDate: '2026-05-04',
      baselineDate: '2026-05-26',
      revisedDate: '',
      actualDate: '',
      progress: 0,
      remarks: '',
      createdAt: '2026-05-01T00:00:00.000Z',
      updatedAt: '2026-05-01T00:00:00.000Z',
    }

    // Delay t1 by 2 working days: Fri 5/8 -> Tue 5/12
    const plan = computeCascadePlan('t1', '2026-05-12', [t1, t2, t3], [ms], [ws], [proj])
    expect(plan.root.newStartDate).toBe('2026-05-06') // Wed (never Sat/Sun)
    expect(plan.root.newDueDate).toBe('2026-05-12')
    expect(plan.cascadedTasks).toHaveLength(2)
    expect(plan.cascadedTasks[0]).toMatchObject({ taskId: 't2', newStartDate: '2026-05-13', newDueDate: '2026-05-19' })
    expect(plan.cascadedTasks[1]).toMatchObject({ taskId: 't3', newStartDate: '2026-05-20', newDueDate: '2026-05-26' })
    expect(plan.cascadedMilestones).toHaveLength(1)
    expect(plan.cascadedMilestones[0]).toMatchObject({ milestoneId: 'm1', newDate: '2026-05-27' })
    expect(plan.breaches.some((b) => b.kind === 'workstream' && b.entityId === 'w1')).toBe(true)
    expect(plan.breaches.some((b) => b.kind === 'project' && b.entityId === 'p1')).toBe(true)
  })

  it('keeps pull-ins manual unless options.pullIn is true and reports pullInEligibleCount', () => {
    const t1 = makeTask({ id: 't1', name: 'A', startDate: '2026-05-04', dueDate: '2026-05-08', workingDays: 5 })
    const t2 = makeTask({ id: 't2', name: 'B', startDate: '2026-05-11', dueDate: '2026-05-15', workingDays: 5, dependsOnTaskId: 't1' })

    // Pull t1 earlier to Wed 5/6
    const noPull = computeCascadePlan('t1', '2026-05-06', [t1, t2])
    expect(noPull.cascadedTasks).toHaveLength(0)
    expect(noPull.pullInEligibleCount).toBe(1)

    const withPull = computeCascadePlan('t1', '2026-05-06', [t1, t2], [], [], [], { pullIn: true })
    expect(withPull.cascadedTasks).toHaveLength(1)
    expect(withPull.cascadedTasks[0]).toMatchObject({ taskId: 't2', newStartDate: '2026-05-07', newDueDate: '2026-05-13' })
  })

  it('computes Critical Path and Total Float across parallel chains', () => {
    // Chain 1 (PCB, critical): 5/4..5/8 -> 5/11..5/15 (ends Fri 5/15 == baselineDate)
    const pcb1 = makeTask({ id: 'pcb1', name: 'PCB Design', workstreamId: 'w1', startDate: '2026-05-04', dueDate: '2026-05-08', workingDays: 5 })
    const pcb2 = makeTask({ id: 'pcb2', name: 'PCB Fab', workstreamId: 'w1', startDate: '2026-05-11', dueDate: '2026-05-15', workingDays: 5, dependsOnTaskId: 'pcb1' })
    // Chain 2 (Socket, has +5d slack): 5/4..5/8 (ends 5 working days before 5/15)
    const sock1 = makeTask({ id: 'sock1', name: 'Socket PO', workstreamId: 'w2', startDate: '2026-05-04', dueDate: '2026-05-08', workingDays: 5 })
    const proj: Project = {
      id: 'p1',
      code: 'HRS-2',
      name: 'Beta',
      deviceName: 'DevB',
      atePlatform: 'J750',
      description: '',
      objectives: '',
      priority: 'High',
      status: 'In Progress',
      startDate: '2026-05-04',
      baselineDate: '2026-05-15',
      revisedDate: '',
      actualDate: '',
      progress: 0,
      remarks: '',
      createdAt: '2026-05-01T00:00:00.000Z',
      updatedAt: '2026-05-01T00:00:00.000Z',
    }

    const metrics = computeProjectScheduleMetrics([pcb1, pcb2, sock1], [], [proj])
    expect(metrics.get('pcb1')).toMatchObject({ floatDays: 0, isCritical: true, slackLabel: '0d CRIT' })
    expect(metrics.get('pcb2')).toMatchObject({ floatDays: 0, isCritical: true, slackLabel: '0d CRIT' })
    expect(metrics.get('sock1')).toMatchObject({ floatDays: 5, isCritical: false, slackLabel: '+5d' })
  })
})

describe('taskService — Cascading, Task-on-Task Actions, Cleanup & Atomic Undo', () => {
  beforeEach(async () => {
    await resetAllData()
  })

  it('reschedules with cascade, supports swap/link/push, cleans dangling deps, and supports atomic undo', async () => {
    // Provide a lightweight window stub in Node so undoService hooks register
    if (typeof (globalThis as Record<string, unknown>).window === 'undefined') {
      const store = new Map<string, string>()
      ;(globalThis as Record<string, unknown>).window = {
        setTimeout: globalThis.setTimeout.bind(globalThis),
        clearTimeout: globalThis.clearTimeout.bind(globalThis),
        dispatchEvent: () => true,
        localStorage: {
          getItem: (k: string) => store.get(k) ?? null,
          setItem: (k: string, v: string) => { store.set(k, v) },
          removeItem: (k: string) => { store.delete(k) },
        },
      }
    }
    initGlobalUndo()

    const pId = await createProject({ ...emptyProject(), code: 'HRS-100', name: 'Cascade Test', startDate: '2026-05-01', baselineDate: '2026-05-25' })
    await createWorkstream({ ...emptyWorkstream(pId), name: 'PCB', targetDate: '2026-05-22' })
    const ws = (await db.workstreams.toArray())[0]

    await createTask({ ...emptyTask(pId), workstreamId: ws.id, name: 'Step 1', startDate: '2026-05-04', dueDate: '2026-05-08', workingDays: 5 })
    const t1 = (await db.tasks.toArray())[0]
    await createTask({ ...emptyTask(pId), workstreamId: ws.id, name: 'Step 2', startDate: '2026-05-11', dueDate: '2026-05-15', workingDays: 5, dependsOnTaskId: t1.id })
    const t2 = (await db.tasks.toArray()).find((t) => t.name === 'Step 2')!
    await createMilestone({ ...emptyMilestone(pId), workstreamId: ws.id, name: 'Delivered', targetDate: '2026-05-18', dependsOnTaskId: t2.id })
    const ms = (await db.milestones.toArray())[0]

    // Wait >80ms so creation batch flushes before we test reschedule undo
    await new Promise((r) => setTimeout(r, 110))

    // 1. Delay t1 from Fri 5/8 -> Tue 5/12 (cascades t2 and ms atomically)
    const res = await rescheduleTask(t1.id, '2026-05-12')
    expect(res?.cascadedTaskCount).toBe(1)
    expect(res?.cascadedMilestoneCount).toBe(1)
    expect((await db.tasks.get(t1.id))?.startDate).toBe('2026-05-06')
    expect((await db.tasks.get(t2.id))?.dueDate).toBe('2026-05-19')
    expect((await db.milestones.get(ms.id))?.actualDate).toBe('2026-05-20')

    // Atomic Undo reverts t1, t2, AND ms in one step!
    const undoRes = await undoLastAction()
    expect(undoRes.undone).toBe(true)
    expect((await db.tasks.get(t1.id))?.dueDate).toBe('2026-05-08')
    expect((await db.tasks.get(t2.id))?.dueDate).toBe('2026-05-15')
    expect((await db.milestones.get(ms.id))?.actualDate).toBe('')

    // 2. Cycle prevention in updateTask & linkTaskAfter
    await expect(updateTask(t1.id, { ...t1, dependsOnTaskId: t2.id })).rejects.toThrow(/circular/i)
    await expect(linkTaskAfter(t1.id, t2.id)).rejects.toThrow(/circular/i)

    // 3. Create an independent task t3 and test swapTaskDates, linkTaskAfter, pushTaskAfter
    await createTask({ ...emptyTask(pId), workstreamId: ws.id, name: 'Step 3', startDate: '2026-05-18', dueDate: '2026-05-20', workingDays: 3 })
    const t3 = (await db.tasks.toArray()).find((t) => t.name === 'Step 3')!

    await swapTaskDates(t1.id, t3.id)
    expect((await db.tasks.get(t1.id))?.dueDate).toBe('2026-05-20')
    expect((await db.tasks.get(t3.id))?.dueDate).toBe('2026-05-08')
    expect((await db.tasks.get(t3.id))?.startDate).toBe('2026-05-06') // 3wd ending Fri 5/8 -> Wed 5/6

    // Link t3 after t2
    const linkRes = await linkTaskAfter(t3.id, t2.id)
    expect(linkRes.plan.root.newStartDate).toBe('2026-05-18')
    expect(linkRes.plan.root.newDueDate).toBe('2026-05-20')
    expect((await db.tasks.get(t3.id))?.dependsOnTaskId).toBe(t2.id)

    // Push t2 out by dropping t1 onto t2 (t1 takes t2's 5/15 slot, t2 pushed to start 5/18, t3 cascades)
    const pushRes = await pushTaskAfter(t1.id, t2.id)
    expect((await db.tasks.get(t1.id))?.dueDate).toBe('2026-05-15')
    expect((await db.tasks.get(t2.id))?.startDate).toBe('2026-05-18')
    expect((await db.tasks.get(t2.id))?.dueDate).toBe('2026-05-22')
    expect((await db.tasks.get(t3.id))?.startDate).toBe('2026-05-25')
    expect(pushRes.cascadedTaskCount).toBeGreaterThanOrEqual(2)

    // 4. duplicateTaskToDate clears dependsOnTaskId and keeps 5-day workweek
    await duplicateTaskToDate(t3.id, '2026-05-12')
    const copy = (await db.tasks.toArray()).find((t) => t.name === 'Step 3 (Copy)')!
    expect(copy.dependsOnTaskId).toBe('')
    expect(copy.startDate).toBe('2026-05-08') // 3wd ending Tue 5/12 -> Fri 5/8

    // 5. deleteTask clears dangling dependsOnTaskId on dependent tasks & milestones
    await deleteTask(t2.id)
    expect((await db.tasks.get(t3.id))?.dependsOnTaskId).toBe('')
    expect((await db.milestones.get(ms.id))?.dependsOnTaskId).toBe('')
  })
})
