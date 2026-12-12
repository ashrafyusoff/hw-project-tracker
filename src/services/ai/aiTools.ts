import { db } from '@/database/db'
import {
  HARDWARE_CATEGORIES,
  HW_TYPES,
  MILESTONE_STATUSES,
  NON_NPI_CATEGORIES,
  NON_NPI_TASK_STATUSES,
  PRIORITIES,
  PROJECT_STATUSES,
  WORKSTREAM_STATUSES,
  isArchivedProject,
  type HwType,
  type MilestoneStatus,
  type Priority,
  type Project,
  type ProjectStatus,
  type TaskStatus,
  type WorkstreamStatus,
} from '@/types'
import { createMilestone, emptyMilestone, updateMilestone } from '@/services/milestoneService'
import { createProject, emptyProject } from '@/services/projectService'
import { createTask, emptyTask, rescheduleTask, updateTask } from '@/services/taskService'
import { createWorkstream, emptyWorkstream } from '@/services/workstreamService'
import { newId, todayStr } from '@/utils/helpers'
import type { AiToolSchema } from './aiProvider'

export interface ProposedActionField {
  label: string
  value: string
}

export interface ProposedAction {
  id: string
  toolName: WriteToolName
  actionLabel: string
  summary: string
  fields: ProposedActionField[]
  args: Record<string, unknown>
  status: 'pending' | 'confirmed' | 'cancelled' | 'error'
  errorMessage?: string
}

export const WRITE_TOOL_NAMES = [
  'add_quick_note',
  'create_task',
  'update_task',
  'reschedule_task',
  'create_milestone',
  'update_milestone',
  'create_project',
  'create_deliverable',
] as const

export type WriteToolName = (typeof WRITE_TOOL_NAMES)[number]

export function isWriteTool(name: string): name is WriteToolName {
  return (WRITE_TOOL_NAMES as readonly string[]).includes(name)
}

