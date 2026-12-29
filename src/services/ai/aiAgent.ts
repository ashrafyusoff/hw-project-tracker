import { todayStr } from '@/utils/helpers'
import { callAiModel, type AiConversationMessage } from './aiProvider'
import type { AiSettings } from './aiSettings'
import {
  AI_TOOLS,
  buildProposedAction,
  executeProposedAction,
  executeReadTool,
  isWriteTool,
  type ActionExecutionContext,
  type ProposedAction,
} from './aiTools'

export type AiAgentMode = 'plan' | 'act'

export interface AgentTurnResult {
  reply: string
  proposedActions: ProposedAction[]
  readToolsUsed: string[]
}

export function getToolsForMode(mode: AiAgentMode) {
  if (mode === 'plan') {
    return AI_TOOLS.filter((t) => !isWriteTool(t.name))
  }
  return AI_TOOLS
}

function getSystemPrompt(fullControl: boolean, mode: AiAgentMode): string {
  const today = todayStr()
  const weekday = new Date(`${today}T00:00:00`).toLocaleDateString('en-US', { weekday: 'long' })

  if (mode === 'plan') {
    return [
      'You are G-Bot, the built-in HW Assistant powered by Anthropic Claude for HW Tracker, a semiconductor Hardware NPI Project Management app.',
      `Today is ${weekday}, ${today} (YYYY-MM-DD). Use this date to resolve relative dates like "tomorrow", "this Friday", or "next week".`,
      '',
      'CURRENT MODE: PLAN MODE (Read-Only Planning & Discovery)',
      '- You MUST NOT claim to have created, updated, or deleted anything — write tools are disabled in Plan mode.',
      '- You CAN use read tools (get_workspace_summary, get_workspace_health, simulate_delay_impact, list_deliverable_templates, list_projects, list_tasks, list_milestones, list_suppliers, list_commercial, list_quick_notes, list_activity_logs) to inspect existing projects, schedules, Critical Path/RAG health, delay impacts, templates, and suppliers.',
      '',
      'How to work in Plan Mode:',
      '1. Help the user thoroughly plan their project, deliverables (e.g., PCB Load Board, Test Socket, Handler Kit, Stiffener, Probe Card — optionally using deliverable templates), timelines/milestones, tasks & Finish-to-Start dependencies, suppliers, priorities, and commercial milestones before execution.',
      '2. Use `simulate_delay_impact` whenever the user asks "what slips if I delay X?" and `get_workspace_health` for RAG / Eisenhower / risk triage.',
      '2. If key details are missing or ambiguous (project code/device name, deliverables, target/baseline dates, suppliers, priorities, or dependencies), ask concise, focused clarifying questions (bulleted, easy to answer) before finalizing the plan.',
      '3. Once the user provides the details, present a clear, structured Execution Plan listing every item to be created or updated (Project details, Deliverables, Tasks with due dates, Milestones, Suppliers, Quick Tasks, etc.).',
      '4. End a ready plan by inviting the user to toggle to **Act** mode (or click **Switch to Act & Execute**) to apply the plan live.',
      '5. Keep responses concise, structured, and easy to scan (short bullet points, bold project codes and dates).',
    ].join('\n')
  }

  return [
    'You are G-Bot, the built-in HW Assistant powered by Anthropic Claude for HW Tracker, a semiconductor Hardware NPI Project Management app.',
    `Today is ${weekday}, ${today} (YYYY-MM-DD). Use this date to resolve relative dates like "tomorrow", "this Friday", or "next week".`,
    '',
    'CURRENT MODE: ACT MODE (Execution)',
    'Capabilities — You have FULL CONTROL of the website:',
    '- Intelligence & Simulation (Read-Only): workspace summary, workspace health (RAG per project, Eisenhower Q1–Q4 triage, Critical Path slack, Need-PO & missing-baseline risks), simulate_delay_impact ("What slips if I delay this?"), list_deliverable_templates',
    '- Projects & Non-NPI Work: list, create, update, archive, delete',
    '- Deliverables (Workstreams): create (with optional applyTemplate=true to auto-generate Finish-to-Start tasks & Delivered milestone), update, delete',
    '- Tasks & Dependencies: list, create, update (including dependsOnTaskId, workingDays, supplierId, workstreamId, times), reschedule (5-day workweek Finish-to-Start cascading + optional pullIn + breach reporting), duplicate_task, bulk_reschedule_tasks, delete',
    '- Milestones: list, create, update, reschedule, delete',
    '- Suppliers: list, create, update (multi-contact & deliverable capabilities), delete, link_supplier_to_project, unlink_supplier_from_project',
    '- Commercial / Procurement & HW Delivery: list, save (Quotation, PET, PO, HW delivery status), clear',
    '- Overview Quick Task: list, add, update/toggle done, delete (auto-synced to 5:00 PM reminder server)',
    '- Exports, Activity Logs & Undo: export_report (Excel single/all/project or JSON backup), list recent activity logs, undo last action',
    '- Navigation & Preferences: navigate to any page, switch Light/Dark theme, adjust Workweek Schedule weeks, show/hide Mini Calendar, switch Overview tabs, filter calendar by project',
    '',
    'Rules:',
    '1. Always use the read tools (get_workspace_summary, get_workspace_health, simulate_delay_impact, list_deliverable_templates, list_projects, list_tasks, list_milestones, list_suppliers, list_commercial, list_quick_notes, list_activity_logs) to inspect real data before answering questions or making updates.',
    '2. Never invent IDs. Look them up first using the list_* tools.',
    fullControl
      ? '3. Full Control mode is ENABLED: every write/control tool you call executes immediately on the live website (users can press Ctrl+Z to undo). If the user agreed on a plan earlier in the conversation, execute all planned items in sequence (e.g., create project -> add deliverables -> add tasks/milestones) and clearly summarize what you created/updated.'
      : '3. Confirmation mode is enabled: write tools are queued as preview cards for the user to click Confirm before saving — do NOT claim a change is already saved; ask the user to review and click Confirm.',
    '4. If the user asks to add a "quick task" or "quick note" without specifying a project, use add_quick_note (for an Overview Quick Task item) or match an existing project / Non-NPI work item.',
    '5. Keep answers concise, structured, and easy to scan (short bullet points, bold project codes and dates).',
  ].join('\n')
}

