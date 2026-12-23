import { db } from '@/database/db'
import {
  HARDWARE_CATEGORIES,
  HARDWARE_STATUSES,
  HW_TYPES,
  MILESTONE_STATUSES,
  NON_NPI_CATEGORIES,
  NON_NPI_TASK_STATUSES,
  PRIORITIES,
  PROJECT_STATUSES,
  SUPPLIER_CATEGORIES,
  WORKSTREAM_STATUSES,
  isArchivedProject,
  type HwType,
  type MilestoneStatus,
  type Priority,
  type Project,
  type ProjectStatus,
  type Supplier,
  type TaskStatus,
  type WorkstreamStatus,
} from '@/types'
import { setThemeMode } from '@/hooks/useTheme'
import { clearDeliverableCommercial, saveDeliverableCommercial } from '@/services/commercialService'
import {
  createMilestone,
  deleteMilestone,
  emptyMilestone,
  rescheduleMilestone,
  updateMilestone,
} from '@/services/milestoneService'
import { archiveProject, createProject, deleteProject, emptyProject, updateProject } from '@/services/projectService'
import { createSupplier, deleteSupplier, emptySupplier, updateSupplier } from '@/services/supplierService'
import { createTask, deleteTask, emptyTask, rescheduleTask, updateTask } from '@/services/taskService'
import { undoLastAction } from '@/services/undoService'
import { createWorkstream, deleteWorkstream, emptyWorkstream, updateWorkstream } from '@/services/workstreamService'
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

export interface ActionExecutionContext {
  navigate?: (path: string) => void
}

export const WRITE_TOOL_NAMES = [
  // Navigation & App Preferences
  'navigate_to_page',
  'set_app_preferences',
  'undo_last_action',
  // Quick Pinboard Notes
  'add_quick_note',
  'update_quick_note',
  'delete_quick_note',
  // Projects & Non-NPI Work
  'create_project',
  'update_project',
  'archive_project',
  'delete_project',
  // Deliverables (Workstreams)
  'create_deliverable',
  'update_deliverable',
  'delete_deliverable',
  // Tasks
  'create_task',
  'update_task',
  'reschedule_task',
  'delete_task',
  // Milestones
  'create_milestone',
  'update_milestone',
  'reschedule_milestone',
  'delete_milestone',
  // Suppliers
  'create_supplier',
  'update_supplier',
  'delete_supplier',
  // Commercial / Procurement & HW Delivery Radar
  'save_deliverable_commercial',
  'clear_deliverable_commercial',
] as const

export type WriteToolName = (typeof WRITE_TOOL_NAMES)[number]

export function isWriteTool(name: string): name is WriteToolName {
  return (WRITE_TOOL_NAMES as readonly string[]).includes(name)
}

const APP_PAGES = [
  'overview',
  'projects',
  'project_detail',
  'deliverables',
  'suppliers',
  'non-npi',
  'commercial',
  'archived',
  'settings',
] as const

