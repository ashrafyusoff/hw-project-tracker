import { todayStr } from '@/utils/helpers'
import { callAiModel, type AiConversationMessage } from './aiProvider'
import type { AiSettings } from './aiSettings'
import { AI_TOOLS, buildProposedAction, executeReadTool, isWriteTool, type ProposedAction } from './aiTools'

export interface AgentTurnResult {
  reply: string
  proposedActions: ProposedAction[]
  readToolsUsed: string[]
}

function getSystemPrompt(): string {
  const today = todayStr()
  const weekday = new Date(`${today}T00:00:00`).toLocaleDateString('en-US', { weekday: 'long' })
  return [
    'You are Bubu, the built-in HW Assistant for HW Tracker, a semiconductor Hardware NPI Project Management app.',
    `Today is ${weekday}, ${today} (YYYY-MM-DD). Use this date to resolve relative dates like "tomorrow", "this Friday", or "next week".`,
    '',
    'Rules:',
    '1. Always use the read tools (get_workspace_summary, list_projects, list_tasks, list_milestones, list_quick_notes) to inspect real data before answering questions or proposing updates.',
    '2. Never invent project IDs, task IDs, or milestone IDs. Look them up first using list_projects / list_tasks / list_milestones.',
    '3. For any database change (creating/updating tasks, milestones, projects, deliverables, or quick notes), call the appropriate write tool. All write tools are queued as preview cards for the user to confirm before saving — NEVER claim a change is already saved; instead tell the user to review and click Confirm.',
    '4. If the user asks to add a "quick task" or "quick note" without specifying a project, either propose add_quick_note (for an Overview Quick Pinboard reminder) OR check if there is an existing project / Non-NPI work item that fits and ask/propose clearly.',
    '5. Keep answers concise, structured, and easy to scan (short bullet points, bold project codes and dates).',
  ].join('\n')
}

const READ_TOOL_LABELS: Record<string, string> = {
  get_workspace_summary: 'Workspace summary',
  list_projects: 'Projects & deliverables',
  list_tasks: 'Tasks',
  list_milestones: 'Milestones',
  list_quick_notes: 'Quick Pinboard notes',
}

export async function runAiAgentTurn(
  settings: AiSettings,
  history: Array<{ role: 'user' | 'assistant'; text: string }>,
  userText: string,
  signal?: AbortSignal,
): Promise<AgentTurnResult> {
  const messages: AiConversationMessage[] = [
    ...history.slice(-12).map((m) => ({ role: m.role, text: m.text }) as AiConversationMessage),
    { role: 'user', text: userText },
  ]

  const systemPrompt = getSystemPrompt()
  const proposedActions: ProposedAction[] = []
  const readToolsSet = new Set<string>()

  const MAX_ROUNDS = 6

  for (let round = 0; round < MAX_ROUNDS; round++) {
    const res = await callAiModel(settings, systemPrompt, messages, AI_TOOLS, signal)

    if (res.toolCalls.length === 0) {
      return {
        reply: res.text || (proposedActions.length > 0 ? 'Please review the proposed change(s) below and click Confirm to save.' : 'Done.'),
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

    // If the model already included clear text along with write tools and no read tools remain,
    // let it finish one final summary round so both Gemini & Azure give a clean confirmation note.
    if (hadWriteTool && round === MAX_ROUNDS - 1) {
      return {
        reply: res.text || 'Please review the proposed change(s) below and click Confirm to save.',
        proposedActions,
        readToolsUsed: Array.from(readToolsSet),
      }
    }
  }

  return {
    reply:
      proposedActions.length > 0
        ? 'Please review the proposed change(s) below and click Confirm to save.'
        : 'I reached the maximum lookup steps for this request. Try asking a more specific question.',
    proposedActions,
    readToolsUsed: Array.from(readToolsSet),
  }
}