export const AI_TOOLS: AiToolSchema[] = [
  // ---------- READ-ONLY TOOLS (executed automatically) ----------
  {
    name: 'get_workspace_summary',
    description:
      'Get a high-level summary of active NPI projects, Non-NPI work items, overdue tasks, tasks due within 7 days, overdue milestones, and Quick Pinboard notes.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'list_projects',
    description:
      'List projects (both NPI and Non-NPI) along with their deliverables/workstreams, status, priority, dates, and progress. Always call this before creating tasks, milestones, or deliverables if you need a projectId.',
    parameters: {
      type: 'object',
      properties: {
        search: { type: 'string', description: 'Optional keyword to filter by code/HRS number, project name, or device name.' },
        includeArchived: { type: 'boolean', description: 'Include archived projects (default false).' },
      },
    },
  },
  {
    name: 'list_tasks',
    description: 'List tasks with optional filters for project, status, priority, overdue items, date range, or search text.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project ID to filter tasks.' },
        status: { type: 'string', description: 'Optional status filter.', enum: NON_NPI_TASK_STATUSES },
        priority: { type: 'string', description: 'Optional priority filter.', enum: PRIORITIES },
        overdueOnly: { type: 'boolean', description: 'If true, return only incomplete tasks whose dueDate is before today.' },
        dueFrom: { type: 'string', description: 'Optional YYYY-MM-DD start of due date range.' },
        dueTo: { type: 'string', description: 'Optional YYYY-MM-DD end of due date range.' },
        search: { type: 'string', description: 'Optional keyword matching task name, assignee, or remarks.' },
      },
    },
  },
  {
    name: 'list_milestones',
    description: 'List project milestones with optional filters for project, status, or overdue items.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project ID to filter milestones.' },
        status: { type: 'string', description: 'Optional milestone status filter.', enum: MILESTONE_STATUSES },
        overdueOnly: { type: 'boolean', description: 'If true, return only incomplete milestones with targetDate before today.' },
      },
    },
  },
  {
    name: 'list_quick_notes',
    description: 'List Quick Pinboard reminder notes from the Overview page.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },

  // ---------- WRITE TOOLS (require user confirmation via Confirm/Cancel card) ----------
  {
    name: 'add_quick_note',
    description: 'Propose adding a quick reminder note to the Overview Quick Pinboard (for quick ad-hoc reminders not tied to a formal project task).',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'The quick reminder or follow-up note text.' },
      },
      required: ['text'],
    },
  },
  {
    name: 'create_task',
    description: 'Propose creating a new task under an existing project (and optional deliverable/workstream).',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project ID (or project code/name if ID is unknown).' },
        workstreamId: { type: 'string', description: 'Optional deliverable/workstream ID or name.' },
        name: { type: 'string', description: 'Task title / description.' },
        dueDate: { type: 'string', description: 'Due date in YYYY-MM-DD format.' },
        startDate: { type: 'string', description: 'Optional start date in YYYY-MM-DD format (defaults to today or dueDate if earlier).' },
        startTime: { type: 'string', description: 'Optional start time in HH:mm (24h, e.g. 09:00).' },
        endTime: { type: 'string', description: 'Optional end time in HH:mm (24h, e.g. 10:00).' },
        priority: { type: 'string', description: 'Task priority.', enum: PRIORITIES },
        status: { type: 'string', description: 'Initial status.', enum: NON_NPI_TASK_STATUSES },
        assignee: { type: 'string', description: 'Optional assignee name.' },
        remarks: { type: 'string', description: 'Optional notes or remarks.' },
      },
      required: ['projectId', 'name'],
    },
  },
  {
    name: 'update_task',
    description: 'Propose updating fields on an existing task (status, priority, dueDate, progress, assignee, name, remarks).',
    parameters: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'The ID of the task to update (find via list_tasks first).' },
        name: { type: 'string', description: 'Updated task name.' },
        status: { type: 'string', description: 'Updated status.', enum: NON_NPI_TASK_STATUSES },
        priority: { type: 'string', description: 'Updated priority.', enum: PRIORITIES },
        dueDate: { type: 'string', description: 'Updated due date (YYYY-MM-DD).' },
        startDate: { type: 'string', description: 'Updated start date (YYYY-MM-DD).' },
        progress: { type: 'number', description: 'Updated progress percentage (0-100).' },
        assignee: { type: 'string', description: 'Updated assignee.' },
        remarks: { type: 'string', description: 'Updated remarks.' },
      },
      required: ['taskId'],
    },
  },
  {
    name: 'reschedule_task',
    description: 'Propose moving an existing task to a new due date (and optional start/end time).',
    parameters: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'The ID of the task to reschedule.' },
        newDueDate: { type: 'string', description: 'New due date in YYYY-MM-DD format.' },
        newStartTime: { type: 'string', description: 'Optional new start time (HH:mm).' },
        newEndTime: { type: 'string', description: 'Optional new end time (HH:mm).' },
      },
      required: ['taskId', 'newDueDate'],
    },
  },
  {
    name: 'create_milestone',
    description: 'Propose creating a new milestone under a project.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project ID (or project code/name).' },
        workstreamId: { type: 'string', description: 'Optional deliverable/workstream ID.' },
        name: { type: 'string', description: 'Milestone name (e.g. Design Freeze, Tape-out, HW Delivery).' },
        targetDate: { type: 'string', description: 'Target date in YYYY-MM-DD format.' },
        status: { type: 'string', description: 'Milestone status.', enum: MILESTONE_STATUSES },
        description: { type: 'string', description: 'Optional description.' },
        remarks: { type: 'string', description: 'Optional remarks.' },
      },
      required: ['projectId', 'name', 'targetDate'],
    },
  },
  {
    name: 'update_milestone',
    description: 'Propose updating an existing milestone (name, targetDate, actualDate, status, description, remarks).',
    parameters: {
      type: 'object',
      properties: {
        milestoneId: { type: 'string', description: 'ID of the milestone to update (find via list_milestones first).' },
        name: { type: 'string', description: 'Updated milestone name.' },
        targetDate: { type: 'string', description: 'Updated target date (YYYY-MM-DD).' },
        actualDate: { type: 'string', description: 'Updated actual date (YYYY-MM-DD).' },
        status: { type: 'string', description: 'Updated status.', enum: MILESTONE_STATUSES },
        description: { type: 'string', description: 'Updated description.' },
        remarks: { type: 'string', description: 'Updated remarks.' },
      },
      required: ['milestoneId'],
    },
  },
  {
    name: 'create_project',
    description: 'Propose creating a new NPI project (or Non-NPI work item when isNonNpi is true).',
    parameters: {
      type: 'object',
      properties: {
        code: { type: 'string', description: 'Unique HRS Number / project code (e.g. HRS-2026-015 or A-005 for Non-NPI).' },
        name: { type: 'string', description: 'Project name.' },
        isNonNpi: { type: 'boolean', description: 'Set true for a Non-NPI Work item instead of an NPI project.' },
        nonNpiCategory: { type: 'string', description: 'Category when isNonNpi is true.', enum: NON_NPI_CATEGORIES },
        hwType: { type: 'string', description: 'Hardware type for NPI projects.', enum: HW_TYPES },
        deviceName: { type: 'string', description: 'Device name (e.g. SoC-X1).' },
        atePlatform: { type: 'string', description: 'ATE platform (e.g. V93000, UltraFLEX).' },
        priority: { type: 'string', description: 'Project priority.', enum: PRIORITIES },
        status: { type: 'string', description: 'Initial project status.', enum: PROJECT_STATUSES },
        startDate: { type: 'string', description: 'Start date (YYYY-MM-DD).' },
        baselineDate: { type: 'string', description: 'HW Required / baseline target date (YYYY-MM-DD).' },
        description: { type: 'string', description: 'Optional description.' },
        remarks: { type: 'string', description: 'Optional remarks.' },
      },
      required: ['code', 'name'],
    },
  },
  {
    name: 'create_deliverable',
    description: 'Propose adding a new hardware deliverable (workstream such as PCB, Socket, Handler Kit, Stiffener, Probe Card) under an existing project.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project ID (or project code/name).' },
        name: { type: 'string', description: 'Deliverable name (e.g. PCB Load Board, Test Socket).' },
        category: { type: 'string', description: 'Hardware category.', enum: HARDWARE_CATEGORIES },
        status: { type: 'string', description: 'Deliverable status.', enum: WORKSTREAM_STATUSES },
        startDate: { type: 'string', description: 'Optional start date (YYYY-MM-DD).' },
        targetDate: { type: 'string', description: 'Optional target completion date (YYYY-MM-DD).' },
        mpn: { type: 'string', description: 'Optional MPN / part number.' },
        remarks: { type: 'string', description: 'Optional remarks.' },
      },
      required: ['projectId', 'name'],
    },
  },
]

