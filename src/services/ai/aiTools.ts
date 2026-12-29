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
  type SupplierContact,
  type TaskStatus,
  type WorkstreamStatus,
} from '@/types'
import { setThemeMode } from '@/hooks/useTheme'
import { exportJsonBackup } from '@/services/backupService'
import { clearDeliverableCommercial, saveDeliverableCommercial } from '@/services/commercialService'
import {
  addWorkingDays,
  countWorkingDays,
  createTasksFromDeliverableTemplate,
  loadDeliverableTemplates,
  nextWorkingDay,
} from '@/services/deliverableTemplateService'
import {
  REPORT_NAMES,
  exportAllReports,
  exportReport,
  exportSingleProjectReport,
  type ReportName,
} from '@/services/exportService'
import {
  createMilestone,
  deleteMilestone,
  emptyMilestone,
  rescheduleMilestone,
  updateMilestone,
} from '@/services/milestoneService'
import { archiveProject, createProject, deleteProject, emptyProject, updateProject } from '@/services/projectService'
import { buildDailyBriefing, scheduleQuickNotesSync } from '@/services/reminderService'
import {
  addWorkingDayDelta,
  computeCascadePlan,
  computeProjectScheduleMetrics,
} from '@/services/scheduleService'
import {
  createSupplier,
  deleteSupplier,
  emptySupplier,
  getSupplierContacts,
  getSupplierDeliverables,
  linkSupplierToProject,
  unlinkSupplierFromProject,
  updateSupplier,
} from '@/services/supplierService'
import {
  createTask,
  deleteTask,
  duplicateTaskToDate,
  emptyTask,
  rescheduleTask,
  updateTask,
} from '@/services/taskService'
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
  'export_report',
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
  'duplicate_task',
  'bulk_reschedule_tasks',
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
  'link_supplier_to_project',
  'unlink_supplier_from_project',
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
    description: 'List Quick Task items from the Overview page.',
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
  {
    name: 'list_deliverable_templates',
    description:
      'List available hardware deliverable templates (e.g., PCB, Probe Card, Socket, Handler Kit, Stiffener) and their default Finish-to-Start sub-task chains and working-day durations.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'simulate_delay_impact',
    description:
      'Read-only "What slips if I delay this?" simulation. Computes which downstream dependent tasks and milestones would shift, whether any deliverable targetDate or project baselineDate would be breached, and pull-in eligibility — without modifying the database.',
    parameters: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'ID of the task to simulate moving.' },
        newDueDate: { type: 'string', description: 'Proposed new due date in YYYY-MM-DD format.' },
        pullIn: { type: 'boolean', description: 'If true, also simulate pulling downstream tasks earlier when moving earlier (default false).' },
      },
      required: ['taskId', 'newDueDate'],
    },
  },
  {
    name: 'get_workspace_health',
    description:
      'Get a comprehensive PM health check: deterministic RAG (Red/Amber/Green) status per active project using 5-day workweek Critical Path / float metrics, Eisenhower Q1–Q4 priority triage, overdue critical tasks, projects missing baseline dates, Need-PO hardware risks, and the daily briefing summary.',
    parameters: {
      type: 'object',
      properties: {},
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
    description: 'Undo the last database or Quick Task change (equivalent to pressing Ctrl+Z).',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'export_report',
    description:
      'Trigger a file export download: a single Excel report sheet, the complete multi-sheet Excel workbook, a single project Excel report, or a full JSON workspace backup.',
    parameters: {
      type: 'object',
      properties: {
        format: {
          type: 'string',
          description: 'Export format to trigger.',
          enum: ['excel_all', 'excel_single', 'excel_project', 'json_backup'],
        },
        reportName: {
          type: 'string',
          description: 'Required when format is "excel_single".',
          enum: REPORT_NAMES,
        },
        projectId: {
          type: 'string',
          description: 'Required when format is "excel_project": project ID, code, or name.',
        },
      },
      required: ['format'],
    },
  },

  // ---------- QUICK PINBOARD NOTES ----------
  {
    name: 'add_quick_note',
    description: 'Add a quick task item to the Overview Quick Task list.',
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
    description: 'Update a Quick Task item (edit its text or mark it done/undone).',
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
    description: 'Delete a Quick Task item by ID.',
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
    description:
      'Add a new hardware deliverable (workstream such as PCB, Socket, Handler Kit, Stiffener, Probe Card) under an existing project. Set applyTemplate=true to auto-generate the full Finish-to-Start task & Delivered milestone chain.',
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
        applyTemplate: { type: 'boolean', description: 'If true, auto-create sub-tasks & Delivered milestone from the matching deliverable template.' },
        templateId: { type: 'string', description: 'Optional template ID or template name (from list_deliverable_templates) when applyTemplate is true.' },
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
    description:
      'Create a new task under an existing project (and optional deliverable/workstream), with optional Finish-to-Start dependency, workingDays duration, and supplier.',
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
        workingDays: { type: 'number', description: 'Optional 5-day workweek duration in working days (e.g. 5).' },
        dependsOnTaskId: { type: 'string', description: 'Optional predecessor task ID (Finish-to-Start dependency).' },
        supplierId: { type: 'string', description: 'Optional supplier ID or supplier name.' },
        completionDate: { type: 'string', description: 'Optional completion date (YYYY-MM-DD).' },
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
    description:
      'Update fields on an existing task (status, priority, dates, times, workingDays, dependsOnTaskId, workstreamId, supplierId, completionDate, progress, assignee, name, remarks).',
    parameters: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'The ID of the task to update.' },
        workstreamId: { type: 'string', description: 'Updated deliverable/workstream ID or name ("" to clear).' },
        name: { type: 'string', description: 'Updated task name.' },
        status: { type: 'string', description: 'Updated status.', enum: NON_NPI_TASK_STATUSES },
        priority: { type: 'string', description: 'Updated priority.', enum: PRIORITIES },
        dueDate: { type: 'string', description: 'Updated due date (YYYY-MM-DD).' },
        startDate: { type: 'string', description: 'Updated start date (YYYY-MM-DD).' },
        startTime: { type: 'string', description: 'Updated start time (HH:mm).' },
        endTime: { type: 'string', description: 'Updated end time (HH:mm).' },
        workingDays: { type: 'number', description: 'Updated 5-day workweek duration in working days.' },
        dependsOnTaskId: { type: 'string', description: 'Updated predecessor task ID ("" to clear).' },
        supplierId: { type: 'string', description: 'Updated supplier ID or name ("" to clear).' },
        completionDate: { type: 'string', description: 'Updated completion date (YYYY-MM-DD).' },
        progress: { type: 'number', description: 'Updated progress percentage (0-100).' },
        assignee: { type: 'string', description: 'Updated assignee.' },
        remarks: { type: 'string', description: 'Updated remarks.' },
      },
      required: ['taskId'],
    },
  },
  {
    name: 'reschedule_task',
    description:
      'Move an existing task to a new due date (5-day workweek aware), automatically cascading Finish-to-Start dependent tasks and milestones on delay, and reporting any baseline/target breaches.',
    parameters: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'The ID of the task to reschedule.' },
        newDueDate: { type: 'string', description: 'New due date in YYYY-MM-DD format.' },
        newStartTime: { type: 'string', description: 'Optional new start time (HH:mm).' },
        newEndTime: { type: 'string', description: 'Optional new end time (HH:mm).' },
        pullIn: { type: 'boolean', description: 'If true, also pull downstream dependent tasks earlier when moving earlier (default false).' },
      },
      required: ['taskId', 'newDueDate'],
    },
  },
  {
    name: 'duplicate_task',
    description: 'Duplicate an existing task onto a new due date (preserving workingDays, clearing dependsOnTaskId on the copy).',
    parameters: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'The ID of the task to duplicate.' },
        newDueDate: { type: 'string', description: 'Target due date for the copy (YYYY-MM-DD).' },
      },
      required: ['taskId', 'newDueDate'],
    },
  },
  {
    name: 'bulk_reschedule_tasks',
    description:
      'Reschedule multiple tasks in a single call. Provide either `items` (JSON array of {"taskId","newDueDate"}) OR `taskIds` (JSON array or comma-separated IDs) together with `shiftWorkingDays` (signed integer).',
    parameters: {
      type: 'object',
      properties: {
        items: { type: 'string', description: 'JSON array string of objects: [{"taskId":"...","newDueDate":"YYYY-MM-DD"}].' },
        taskIds: { type: 'string', description: 'Alternative to items: JSON array or comma-separated task IDs to shift.' },
        shiftWorkingDays: { type: 'number', description: 'Signed working-day delta when using taskIds (e.g. 5 to delay 5wd, -2 to pull in 2wd).' },
        pullIn: { type: 'boolean', description: 'If true, also pull downstream dependents earlier when moving earlier (default false).' },
      },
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
    description: 'Add a new hardware supplier to the Supplier Directory, supporting multiple contacts and deliverable capabilities.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Unique supplier company name.' },
        category: { type: 'string', description: 'Primary category (e.g. PCB, Socket, Handler Kit).', enum: SUPPLIER_CATEGORIES },
        location: { type: 'string', description: 'Supplier location/country.' },
        contactPerson: { type: 'string', description: 'Primary contact person name.' },
        email: { type: 'string', description: 'Primary contact email.' },
        phone: { type: 'string', description: 'Primary contact phone number.' },
        contacts: {
          type: 'string',
          description: 'Optional multi-contact JSON array of {"contactPerson","role","email","phone"} or comma-separated list.',
        },
        deliverables: {
          type: 'string',
          description: 'Optional deliverable capabilities as JSON array or comma-separated list (e.g. "PCB, Socket").',
        },
        remarks: { type: 'string', description: 'Optional notes or remarks.' },
      },
      required: ['name'],
    },
  },
  {
    name: 'update_supplier',
    description: 'Update an existing supplier in the Supplier Directory (including multi-contacts and deliverable capabilities).',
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
        contacts: {
          type: 'string',
          description: 'Optional replacement multi-contact JSON array of {"contactPerson","role","email","phone"} or comma-separated list.',
        },
        deliverables: {
          type: 'string',
          description: 'Optional deliverable capabilities as JSON array or comma-separated list (e.g. "PCB, Probe Card").',
        },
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
  {
    name: 'link_supplier_to_project',
    description: 'Link an existing supplier to an existing project.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project ID, code, or name.' },
        supplierId: { type: 'string', description: 'Supplier ID or supplier name.' },
      },
      required: ['projectId', 'supplierId'],
    },
  },
  {
    name: 'unlink_supplier_from_project',
    description: 'Remove a supplier link from a project (and clear that supplier from the project deliverables).',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project ID, code, or name.' },
        supplierId: { type: 'string', description: 'Supplier ID or supplier name.' },
      },
      required: ['projectId', 'supplierId'],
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
  scheduleQuickNotesSync()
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

