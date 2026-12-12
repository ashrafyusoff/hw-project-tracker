import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { db } from '@/database/db'
import { resetAllData } from '@/services/backupService'
import { createProject, emptyProject } from '@/services/projectService'
import {
  buildAzureEndpointUrl,
  buildAzureRequestBody,
  buildGeminiRequestBody,
  parseAzureResponse,
  parseGeminiResponse,
} from './aiProvider'
import { DEFAULT_AI_SETTINGS } from './aiSettings'
import { AI_TOOLS, buildProposedAction, executeProposedAction, executeReadTool } from './aiTools'

describe('AI Assistant — Provider Adapters & Tool Engine', () => {
  beforeEach(async () => {
    await resetAllData()
  })

  it('formats and parses Google Gemini requests and tool calls (including thoughtSignature)', () => {
    const body = buildGeminiRequestBody(
      'System prompt',
      [
        { role: 'user', text: 'List projects' },
        {
          role: 'assistant',
          text: '',
          toolCalls: [{ id: 'c1', name: 'list_projects', args: {}, thoughtSignature: 'sig-123' }],
        },
        { role: 'tool', toolCallId: 'c1', name: 'list_projects', result: [{ code: 'HRS-001' }] },
      ],
      AI_TOOLS,
    )

    expect(body.contents).toHaveLength(3)
    expect(body.contents[1].parts[0]).toMatchObject({
      functionCall: { name: 'list_projects', args: {} },
      thoughtSignature: 'sig-123',
    })
    expect(body.contents[2].parts[0]).toMatchObject({
      functionResponse: { name: 'list_projects', response: { output: [{ code: 'HRS-001' }] } },
    })

    const parsed = parseGeminiResponse({
      candidates: [
        {
          content: {
            parts: [
              { text: 'Checking your projects…' },
              { functionCall: { name: 'create_task', args: { projectId: 'p1', name: 'Test' } }, thoughtSignature: 'sig-abc' },
            ],
          },
        },
      ],
    })
    expect(parsed.text).toBe('Checking your projects…')
    expect(parsed.toolCalls).toHaveLength(1)
    expect(parsed.toolCalls[0].name).toBe('create_task')
    expect(parsed.toolCalls[0].thoughtSignature).toBe('sig-abc')
  })

  it('formats and parses Microsoft Azure OpenAI endpoints, requests, and tool calls', () => {
    const url = buildAzureEndpointUrl({
      ...DEFAULT_AI_SETTINGS,
      provider: 'azure',
      azureEndpoint: 'https://contoso-ai.openai.azure.com/',
      azureDeployment: 'gpt-4o-mini',
      azureApiVersion: '2024-10-21',
    })
    expect(url).toBe(
      'https://contoso-ai.openai.azure.com/openai/deployments/gpt-4o-mini/chat/completions?api-version=2024-10-21',
    )

    const body = buildAzureRequestBody(
      'System prompt',
      [{ role: 'user', text: 'Summarize overdue tasks' }],
      AI_TOOLS,
    )
    expect(body.messages).toHaveLength(2)
    expect(body.tools).toHaveLength(AI_TOOLS.length)

    const parsed = parseAzureResponse({
      choices: [
        {
          message: {
            content: 'Here is a proposed task.',
            tool_calls: [
              {
                id: 'call_1',
                function: {
                  name: 'create_task',
                  arguments: JSON.stringify({ projectId: 'HRS-101', name: 'Verify PCB' }),
                },
              },
            ],
          },
        },
      ],
    })
    expect(parsed.text).toBe('Here is a proposed task.')
    expect(parsed.toolCalls).toHaveLength(1)
    expect(parsed.toolCalls[0]).toEqual({
      id: 'call_1',
      name: 'create_task',
      args: { projectId: 'HRS-101', name: 'Verify PCB' },
    })
  })

  it('queues write actions as previews without mutating DB until confirmed, and executes read tools accurately', async () => {
    const projectId = await createProject({
      ...emptyProject(),
      code: 'HRS-2026-099',
      name: 'Alpha Test Board',
      hwType: 'FT',
      status: 'In Progress',
      priority: 'High',
    })

    // 1. Propose creating a deliverable (must NOT write yet)
    const wsProposal = await buildProposedAction('create_deliverable', {
      projectId: 'HRS-2026-099',
      name: 'Load Board PCB',
      category: 'PCB',
      targetDate: '2026-12-20',
    })
    expect(wsProposal.actionLabel).toBe('Create Deliverable')
    expect(wsProposal.fields.some((f) => f.value.includes('HRS-2026-099'))).toBe(true)
    expect(await db.workstreams.count()).toBe(0)

    await executeProposedAction(wsProposal)
    expect(await db.workstreams.count()).toBe(1)

    // 2. Propose creating a task referencing project by code and deliverable by name
    const taskProposal = await buildProposedAction('create_task', {
      projectId: 'HRS-2026-099',
      workstreamId: 'Load Board PCB',
      name: 'Review Gerber files',
      dueDate: '2026-12-18',
      priority: 'High',
    })
    expect(await db.tasks.count()).toBe(0)
    await executeProposedAction(taskProposal)
    expect(await db.tasks.count()).toBe(1)

    const savedTask = (await db.tasks.toArray())[0]
    expect(savedTask.projectId).toBe(projectId)
    expect(savedTask.workstreamId).not.toBe('')
    expect(savedTask.name).toBe('Review Gerber files')

    // 3. Propose updating and rescheduling the task
    const updateProposal = await buildProposedAction('update_task', {
      taskId: savedTask.id,
      status: 'In Progress',
      progress: 50,
    })
    await executeProposedAction(updateProposal)
    expect((await db.tasks.get(savedTask.id))?.status).toBe('In Progress')

    const rescheduleProposal = await buildProposedAction('reschedule_task', {
      taskId: savedTask.id,
      newDueDate: '2026-12-22',
    })
    await executeProposedAction(rescheduleProposal)
    expect((await db.tasks.get(savedTask.id))?.dueDate).toBe('2026-12-22')

    // 4. Propose creating and updating a milestone
    const msProposal = await buildProposedAction('create_milestone', {
      projectId: 'Alpha Test Board',
      name: 'Design Freeze',
      targetDate: '2026-12-15',
    })
    expect(await db.milestones.count()).toBe(0)
    await executeProposedAction(msProposal)
    expect(await db.milestones.count()).toBe(1)

    // 5. Read tools reflect all confirmed records
    const summary = (await executeReadTool('get_workspace_summary', {})) as {
      counts: { activeNpiProjects: number; deliverables: number; totalTasks: number }
    }
    expect(summary.counts.activeNpiProjects).toBe(1)
    expect(summary.counts.deliverables).toBe(1)
    expect(summary.counts.totalTasks).toBe(1)

    const listedTasks = (await executeReadTool('list_tasks', { projectId: 'HRS-2026-099' })) as Array<{ name: string }>
    expect(listedTasks).toHaveLength(1)
    expect(listedTasks[0].name).toBe('Review Gerber files')
  })
})