// ---------- Quick Pinboard Helpers ----------

const QUICK_NOTES_KEY = 'npi.overview.quickNotes'

interface QuickNoteItem {
  id: string
  text: string
  done: boolean
  createdAt: string
}

function readQuickNotes(): QuickNoteItem[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = window.localStorage.getItem(QUICK_NOTES_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as QuickNoteItem[]) : []
  } catch {
    return []
  }
}

function appendQuickNote(text: string): QuickNoteItem {
  const item: QuickNoteItem = {
    id: newId(),
    text: text.trim(),
    done: false,
    createdAt: todayStr(),
  }
  const existing = readQuickNotes()
  const updated = [item, ...existing]
  if (typeof window !== 'undefined') {
    window.localStorage.setItem(QUICK_NOTES_KEY, JSON.stringify(updated))
    window.dispatchEvent(new Event('npi-undo-sync'))
  }
  return item
}

// ---------- Lookup Helpers ----------

async function resolveProject(projectRef: string): Promise<Project | undefined> {
  const ref = (projectRef || '').trim()
  if (!ref) return undefined
  const byId = await db.projects.get(ref)
  if (byId) return byId
  const all = await db.projects.toArray()
  const lower = ref.toLowerCase()
  return (
    all.find((p) => p.code.toLowerCase() === lower) ??
    all.find((p) => p.name.toLowerCase() === lower) ??
    all.find((p) => p.code.toLowerCase().includes(lower) || p.name.toLowerCase().includes(lower))
  )
}

async function resolveWorkstream(projectId: string, wsRef?: string) {
  const ref = (wsRef || '').trim()
  if (!ref) return undefined
  const byId = await db.workstreams.get(ref)
  if (byId && byId.projectId === projectId) return byId
  const projectWs = await db.workstreams.where('projectId').equals(projectId).toArray()
  const lower = ref.toLowerCase()
  return (
    projectWs.find((w) => w.name.toLowerCase() === lower || w.category.toLowerCase() === lower) ??
    projectWs.find((w) => w.name.toLowerCase().includes(lower) || w.category.toLowerCase().includes(lower))
  )
}

function str(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v.trim() : fallback
}

function addDays(dateStr: string, days: number): string {
  const d = new Date(`${dateStr}T00:00:00`)
  d.setDate(d.getDate() + days)
  return d.toISOString().slice(0, 10)
}

// ---------- Read Tool Execution ----------