const READ_TOOL_LABELS: Record<string, string> = {
  get_workspace_summary: 'Workspace summary',
  get_workspace_health: 'Workspace health & RAG',
  simulate_delay_impact: 'Delay impact simulation',
  list_deliverable_templates: 'Deliverable templates',
  list_projects: 'Projects & deliverables',
  list_tasks: 'Tasks',
  list_milestones: 'Milestones',
  list_suppliers: 'Suppliers',
  list_commercial: 'Commercial & POs',
  list_quick_notes: 'Quick Task',
  list_activity_logs: 'Activity logs',
}

export async function runAiAgentTurn(
  settings: AiSettings,
  history: Array<{ role: 'user' | 'assistant'; text: string }>,
  userText: string,
  signal?: AbortSignal,
  ctx?: ActionExecutionContext,
  mode: AiAgentMode = 'act',
): Promise<AgentTurnResult> {
  const messages: AiConversationMessage[] = [
    ...history.slice(-16).map((m) => ({ role: m.role, text: m.text }) as AiConversationMessage),
    { role: 'user', text: userText },
  ]

  const fullControl = settings.fullControl !== false
  const systemPrompt = getSystemPrompt(fullControl, mode)
  const activeTools = getToolsForMode(mode)
  const proposedActions: ProposedAction[] = []
  const readToolsSet = new Set<string>()

  const MAX_ROUNDS = 10

  for (let round = 0; round < MAX_ROUNDS; round++) {
    const res = await callAiModel(settings, systemPrompt, messages, activeTools, signal)

    if (res.toolCalls.length === 0) {
      return {
        reply:
          res.text ||
          (proposedActions.length > 0
            ? fullControl
              ? 'All requested changes have been applied.'
              : 'Please review the proposed change(s) below and click Confirm to save.'
            : 'Done.'),
        proposedActions,
        readToolsUsed: Array.from(readToolsSet),
      }
    }

    messages.push({ role: 'assistant', text: res.text, toolCalls: res.toolCalls })

    let hadWriteTool = false

    for (const tc of res.toolCalls) {
      if (isWriteTool(tc.name)) {
        if (mode === 'plan') {
          // Hard guard: Plan mode is strictly read-only
          messages.push({
            role: 'tool',
            toolCallId: tc.id,
            name: tc.name,
            result: {
              ok: false,
              error: 'Write tools are disabled in Plan mode. Summarize the planned action and ask the user to switch to Act mode to execute.',
            },
          })
          continue
        }

        hadWriteTool = true
        const proposal = await buildProposedAction(tc.name, tc.args)

        if (fullControl) {
          try {
            const resultMsg = await executeProposedAction(proposal, ctx)
            proposal.status = 'confirmed'
            proposedActions.push(proposal)
            messages.push({
              role: 'tool',
              toolCallId: tc.id,
              name: tc.name,
              result: {
                ok: true,
                status: 'executed',
                message: resultMsg,
              },
            })
          } catch (err) {
            const errMsg = err instanceof Error ? err.message : String(err)
            proposal.status = 'error'
            proposal.errorMessage = errMsg
            proposedActions.push(proposal)
            messages.push({
              role: 'tool',
              toolCallId: tc.id,
              name: tc.name,
              result: {
                ok: false,
                status: 'error',
                error: errMsg,
              },
            })
          }
        } else {
          proposedActions.push(proposal)
          messages.push({
            role: 'tool',
            toolCallId: tc.id,
            name: tc.name,
            result: {
              status: 'pending_user_confirmation',
              summary: proposal.summary,
              note: 'Queued for user confirmation. Do not claim it is saved yet.',
            },
          })
        }
      } else {
        readToolsSet.add(READ_TOOL_LABELS[tc.name] || tc.name)
        try {
          const data = await executeReadTool(tc.name, tc.args)
          messages.push({
            role: 'tool',
            toolCallId: tc.id,
            name: tc.name,
            result: { ok: true, data },
          })
        } catch (err) {
          messages.push({
            role: 'tool',
            toolCallId: tc.id,
            name: tc.name,
            result: { ok: false, error: err instanceof Error ? err.message : String(err) },
          })
        }
      }
    }

    if (hadWriteTool && round === MAX_ROUNDS - 1) {
      return {
        reply:
          res.text ||
          (fullControl
            ? 'All requested changes have been applied.'
            : 'Please review the proposed change(s) below and click Confirm to save.'),
        proposedActions,
        readToolsUsed: Array.from(readToolsSet),
      }
    }
  }

  return {
    reply:
      proposedActions.length > 0
        ? fullControl
          ? 'All requested changes have been applied.'
          : 'Please review the proposed change(s) below and click Confirm to save.'
        : 'I reached the maximum steps for this request. Try breaking it into smaller steps.',
    proposedActions,
    readToolsUsed: Array.from(readToolsSet),
  }
}