function parseStringList(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map((x) => (typeof x === 'string' ? x.trim() : '')).filter(Boolean)
  }
  if (typeof raw !== 'string') return []
  const trimmed = raw.trim()
  if (!trimmed) return []
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed)
      if (Array.isArray(parsed)) {
        return parsed.map((x) => String(x ?? '').trim()).filter(Boolean)
      }
    } catch {
      // fall back to CSV
    }
  }
  return trimmed
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean)
}

function parseSupplierContacts(raw: unknown): SupplierContact[] {
  const normalizeObj = (item: unknown): SupplierContact | null => {
    if (typeof item === 'string') {
      const trimmed = item.trim()
      if (!trimmed) return null
      const emailMatch = trimmed.match(/<([^>]+)>/)
      if (emailMatch) {
        const name = trimmed.replace(emailMatch[0], '').trim()
        return { contactPerson: name, role: '', email: emailMatch[1].trim(), phone: '' }
      }
      if (trimmed.includes('@')) {
        return { contactPerson: '', role: '', email: trimmed, phone: '' }
      }
      return { contactPerson: trimmed, role: '', email: '', phone: '' }
    }
    if (item && typeof item === 'object') {
      const obj = item as Record<string, unknown>
      const contactPerson = str(obj.contactPerson ?? obj.name)
      const role = str(obj.role)
      const email = str(obj.email)
      const phone = str(obj.phone)
      if (contactPerson || role || email || phone) {
        return { contactPerson, role, email, phone }
      }
    }
    return null
  }

  if (Array.isArray(raw)) {
    return raw.map(normalizeObj).filter((x): x is SupplierContact => x !== null)
  }
  if (typeof raw !== 'string') return []
  const trimmed = raw.trim()
  if (!trimmed) return []
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed)
      if (Array.isArray(parsed)) {
        return parsed.map(normalizeObj).filter((x): x is SupplierContact => x !== null)
      }
    } catch {
      // fall back to CSV
    }
  }
  return trimmed
    .split(',')
    .map((part) => normalizeObj(part))
    .filter((x): x is SupplierContact => x !== null)
}