export async function executeReadTool(name: string, args: Record<string, unknown>): Promise<unknown> {
  const today = todayStr()

  if (name === 'get_workspace_summary') {
    const [projects, workstreams, tasks, milestones] = await Promise.all([
      db.projects.toArray(),
      db.workstreams.toArray(),
      db.tasks.toArray(),
      db.milestones.toArray(),
    ])
    const projectMap = new Map(projects.map((p) => [p.id, p]))
    const activeNpi = projects.filter((p) => !p.isNonNpi && !isArchivedProject(p))
    const activeNonNpi = projects.filter((p) => !!p.isNonNpi && !isArchivedProject(p))
    const nextWeek = addDays(today, 7)

    const overdueTasks = tasks
      .filter((t) => t.status !== 'Completed' && t.status !== 'Cancelled' && !!t.dueDate && t.dueDate < today)
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
      .slice(0, 20)
      .map((t) => ({
        id: t.id,
        name: t.name,
        project: projectMap.get(t.projectId)?.code ?? t.projectId,
        projectName: projectMap.get(t.projectId)?.name ?? '',
        dueDate: t.dueDate,
        priority: t.priority,
        status: t.status,
      }))

    const upcomingTasks = tasks
      .filter((t) => t.status !== 'Completed' && t.status !== 'Cancelled' && !!t.dueDate && t.dueDate >= today && t.dueDate <= nextWeek)
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
      .slice(0, 20)
      .map((t) => ({
        id: t.id,
        name: t.name,
        project: projectMap.get(t.projectId)?.code ?? t.projectId,
        projectName: projectMap.get(t.projectId)?.name ?? '',
        dueDate: t.dueDate,
        priority: t.priority,
        status: t.status,
      }))

    const overdueMilestones = milestones
      .filter((m) => m.status !== 'Completed' && !!m.targetDate && m.targetDate < today)
      .slice(0, 15)
      .map((m) => ({
        id: m.id,
        name: m.name,
        project: projectMap.get(m.projectId)?.code ?? m.projectId,
        targetDate: m.targetDate,
        status: m.status,
      }))

    const quickNotes = readQuickNotes()

    return {
      today,
      counts: {
        activeNpiProjects: activeNpi.length,
        activeNonNpiWork: activeNonNpi.length,
        deliverables: workstreams.length,
        totalTasks: tasks.length,
        overdueTasks: overdueTasks.length,
        upcomingTasksNext7Days: upcomingTasks.length,
        overdueMilestones: overdueMilestones.length,
        openQuickNotes: quickNotes.filter((n) => !n.done).length,
      },
      activeProjects: [...activeNpi, ...activeNonNpi].slice(0, 25).map((p) => ({
        id: p.id,
        code: p.code,
        name: p.name,
        type: p.isNonNpi ? `Non-NPI (${p.nonNpiCategory || 'Ad-hoc'})` : `NPI (${p.hwType || 'FT'})`,
        status: p.status,
        priority: p.priority,
        progress: p.progress,
        hwRequiredDate: p.baselineDate,
      })),
      overdueTasks,
      upcomingTasks,
      overdueMilestones,
      openQuickNotes: quickNotes.filter((n) => !n.done).slice(0, 15),
    }
  }

  if (name === 'list_projects') {
    const search = str(args.search).toLowerCase()
    const includeArchived = Boolean(args.includeArchived)
    const [projects, workstreams] = await Promise.all([db.projects.toArray(), db.workstreams.toArray()])
    const filtered = projects.filter((p) => {
      if (!includeArchived && isArchivedProject(p)) return false
      if (!search) return true
      return `${p.code} ${p.name} ${p.deviceName} ${p.atePlatform} ${p.nonNpiCategory || ''}`.toLowerCase().includes(search)
    })
    return filtered.slice(0, 40).map((p) => ({
      id: p.id,
      code: p.code,
      name: p.name,
      isNonNpi: !!p.isNonNpi,
      nonNpiCategory: p.nonNpiCategory || '',
      hwType: p.hwType || '',
      deviceName: p.deviceName,
      status: p.status,
      priority: p.priority,
      progress: p.progress,
      startDate: p.startDate,
      baselineDate: p.baselineDate,
      deliverables: workstreams
        .filter((w) => w.projectId === p.id)
        .map((w) => ({ id: w.id, name: w.name, category: w.category, status: w.status, targetDate: w.targetDate })),
    }))
  }

  if (name === 'list_tasks') {
    const projectRef = str(args.projectId)
    const resolvedProject = projectRef ? await resolveProject(projectRef) : undefined
    const status = str(args.status)
    const priority = str(args.priority)
    const overdueOnly = Boolean(args.overdueOnly)
    const dueFrom = str(args.dueFrom)
    const dueTo = str(args.dueTo)
    const search = str(args.search).toLowerCase()

    const [tasks, projects, workstreams] = await Promise.all([
      db.tasks.toArray(),
      db.projects.toArray(),
      db.workstreams.toArray(),
    ])
    const projectMap = new Map(projects.map((p) => [p.id, p]))
    const wsMap = new Map(workstreams.map((w) => [w.id, w]))

    const filtered = tasks.filter((t) => {
      if (projectRef && t.projectId !== (resolvedProject?.id ?? projectRef)) return false
      if (status && t.status !== status) return false
      if (priority && t.priority !== priority) return false
      if (overdueOnly) {
        if (t.status === 'Completed' || t.status === 'Cancelled' || !t.dueDate || t.dueDate >= today) return false
      }
      if (dueFrom && (!t.dueDate || t.dueDate < dueFrom)) return false
      if (dueTo && (!t.dueDate || t.dueDate > dueTo)) return false
      if (search && !`${t.name} ${t.assignee} ${t.remarks}`.toLowerCase().includes(search)) return false
      return true
    })

    return filtered
      .sort((a, b) => (a.dueDate || '9999-99-99').localeCompare(b.dueDate || '9999-99-99'))
      .slice(0, 50)
      .map((t) => {
        const proj = projectMap.get(t.projectId)
        const ws = wsMap.get(t.workstreamId)
        return {
          id: t.id,
          name: t.name,
          projectId: t.projectId,
          projectCode: proj?.code ?? '',
          projectName: proj?.name ?? '',
          deliverable: ws?.name ?? '',
          status: t.status,
          priority: t.priority,
          startDate: t.startDate,
          dueDate: t.dueDate,
          startTime: t.startTime ?? '',
          endTime: t.endTime ?? '',
          progress: t.progress,
          assignee: t.assignee,
          remarks: t.remarks,
        }
      })
  }

  if (name === 'list_milestones') {
    const projectRef = str(args.projectId)
    const resolvedProject = projectRef ? await resolveProject(projectRef) : undefined
    const status = str(args.status)
    const overdueOnly = Boolean(args.overdueOnly)

    const [milestones, projects] = await Promise.all([db.milestones.toArray(), db.projects.toArray()])
    const projectMap = new Map(projects.map((p) => [p.id, p]))

    const filtered = milestones.filter((m) => {
      if (projectRef && m.projectId !== (resolvedProject?.id ?? projectRef)) return false
      if (status && m.status !== status) return false
      if (overdueOnly && (m.status === 'Completed' || !m.targetDate || m.targetDate >= today)) return false
      return true
    })

    return filtered
      .sort((a, b) => (a.targetDate || '9999-99-99').localeCompare(b.targetDate || '9999-99-99'))
      .slice(0, 40)
      .map((m) => {
        const proj = projectMap.get(m.projectId)
        return {
          id: m.id,
          name: m.name,
          projectId: m.projectId,
          projectCode: proj?.code ?? '',
          projectName: proj?.name ?? '',
          targetDate: m.targetDate,
          actualDate: m.actualDate,
          status: m.status,
          description: m.description,
          remarks: m.remarks,
        }
      })
  }

  if (name === 'list_quick_notes') {
    return readQuickNotes()
  }

  throw new Error(`Unknown read tool: ${name}`)
}