export const AI_TOOLS: AiToolSchema[] = [
  // ---------- READ-ONLY TOOLS ----------
  {
    name: 'get_workspace_summary',
    description:
      'Get a high-level summary of active NPI projects, Non-NPI work items, overdue tasks, tasks due within 7 days, overdue milestones, supplier count, commercial counts, and Quick Pinboard notes.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'list_projects',
    description:
      'List projects (both NPI and Non-NPI) along with their deliverables/workstreams, status, priority, dates, and progress.',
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
        projectId: { type: 'string', description: 'Optional project ID, code, or name to filter tasks.' },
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
        projectId: { type: 'string', description: 'Optional project ID, code, or name to filter milestones.' },
        status: { type: 'string', description: 'Optional milestone status filter.', enum: MILESTONE_STATUSES },
        overdueOnly: { type: 'boolean', description: 'If true, return only incomplete milestones with targetDate before today.' },
      },
    },
  },
  {
    name: 'list_suppliers',
    description: 'List suppliers in the database with contacts, category, deliverables, and location.',
    parameters: {
      type: 'object',
      properties: {
        search: { type: 'string', description: 'Optional keyword to filter by supplier name, category, location, or contact.' },
      },
    },
  },
  {
    name: 'list_commercial',
    description: 'List deliverable commercial pipeline records (Quotation #, PET #, PO #, amount, expected/actual delivery, HW delivery status, supplier).',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project ID, code, or name to filter commercial records.' },
        search: { type: 'string', description: 'Optional keyword matching quotation, PET, PO number, deliverable, or supplier.' },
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
  {
    name: 'list_activity_logs',
    description: 'List recent activity logs showing edits, creations, status changes, and deletions across the workspace.',
    parameters: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Maximum number of recent log entries to return (default 25, max 100).' },
      },
    },
  },

  // ---------- NAVIGATION & WORKSPACE CONTROL ----------
  {
    name: 'navigate_to_page',
    description: 'Navigate the user to any page in HW Tracker.',
    parameters: {
      type: 'object',
      properties: {
        page: { type: 'string', description: 'Target page route.', enum: APP_PAGES },
        projectId: { type: 'string', description: 'Required when page is "project_detail": project ID, code, or name.' },
      },
      required: ['page'],
    },
  },
  {
    name: 'set_app_preferences',
    description: 'Change app appearance or workspace view preferences (Light/Dark theme, Workweek calendar span, Mini Calendar visibility, Overview widget tab, calendar project filter).',
    parameters: {
      type: 'object',
      properties: {
        theme: { type: 'string', description: 'Switch app theme.', enum: ['light', 'dark'] },
        weeksToShow: { type: 'number', description: 'Number of weeks displayed in Workweek Schedule (4 to 10).' },
        miniCalendarOpen: { type: 'boolean', description: 'Show (true) or hide (false) the mini calendar in Workweek Schedule.' },
        leftWidgetTab: { type: 'string', description: 'Switch Overview left widget tab.', enum: ['radar', 'notes'] },
        calendarFilterProject: { type: 'string', description: 'Filter Workweek Schedule by project ID/code/name, or empty string "" for all projects.' },
      },
    },
  },
  {
    name: 'undo_last_action',
    description: 'Undo the last database or pinboard change (equivalent to pressing Ctrl+Z).',
    parameters: {
      type: 'object',
      properties: {},
    },
  },

  // ---------- QUICK PINBOARD NOTES ----------
  {
    name: 'add_quick_note',
    description: 'Add a quick reminder note to the Overview Quick Pinboard.',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'The quick reminder or follow-up note text.' },
      },
      required: ['text'],
    },
  },
  {
    name: 'update_quick_note',
    description: 'Update a Quick Pinboard note (edit its text or mark it done/undone).',
    parameters: {
      type: 'object',
      properties: {
        noteId: { type: 'string', description: 'The ID of the quick note (from list_quick_notes).' },
        text: { type: 'string', description: 'Optional updated note text.' },
        done: { type: 'boolean', description: 'Optional completion status.' },
      },
      required: ['noteId'],
    },
  },
  {
    name: 'delete_quick_note',
    description: 'Delete a Quick Pinboard note by ID.',
    parameters: {
      type: 'object',
      properties: {
        noteId: { type: 'string', description: 'The ID of the quick note to delete.' },
      },
      required: ['noteId'],
    },
  },

  // ---------- PROJECTS & NON-NPI WORK ----------
  {
    name: 'create_project',
    description: 'Create a new NPI project (or Non-NPI work item when isNonNpi is true).',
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
    name: 'update_project',
    description: 'Update an existing NPI project or Non-NPI work item.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project ID, code, or name.' },
        code: { type: 'string', description: 'Updated HRS Number / code.' },
        name: { type: 'string', description: 'Updated project name.' },
        hwType: { type: 'string', description: 'Updated HW type.', enum: HW_TYPES },
        nonNpiCategory: { type: 'string', description: 'Updated Non-NPI category.', enum: NON_NPI_CATEGORIES },
        deviceName: { type: 'string', description: 'Updated device name.' },
        atePlatform: { type: 'string', description: 'Updated ATE platform.' },
        priority: { type: 'string', description: 'Updated priority.', enum: PRIORITIES },
        status: { type: 'string', description: 'Updated status.', enum: PROJECT_STATUSES },
        progress: { type: 'number', description: 'Updated progress (0-100).' },
        startDate: { type: 'string', description: 'Updated start date (YYYY-MM-DD).' },
        baselineDate: { type: 'string', description: 'Updated HW Required / baseline date (YYYY-MM-DD).' },
        revisedDate: { type: 'string', description: 'Updated revised date (YYYY-MM-DD).' },
        actualDate: { type: 'string', description: 'Updated actual completion date (YYYY-MM-DD).' },
        description: { type: 'string', description: 'Updated description.' },
        remarks: { type: 'string', description: 'Updated remarks.' },
      },
      required: ['projectId'],
    },
  },
  {
    name: 'archive_project',
    description: 'Move an active project or Non-NPI work item to Archived.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project ID, code, or name to archive.' },
      },
      required: ['projectId'],
    },
  },
  {
    name: 'delete_project',
    description: 'Permanently delete a project and all its linked deliverables, tasks, milestones, and commercial records.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project ID, code, or name to delete.' },
      },
      required: ['projectId'],
    },
  },

  // ---------- DELIVERABLES (WORKSTREAMS) ----------
  {
    name: 'create_deliverable',
    description: 'Add a new hardware deliverable (workstream such as PCB, Socket, Handler Kit, Stiffener, Probe Card) under an existing project.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project ID, code, or name.' },
        name: { type: 'string', description: 'Deliverable name (e.g. PCB Load Board, Test Socket).' },
        category: { type: 'string', description: 'Hardware category.', enum: HARDWARE_CATEGORIES },
        supplierId: { type: 'string', description: 'Optional supplier ID or supplier name.' },
        status: { type: 'string', description: 'Deliverable status.', enum: WORKSTREAM_STATUSES },
        progress: { type: 'number', description: 'Optional progress (0-100).' },
        startDate: { type: 'string', description: 'Optional start date (YYYY-MM-DD).' },
        targetDate: { type: 'string', description: 'Optional target completion date (YYYY-MM-DD).' },
        mpn: { type: 'string', description: 'Optional MPN / part number.' },
        remarks: { type: 'string', description: 'Optional remarks.' },
      },
      required: ['projectId', 'name'],
    },
  },
  {
    name: 'update_deliverable',
    description: 'Update an existing hardware deliverable/workstream.',
    parameters: {
      type: 'object',
      properties: {
        workstreamId: { type: 'string', description: 'Deliverable/workstream ID.' },
        name: { type: 'string', description: 'Updated deliverable name.' },
        category: { type: 'string', description: 'Updated hardware category.', enum: HARDWARE_CATEGORIES },
        supplierId: { type: 'string', description: 'Updated supplier ID or supplier name ("" to clear).' },
        status: { type: 'string', description: 'Updated deliverable status.', enum: WORKSTREAM_STATUSES },
        progress: { type: 'number', description: 'Updated progress (0-100).' },
        startDate: { type: 'string', description: 'Updated start date (YYYY-MM-DD).' },
        targetDate: { type: 'string', description: 'Updated target date (YYYY-MM-DD).' },
        actualDate: { type: 'string', description: 'Updated actual date (YYYY-MM-DD).' },
        mpn: { type: 'string', description: 'Updated MPN / part number.' },
        remarks: { type: 'string', description: 'Updated remarks.' },
      },
      required: ['workstreamId'],
    },
  },
  {
    name: 'delete_deliverable',
    description: 'Delete a hardware deliverable/workstream by ID.',
    parameters: {
      type: 'object',
      properties: {
        workstreamId: { type: 'string', description: 'Deliverable/workstream ID to delete.' },
      },
      required: ['workstreamId'],
    },
  },

  // ---------- TASKS ----------
  {
    name: 'create_task',
    description: 'Create a new task under an existing project (and optional deliverable/workstream).',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project ID, code, or name.' },
        workstreamId: { type: 'string', description: 'Optional deliverable/workstream ID or name.' },
        name: { type: 'string', description: 'Task title / description.' },
        dueDate: { type: 'string', description: 'Due date in YYYY-MM-DD format.' },
        startDate: { type: 'string', description: 'Optional start date in YYYY-MM-DD format.' },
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
    description: 'Update fields on an existing task (status, priority, dueDate, progress, assignee, name, remarks).',
    parameters: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'The ID of the task to update.' },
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
    description: 'Move an existing task to a new due date (and optional start/end time).',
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
    name: 'delete_task',
    description: 'Delete a task by ID.',
    parameters: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'The ID of the task to delete.' },
      },
      required: ['taskId'],
    },
  },

  // ---------- MILESTONES ----------
  {
    name: 'create_milestone',
    description: 'Create a new milestone under a project.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project ID, code, or name.' },
        workstreamId: { type: 'string', description: 'Optional deliverable/workstream ID or name.' },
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
    description: 'Update an existing milestone (name, targetDate, actualDate, status, description, remarks).',
    parameters: {
      type: 'object',
      properties: {
        milestoneId: { type: 'string', description: 'ID of the milestone to update.' },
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
    name: 'reschedule_milestone',
    description: 'Move an existing milestone to a new actual/schedule date.',
    parameters: {
      type: 'object',
      properties: {
        milestoneId: { type: 'string', description: 'ID of the milestone to reschedule.' },
        newDate: { type: 'string', description: 'New date in YYYY-MM-DD format.' },
      },
      required: ['milestoneId', 'newDate'],
    },
  },
  {
    name: 'delete_milestone',
    description: 'Delete a milestone by ID.',
    parameters: {
      type: 'object',
      properties: {
        milestoneId: { type: 'string', description: 'ID of the milestone to delete.' },
      },
      required: ['milestoneId'],
    },
  },

  // ---------- SUPPLIERS ----------
  {
    name: 'create_supplier',
    description: 'Add a new hardware supplier to the Supplier Directory.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Unique supplier company name.' },
        category: { type: 'string', description: 'Primary category (e.g. PCB, Socket, Handler Kit).', enum: SUPPLIER_CATEGORIES },
        location: { type: 'string', description: 'Supplier location/country.' },
        contactPerson: { type: 'string', description: 'Primary contact person name.' },
        email: { type: 'string', description: 'Primary contact email.' },
        phone: { type: 'string', description: 'Primary contact phone number.' },
        remarks: { type: 'string', description: 'Optional notes or remarks.' },
      },
      required: ['name'],
    },
  },
  {
    name: 'update_supplier',
    description: 'Update an existing supplier in the Supplier Directory.',
    parameters: {
      type: 'object',
      properties: {
        supplierId: { type: 'string', description: 'Supplier ID or exact supplier name.' },
        name: { type: 'string', description: 'Updated supplier name.' },
        category: { type: 'string', description: 'Updated category.' },
        location: { type: 'string', description: 'Updated location.' },
        contactPerson: { type: 'string', description: 'Updated primary contact person.' },
        email: { type: 'string', description: 'Updated primary contact email.' },
        phone: { type: 'string', description: 'Updated primary contact phone.' },
        remarks: { type: 'string', description: 'Updated remarks.' },
      },
      required: ['supplierId'],
    },
  },
  {
    name: 'delete_supplier',
    description: 'Delete a supplier by ID or name.',
    parameters: {
      type: 'object',
      properties: {
        supplierId: { type: 'string', description: 'Supplier ID or name to delete.' },
      },
      required: ['supplierId'],
    },
  },

  // ---------- COMMERCIAL / PROCUREMENT & HW DELIVERY RADAR ----------
  {
    name: 'save_deliverable_commercial',
    description:
      'Create or update the commercial pipeline (Quotation #, PET #, PO #, amount, expected/actual delivery, and HW delivery status) for a deliverable.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project ID, code, or name.' },
        workstreamId: { type: 'string', description: 'Deliverable/workstream ID or name.' },
        supplierId: { type: 'string', description: 'Optional supplier ID or name.' },
        quotationNumber: { type: 'string', description: 'Quotation number (e.g. Q-2026-001).' },
        petReference: { type: 'string', description: 'PET reference number.' },
        poNumber: { type: 'string', description: 'PO number.' },
        poIssueDate: { type: 'string', description: 'PO issue date (YYYY-MM-DD).' },
        poAmount: { type: 'number', description: 'PO amount (numeric).' },
        poCurrency: { type: 'string', description: 'Currency code (default USD).' },
        expectedDelivery: { type: 'string', description: 'Expected delivery date (YYYY-MM-DD).' },
        actualDelivery: { type: 'string', description: 'Actual delivery date (YYYY-MM-DD).' },
        deliveryStatus: { type: 'string', description: 'Hardware delivery status.', enum: HARDWARE_STATUSES },
        remarks: { type: 'string', description: 'Optional commercial remarks.' },
      },
      required: ['projectId', 'workstreamId'],
    },
  },
  {
    name: 'clear_deliverable_commercial',
    description: 'Clear all commercial records (Quotation, PET, PO) for a deliverable.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project ID, code, or name.' },
        workstreamId: { type: 'string', description: 'Deliverable/workstream ID or name.' },
      },
      required: ['projectId', 'workstreamId'],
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