function parseBulkRescheduleItems(raw: unknown): Array<{ taskId: string; newDueDate: string }> {
  const toEntry = (item: unknown): { taskId: string; newDueDate: string } | null => {
    if (!item || typeof item !== 'object') return null
    const obj = item as Record<string, unknown>
    const taskId = str(obj.taskId)
    const newDueDate = str(obj.newDueDate)
    return taskId && newDueDate ? { taskId, newDueDate } : null
  }
  if (Array.isArray(raw)) {
    return raw.map(toEntry).filter((x): x is { taskId: string; newDueDate: string } => x !== null)
  }
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) {
        return parsed.map(toEntry).filter((x): x is { taskId: string; newDueDate: string } => x !== null)
      }
    } catch {
      return []
    }
  }
  return []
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

    const [tasks, projects, workstreams, suppliers] = await Promise.all([
      db.tasks.toArray(),
      db.projects.toArray(),
      db.workstreams.toArray(),
      db.suppliers.toArray(),
    ])
    const projectMap = new Map(projects.map((p) => [p.id, p]))
    const wsMap = new Map(workstreams.map((w) => [w.id, w]))
    const supMap = new Map(suppliers.map((s) => [s.id, s]))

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
        const sup = supMap.get(t.supplierId)
        return {
          id: t.id,
          name: t.name,
          projectId: t.projectId,
          projectCode: proj?.code ?? '',
          projectName: proj?.name ?? '',
          workstreamId: t.workstreamId,
          deliverable: ws?.name ?? '',
          supplierId: t.supplierId,
          supplierName: sup?.name ?? '',
          dependsOnTaskId: t.dependsOnTaskId ?? '',
          workingDays: t.workingDays ?? (t.startDate && t.dueDate ? countWorkingDays(t.startDate, t.dueDate) : 1),
          status: t.status,
          priority: t.priority,
          startDate: t.startDate,
          dueDate: t.dueDate,
          startTime: t.startTime ?? '',
          endTime: t.endTime ?? '',
          completionDate: t.completionDate,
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
    const [suppliers, projectSuppliers] = await Promise.all([
      db.suppliers.toArray(),
      db.projectSuppliers.toArray(),
    ])
    return suppliers
      .filter((s) => {
        if (!search) return true
        const contactsText = getSupplierContacts(s)
          .map((c) => `${c.contactPerson} ${c.role || ''} ${c.email} ${c.phone}`)
          .join(' ')
        const delivText = getSupplierDeliverables(s).join(' ')
        return `${s.name} ${s.category} ${s.location} ${contactsText} ${delivText} ${s.remarks}`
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
        contacts: getSupplierContacts(s),
        deliverables: getSupplierDeliverables(s),
        linkedProjectIds: projectSuppliers.filter((ps) => ps.supplierId === s.id).map((ps) => ps.projectId),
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

  if (name === 'list_deliverable_templates') {
    const templates = loadDeliverableTemplates()
    return templates.map((t) => ({
      id: t.id,
      name: t.name,
      category: t.category,
      stepCount: t.subTasks.length,
      totalWorkingDays: t.subTasks.reduce((sum, s) => sum + (s.kind === 'milestone' ? 0 : Math.max(1, s.workingDays || 1)), 0),
      steps: t.subTasks.map((s) => ({
        id: s.id,
        name: s.name,
        kind: s.kind ?? 'task',
        workingDays: s.workingDays,
        priority: s.priority,
        dependsOnId: s.dependsOnId,
      })),
    }))
  }

  if (name === 'simulate_delay_impact') {
    const taskId = str(args.taskId)
    const newDueDate = str(args.newDueDate)
    if (!taskId || !newDueDate) {
      throw new Error('taskId and newDueDate are required for simulate_delay_impact.')
    }
    const [allTasks, allMilestones, workstreams, projects] = await Promise.all([
      db.tasks.toArray(),
      db.milestones.toArray(),
      db.workstreams.toArray(),
      db.projects.toArray(),
    ])
    const exists = allTasks.find((t) => t.id === taskId)
    if (!exists) throw new Error(`Task "${taskId}" not found.`)
    const plan = computeCascadePlan(taskId, newDueDate, allTasks, allMilestones, workstreams, projects, {
      pullIn: Boolean(args.pullIn),
    })
    return {
      simulated: true,
      mutated: false,
      root: plan.root,
      cascadedTasks: plan.cascadedTasks,
      cascadedMilestones: plan.cascadedMilestones,
      pullInEligibleCount: plan.pullInEligibleCount,
      breaches: plan.breaches,
      summary:
        `${plan.root.taskName}: ${plan.root.oldDueDate || 'unset'} → ${plan.root.newDueDate} ` +
        `(${plan.cascadedTasks.length} downstream task(s), ${plan.cascadedMilestones.length} milestone(s) shifted, ` +
        `${plan.breaches.length} anchor breach(es))`,
    }
  }

  if (name === 'get_workspace_health') {
    const [projects, workstreams, tasks, pos, briefing] = await Promise.all([
      db.projects.toArray(),
      db.workstreams.toArray(),
      db.tasks.toArray(),
      db.poRecords.toArray(),
      buildDailyBriefing(today),
    ])
    const activeProjects = projects.filter(
      (p) => !isArchivedProject(p) && p.status !== 'Completed' && p.status !== 'Cancelled',
    )
    const activeNpi = activeProjects.filter((p) => !p.isNonNpi)
    const activeProjectIds = new Set(activeProjects.map((p) => p.id))
    const projectMap = new Map(projects.map((p) => [p.id, p]))
    const metrics = computeProjectScheduleMetrics(tasks, workstreams, projects)

    const poByWs = new Map<string, typeof pos[number]>()
    for (const po of pos) {
      if (po.workstreamId) poByWs.set(po.workstreamId, po)
    }

    const needPoDeliverables = workstreams
      .filter((w) => activeNpi.some((p) => p.id === w.projectId))
      .filter((w) => {
        const po = poByWs.get(w.id)
        return !po?.number
      })
      .map((w) => ({
        workstreamId: w.id,
        projectId: w.projectId,
        projectCode: projectMap.get(w.projectId)?.code ?? '',
        deliverable: w.name,
        category: w.category,
        targetDate: w.targetDate,
        status: w.status,
      }))

    const missingBaselineProjects = activeNpi
      .filter((p) => !p.baselineDate)
      .map((p) => ({ projectId: p.id, code: p.code, name: p.name, status: p.status }))

    const openActiveTasks = tasks.filter(
      (t) => activeProjectIds.has(t.projectId) && t.status !== 'Completed' && t.status !== 'Cancelled',
    )

    const overdueCriticalTasks = openActiveTasks
      .filter((t) => {
        if (!t.dueDate || t.dueDate >= today) return false
        const m = metrics.get(t.id)
        return m?.isCritical || t.priority === 'Critical'
      })
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
      .slice(0, 20)
      .map((t) => {
        const m = metrics.get(t.id)
        return {
          taskId: t.id,
          name: t.name,
          projectCode: projectMap.get(t.projectId)?.code ?? '',
          dueDate: t.dueDate,
          priority: t.priority,
          slackLabel: m?.slackLabel ?? '',
          floatDays: m?.floatDays ?? null,
        }
      })

    // Deterministic RAG per active project
    const projectHealth = activeNpi.map((p) => {
      const pTasks = openActiveTasks.filter((t) => t.projectId === p.id)
      const pNeedPo = needPoDeliverables.filter((d) => d.projectId === p.id)
      let minFloatDays: number | null = null
      let criticalTaskCount = 0
      let overdueCriticalCount = 0
      let overdueCount = 0
      for (const t of pTasks) {
        const m = metrics.get(t.id)
        const isOverdue = !!t.dueDate && t.dueDate < today
        if (isOverdue) overdueCount++
        if (m) {
          if (minFloatDays === null || m.floatDays < minFloatDays) minFloatDays = m.floatDays
          if (m.isCritical) {
            criticalTaskCount++
          }
        }
        if (isOverdue && (m?.isCritical || t.priority === 'Critical')) {
          overdueCriticalCount++
        }
      }

      const reasons: string[] = []
      let rag: 'Red' | 'Amber' | 'Green' = 'Green'

      if (overdueCriticalCount > 0) {
        rag = 'Red'
        reasons.push(`${overdueCriticalCount} overdue critical task(s)`)
      }
      if (minFloatDays !== null && minFloatDays < 0) {
        rag = 'Red'
        reasons.push(`Critical path slips by ${Math.abs(minFloatDays)} working day(s)`)
      }
      if (p.status === 'Delayed') {
        rag = 'Red'
        reasons.push('Project status is Delayed')
      }

      if (rag !== 'Red') {
        if (minFloatDays !== null && minFloatDays <= 5) {
          rag = 'Amber'
          reasons.push(`Low schedule slack (${minFloatDays}d float)`)
        }
        if (overdueCount > 0) {
          rag = 'Amber'
          reasons.push(`${overdueCount} overdue non-critical task(s)`)
        }
        if (!p.baselineDate) {
          rag = 'Amber'
          reasons.push('Missing HW Required / baseline date')
        }
        if (pNeedPo.length > 0) {
          rag = 'Amber'
          reasons.push(`${pNeedPo.length} deliverable(s) pending PO`)
        }
      }

      if (reasons.length === 0) reasons.push('On track')

      return {
        projectId: p.id,
        code: p.code,
        name: p.name,
        status: p.status,
        baselineDate: p.baselineDate,
        rag,
        reasons,
        criticalTaskCount,
        overdueCriticalCount,
        minFloatDays,
        missingBaselineDate: !p.baselineDate,
        needPoCount: pNeedPo.length,
      }
    })

    // Auto-derived Eisenhower Q1–Q4 triage
    const in2Days = addWorkingDayDelta(today, 2)
    const in10Days = addWorkingDayDelta(today, 10)
    const q1: Array<{ taskId: string; name: string; projectCode: string; dueDate: string; slackLabel: string }> = []
    const q2: Array<{ taskId: string; name: string; projectCode: string; dueDate: string; slackLabel: string }> = []
    const q3: Array<{ taskId: string; name: string; projectCode: string; dueDate: string; slackLabel: string }> = []
    const q4: Array<{ taskId: string; name: string; projectCode: string; dueDate: string; slackLabel: string }> = []

    for (const t of openActiveTasks) {
      const m = metrics.get(t.id)
      const floatDays = m?.floatDays ?? 10
      const isUrgent = !!t.dueDate && t.dueDate <= in2Days
      const isImportant = floatDays <= 5 || t.priority === 'Critical' || t.priority === 'High'
      const entry = {
        taskId: t.id,
        name: t.name,
        projectCode: projectMap.get(t.projectId)?.code ?? '',
        dueDate: t.dueDate,
        slackLabel: m?.slackLabel ?? '',
      }
      if (isUrgent && (floatDays <= 2 || t.priority === 'Critical' || t.priority === 'High')) {
        q1.push(entry)
      } else if (isImportant && (!t.dueDate || t.dueDate <= in10Days)) {
        q2.push(entry)
      } else if (t.supplierId) {
        q3.push(entry)
      } else {
        q4.push(entry)
      }
    }

    return {
      today,
      ragCounts: {
        red: projectHealth.filter((p) => p.rag === 'Red').length,
        amber: projectHealth.filter((p) => p.rag === 'Amber').length,
        green: projectHealth.filter((p) => p.rag === 'Green').length,
      },
      projectHealth,
      eisenhowerSummary: {
        q1DoNow: { count: q1.length, items: q1.slice(0, 8) },
        q2Schedule: { count: q2.length, items: q2.slice(0, 8) },
        q3VendorFollowUp: { count: q3.length, items: q3.slice(0, 8) },
        q4Defer: { count: q4.length, items: q4.slice(0, 8) },
      },
      overdueCriticalTasks,
      missingBaselineProjects,
      needPoDeliverables: needPoDeliverables.slice(0, 20),
      briefingSummary: {
        urgency: briefing.urgency,
        urgentCount: briefing.urgentCount,
        overdueCount: briefing.overdueCount,
        dueTodayCount: briefing.dueTodayCount,
        actionableCount: briefing.actionableCount,
        openQuickNotesCount: briefing.quickNotes.total,
      },
    }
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
    if (str(args.leftWidgetTab)) fields.push({ label: 'Overview Tab', value: str(args.leftWidgetTab) === 'notes' ? 'Quick Task' : 'HW Delivery' })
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

  if (toolName === 'export_report') {
    const format = str(args.format) || 'excel_all'
    const reportName = str(args.reportName)
    const proj = format === 'excel_project' ? await resolveProject(str(args.projectId)) : undefined
    const fields: ProposedActionField[] = [{ label: 'Format', value: format }]
    if (reportName) fields.push({ label: 'Report', value: reportName })
    if (proj) fields.push({ label: 'Project', value: `${proj.code} · ${proj.name}` })
    return {
      id,
      toolName,
      actionLabel: 'Export Report',
      summary:
        format === 'json_backup'
          ? 'Export full workspace JSON backup'
          : format === 'excel_project'
            ? `Export Excel report for ${proj?.code ?? str(args.projectId)}`
            : format === 'excel_single'
              ? `Export ${reportName || 'Projects'} Excel report`
              : 'Export all Excel reports workbook',
      fields,
      args: { ...args, format, projectId: proj?.id ?? str(args.projectId) },
      status: 'pending',
    }
  }

  if (toolName === 'add_quick_note') {
    const text = str(args.text)
    return {
      id,
      toolName,
      actionLabel: 'Add Quick Task',
      summary: `Add "${text}" to Overview Quick Task`,
      fields: [{ label: 'Quick Task', value: text || '(empty)' }],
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
    if (args.applyTemplate) {
      fields.push({ label: 'Auto-Tasks', value: `Apply template (${str(args.templateId) || category})` })
    }

    return {
      id,
      toolName,
      actionLabel: 'Create Deliverable',
      summary: `Add deliverable "${name}"${proj ? ` to ${proj.code}` : ''}${args.applyTemplate ? ' (+ template tasks)' : ''}`,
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
    const sup = await resolveSupplier(str(args.supplierId))
    const depTask = str(args.dependsOnTaskId) ? await db.tasks.get(str(args.dependsOnTaskId)) : undefined
    const name = str(args.name)
    const dueDate = str(args.dueDate)
    const startDate =
      str(args.startDate) ||
      (depTask?.dueDate ? nextWorkingDay(depTask.dueDate) : dueDate && dueDate < todayStr() ? dueDate : todayStr())
    const priority = (PRIORITIES.includes(str(args.priority) as Priority) ? str(args.priority) : 'Medium') as Priority
    const status = (
      NON_NPI_TASK_STATUSES.includes(str(args.status) as TaskStatus) ? str(args.status) : 'Not Started'
    ) as TaskStatus

    const fields: ProposedActionField[] = [
      { label: 'Task', value: name || '(missing name)' },
      { label: 'Project', value: proj ? `${proj.code} · ${proj.name}` : str(args.projectId) || '(project not found)' },
    ]
    if (ws) fields.push({ label: 'Deliverable', value: ws.name })
    if (sup) fields.push({ label: 'Supplier', value: sup.name })
    if (depTask) fields.push({ label: 'Depends On', value: depTask.name })
    if (typeof args.workingDays === 'number') fields.push({ label: 'Duration', value: `${args.workingDays} wd` })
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
        supplierId: sup?.id ?? '',
        dependsOnTaskId: depTask?.id ?? str(args.dependsOnTaskId),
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
    if (typeof args.workingDays === 'number') fields.push({ label: 'Duration', value: `${args.workingDays} wd` })
    if (args.dependsOnTaskId !== undefined) {
      const dep = str(args.dependsOnTaskId) ? await db.tasks.get(str(args.dependsOnTaskId)) : undefined
      fields.push({ label: 'Depends On', value: dep ? dep.name : str(args.dependsOnTaskId) || '(none)' })
    }
    if (args.workstreamId !== undefined) {
      const ws = task && str(args.workstreamId) ? await resolveWorkstream(task.projectId, str(args.workstreamId)) : undefined
      fields.push({ label: 'Deliverable', value: ws ? ws.name : str(args.workstreamId) || '(none)' })
    }
    if (args.supplierId !== undefined) {
      const sup = str(args.supplierId) ? await resolveSupplier(str(args.supplierId)) : undefined
      fields.push({ label: 'Supplier', value: sup ? sup.name : str(args.supplierId) || '(none)' })
    }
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
    if (args.pullIn) {
      fields.push({ label: 'Pull-In', value: 'Pull downstream tasks earlier' })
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

  if (toolName === 'duplicate_task') {
    const task = await db.tasks.get(str(args.taskId))
    return {
      id,
      toolName,
      actionLabel: 'Duplicate Task',
      summary: `Duplicate "${task?.name ?? str(args.taskId)}" to ${str(args.newDueDate)}`,
      fields: [
        { label: 'Task', value: task?.name ?? str(args.taskId) },
        { label: 'Target Due Date', value: str(args.newDueDate) },
      ],
      args,
      status: 'pending',
    }
  }

  if (toolName === 'bulk_reschedule_tasks') {
    const parsedItems = parseBulkRescheduleItems(args.items)
    const parsedTaskIds = parseStringList(args.taskIds)
    const count = parsedItems.length > 0 ? parsedItems.length : parsedTaskIds.length
    const shift = typeof args.shiftWorkingDays === 'number' ? args.shiftWorkingDays : 0
    const fields: ProposedActionField[] = [
      { label: 'Tasks', value: `${count} task(s)` },
    ]
    if (parsedItems.length === 0 && shift !== 0) {
      fields.push({ label: 'Shift', value: `${shift > 0 ? '+' : ''}${shift} working day(s)` })
    }
    if (args.pullIn) {
      fields.push({ label: 'Pull-In', value: 'Yes' })
    }
    return {
      id,
      toolName,
      actionLabel: 'Bulk Reschedule Tasks',
      summary:
        parsedItems.length > 0
          ? `Reschedule ${count} task(s) to target dates`
          : `Shift ${count} task(s) by ${shift > 0 ? '+' : ''}${shift} working day(s)`,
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
    const parsedContacts = parseSupplierContacts(args.contacts)
    if (parsedContacts.length > 0) {
      fields.push({ label: 'Contacts', value: `${parsedContacts.length} contact(s)` })
    } else if (str(args.contactPerson)) {
      fields.push({ label: 'Contact', value: str(args.contactPerson) })
    }
    if (str(args.email)) fields.push({ label: 'Email', value: str(args.email) })
    const parsedDeliverables = parseStringList(args.deliverables)
    if (parsedDeliverables.length > 0) {
      fields.push({ label: 'Deliverables', value: parsedDeliverables.join(', ') })
    }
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
    const parsedContacts = parseSupplierContacts(args.contacts)
    if (parsedContacts.length > 0) fields.push({ label: 'Contacts', value: `${parsedContacts.length} contact(s)` })
    const parsedDeliverables = parseStringList(args.deliverables)
    if (parsedDeliverables.length > 0) fields.push({ label: 'Deliverables', value: parsedDeliverables.join(', ') })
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

  if (toolName === 'link_supplier_to_project' || toolName === 'unlink_supplier_from_project') {
    const proj = await resolveProject(str(args.projectId))
    const sup = await resolveSupplier(str(args.supplierId))
    const isLink = toolName === 'link_supplier_to_project'
    return {
      id,
      toolName,
      actionLabel: isLink ? 'Link Supplier to Project' : 'Unlink Supplier from Project',
      summary: `${isLink ? 'Link' : 'Unlink'} "${sup?.name ?? str(args.supplierId)}" ${isLink ? 'to' : 'from'} ${proj?.code ?? str(args.projectId)}`,
      fields: [
        { label: 'Project', value: proj ? `${proj.code} · ${proj.name}` : str(args.projectId) },
        { label: 'Supplier', value: sup?.name ?? str(args.supplierId) },
      ],
      args: {
        ...args,
        projectId: proj?.id ?? str(args.projectId),
        supplierId: sup?.id ?? str(args.supplierId),
      },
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

  if (toolName === 'export_report') {
    const format = str(args.format) || 'excel_all'
    if (format === 'json_backup') {
      await exportJsonBackup()
      return 'Exported full workspace JSON backup.'
    }
    if (format === 'excel_project') {
      const proj = await resolveProject(str(args.projectId))
      if (!proj) throw new Error(`Project "${str(args.projectId)}" not found.`)
      await exportSingleProjectReport(proj.id)
      return `Exported Excel report for project ${proj.code}.`
    }
    if (format === 'excel_single') {
      const rName = str(args.reportName) as ReportName
      if (!REPORT_NAMES.includes(rName)) {
        throw new Error(`Invalid reportName "${rName}". Choose one of: ${REPORT_NAMES.join(', ')}.`)
      }
      await exportReport(rName)
      return `Exported ${rName} Excel report.`
    }
    await exportAllReports()
    return 'Exported complete multi-sheet Excel workbook.'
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
    const category = str(args.category) || 'PCB'
    const name = str(args.name) || category
    const wsId = await createWorkstream({
      ...emptyWorkstream(proj.id),
      projectId: proj.id,
      name,
      category,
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

    if (args.applyTemplate) {
      let templateKey = category || name
      const requestedTpl = str(args.templateId)
      if (requestedTpl) {
        const templates = loadDeliverableTemplates()
        const matched = templates.find(
          (t) =>
            t.id === requestedTpl ||
            t.name.toLowerCase() === requestedTpl.toLowerCase() ||
            t.category.toLowerCase() === requestedTpl.toLowerCase(),
        )
        templateKey = matched ? matched.name : requestedTpl
      }
      await createTasksFromDeliverableTemplate({
        projectId: proj.id,
        workstreamId: wsId,
        supplierId: sup?.id ?? '',
        categoryOrName: templateKey,
        startDate: startDate || proj.startDate || todayStr(),
      })
      const [createdTasks, createdMilestones] = await Promise.all([
        db.tasks.where('workstreamId').equals(wsId).count(),
        db.milestones.where('workstreamId').equals(wsId).count(),
      ])
      return `Created deliverable "${name}" in ${proj.code} (ID: ${wsId}) and auto-generated ${createdTasks} task(s) & ${createdMilestones} milestone(s) from template "${templateKey}".`
    }

    return `Created deliverable "${name}" in ${proj.code} (ID: ${wsId}).`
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
    const sup = await resolveSupplier(str(args.supplierId))
    const depId = str(args.dependsOnTaskId)
    const depTask = depId ? await db.tasks.get(depId) : undefined
    const base = emptyTask(proj.id)
    let startDate =
      str(args.startDate) ||
      (depTask?.dueDate ? nextWorkingDay(depTask.dueDate) : '')
    let dueDate = str(args.dueDate)
    const rawWorkingDays = typeof args.workingDays === 'number' && args.workingDays >= 1 ? Math.round(args.workingDays) : undefined

    if (!startDate) {
      startDate = dueDate && dueDate < todayStr() ? dueDate : todayStr()
    }
    if (!dueDate && rawWorkingDays) {
      dueDate = addWorkingDays(startDate, rawWorkingDays)
    }
    const workingDays = rawWorkingDays ?? (startDate && dueDate && dueDate >= startDate ? countWorkingDays(startDate, dueDate) : 1)

    await createTask({
      ...base,
      projectId: proj.id,
      workstreamId: ws?.id ?? '',
      supplierId: sup?.id ?? '',
      dependsOnTaskId: depTask?.id ?? depId,
      workingDays,
      name: str(args.name),
      startDate,
      dueDate,
      startTime: str(args.startTime) || base.startTime,
      endTime: str(args.endTime) || base.endTime,
      completionDate: str(args.completionDate),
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
    const nextWorkstreamId =
      args.workstreamId !== undefined
        ? str(args.workstreamId)
          ? (await resolveWorkstream(existing.projectId, str(args.workstreamId)))?.id ?? ''
          : ''
        : existing.workstreamId
    const nextSupplierId =
      args.supplierId !== undefined
        ? str(args.supplierId)
          ? (await resolveSupplier(str(args.supplierId)))?.id ?? ''
          : ''
        : existing.supplierId
    const nextDependsOn = args.dependsOnTaskId !== undefined ? str(args.dependsOnTaskId) : existing.dependsOnTaskId
    const nextDueDate = str(args.dueDate) || existing.dueDate
    let nextStartDate = str(args.startDate) || existing.startDate
    if (nextStartDate && nextDueDate && nextDueDate < nextStartDate) {
      nextStartDate = nextDueDate
    }
    const nextWorkingDays =
      typeof args.workingDays === 'number' && args.workingDays >= 1
        ? Math.round(args.workingDays)
        : existing.workingDays

    await updateTask(taskId, {
      projectId: existing.projectId,
      workstreamId: nextWorkstreamId,
      name: str(args.name) || existing.name,
      assignee: args.assignee !== undefined ? str(args.assignee) : existing.assignee,
      supplierId: nextSupplierId,
      startDate: nextStartDate,
      dueDate: nextDueDate,
      startTime: args.startTime !== undefined ? str(args.startTime) : existing.startTime,
      endTime: args.endTime !== undefined ? str(args.endTime) : existing.endTime,
      completionDate: args.completionDate !== undefined ? str(args.completionDate) : existing.completionDate,
      priority: (PRIORITIES.includes(str(args.priority) as Priority) ? str(args.priority) : existing.priority) as Priority,
      status: (
        NON_NPI_TASK_STATUSES.includes(str(args.status) as TaskStatus) ? str(args.status) : existing.status
      ) as TaskStatus,
      progress: typeof args.progress === 'number' ? args.progress : existing.progress,
      workingDays: nextWorkingDays,
      dependsOnTaskId: nextDependsOn,
      remarks: args.remarks !== undefined ? str(args.remarks) : existing.remarks,
    })
    return `Updated task "${str(args.name) || existing.name}".`
  }

  if (toolName === 'reschedule_task') {
    const taskId = str(args.taskId)
    const newDueDate = str(args.newDueDate)
    if (!newDueDate) throw new Error('New due date is required.')
    const res = await rescheduleTask(
      taskId,
      newDueDate,
      str(args.newStartTime) || undefined,
      str(args.newEndTime) || undefined,
      { pullIn: Boolean(args.pullIn) },
    )
    if (!res) {
      return `Task is already scheduled on ${newDueDate} (no changes needed).`
    }
    const parts: string[] = [`Rescheduled "${res.plan.root.taskName}" to ${res.plan.root.newDueDate}`]
    if (res.cascadedTaskCount > 0 || res.cascadedMilestoneCount > 0) {
      parts.push(`cascaded ${res.cascadedTaskCount} task(s) & ${res.cascadedMilestoneCount} milestone(s)`)
    }
    if (res.pullInEligibleCount > 0 && !args.pullIn) {
      parts.push(`${res.pullInEligibleCount} dependent(s) eligible for pull-in`)
    }
    if (res.breaches.length > 0) {
      const breachText = res.breaches
        .map((b) => `${b.entityName} slips +${b.slipWorkingDays}wd past ${b.anchorDate}`)
        .join('; ')
      parts.push(`WARNING breaches: ${breachText}`)
    }
    return `${parts.join(' · ')}.`
  }

  if (toolName === 'duplicate_task') {
    const taskId = str(args.taskId)
    const newDueDate = str(args.newDueDate)
    if (!taskId || !newDueDate) throw new Error('taskId and newDueDate are required.')
    await duplicateTaskToDate(taskId, newDueDate)
    return `Duplicated task to ${newDueDate}.`
  }

  if (toolName === 'bulk_reschedule_tasks') {
    const pullIn = Boolean(args.pullIn)
    const explicitItems = parseBulkRescheduleItems(args.items)
    const targetList: Array<{ taskId: string; newDueDate: string }> = [...explicitItems]

    if (targetList.length === 0) {
      const taskIds = parseStringList(args.taskIds)
      const shiftWd = typeof args.shiftWorkingDays === 'number' ? Math.round(args.shiftWorkingDays) : 0
      if (taskIds.length === 0 || shiftWd === 0) {
        throw new Error('Provide either `items` or both `taskIds` and non-zero `shiftWorkingDays`.')
      }
      for (const tid of taskIds) {
        const t = await db.tasks.get(tid)
        if (!t) continue
        const baseDue = t.dueDate || t.startDate || todayStr()
        targetList.push({ taskId: tid, newDueDate: addWorkingDayDelta(baseDue, shiftWd) })
      }
    }

    if (targetList.length === 0) throw new Error('No matching tasks found to reschedule.')

    let movedRoots = 0
    let totalCascadedTasks = 0
    let totalCascadedMilestones = 0
    const allBreaches: string[] = []

    for (const item of targetList) {
      const res = await rescheduleTask(item.taskId, item.newDueDate, undefined, undefined, { pullIn })
      if (res) {
        movedRoots++
        totalCascadedTasks += res.cascadedTaskCount
        totalCascadedMilestones += res.cascadedMilestoneCount
        for (const b of res.breaches) {
          allBreaches.push(`${b.entityName} (+${b.slipWorkingDays}wd past ${b.anchorDate})`)
        }
      }
    }

    const summary = [
      `Bulk rescheduled ${movedRoots} task(s)`,
      totalCascadedTasks + totalCascadedMilestones > 0
        ? `cascaded ${totalCascadedTasks} task(s) & ${totalCascadedMilestones} milestone(s)`
        : '',
      allBreaches.length > 0 ? `WARNING breaches: ${Array.from(new Set(allBreaches)).join('; ')}` : '',
    ]
      .filter(Boolean)
      .join(' · ')
    return `${summary}.`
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
    const parsedContacts = parseSupplierContacts(args.contacts)
    const parsedDeliverables = parseStringList(args.deliverables)
    const contactPerson = str(args.contactPerson) || parsedContacts[0]?.contactPerson || ''
    const email = str(args.email) || parsedContacts[0]?.email || ''
    const phone = str(args.phone) || parsedContacts[0]?.phone || ''
    const contacts =
      parsedContacts.length > 0
        ? parsedContacts
        : contactPerson || email || phone
          ? [{ contactPerson, role: '', phone, email }]
          : []
    await createSupplier({
      ...base,
      name: str(args.name),
      category: str(args.category) || parsedDeliverables[0] || '',
      location: str(args.location),
      contactPerson,
      email,
      phone,
      contacts,
      deliverables: parsedDeliverables,
      remarks: str(args.remarks),
    })
    return `Added supplier "${str(args.name)}".`
  }

  if (toolName === 'update_supplier') {
    const existing = await resolveSupplier(str(args.supplierId))
    if (!existing) throw new Error(`Supplier "${str(args.supplierId)}" not found.`)
    const parsedContacts = args.contacts !== undefined ? parseSupplierContacts(args.contacts) : null
    const parsedDeliverables = args.deliverables !== undefined ? parseStringList(args.deliverables) : null
    const contactPerson =
      args.contactPerson !== undefined
        ? str(args.contactPerson)
        : parsedContacts && parsedContacts[0]
          ? parsedContacts[0].contactPerson
          : existing.contactPerson
    const email =
      args.email !== undefined
        ? str(args.email)
        : parsedContacts && parsedContacts[0]
          ? parsedContacts[0].email
          : existing.email
    const phone =
      args.phone !== undefined
        ? str(args.phone)
        : parsedContacts && parsedContacts[0]
          ? parsedContacts[0].phone
          : existing.phone
    const nextContacts =
      parsedContacts !== null
        ? parsedContacts
        : existing.contacts && existing.contacts.length > 0
          ? [{ ...existing.contacts[0], contactPerson, email, phone }, ...existing.contacts.slice(1)]
          : [{ contactPerson, role: '', phone, email }]

    await updateSupplier(existing.id, {
      name: str(args.name) || existing.name,
      category: args.category !== undefined ? str(args.category) : existing.category,
      location: args.location !== undefined ? str(args.location) : existing.location,
      contactPerson,
      email,
      phone,
      contacts: nextContacts,
      deliverables: parsedDeliverables !== null ? parsedDeliverables : existing.deliverables,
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

  if (toolName === 'link_supplier_to_project') {
    const proj = await resolveProject(str(args.projectId))
    if (!proj) throw new Error(`Project "${str(args.projectId)}" not found.`)
    const sup = await resolveSupplier(str(args.supplierId))
    if (!sup) throw new Error(`Supplier "${str(args.supplierId)}" not found.`)
    await linkSupplierToProject(proj.id, sup.id)
    return `Linked supplier "${sup.name}" to project ${proj.code}.`
  }

  if (toolName === 'unlink_supplier_from_project') {
    const proj = await resolveProject(str(args.projectId))
    if (!proj) throw new Error(`Project "${str(args.projectId)}" not found.`)
    const sup = await resolveSupplier(str(args.supplierId))
    if (!sup) throw new Error(`Supplier "${str(args.supplierId)}" not found.`)
    await unlinkSupplierFromProject(proj.id, sup.id)
    return `Unlinked supplier "${sup.name}" from project ${proj.code}.`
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