// ---------- Proposal Builder (Preview Card) ----------

export async function buildProposedAction(
  toolName: WriteToolName,
  args: Record<string, unknown>,
): Promise<ProposedAction> {
  const id = newId()

  if (toolName === 'add_quick_note') {
    const text = str(args.text)
    return {
      id,
      toolName,
      actionLabel: 'Add Quick Note',
      summary: `Pin "${text}" to Overview Quick Pinboard`,
      fields: [{ label: 'Note', value: text || '(empty)' }],
      args: { text },
      status: 'pending',
    }
  }

  if (toolName === 'create_task') {
    const proj = await resolveProject(str(args.projectId))
    const ws = proj ? await resolveWorkstream(proj.id, str(args.workstreamId)) : undefined
    const name = str(args.name)
    const dueDate = str(args.dueDate)
    const startDate = str(args.startDate) || (dueDate && dueDate < todayStr() ? dueDate : todayStr())
    const priority = (PRIORITIES.includes(str(args.priority) as Priority) ? str(args.priority) : 'Medium') as Priority
    const status = (
      NON_NPI_TASK_STATUSES.includes(str(args.status) as TaskStatus) ? str(args.status) : 'Not Started'
    ) as TaskStatus

    const fields: ProposedActionField[] = [
      { label: 'Task', value: name || '(missing name)' },
      { label: 'Project', value: proj ? `${proj.code} · ${proj.name}` : str(args.projectId) || '(project not found)' },
    ]
    if (ws) fields.push({ label: 'Deliverable', value: ws.name })
    fields.push({ label: 'Priority', value: priority })
    fields.push({ label: 'Status', value: status })
    if (dueDate) fields.push({ label: 'Due Date', value: dueDate })
    if (str(args.startTime) && str(args.endTime)) {
      fields.push({ label: 'Time', value: `${str(args.startTime)}–${str(args.endTime)}` })
    }
    if (str(args.assignee)) fields.push({ label: 'Assignee', value: str(args.assignee) })
    if (str(args.remarks)) fields.push({ label: 'Remarks', value: str(args.remarks) })

    return {
      id,
      toolName,
      actionLabel: 'Create Task',
      summary: `Create task "${name}"${proj ? ` in ${proj.code}` : ''}`,
      fields,
      args: {
        ...args,
        projectId: proj?.id ?? str(args.projectId),
        workstreamId: ws?.id ?? '',
        name,
        startDate,
        dueDate,
        priority,
        status,
      },
      status: 'pending',
    }
  }

  if (toolName === 'update_task') {
    const task = await db.tasks.get(str(args.taskId))
    const proj = task ? await db.projects.get(task.projectId) : undefined
    const fields: ProposedActionField[] = [
      { label: 'Task', value: task ? task.name : str(args.taskId) },
    ]
    if (proj) fields.push({ label: 'Project', value: `${proj.code} · ${proj.name}` })
    if (str(args.name) && str(args.name) !== task?.name) fields.push({ label: 'New Name', value: str(args.name) })
    if (str(args.status)) fields.push({ label: 'Status', value: task ? `${task.status} → ${str(args.status)}` : str(args.status) })
    if (str(args.priority)) fields.push({ label: 'Priority', value: task ? `${task.priority} → ${str(args.priority)}` : str(args.priority) })
    if (str(args.dueDate)) fields.push({ label: 'Due Date', value: task?.dueDate ? `${task.dueDate} → ${str(args.dueDate)}` : str(args.dueDate) })
    if (str(args.startDate)) fields.push({ label: 'Start Date', value: str(args.startDate) })
    if (typeof args.progress === 'number') fields.push({ label: 'Progress', value: `${args.progress}%` })
    if (str(args.assignee)) fields.push({ label: 'Assignee', value: str(args.assignee) })
    if (str(args.remarks)) fields.push({ label: 'Remarks', value: str(args.remarks) })

    return {
      id,
      toolName,
      actionLabel: 'Update Task',
      summary: `Update task "${task?.name ?? str(args.taskId)}"`,
      fields,
      args,
      status: 'pending',
    }
  }

  if (toolName === 'reschedule_task') {
    const task = await db.tasks.get(str(args.taskId))
    const fields: ProposedActionField[] = [
      { label: 'Task', value: task ? task.name : str(args.taskId) },
      { label: 'New Due Date', value: task?.dueDate ? `${task.dueDate} → ${str(args.newDueDate)}` : str(args.newDueDate) },
    ]
    if (str(args.newStartTime) && str(args.newEndTime)) {
      fields.push({ label: 'Time', value: `${str(args.newStartTime)}–${str(args.newEndTime)}` })
    }
    return {
      id,
      toolName,
      actionLabel: 'Reschedule Task',
      summary: `Move "${task?.name ?? str(args.taskId)}" to ${str(args.newDueDate)}`,
      fields,
      args,
      status: 'pending',
    }
  }

  if (toolName === 'create_milestone') {
    const proj = await resolveProject(str(args.projectId))
    const ws = proj ? await resolveWorkstream(proj.id, str(args.workstreamId)) : undefined
    const name = str(args.name)
    const targetDate = str(args.targetDate)
    const status = (
      MILESTONE_STATUSES.includes(str(args.status) as MilestoneStatus) ? str(args.status) : 'Not Started'
    ) as MilestoneStatus
    const fields: ProposedActionField[] = [
      { label: 'Milestone', value: name },
      { label: 'Project', value: proj ? `${proj.code} · ${proj.name}` : str(args.projectId) },
      { label: 'Target Date', value: targetDate || '(required)' },
      { label: 'Status', value: status },
    ]
    if (ws) fields.push({ label: 'Deliverable', value: ws.name })
    if (str(args.description)) fields.push({ label: 'Description', value: str(args.description) })
    return {
      id,
      toolName,
      actionLabel: 'Create Milestone',
      summary: `Create milestone "${name}" (${targetDate})`,
      fields,
      args: {
        ...args,
        projectId: proj?.id ?? str(args.projectId),
        workstreamId: ws?.id ?? '',
        name,
        targetDate,
        status,
      },
      status: 'pending',
    }
  }

  if (toolName === 'update_milestone') {
    const ms = await db.milestones.get(str(args.milestoneId))
    const fields: ProposedActionField[] = [
      { label: 'Milestone', value: ms ? ms.name : str(args.milestoneId) },
    ]
    if (str(args.name) && str(args.name) !== ms?.name) fields.push({ label: 'New Name', value: str(args.name) })
    if (str(args.targetDate)) fields.push({ label: 'Target Date', value: ms ? `${ms.targetDate} → ${str(args.targetDate)}` : str(args.targetDate) })
    if (str(args.actualDate)) fields.push({ label: 'Actual Date', value: str(args.actualDate) })
    if (str(args.status)) fields.push({ label: 'Status', value: ms ? `${ms.status} → ${str(args.status)}` : str(args.status) })
    if (str(args.remarks)) fields.push({ label: 'Remarks', value: str(args.remarks) })

    return {
      id,
      toolName,
      actionLabel: 'Update Milestone',
      summary: `Update milestone "${ms?.name ?? str(args.milestoneId)}"`,
      fields,
      args,
      status: 'pending',
    }
  }

  if (toolName === 'create_project') {
    const code = str(args.code)
    const name = str(args.name)
    const isNonNpi = Boolean(args.isNonNpi)
    const priority = (PRIORITIES.includes(str(args.priority) as Priority) ? str(args.priority) : 'Medium') as Priority
    const status = (
      PROJECT_STATUSES.includes(str(args.status) as ProjectStatus) ? str(args.status) : 'Planning'
    ) as ProjectStatus
    const hwType = (HW_TYPES.includes(str(args.hwType) as HwType) ? str(args.hwType) : 'FT') as HwType

    const fields: ProposedActionField[] = [
      { label: isNonNpi ? 'Code' : 'HRS Number', value: code },
      { label: 'Name', value: name },
      { label: 'Type', value: isNonNpi ? `Non-NPI (${str(args.nonNpiCategory) || 'Ad-hoc Task'})` : `NPI · ${hwType}` },
      { label: 'Priority', value: priority },
      { label: 'Status', value: status },
    ]
    if (str(args.deviceName)) fields.push({ label: 'Device', value: str(args.deviceName) })
    if (str(args.atePlatform)) fields.push({ label: 'ATE Platform', value: str(args.atePlatform) })
    if (str(args.baselineDate)) fields.push({ label: 'HW Required Date', value: str(args.baselineDate) })

    return {
      id,
      toolName,
      actionLabel: isNonNpi ? 'Create Non-NPI Work' : 'Create Project',
      summary: `Create ${isNonNpi ? 'Non-NPI work' : 'project'} ${code} · ${name}`,
      fields,
      args: { ...args, code, name, isNonNpi, priority, status, hwType },
      status: 'pending',
    }
  }

  // create_deliverable
  const proj = await resolveProject(str(args.projectId))
  const name = str(args.name) || str(args.category) || 'PCB'
  const category = str(args.category) || 'PCB'
  const status = (
    WORKSTREAM_STATUSES.includes(str(args.status) as WorkstreamStatus) ? str(args.status) : 'Not Started'
  ) as WorkstreamStatus
  const fields: ProposedActionField[] = [
    { label: 'Deliverable', value: name },
    { label: 'Category', value: category },
    { label: 'Project', value: proj ? `${proj.code} · ${proj.name}` : str(args.projectId) },
    { label: 'Status', value: status },
  ]
  if (str(args.targetDate)) fields.push({ label: 'Target Date', value: str(args.targetDate) })
  if (str(args.mpn)) fields.push({ label: 'MPN', value: str(args.mpn) })

  return {
    id,
    toolName,
    actionLabel: 'Create Deliverable',
    summary: `Add deliverable "${name}"${proj ? ` to ${proj.code}` : ''}`,
    fields,
    args: {
      ...args,
      projectId: proj?.id ?? str(args.projectId),
      name,
      category,
      status,
    },
    status: 'pending',
  }
}