function writeQuickNotes(notes: QuickNoteItem[]): void {
  if (typeof window === 'undefined') return
  window.localStorage.setItem(QUICK_NOTES_KEY, JSON.stringify(notes))
  window.dispatchEvent(new Event('npi-undo-sync'))
}

function appendQuickNote(text: string): QuickNoteItem {
  const item: QuickNoteItem = {
    id: newId(),
    text: text.trim(),
    done: false,
    createdAt: todayStr(),
  }
  const updated = [item, ...readQuickNotes()]
  writeQuickNotes(updated)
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
  if (byId && (!projectId || byId.projectId === projectId)) return byId
  const projectWs = projectId
    ? await db.workstreams.where('projectId').equals(projectId).toArray()
    : await db.workstreams.toArray()
  const lower = ref.toLowerCase()
  return (
    projectWs.find((w) => w.name.toLowerCase() === lower || w.category.toLowerCase() === lower) ??
    projectWs.find((w) => w.name.toLowerCase().includes(lower) || w.category.toLowerCase().includes(lower))
  )
}

async function resolveSupplier(supplierRef?: string): Promise<Supplier | undefined> {
  const ref = (supplierRef || '').trim()
  if (!ref) return undefined
  const byId = await db.suppliers.get(ref)
  if (byId) return byId
  const all = await db.suppliers.toArray()
  const lower = ref.toLowerCase()
  return (
    all.find((s) => s.name.toLowerCase() === lower) ??
    all.find((s) => s.name.toLowerCase().includes(lower))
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
    const [projects, workstreams, tasks, milestones, suppliers, quotations, pos] = await Promise.all([
      db.projects.toArray(),
      db.workstreams.toArray(),
      db.tasks.toArray(),
      db.milestones.toArray(),
      db.suppliers.toArray(),
      db.quotations.toArray(),
      db.poRecords.toArray(),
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
        suppliers: suppliers.length,
        quotations: quotations.length,
        poRecords: pos.length,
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
    return filtered.slice(0, 50).map((p) => ({
      id: p.id,
      code: p.code,
      name: p.name,
      isNonNpi: !!p.isNonNpi,
      isArchived: !!p.isArchived,
      nonNpiCategory: p.nonNpiCategory || '',
      hwType: p.hwType || '',
      deviceName: p.deviceName,
      atePlatform: p.atePlatform,
      status: p.status,
      priority: p.priority,
      progress: p.progress,
      startDate: p.startDate,
      baselineDate: p.baselineDate,
      deliverables: workstreams
        .filter((w) => w.projectId === p.id)
        .map((w) => ({
          id: w.id,
          name: w.name,
          category: w.category,
          supplierId: w.supplierId,
          status: w.status,
          progress: w.progress,
          targetDate: w.targetDate,
          mpn: w.mpn || '',
        })),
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
      .slice(0, 60)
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
      .slice(0, 50)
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

  if (name === 'list_suppliers') {
    const search = str(args.search).toLowerCase()
    const suppliers = await db.suppliers.toArray()
    return suppliers
      .filter((s) => {
        if (!search) return true
        return `${s.name} ${s.category} ${s.location} ${s.contactPerson} ${s.email} ${s.remarks}`
          .toLowerCase()
          .includes(search)
      })
      .slice(0, 60)
      .map((s) => ({
        id: s.id,
        name: s.name,
        category: s.category,
        location: s.location,
        contactPerson: s.contactPerson,
        email: s.email,
        phone: s.phone,
        remarks: s.remarks,
      }))
  }

  if (name === 'list_commercial') {
    const projectRef = str(args.projectId)
    const resolvedProject = projectRef ? await resolveProject(projectRef) : undefined
    const search = str(args.search).toLowerCase()
    const [projects, workstreams, suppliers, quotations, pets, pos] = await Promise.all([
      db.projects.toArray(),
      db.workstreams.toArray(),
      db.suppliers.toArray(),
      db.quotations.toArray(),
      db.petRecords.toArray(),
      db.poRecords.toArray(),
    ])
    const projMap = new Map(projects.map((p) => [p.id, p]))
    const supMap = new Map(suppliers.map((s) => [s.id, s]))

    const rows = workstreams
      .filter((w) => !projectRef || w.projectId === (resolvedProject?.id ?? projectRef))
      .map((w) => {
        const proj = projMap.get(w.projectId)
        const q = quotations.find((x) => x.workstreamId === w.id)
        const pet = pets.find((x) => x.workstreamId === w.id)
        const po = pos.find((x) => x.workstreamId === w.id)
        const supId = po?.supplierId || pet?.supplierId || q?.supplierId || w.supplierId
        const sup = supMap.get(supId)
        return {
          projectId: w.projectId,
          projectCode: proj?.code ?? '',
          projectName: proj?.name ?? '',
          workstreamId: w.id,
          deliverable: w.name,
          category: w.category,
          supplier: sup?.name ?? '',
          quotationNumber: q?.number ?? '',
          petReference: pet?.reference ?? '',
          poNumber: po?.number ?? '',
          poIssueDate: po?.issueDate ?? '',
          poAmount: po?.amount ?? 0,
          poCurrency: po?.currency ?? 'USD',
          expectedDelivery: po?.expectedDelivery ?? '',
          actualDelivery: po?.actualDelivery ?? '',
          deliveryStatus: po?.deliveryStatus ?? 'Not Started',
          remarks: po?.remarks || pet?.remarks || q?.remarks || '',
        }
      })
      .filter((r) => {
        if (!search) return true
        return `${r.projectCode} ${r.projectName} ${r.deliverable} ${r.supplier} ${r.quotationNumber} ${r.petReference} ${r.poNumber} ${r.deliveryStatus}`
          .toLowerCase()
          .includes(search)
      })

    return rows.slice(0, 60)
  }

  if (name === 'list_quick_notes') {
    return readQuickNotes()
  }

  if (name === 'list_activity_logs') {
    const rawLimit = typeof args.limit === 'number' ? args.limit : 25
    const limit = Math.max(1, Math.min(100, rawLimit))
    const logs = await db.activityLogs.toArray()
    return logs
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit)
      .map((l) => ({
        id: l.id,
        createdAt: l.createdAt,
        entity: l.entity,
        action: l.action,
        message: l.message,
      }))
  }

  throw new Error(`Unknown read tool: ${name}`)
}

// ---------- Proposal Builder (Preview / Execution Summary Card) ----------

export async function buildProposedAction(
  toolName: WriteToolName,
  args: Record<string, unknown>,
): Promise<ProposedAction> {
  const id = newId()

  if (toolName === 'navigate_to_page') {
    const page = str(args.page) || 'overview'
    const proj = page === 'project_detail' ? await resolveProject(str(args.projectId)) : undefined
    const fields: ProposedActionField[] = [{ label: 'Page', value: page }]
    if (proj) fields.push({ label: 'Project', value: `${proj.code} · ${proj.name}` })
    return {
      id,
      toolName,
      actionLabel: 'Navigate Page',
      summary: proj ? `Open project ${proj.code}` : `Navigate to ${page}`,
      fields,
      args: { ...args, page, projectId: proj?.id ?? str(args.projectId) },
      status: 'pending',
    }
  }

  if (toolName === 'set_app_preferences') {
    const fields: ProposedActionField[] = []
    if (str(args.theme)) fields.push({ label: 'Theme', value: str(args.theme) === 'dark' ? 'Dark Mode' : 'Light Mode' })
    if (typeof args.weeksToShow === 'number') fields.push({ label: 'Schedule Span', value: `${args.weeksToShow} weeks` })
    if (typeof args.miniCalendarOpen === 'boolean') fields.push({ label: 'Mini Calendar', value: args.miniCalendarOpen ? 'Visible' : 'Hidden' })
    if (str(args.leftWidgetTab)) fields.push({ label: 'Overview Tab', value: str(args.leftWidgetTab) === 'notes' ? 'Quick Pinboard' : 'HW Delivery Radar' })
    if (args.calendarFilterProject !== undefined) {
      const ref = str(args.calendarFilterProject)
      const proj = ref ? await resolveProject(ref) : undefined
      fields.push({ label: 'Calendar Filter', value: proj ? `${proj.code} · ${proj.name}` : 'All projects' })
    }
    return {
      id,
      toolName,
      actionLabel: 'Update Preferences',
      summary: 'Update workspace appearance & view preferences',
      fields: fields.length > 0 ? fields : [{ label: 'Action', value: 'Update preferences' }],
      args,
      status: 'pending',
    }
  }

  if (toolName === 'undo_last_action') {
    return {
      id,
      toolName,
      actionLabel: 'Undo Last Action',
      summary: 'Undo the previous workspace change',
      fields: [{ label: 'Action', value: 'Revert last change (Ctrl+Z)' }],
      args,
      status: 'pending',
    }
  }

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

  if (toolName === 'update_quick_note') {
    const notes = readQuickNotes()
    const note = notes.find((n) => n.id === str(args.noteId))
    const fields: ProposedActionField[] = [{ label: 'Note', value: note?.text ?? str(args.noteId) }]
    if (str(args.text)) fields.push({ label: 'New Text', value: str(args.text) })
    if (typeof args.done === 'boolean') fields.push({ label: 'Status', value: args.done ? 'Completed' : 'Open' })
    return {
      id,
      toolName,
      actionLabel: 'Update Quick Note',
      summary: `Update quick note "${note?.text ?? str(args.noteId)}"`,
      fields,
      args,
      status: 'pending',
    }
  }

  if (toolName === 'delete_quick_note') {
    const notes = readQuickNotes()
    const note = notes.find((n) => n.id === str(args.noteId))
    return {
      id,
      toolName,
      actionLabel: 'Delete Quick Note',
      summary: `Delete quick note "${note?.text ?? str(args.noteId)}"`,
      fields: [{ label: 'Note', value: note?.text ?? str(args.noteId) }],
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

  if (toolName === 'update_project') {
    const proj = await resolveProject(str(args.projectId))
    const fields: ProposedActionField[] = [
      { label: 'Project', value: proj ? `${proj.code} · ${proj.name}` : str(args.projectId) },
    ]
    if (str(args.status)) fields.push({ label: 'Status', value: proj ? `${proj.status} → ${str(args.status)}` : str(args.status) })
    if (str(args.priority)) fields.push({ label: 'Priority', value: proj ? `${proj.priority} → ${str(args.priority)}` : str(args.priority) })
    if (typeof args.progress === 'number') fields.push({ label: 'Progress', value: `${args.progress}%` })
    if (str(args.name) && str(args.name) !== proj?.name) fields.push({ label: 'New Name', value: str(args.name) })
    if (str(args.baselineDate)) fields.push({ label: 'HW Required', value: str(args.baselineDate) })
    return {
      id,
      toolName,
      actionLabel: 'Update Project',
      summary: `Update project ${proj?.code ?? str(args.projectId)}`,
      fields,
      args: { ...args, projectId: proj?.id ?? str(args.projectId) },
      status: 'pending',
    }
  }

  if (toolName === 'archive_project') {
    const proj = await resolveProject(str(args.projectId))
    return {
      id,
      toolName,
      actionLabel: 'Archive Project',
      summary: `Archive project ${proj ? `${proj.code} · ${proj.name}` : str(args.projectId)}`,
      fields: [{ label: 'Project', value: proj ? `${proj.code} · ${proj.name}` : str(args.projectId) }],
      args: { ...args, projectId: proj?.id ?? str(args.projectId) },
      status: 'pending',
    }
  }

  if (toolName === 'delete_project') {
    const proj = await resolveProject(str(args.projectId))
    return {
      id,
      toolName,
      actionLabel: 'Delete Project',
      summary: `Delete project ${proj ? `${proj.code} · ${proj.name}` : str(args.projectId)}`,
      fields: [{ label: 'Project', value: proj ? `${proj.code} · ${proj.name}` : str(args.projectId) }],
      args: { ...args, projectId: proj?.id ?? str(args.projectId) },
      status: 'pending',
    }
  }

  if (toolName === 'create_deliverable') {
    const proj = await resolveProject(str(args.projectId))
    const sup = await resolveSupplier(str(args.supplierId))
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
    if (sup) fields.push({ label: 'Supplier', value: sup.name })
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
        supplierId: sup?.id ?? '',
        name,
        category,
        status,
      },
      status: 'pending',
    }
  }

  if (toolName === 'update_deliverable') {
    const ws = await db.workstreams.get(str(args.workstreamId))
    const sup = args.supplierId ? await resolveSupplier(str(args.supplierId)) : undefined
    const fields: ProposedActionField[] = [{ label: 'Deliverable', value: ws?.name ?? str(args.workstreamId) }]
    if (str(args.status)) fields.push({ label: 'Status', value: ws ? `${ws.status} → ${str(args.status)}` : str(args.status) })
    if (typeof args.progress === 'number') fields.push({ label: 'Progress', value: `${args.progress}%` })
    if (sup) fields.push({ label: 'Supplier', value: sup.name })
    if (str(args.targetDate)) fields.push({ label: 'Target Date', value: str(args.targetDate) })
    if (str(args.mpn)) fields.push({ label: 'MPN', value: str(args.mpn) })
    return {
      id,
      toolName,
      actionLabel: 'Update Deliverable',
      summary: `Update deliverable "${ws?.name ?? str(args.workstreamId)}"`,
      fields,
      args,
      status: 'pending',
    }
  }

  if (toolName === 'delete_deliverable') {
    const ws = await db.workstreams.get(str(args.workstreamId))
    return {
      id,
      toolName,
      actionLabel: 'Delete Deliverable',
      summary: `Delete deliverable "${ws?.name ?? str(args.workstreamId)}"`,
      fields: [{ label: 'Deliverable', value: ws?.name ?? str(args.workstreamId) }],
      args,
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
    const fields: ProposedActionField[] = [{ label: 'Task', value: task ? task.name : str(args.taskId) }]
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

  if (toolName === 'delete_task') {
    const task = await db.tasks.get(str(args.taskId))
    return {
      id,
      toolName,
      actionLabel: 'Delete Task',
      summary: `Delete task "${task?.name ?? str(args.taskId)}"`,
      fields: [{ label: 'Task', value: task?.name ?? str(args.taskId) }],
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
    const fields: ProposedActionField[] = [{ label: 'Milestone', value: ms ? ms.name : str(args.milestoneId) }]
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

  if (toolName === 'reschedule_milestone') {
    const ms = await db.milestones.get(str(args.milestoneId))
    return {
      id,
      toolName,
      actionLabel: 'Reschedule Milestone',
      summary: `Move milestone "${ms?.name ?? str(args.milestoneId)}" to ${str(args.newDate)}`,
      fields: [
        { label: 'Milestone', value: ms?.name ?? str(args.milestoneId) },
        { label: 'New Date', value: str(args.newDate) },
      ],
      args,
      status: 'pending',
    }
  }

  if (toolName === 'delete_milestone') {
    const ms = await db.milestones.get(str(args.milestoneId))
    return {
      id,
      toolName,
      actionLabel: 'Delete Milestone',
      summary: `Delete milestone "${ms?.name ?? str(args.milestoneId)}"`,
      fields: [{ label: 'Milestone', value: ms?.name ?? str(args.milestoneId) }],
      args,
      status: 'pending',
    }
  }

  if (toolName === 'create_supplier') {
    const fields: ProposedActionField[] = [{ label: 'Supplier', value: str(args.name) }]
    if (str(args.category)) fields.push({ label: 'Category', value: str(args.category) })
    if (str(args.location)) fields.push({ label: 'Location', value: str(args.location) })
    if (str(args.contactPerson)) fields.push({ label: 'Contact', value: str(args.contactPerson) })
    if (str(args.email)) fields.push({ label: 'Email', value: str(args.email) })
    return {
      id,
      toolName,
      actionLabel: 'Create Supplier',
      summary: `Add supplier "${str(args.name)}"`,
      fields,
      args,
      status: 'pending',
    }
  }

  if (toolName === 'update_supplier') {
    const sup = await resolveSupplier(str(args.supplierId))
    const fields: ProposedActionField[] = [{ label: 'Supplier', value: sup?.name ?? str(args.supplierId) }]
    if (str(args.name) && str(args.name) !== sup?.name) fields.push({ label: 'New Name', value: str(args.name) })
    if (str(args.category)) fields.push({ label: 'Category', value: str(args.category) })
    if (str(args.location)) fields.push({ label: 'Location', value: str(args.location) })
    if (str(args.contactPerson)) fields.push({ label: 'Contact', value: str(args.contactPerson) })
    return {
      id,
      toolName,
      actionLabel: 'Update Supplier',
      summary: `Update supplier "${sup?.name ?? str(args.supplierId)}"`,
      fields,
      args: { ...args, supplierId: sup?.id ?? str(args.supplierId) },
      status: 'pending',
    }
  }

  if (toolName === 'delete_supplier') {
    const sup = await resolveSupplier(str(args.supplierId))
    return {
      id,
      toolName,
      actionLabel: 'Delete Supplier',
      summary: `Delete supplier "${sup?.name ?? str(args.supplierId)}"`,
      fields: [{ label: 'Supplier', value: sup?.name ?? str(args.supplierId) }],
      args: { ...args, supplierId: sup?.id ?? str(args.supplierId) },
      status: 'pending',
    }
  }

  if (toolName === 'save_deliverable_commercial') {
    const proj = await resolveProject(str(args.projectId))
    const ws = proj ? await resolveWorkstream(proj.id, str(args.workstreamId)) : undefined
    const sup = await resolveSupplier(str(args.supplierId))
    const fields: ProposedActionField[] = [
      { label: 'Project', value: proj ? `${proj.code} · ${proj.name}` : str(args.projectId) },
      { label: 'Deliverable', value: ws?.name ?? str(args.workstreamId) },
    ]
    if (sup) fields.push({ label: 'Supplier', value: sup.name })
    if (str(args.quotationNumber)) fields.push({ label: 'Quotation #', value: str(args.quotationNumber) })
    if (str(args.petReference)) fields.push({ label: 'PET #', value: str(args.petReference) })
    if (str(args.poNumber)) fields.push({ label: 'PO #', value: str(args.poNumber) })
    if (str(args.deliveryStatus)) fields.push({ label: 'HW Status', value: str(args.deliveryStatus) })
    if (str(args.expectedDelivery)) fields.push({ label: 'Exp. Delivery', value: str(args.expectedDelivery) })
    return {
      id,
      toolName,
      actionLabel: 'Update Commercial',
      summary: `Update commercial pipeline for ${ws?.name ?? str(args.workstreamId)}`,
      fields,
      args: {
        ...args,
        projectId: proj?.id ?? str(args.projectId),
        workstreamId: ws?.id ?? str(args.workstreamId),
        supplierId: sup?.id ?? str(args.supplierId),
      },
      status: 'pending',
    }
  }

  // clear_deliverable_commercial
  const proj = await resolveProject(str(args.projectId))
  const ws = proj ? await resolveWorkstream(proj.id, str(args.workstreamId)) : undefined
  return {
    id,
    toolName,
    actionLabel: 'Clear Commercial',
    summary: `Clear commercial records for ${ws?.name ?? str(args.workstreamId)}`,
    fields: [
      { label: 'Project', value: proj ? `${proj.code} · ${proj.name}` : str(args.projectId) },
      { label: 'Deliverable', value: ws?.name ?? str(args.workstreamId) },
    ],
    args: {
      ...args,
      projectId: proj?.id ?? str(args.projectId),
      workstreamId: ws?.id ?? str(args.workstreamId),
    },
    status: 'pending',
  }
}

// ---------- Write Execution ----------

export async function executeProposedAction(
  action: ProposedAction,
  ctx?: ActionExecutionContext,
): Promise<string> {
  const { toolName, args } = action

  if (toolName === 'navigate_to_page') {
    const page = str(args.page) || 'overview'
    let path = '/'
    if (page === 'overview') path = '/'
    else if (page === 'project_detail') {
      const proj = await resolveProject(str(args.projectId))
      if (!proj) throw new Error(`Project "${str(args.projectId)}" not found.`)
      path = `/projects/${proj.id}`
    } else {
      path = `/${page}`
    }
    if (ctx?.navigate) {
      ctx.navigate(path)
    } else if (typeof window !== 'undefined') {
      window.location.hash = `#${path}`
    }
    return `Navigated to ${path}.`
  }

  if (toolName === 'set_app_preferences') {
    const changes: string[] = []
    if (str(args.theme) === 'dark' || str(args.theme) === 'light') {
      setThemeMode(str(args.theme) as 'dark' | 'light')
      changes.push(`theme → ${str(args.theme)}`)
    }
    if (typeof window !== 'undefined') {
      let persistedChanged = false
      if (typeof args.weeksToShow === 'number') {
        const clamped = Math.max(4, Math.min(10, Math.round(args.weeksToShow)))
        window.localStorage.setItem('npi.calendar.weeksToShow', JSON.stringify(clamped))
        changes.push(`weeksToShow → ${clamped}`)
        persistedChanged = true
      }
      if (typeof args.miniCalendarOpen === 'boolean') {
        window.localStorage.setItem('npi.calendar.miniCalendarOpen', JSON.stringify(args.miniCalendarOpen))
        changes.push(`miniCalendar → ${args.miniCalendarOpen ? 'shown' : 'hidden'}`)
        persistedChanged = true
      }
      if (str(args.leftWidgetTab) === 'radar' || str(args.leftWidgetTab) === 'notes') {
        window.localStorage.setItem('npi.overview.leftWidgetTab', JSON.stringify(str(args.leftWidgetTab)))
        changes.push(`overviewTab → ${str(args.leftWidgetTab)}`)
        persistedChanged = true
      }
      if (args.calendarFilterProject !== undefined) {
        const ref = str(args.calendarFilterProject)
        const proj = ref ? await resolveProject(ref) : undefined
        window.localStorage.setItem('npi.calendar.filterProject', JSON.stringify(proj?.id ?? ''))
        changes.push(`calendarFilter → ${proj ? proj.code : 'All projects'}`)
        persistedChanged = true
      }
      if (persistedChanged) {
        window.dispatchEvent(new Event('npi-undo-sync'))
      }
    }
    return changes.length > 0 ? `Updated preferences: ${changes.join(', ')}.` : 'No preference changes specified.'
  }

  if (toolName === 'undo_last_action') {
    const res = await undoLastAction()
    return res.undone ? `Undone: ${res.label}` : 'Nothing to undo.'
  }

  if (toolName === 'add_quick_note') {
    const text = str(args.text)
    if (!text) throw new Error('Quick note text cannot be empty.')
    appendQuickNote(text)
    return `Pinned quick note: "${text}"`
  }

  if (toolName === 'update_quick_note') {
    const noteId = str(args.noteId)
    const notes = readQuickNotes()
    const idx = notes.findIndex((n) => n.id === noteId)
    if (idx === -1) throw new Error('Quick note not found.')
    const updated = [...notes]
    updated[idx] = {
      ...updated[idx],
      text: str(args.text) || updated[idx].text,
      done: typeof args.done === 'boolean' ? args.done : updated[idx].done,
    }
    writeQuickNotes(updated)
    return `Updated quick note "${updated[idx].text}".`
  }

  if (toolName === 'delete_quick_note') {
    const noteId = str(args.noteId)
    const notes = readQuickNotes()
    const target = notes.find((n) => n.id === noteId)
    if (!target) throw new Error('Quick note not found.')
    writeQuickNotes(notes.filter((n) => n.id !== noteId))
    return `Deleted quick note "${target.text}".`
  }

  if (toolName === 'create_project') {
    const isNonNpi = Boolean(args.isNonNpi)
    const base = emptyProject()
    const startDate = str(args.startDate) || todayStr()
    const baselineDate = str(args.baselineDate)
    const createdId = await createProject({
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
    return `Created ${isNonNpi ? 'Non-NPI work' : 'project'} "${str(args.code)}" (ID: ${createdId}).`
  }

  if (toolName === 'update_project') {
    const existing = await resolveProject(str(args.projectId))
    if (!existing) throw new Error(`Project "${str(args.projectId)}" not found.`)
    const nextStart = str(args.startDate) || existing.startDate
    const nextBaseline = args.baselineDate !== undefined ? str(args.baselineDate) : existing.baselineDate
    await updateProject(existing.id, {
      code: str(args.code) || existing.code,
      name: str(args.name) || existing.name,
      isNonNpi: existing.isNonNpi,
      isArchived: existing.isArchived,
      nonNpiCategory: args.nonNpiCategory !== undefined ? str(args.nonNpiCategory) : existing.nonNpiCategory,
      hwType: (HW_TYPES.includes(str(args.hwType) as HwType) ? str(args.hwType) : existing.hwType) as HwType | undefined,
      deviceName: args.deviceName !== undefined ? str(args.deviceName) : existing.deviceName,
      atePlatform: args.atePlatform !== undefined ? str(args.atePlatform) : existing.atePlatform,
      description: args.description !== undefined ? str(args.description) : existing.description,
      objectives: existing.objectives,
      priority: (PRIORITIES.includes(str(args.priority) as Priority) ? str(args.priority) : existing.priority) as Priority,
      status: (PROJECT_STATUSES.includes(str(args.status) as ProjectStatus) ? str(args.status) : existing.status) as ProjectStatus,
      startDate: nextStart,
      baselineDate: nextBaseline,
      revisedDate: args.revisedDate !== undefined ? str(args.revisedDate) : existing.revisedDate,
      actualDate: args.actualDate !== undefined ? str(args.actualDate) : existing.actualDate,
      progress: typeof args.progress === 'number' ? args.progress : existing.progress,
      remarks: args.remarks !== undefined ? str(args.remarks) : existing.remarks,
    })
    return `Updated project "${str(args.code) || existing.code}".`
  }

  if (toolName === 'archive_project') {
    const existing = await resolveProject(str(args.projectId))
    if (!existing) throw new Error(`Project "${str(args.projectId)}" not found.`)
    await archiveProject(existing.id)
    return `Archived project "${existing.code}".`
  }

  if (toolName === 'delete_project') {
    const existing = await resolveProject(str(args.projectId))
    if (!existing) throw new Error(`Project "${str(args.projectId)}" not found.`)
    await deleteProject(existing.id)
    return `Deleted project "${existing.code}".`
  }

  if (toolName === 'create_deliverable') {
    const proj = await resolveProject(str(args.projectId))
    if (!proj) throw new Error(`Project "${str(args.projectId)}" not found.`)
    const sup = await resolveSupplier(str(args.supplierId))
    const startDate = str(args.startDate)
    const targetDate = str(args.targetDate)
    const wsId = await createWorkstream({
      ...emptyWorkstream(proj.id),
      projectId: proj.id,
      name: str(args.name) || str(args.category) || 'PCB',
      category: str(args.category) || 'PCB',
      supplierId: sup?.id ?? '',
      status: (
        WORKSTREAM_STATUSES.includes(str(args.status) as WorkstreamStatus) ? str(args.status) : 'Not Started'
      ) as WorkstreamStatus,
      progress: typeof args.progress === 'number' ? args.progress : 0,
      startDate: startDate && targetDate && targetDate < startDate ? targetDate : startDate,
      targetDate,
      mpn: str(args.mpn),
      remarks: str(args.remarks),
    })
    return `Created deliverable "${str(args.name) || str(args.category)}" in ${proj.code} (ID: ${wsId}).`
  }

  if (toolName === 'update_deliverable') {
    const existing = await db.workstreams.get(str(args.workstreamId))
    if (!existing) throw new Error('Deliverable no longer exists.')
    const sup =
      args.supplierId !== undefined
        ? str(args.supplierId)
          ? await resolveSupplier(str(args.supplierId))
          : undefined
        : undefined
    await updateWorkstream(existing.id, {
      projectId: existing.projectId,
      name: str(args.name) || existing.name,
      category: str(args.category) || existing.category,
      mpn: args.mpn !== undefined ? str(args.mpn) : existing.mpn,
      supplierId: args.supplierId !== undefined ? (sup?.id ?? '') : existing.supplierId,
      status: (
        WORKSTREAM_STATUSES.includes(str(args.status) as WorkstreamStatus) ? str(args.status) : existing.status
      ) as WorkstreamStatus,
      progress: typeof args.progress === 'number' ? args.progress : existing.progress,
      startDate: args.startDate !== undefined ? str(args.startDate) : existing.startDate,
      targetDate: args.targetDate !== undefined ? str(args.targetDate) : existing.targetDate,
      actualDate: args.actualDate !== undefined ? str(args.actualDate) : existing.actualDate,
      remarks: args.remarks !== undefined ? str(args.remarks) : existing.remarks,
    })
    return `Updated deliverable "${str(args.name) || existing.name}".`
  }

  if (toolName === 'delete_deliverable') {
    const existing = await db.workstreams.get(str(args.workstreamId))
    if (!existing) throw new Error('Deliverable no longer exists.')
    await deleteWorkstream(existing.id)
    return `Deleted deliverable "${existing.name}".`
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

  if (toolName === 'delete_task') {
    const taskId = str(args.taskId)
    const existing = await db.tasks.get(taskId)
    if (!existing) throw new Error('Task no longer exists.')
    await deleteTask(taskId)
    return `Deleted task "${existing.name}".`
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

  if (toolName === 'reschedule_milestone') {
    const milestoneId = str(args.milestoneId)
    const newDate = str(args.newDate)
    if (!newDate) throw new Error('New date is required.')
    await rescheduleMilestone(milestoneId, newDate)
    return `Rescheduled milestone to ${newDate}.`
  }

  if (toolName === 'delete_milestone') {
    const milestoneId = str(args.milestoneId)
    const existing = await db.milestones.get(milestoneId)
    if (!existing) throw new Error('Milestone no longer exists.')
    await deleteMilestone(milestoneId)
    return `Deleted milestone "${existing.name}".`
  }

  if (toolName === 'create_supplier') {
    const base = emptySupplier()
    const contactPerson = str(args.contactPerson)
    const email = str(args.email)
    const phone = str(args.phone)
    await createSupplier({
      ...base,
      name: str(args.name),
      category: str(args.category),
      location: str(args.location),
      contactPerson,
      email,
      phone,
      contacts: contactPerson || email || phone ? [{ contactPerson, role: '', phone, email }] : [],
      remarks: str(args.remarks),
    })
    return `Added supplier "${str(args.name)}".`
  }

  if (toolName === 'update_supplier') {
    const existing = await resolveSupplier(str(args.supplierId))
    if (!existing) throw new Error(`Supplier "${str(args.supplierId)}" not found.`)
    const contactPerson = args.contactPerson !== undefined ? str(args.contactPerson) : existing.contactPerson
    const email = args.email !== undefined ? str(args.email) : existing.email
    const phone = args.phone !== undefined ? str(args.phone) : existing.phone
    await updateSupplier(existing.id, {
      name: str(args.name) || existing.name,
      category: args.category !== undefined ? str(args.category) : existing.category,
      location: args.location !== undefined ? str(args.location) : existing.location,
      contactPerson,
      email,
      phone,
      contacts:
        existing.contacts && existing.contacts.length > 0
          ? [{ ...existing.contacts[0], contactPerson, email, phone }, ...existing.contacts.slice(1)]
          : [{ contactPerson, role: '', phone, email }],
      deliverables: existing.deliverables,
      remarks: args.remarks !== undefined ? str(args.remarks) : existing.remarks,
    })
    return `Updated supplier "${str(args.name) || existing.name}".`
  }

  if (toolName === 'delete_supplier') {
    const existing = await resolveSupplier(str(args.supplierId))
    if (!existing) throw new Error(`Supplier "${str(args.supplierId)}" not found.`)
    await deleteSupplier(existing.id)
    return `Deleted supplier "${existing.name}".`
  }

  if (toolName === 'save_deliverable_commercial') {
    const proj = await resolveProject(str(args.projectId))
    if (!proj) throw new Error(`Project "${str(args.projectId)}" not found.`)
    const ws = await resolveWorkstream(proj.id, str(args.workstreamId))
    if (!ws) throw new Error(`Deliverable "${str(args.workstreamId)}" not found in ${proj.code}.`)
    const sup = await resolveSupplier(str(args.supplierId))

    const [existingQ, existingPet, existingPo] = await Promise.all([
      db.quotations.where('workstreamId').equals(ws.id).first(),
      db.petRecords.where('workstreamId').equals(ws.id).first(),
      db.poRecords.where('workstreamId').equals(ws.id).first(),
    ])

    const supplierId = sup?.id || existingPo?.supplierId || existingPet?.supplierId || existingQ?.supplierId || ws.supplierId || ''

    await saveDeliverableCommercial({
      projectId: proj.id,
      workstreamId: ws.id,
      supplierId,
      quotationId: existingQ?.id,
      quotationNumber: args.quotationNumber !== undefined ? str(args.quotationNumber) : (existingQ?.number ?? ''),
      petId: existingPet?.id,
      petReference: args.petReference !== undefined ? str(args.petReference) : (existingPet?.reference ?? ''),
      poId: existingPo?.id,
      poNumber: args.poNumber !== undefined ? str(args.poNumber) : (existingPo?.number ?? ''),
      poIssueDate: args.poIssueDate !== undefined ? str(args.poIssueDate) : (existingPo?.issueDate ?? ''),
      poAmount: typeof args.poAmount === 'number' ? args.poAmount : (existingPo?.amount ?? 0),
      poCurrency: str(args.poCurrency) || existingPo?.currency || 'USD',
      expectedDelivery: args.expectedDelivery !== undefined ? str(args.expectedDelivery) : (existingPo?.expectedDelivery ?? ''),
      actualDelivery: args.actualDelivery !== undefined ? str(args.actualDelivery) : (existingPo?.actualDelivery ?? ''),
      deliveryStatus: str(args.deliveryStatus) || existingPo?.deliveryStatus || 'Not Started',
      remarks: args.remarks !== undefined ? str(args.remarks) : (existingPo?.remarks || existingPet?.remarks || existingQ?.remarks || ''),
    })
    return `Updated commercial pipeline for "${ws.name}" in ${proj.code}.`
  }

  // clear_deliverable_commercial
  const proj = await resolveProject(str(args.projectId))
  if (!proj) throw new Error(`Project "${str(args.projectId)}" not found.`)
  const ws = await resolveWorkstream(proj.id, str(args.workstreamId))
  if (!ws) throw new Error(`Deliverable "${str(args.workstreamId)}" not found in ${proj.code}.`)
  const [existingQ, existingPet, existingPo] = await Promise.all([
    db.quotations.where('workstreamId').equals(ws.id).first(),
    db.petRecords.where('workstreamId').equals(ws.id).first(),
    db.poRecords.where('workstreamId').equals(ws.id).first(),
  ])
  await clearDeliverableCommercial(proj.id, ws.id, {
    quotationId: existingQ?.id,
    petId: existingPet?.id,
    poId: existingPo?.id,
  })
  return `Cleared commercial records for "${ws.name}" in ${proj.code}.`
}
