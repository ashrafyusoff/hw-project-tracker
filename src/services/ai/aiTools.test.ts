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
    const planNames = new Set(planTools.map((t) => t.name))

    expect(planTools.length).toBeGreaterThan(0)
    expect(planTools.every((t) => !isWriteTool(t.name))).toBe(true)
    expect(planNames.has('simulate_delay_impact')).toBe(true)
    expect(planNames.has('get_workspace_health')).toBe(true)
    expect(planNames.has('list_deliverable_templates')).toBe(true)
    expect(planNames.has('bulk_reschedule_tasks')).toBe(false)
    expect(planNames.has('duplicate_task')).toBe(false)
    expect(planNames.has('link_supplier_to_project')).toBe(false)
    expect(planNames.has('export_report')).toBe(false)
    expect(actTools).toHaveLength(AI_TOOLS.length)
    expect(actTools.some((t) => isWriteTool(t.name))).toBe(true)
  })

  it('lists deliverable templates and auto-generates tasks + milestone when create_deliverable uses applyTemplate', async () => {
    await createProject({
      ...emptyProject(),
      code: 'HRS-2026-201',
      name: 'Socket NPI',
      hwType: 'FT',
      status: 'In Progress',
      priority: 'High',
      startDate: '2026-06-01',
      baselineDate: '2026-10-30',
    })

    const templates = (await executeReadTool('list_deliverable_templates', {})) as Array<{
      name: string
      category: string
      stepCount: number
    }>
    expect(templates.length).toBeGreaterThanOrEqual(6)
    expect(templates.some((t) => t.category === 'Socket')).toBe(true)

    const msg = await executeProposedAction(
      await buildProposedAction('create_deliverable', {
        projectId: 'HRS-2026-201',
        name: 'Test Socket',
        category: 'Socket',
        startDate: '2026-06-01',
        applyTemplate: true,
      }),
    )
    expect(msg).toContain('auto-generated')
    const tasks = await db.tasks.toArray()
    const milestones = await db.milestones.toArray()
    expect(tasks.length).toBe(5) // Quotation, PET, PO, Fab, Shipment
    expect(milestones.length).toBe(1) // Delivered milestone
    expect(milestones[0].dependsOnTaskId).toBeTruthy()
  })

  it('simulates delay impact without mutating DB and executes dependency-aware reschedule_task, duplicate_task, and bulk_reschedule_tasks', async () => {
    await createProject({
      ...emptyProject(),
      code: 'HRS-2026-202',
      name: 'PCB Cascade Test',
      hwType: 'FT',
      status: 'In Progress',
      priority: 'Critical',
      startDate: '2026-06-01',
      baselineDate: '2026-06-12',
    })

    // Create two chained tasks: Schematic (Mon Jun 1 - Fri Jun 5, 5wd) -> Layout (Mon Jun 8 - Fri Jun 12, 5wd)
    await executeProposedAction(
      await buildProposedAction('create_task', {
        projectId: 'HRS-2026-202',
        name: 'Schematic',
        startDate: '2026-06-01',
        dueDate: '2026-06-05',
        workingDays: 5,
        priority: 'High',
      }),
    )
    const t1 = (await db.tasks.toArray())[0]

    await executeProposedAction(
      await buildProposedAction('create_task', {
        projectId: 'HRS-2026-202',
        name: 'Layout',
        dependsOnTaskId: t1.id,
        workingDays: 5,
        priority: 'Critical',
      }),
    )
    const allAfterCreate = await db.tasks.toArray()
    const t2 = allAfterCreate.find((t) => t.name === 'Layout')!
    expect(t2.dependsOnTaskId).toBe(t1.id)
    expect(t2.startDate).toBe('2026-06-08')
    expect(t2.dueDate).toBe('2026-06-12')

    // list_tasks exposes dependsOnTaskId and workingDays
    const listed = (await executeReadTool('list_tasks', { projectId: 'HRS-2026-202' })) as Array<{
      id: string
      dependsOnTaskId: string
      workingDays: number
    }>
    expect(listed.find((t) => t.id === t2.id)?.dependsOnTaskId).toBe(t1.id)
    expect(listed.find((t) => t.id === t2.id)?.workingDays).toBe(5)

    // Simulate delaying Schematic by 3 working days (Jun 5 -> Wed Jun 10) — should NOT mutate DB
    const sim = (await executeReadTool('simulate_delay_impact', {
      taskId: t1.id,
      newDueDate: '2026-06-10',
    })) as {
      simulated: boolean
      mutated: boolean
      cascadedTasks: Array<{ taskId: string; newDueDate: string }>
      breaches: Array<{ kind: string; slipWorkingDays: number }>
    }
    expect(sim.simulated).toBe(true)
    expect(sim.mutated).toBe(false)
    expect(sim.cascadedTasks).toHaveLength(1)
    expect(sim.cascadedTasks[0].taskId).toBe(t2.id)
    expect(sim.cascadedTasks[0].newDueDate).toBe('2026-06-17')
    expect(sim.breaches.length).toBeGreaterThan(0)
    // Confirm DB was untouched
    expect((await db.tasks.get(t1.id))?.dueDate).toBe('2026-06-05')
    expect((await db.tasks.get(t2.id))?.dueDate).toBe('2026-06-12')

    // Now execute reschedule_task — should cascade and report breaches
    const resMsg = await executeProposedAction(
      await buildProposedAction('reschedule_task', {
        taskId: t1.id,
        newDueDate: '2026-06-10',
      }),
    )
    expect(resMsg).toContain('cascaded 1 task(s)')
    expect(resMsg).toContain('WARNING breaches')
    expect((await db.tasks.get(t2.id))?.dueDate).toBe('2026-06-17')

    // Pull-in reschedule_task back to Jun 5 with pullIn: true
    await executeProposedAction(
      await buildProposedAction('reschedule_task', {
        taskId: t1.id,
        newDueDate: '2026-06-05',
        pullIn: true,
      }),
    )
    expect((await db.tasks.get(t2.id))?.dueDate).toBe('2026-06-12')

    // duplicate_task copies to new date with dependsOnTaskId cleared
    await executeProposedAction(
      await buildProposedAction('duplicate_task', {
        taskId: t2.id,
        newDueDate: '2026-06-19',
      }),
    )
    const copy = (await db.tasks.toArray()).find((t) => t.name === 'Layout (Copy)')
    expect(copy).toBeDefined()
    expect(copy?.dueDate).toBe('2026-06-19')
    expect(copy?.dependsOnTaskId).toBe('')

    // bulk_reschedule_tasks shifts by working days
    const bulkMsg = await executeProposedAction(
      await buildProposedAction('bulk_reschedule_tasks', {
        taskIds: JSON.stringify([copy!.id]),
        shiftWorkingDays: 2,
      }),
    )
    expect(bulkMsg).toContain('Bulk rescheduled 1 task(s)')
    expect((await db.tasks.get(copy!.id))?.dueDate).toBe('2026-06-23')
  })

  it('computes workspace health (RAG, Eisenhower Q1-Q4, overdue critical, missing baseline, Need PO) and supports multi-contact supplier linking', async () => {
    const p1Id = await createProject({
      ...emptyProject(),
      code: 'HRS-2026-301',
      name: 'At-Risk Project',
      hwType: 'FT',
      status: 'In Progress',
      priority: 'Critical',
      startDate: '2025-01-01',
      baselineDate: '2025-02-01',
    })
    await createProject({
      ...emptyProject(),
      code: 'HRS-2026-302',
      name: 'No Baseline Project',
      hwType: 'WT',
      status: 'Planning',
      priority: 'Medium',
      startDate: '2026-01-01',
      baselineDate: '',
    })

    // Multi-contact supplier + link/unlink to project
    await executeProposedAction(
      await buildProposedAction('create_supplier', {
        name: 'Global Probe Tech',
        category: 'Probe Card',
        location: 'Taiwan',
        contacts: JSON.stringify([
          { contactPerson: 'Alice Chen', role: 'Sales', email: 'alice@gpt.com', phone: '111' },
          { contactPerson: 'Bob Lin', role: 'FAE', email: 'bob@gpt.com', phone: '222' },
        ]),
        deliverables: 'Probe Card, PCB',
      }),
    )
    await executeProposedAction(
      await buildProposedAction('link_supplier_to_project', {
        projectId: 'HRS-2026-301',
        supplierId: 'Global Probe Tech',
      }),
    )
    const sups = (await executeReadTool('list_suppliers', { search: 'Global Probe' })) as Array<{
      contacts: Array<{ contactPerson: string }>
      deliverables: string[]
      linkedProjectIds: string[]
    }>
    expect(sups).toHaveLength(1)
    expect(sups[0].contacts).toHaveLength(2)
    expect(sups[0].deliverables).toEqual(['Probe Card', 'PCB'])
    expect(sups[0].linkedProjectIds).toContain(p1Id)

    await executeProposedAction(
      await buildProposedAction('unlink_supplier_from_project', {
        projectId: 'HRS-2026-301',
        supplierId: 'Global Probe Tech',
      }),
    )
    expect(await db.projectSuppliers.count()).toBe(0)

    // Deliverable without PO + overdue critical task
    await executeProposedAction(
      await buildProposedAction('create_deliverable', {
        projectId: 'HRS-2026-301',
        name: 'FT Load Board',
        category: 'PCB',
      }),
    )
    await executeProposedAction(
      await buildProposedAction('create_task', {
        projectId: 'HRS-2026-301',
        name: 'Overdue Critical Fab',
        startDate: '2025-01-10',
        dueDate: '2025-01-20',
        priority: 'Critical',
        status: 'In Progress',
      }),
    )

    const health = (await executeReadTool('get_workspace_health', {})) as {
      ragCounts: { red: number; amber: number; green: number }
      projectHealth: Array<{ code: string; rag: string }>
      eisenhowerSummary: { q1DoNow: { count: number } }
      overdueCriticalTasks: Array<{ name: string }>
      missingBaselineProjects: Array<{ code: string }>
      needPoDeliverables: Array<{ deliverable: string }>
    }

    expect(health.ragCounts.red).toBeGreaterThanOrEqual(1)
    expect(health.projectHealth.find((p) => p.code === 'HRS-2026-301')?.rag).toBe('Red')
    expect(health.projectHealth.find((p) => p.code === 'HRS-2026-302')?.rag).toBe('Amber')
    expect(health.overdueCriticalTasks.some((t) => t.name === 'Overdue Critical Fab')).toBe(true)
    expect(health.eisenhowerSummary.q1DoNow.count).toBeGreaterThanOrEqual(1)
    expect(health.missingBaselineProjects.some((p) => p.code === 'HRS-2026-302')).toBe(true)
    expect(health.needPoDeliverables.some((d) => d.deliverable === 'FT Load Board')).toBe(true)
  })
})