// ---------- Confirmed Write Execution ----------

export async function executeProposedAction(action: ProposedAction): Promise<string> {
  const { toolName, args } = action

  if (toolName === 'add_quick_note') {
    const text = str(args.text)
    if (!text) throw new Error('Quick note text cannot be empty.')
    appendQuickNote(text)
    return `Pinned quick note: "${text}"`
  }

  if (toolName === 'create_task') {
    const proj = await resolveProject(str(args.projectId))
    if (!proj) throw new Error(`Project "${str(args.projectId)}" not found.`)
    const ws = await resolveWorkstream(proj.id, str(args.workstreamId))
    const base = emptyTask(proj.id)
    const dueDate = str(args.dueDate)
    const startDate = str(args.startDate) || (dueDate && dueDate < todayStr() ? dueDate : todayStr())
    await createTask({
      ...base,
      projectId: proj.id,
      workstreamId: ws?.id ?? '',
      name: str(args.name),
      startDate,
      dueDate,
      startTime: str(args.startTime) || base.startTime,
      endTime: str(args.endTime) || base.endTime,
      priority: (PRIORITIES.includes(str(args.priority) as Priority) ? str(args.priority) : 'Medium') as Priority,
      status: (NON_NPI_TASK_STATUSES.includes(str(args.status) as TaskStatus) ? str(args.status) : 'Not Started') as TaskStatus,
      assignee: str(args.assignee),
      remarks: str(args.remarks),
    })
    return `Created task "${str(args.name)}" in ${proj.code}.`
  }

  if (toolName === 'update_task') {
    const taskId = str(args.taskId)
    const existing = await db.tasks.get(taskId)
    if (!existing) throw new Error('Task no longer exists.')
    const nextDueDate = str(args.dueDate) || existing.dueDate
    let nextStartDate = str(args.startDate) || existing.startDate
    if (nextStartDate && nextDueDate && nextDueDate < nextStartDate) {
      nextStartDate = nextDueDate
    }
    await updateTask(taskId, {
      projectId: existing.projectId,
      workstreamId: existing.workstreamId,
      name: str(args.name) || existing.name,
      assignee: args.assignee !== undefined ? str(args.assignee) : existing.assignee,
      supplierId: existing.supplierId,
      startDate: nextStartDate,
      dueDate: nextDueDate,
      startTime: existing.startTime,
      endTime: existing.endTime,
      completionDate: existing.completionDate,
      priority: (PRIORITIES.includes(str(args.priority) as Priority) ? str(args.priority) : existing.priority) as Priority,
      status: (
        NON_NPI_TASK_STATUSES.includes(str(args.status) as TaskStatus) ? str(args.status) : existing.status
      ) as TaskStatus,
      progress: typeof args.progress === 'number' ? args.progress : existing.progress,
      workingDays: existing.workingDays,
      dependsOnTaskId: existing.dependsOnTaskId,
      remarks: args.remarks !== undefined ? str(args.remarks) : existing.remarks,
    })
    return `Updated task "${str(args.name) || existing.name}".`
  }

  if (toolName === 'reschedule_task') {
    const taskId = str(args.taskId)
    const newDueDate = str(args.newDueDate)
    if (!newDueDate) throw new Error('New due date is required.')
    await rescheduleTask(
      taskId,
      newDueDate,
      str(args.newStartTime) || undefined,
      str(args.newEndTime) || undefined,
    )
    return `Rescheduled task to ${newDueDate}.`
  }

  if (toolName === 'create_milestone') {
    const proj = await resolveProject(str(args.projectId))
    if (!proj) throw new Error(`Project "${str(args.projectId)}" not found.`)
    const ws = await resolveWorkstream(proj.id, str(args.workstreamId))
    await createMilestone({
      ...emptyMilestone(proj.id),
      projectId: proj.id,
      workstreamId: ws?.id ?? '',
      name: str(args.name),
      targetDate: str(args.targetDate),
      status: (
        MILESTONE_STATUSES.includes(str(args.status) as MilestoneStatus) ? str(args.status) : 'Not Started'
      ) as MilestoneStatus,
      description: str(args.description),
      remarks: str(args.remarks),
    })
    return `Created milestone "${str(args.name)}" in ${proj.code}.`
  }

  if (toolName === 'update_milestone') {
    const milestoneId = str(args.milestoneId)
    const existing = await db.milestones.get(milestoneId)
    if (!existing) throw new Error('Milestone no longer exists.')
    await updateMilestone(milestoneId, {
      projectId: existing.projectId,
      workstreamId: existing.workstreamId,
      name: str(args.name) || existing.name,
      description: args.description !== undefined ? str(args.description) : existing.description,
      targetDate: str(args.targetDate) || existing.targetDate,
      actualDate: args.actualDate !== undefined ? str(args.actualDate) : existing.actualDate,
      status: (
        MILESTONE_STATUSES.includes(str(args.status) as MilestoneStatus) ? str(args.status) : existing.status
      ) as MilestoneStatus,
      remarks: args.remarks !== undefined ? str(args.remarks) : existing.remarks,
    })
    return `Updated milestone "${str(args.name) || existing.name}".`
  }

  if (toolName === 'create_project') {
    const isNonNpi = Boolean(args.isNonNpi)
    const base = emptyProject()
    const startDate = str(args.startDate) || todayStr()
    const baselineDate = str(args.baselineDate)
    await createProject({
      ...base,
      code: str(args.code),
      name: str(args.name),
      isNonNpi,
      nonNpiCategory: isNonNpi ? str(args.nonNpiCategory) || 'Ad-hoc Task' : undefined,
      hwType: isNonNpi ? undefined : ((HW_TYPES.includes(str(args.hwType) as HwType) ? str(args.hwType) : 'FT') as HwType),
      deviceName: str(args.deviceName),
      atePlatform: str(args.atePlatform),
      priority: (PRIORITIES.includes(str(args.priority) as Priority) ? str(args.priority) : 'Medium') as Priority,
      status: (PROJECT_STATUSES.includes(str(args.status) as ProjectStatus) ? str(args.status) : 'Planning') as ProjectStatus,
      startDate: baselineDate && baselineDate < startDate ? baselineDate : startDate,
      baselineDate,
      description: str(args.description),
      remarks: str(args.remarks),
    })
    return `Created ${isNonNpi ? 'Non-NPI work' : 'project'} "${str(args.code)}".`
  }

  // create_deliverable
  const proj = await resolveProject(str(args.projectId))
  if (!proj) throw new Error(`Project "${str(args.projectId)}" not found.`)
  const startDate = str(args.startDate)
  const targetDate = str(args.targetDate)
  await createWorkstream({
    ...emptyWorkstream(proj.id),
    projectId: proj.id,
    name: str(args.name) || str(args.category) || 'PCB',
    category: str(args.category) || 'PCB',
    status: (
      WORKSTREAM_STATUSES.includes(str(args.status) as WorkstreamStatus) ? str(args.status) : 'Not Started'
    ) as WorkstreamStatus,
    startDate: startDate && targetDate && targetDate < startDate ? targetDate : startDate,
    targetDate,
    mpn: str(args.mpn),
    remarks: str(args.remarks),
  })
  return `Created deliverable "${str(args.name) || str(args.category)}" in ${proj.code}.`
}
