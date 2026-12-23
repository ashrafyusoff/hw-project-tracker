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

export interface AgentTurnResult {
  reply: string
  proposedActions: ProposedAction[]
  readToolsUsed: string[]
}

function getSystemPrompt(fullControl: boolean): string {
  const today = todayStr()
  const weekday = new Date(`${today}T00:00:00`).toLocaleDateString('en-US', { weekday: 'long' })
  return [
    'You are G-Bot, the built-in HW Assistant powered by Anthropic Claude for HW Tracker, a semiconductor Hardware NPI Project Management app.',
    `Today is ${weekday}, ${today} (YYYY-MM-DD). Use this date to resolve relative dates like "tomorrow", "this Friday", or "next week".`,
    '',
    'Capabilities — You have FULL CONTROL of the website:',
    '- Projects & Non-NPI Work: list, create, update, archive, delete',
    '- Deliverables (Workstreams): create, update, delete',
    '- Tasks: list, create, update, reschedule, delete',
    '- Milestones: list, create, update, reschedule, delete',
    '- Suppliers: list, create, update, delete',
    '- Commercial / Procurement & HW Delivery Radar: list, save (Quotation, PET, PO, HW delivery status), clear',
    '- Overview Quick Pinboard Notes: list, add, update/toggle done, delete',
    '- Activity Logs & Undo: list recent activity logs, undo last action',
    '- Navigation & Preferences: navigate to any page, switch Light/Dark theme, adjust Workweek Schedule weeks, show/hide Mini Calendar, switch Overview tabs, filter calendar by project',
    '',
    'Rules:',
    '1. Always use the read tools (get_workspace_summary, list_projects, list_tasks, list_milestones, list_suppliers, list_commercial, list_quick_notes, list_activity_logs) to inspect real data before answering questions or making updates.',
    '2. Never invent IDs. Look them up first using the list_* tools.',
    fullControl
      ? '3. Full Control mode is ENABLED: every write/control tool you call executes immediately on the live website (users can press Ctrl+Z to undo). You can chain multiple tool calls in sequence (e.g. create a project, then add deliverables/tasks, then navigate to it). Clearly summarize what you changed.'
      : '3. Confirmation mode is enabled: write tools are queued as preview cards for the user to click Confirm before saving — do NOT claim a change is already saved; ask the user to review and click Confirm.',
    '4. If the user asks to add a "quick task" or "quick note" without specifying a project, use add_quick_note (for an Overview Quick Pinboard reminder) or match an existing project / Non-NPI work item.',
    '5. Keep answers concise, structured, and easy to scan (short bullet points, bold project codes and dates).',
  ].join('\n')
}

const READ_TOOL_LABELS: Record<string, string> = {
  get_workspace_summary: 'Workspace summary',
  list_projects: 'Projects & deliverables',
  list_tasks: 'Tasks',
  list_milestones: 'Milestones',
  list_suppliers: 'Suppliers',
  list_commercial: 'Commercial & POs',
  list_quick_notes: 'Quick Pinboard notes',
  list_activity_logs: 'Activity logs',
}

export async function runAiAgentTurn(
  settings: AiSettings,
  history: Array<{ role: 'user' | 'assistant'; text: string }>,
  userText: string,
  signal?: AbortSignal,
  ctx?: ActionExecutionContext,
): Promise<AgentTurnResult> {
  const messages: AiConversationMessage[] = [
    ...history.slice(-12).map((m) => ({ role: m.role, text: m.text }) as AiConversationMessage),
    { role: 'user', text: userText },
  ]

  const fullControl = settings.fullControl !== false
  const systemPrompt = getSystemPrompt(fullControl)
  const proposedActions: ProposedAction[] = []
  const readToolsSet = new Set<string>()

  const MAX_ROUNDS = 10

  for (let round = 0; round < MAX_ROUNDS; round++) {
    const res = await callAiModel(settings, systemPrompt, messages, AI_TOOLS, signal)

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
