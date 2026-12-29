import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { db } from '@/database/db'
import { resetAllData } from '@/services/backupService'
import { createProject, emptyProject } from '@/services/projectService'
import { getToolsForMode } from './aiAgent'
import { buildClaudeRequestBody, parseClaudeResponse } from './aiProvider'
import { DEFAULT_AI_SETTINGS, getEffectiveClaudeModel, isAiConfigured } from './aiSettings'
import { AI_TOOLS, buildProposedAction, executeProposedAction, executeReadTool, isWriteTool } from './aiTools'

describe('AI Assistant — Claude Provider & Full-Control Tool Engine', () => {
  beforeEach(async () => {
    await resetAllData()
  })

  it('formats and parses Anthropic Claude Messages API requests and tool calls', () => {
    const body = buildClaudeRequestBody(
      'claude-sonnet-4-6',
      'System prompt',
      [
        { role: 'user', text: 'List projects' },
        {
          role: 'assistant',
          text: 'Let me check your projects.',
          toolCalls: [{ id: 'toolu_1', name: 'list_projects', args: {} }],
        },
        { role: 'tool', toolCallId: 'toolu_1', name: 'list_projects', result: [{ code: 'HRS-001' }] },
      ],
      AI_TOOLS,
    )

    expect(body.model).toBe('claude-sonnet-4-6')
    expect(body.system).toBe('System prompt')
    expect(body.messages).toHaveLength(3)
    expect(body.messages[1].content).toEqual([
      { type: 'text', text: 'Let me check your projects.' },
      { type: 'tool_use', id: 'toolu_1', name: 'list_projects', input: {} },
    ])
    expect(body.messages[2].content).toEqual([
      { type: 'tool_result', tool_use_id: 'toolu_1', content: JSON.stringify([{ code: 'HRS-001' }]) },
    ])
    expect(body.tools).toHaveLength(AI_TOOLS.length)

    const parsed = parseClaudeResponse({
      content: [
        { type: 'text', text: 'Creating the task now.' },
        {
          type: 'tool_use',
          id: 'toolu_abc',
          name: 'create_task',
          input: { projectId: 'HRS-101', name: 'Verify PCB' },
        },
      ],
    })
    expect(parsed.text).toBe('Creating the task now.')
    expect(parsed.toolCalls).toEqual([
      {
        id: 'toolu_abc',
        name: 'create_task',
        args: { projectId: 'HRS-101', name: 'Verify PCB' },
      },
    ])
  })

  it('executes full-control CRUD across projects, deliverables, tasks, milestones, suppliers, commercial, and navigation', async () => {
    const projectId = await createProject({
      ...emptyProject(),
      code: 'HRS-2026-099',
      name: 'Alpha Test Board',
      hwType: 'FT',
      status: 'In Progress',
      priority: 'High',
    })

    // 1. Create a supplier
    const supAction = await buildProposedAction('create_supplier', {
      name: 'Acme PCB Corp',
      category: 'PCB',
      location: 'Malaysia',
    })
    await executeProposedAction(supAction)
    expect(await db.suppliers.count()).toBe(1)

    // 2. Create a deliverable linked to the supplier
    const wsAction = await buildProposedAction('create_deliverable', {
      projectId: 'HRS-2026-099',
      name: 'Load Board PCB',
      category: 'PCB',
      supplierId: 'Acme PCB Corp',
      targetDate: '2026-12-20',
    })
    await executeProposedAction(wsAction)
    expect(await db.workstreams.count()).toBe(1)

    // 3. Save commercial pipeline (Quotation + PO + HW Delivery Status)
    const commAction = await buildProposedAction('save_deliverable_commercial', {
      projectId: 'HRS-2026-099',
      workstreamId: 'Load Board PCB',
      quotationNumber: 'Q-2026-100',
      poNumber: 'PO-2026-500',
      deliveryStatus: 'Fabrication',
    })
    await executeProposedAction(commAction)
    const commList = (await executeReadTool('list_commercial', { projectId: 'HRS-2026-099' })) as Array<{
      quotationNumber: string
      poNumber: string
      deliveryStatus: string
    }>
    expect(commList).toHaveLength(1)
    expect(commList[0]).toMatchObject({
      quotationNumber: 'Q-2026-100',
      poNumber: 'PO-2026-500',
      deliveryStatus: 'Fabrication',
    })

    // 4. Create, update, reschedule, and delete a task
    const taskAction = await buildProposedAction('create_task', {
      projectId: 'HRS-2026-099',
      workstreamId: 'Load Board PCB',
      name: 'Review Gerber files',
      dueDate: '2026-12-18',
      priority: 'High',
    })
    await executeProposedAction(taskAction)
    const savedTask = (await db.tasks.toArray())[0]
    expect(savedTask.projectId).toBe(projectId)

    await executeProposedAction(
      await buildProposedAction('update_task', {
        taskId: savedTask.id,
        status: 'In Progress',
        progress: 50,
      }),
    )
    expect((await db.tasks.get(savedTask.id))?.status).toBe('In Progress')

    await executeProposedAction(
      await buildProposedAction('reschedule_task', {
        taskId: savedTask.id,
        newDueDate: '2026-12-22',
      }),
    )
    expect((await db.tasks.get(savedTask.id))?.dueDate).toBe('2026-12-22')

    await executeProposedAction(await buildProposedAction('delete_task', { taskId: savedTask.id }))
    expect(await db.tasks.count()).toBe(0)

    // 5. Create and delete a milestone
    await executeProposedAction(
      await buildProposedAction('create_milestone', {
        projectId: 'Alpha Test Board',
        name: 'Design Freeze',
        targetDate: '2026-12-15',
      }),
    )
    expect(await db.milestones.count()).toBe(1)

    // 6. Navigate to a page via context callback
    let navigatedTo = ''
    await executeProposedAction(
      await buildProposedAction('navigate_to_page', { page: 'project_detail', projectId: 'HRS-2026-099' }),
      { navigate: (p) => { navigatedTo = p } },
    )
    expect(navigatedTo).toBe(`/projects/${projectId}`)

    // 7. Update & archive project
    await executeProposedAction(
      await buildProposedAction('update_project', { projectId: 'HRS-2026-099', progress: 80 }),
    )
    expect((await db.projects.get(projectId))?.progress).toBe(80)

    await executeProposedAction(await buildProposedAction('archive_project', { projectId: 'HRS-2026-099' }))
    expect((await db.projects.get(projectId))?.isArchived).toBe(true)
  })

  it('resolves Claude API config across browser override, server .env key, and default model fallback', () => {
    const emptySettings = { ...DEFAULT_AI_SETTINGS, claudeApiKey: '' }

    // Neither browser nor server key configured
    expect(isAiConfigured(emptySettings, { hasServerKey: false, defaultModel: null }).ok).toBe(false)

    // Server .env key active when proxy enabled
    expect(isAiConfigured(emptySettings, { hasServerKey: true, defaultModel: 'claude-opus-4-6' })).toEqual({
      ok: true,
      source: 'server',
    })
    expect(getEffectiveClaudeModel(emptySettings, { hasServerKey: true, defaultModel: 'claude-opus-4-6' })).toBe(
      'claude-opus-4-6',
    )

    // Browser key overrides server .env key
    const browserSettings = {
      ...DEFAULT_AI_SETTINGS,
      claudeApiKey: 'sk-ant-test-key',
      claudeModel: 'claude-haiku-4-5',
    }
    expect(isAiConfigured(browserSettings, { hasServerKey: true, defaultModel: 'claude-opus-4-6' })).toEqual({
      ok: true,
      source: 'browser',
    })
    expect(getEffectiveClaudeModel(browserSettings, { hasServerKey: true, defaultModel: 'claude-opus-4-6' })).toBe(
      'claude-haiku-4-5',
    )
  })

  it('uses updated HW Delivery & Quick Task labels in AI action proposals', async () => {
    const tabAction = await buildProposedAction('set_app_preferences', { leftWidgetTab: 'radar' })
    expect(tabAction.fields).toContainEqual({ label: 'Overview Tab', value: 'HW Delivery' })

    const quickTabAction = await buildProposedAction('set_app_preferences', { leftWidgetTab: 'notes' })
    expect(quickTabAction.fields).toContainEqual({ label: 'Overview Tab', value: 'Quick Task' })

    const quickTaskAction = await buildProposedAction('add_quick_note', { text: 'Verify socket delivery' })
    expect(quickTaskAction.actionLabel).toBe('Add Quick Task')
    expect(quickTaskAction.summary).toBe('Add "Verify socket delivery" to Overview Quick Task')
  })

  it('restricts Plan mode strictly to read-only tools and enables all tools in Act mode', () => {
    const planTools = getToolsForMode('plan')
    const actTools = getToolsForMode('act')

    expect(planTools.length).toBeGreaterThan(0)
    expect(planTools.every((t) => !isWriteTool(t.name))).toBe(true)
    expect(actTools).toHaveLength(AI_TOOLS.length)
    expect(actTools.some((t) => isWriteTool(t.name))).toBe(true)
  })
})
