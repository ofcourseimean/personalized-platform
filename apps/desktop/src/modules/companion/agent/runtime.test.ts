import { describe, expect, it } from 'vitest'
import { createSeedLibrary } from '../../../domain/seed'
import { createAgentApplicationServices } from './applicationServices'
import { buildAgentAccess, buildAgentContext } from './context'
import { AgentPermissionEngine } from './permission'
import { AgentRuntimeError, DEFAULT_MAX_TOOL_STEPS, runAgent } from './runtime'
import { AgentToolRegistry } from './toolRegistry'
import { createCompanionToolRegistry } from './tools'
import type { AgentModelProvider, AgentModelRequest, AgentModelResponse } from './types'

class ScriptedProvider implements AgentModelProvider {
  readonly id = 'scripted'
  readonly requests: AgentModelRequest[] = []
  private readonly responses: AgentModelResponse[]
  constructor(responses: AgentModelResponse[]) { this.responses = responses }
  async testConnection() { return 'ok' }
  async generate(request: AgentModelRequest) {
    this.requests.push(request)
    const response = this.responses.shift()
    if (!response) throw new Error('SCRIPT_EXHAUSTED')
    return response
  }
}

function fixture(records = true) {
  const data = createSeedLibrary()
  data.companion.permissions.fullAccess = false
  const work = data.works[0]
  data.companion.permissions.workIds = [work.id]
  data.companion.permissions.records = records
  const access = buildAgentAccess(data, [])
  return {
    data,
    access,
    context: buildAgentContext(data, access),
    services: createAgentApplicationServices(data, access),
    permissions: new AgentPermissionEngine({ policy: { autoAllow: ['read'] }, resourcePermissions: data.companion.permissions, access }),
  }
}

describe('agent tool registry', () => {
  it('registers and looks up tools without exposing handlers in definitions', () => {
    const registry = createCompanionToolRegistry()
    expect(registry.lookup('character.search')?.definition.risk).toBe('read_only')
    expect(registry.lookup('place.search')?.definition.scope).toBe('records')
    expect(registry.lookup('timeline.search')?.definition.scope).toBe('records')
    expect(registry.lookup('todo.update')?.definition.capability).toBe('modify')
    expect(registry.lookup('calendar.update_event')?.definition.risk).toBe('medium')
    expect(registry.lookup('chapter.append')?.definition.scope).toBe('chapters')
    expect(registry.lookup('record.update')?.definition.scope).toBe('records')
    expect(registry.lookup('course.create')?.definition.capability).toBe('create')
    expect(registry.definitions().length).toBeGreaterThanOrEqual(40)
    expect(registry.lookup('diary.search')?.definition.scope).toBe('diary')
    expect(registry.lookup('mood.get_summary')?.definition.scope).toBe('mood')
    expect(registry.lookup('app.open')?.definition.capability).toBe('presentation')
    expect(registry.lookup('web.search')?.definition).toMatchObject({ capability: 'external', scope: 'web' })
    expect(registry.lookup('asset.list')?.definition.scope).toBe('assets')
    expect(registry.lookup('experience.list')?.definition.scope).toBe('experiences')
    expect(() => registry.register(registry.lookup('character.search')!)).toThrow('already registered')
  })

  it('validates arguments before execution', async () => {
    const current = fixture()
    const result = await createCompanionToolRegistry().execute({ id: '1', name: 'chapter.search', arguments: {} }, current.services)
    expect(result).toEqual({ success: false, error: { code: 'InvalidArguments', message: expect.any(String) } })
  })

  it('executes registered tools and normalizes handler failures', async () => {
    const current = fixture()
    const success = await createCompanionToolRegistry().execute({ id: '1', name: 'character.search', arguments: { query: '外婆' } }, current.services)
    expect(success.success && (success.data as { name: string }[])[0].name).toBe('外婆')
    const registry = new AgentToolRegistry().register({
      definition: { name: 'test.fail', description: 'fail', inputSchema: { type: 'object', properties: {}, additionalProperties: false }, capability: 'read', risk: 'read_only', scope: 'none' },
      execute: () => { throw new Error('boom') },
    })
    await expect(registry.execute({ id: '2', name: 'test.fail', arguments: {} }, current.services)).resolves.toMatchObject({ success: false, error: { code: 'ExecutionFailed' } })
    await expect(registry.execute({ id: '3', name: 'missing', arguments: {} }, current.services)).resolves.toMatchObject({ success: false, error: { code: 'ToolNotFound' } })
  })

  it('validates and creates a persistent multi-step task', async () => {
    const current = fixture()
    let created: unknown
    const services = createAgentApplicationServices(current.data, current.access, { createTask: (task) => { created = task; return task } })
    const result = await createCompanionToolRegistry().execute({
      id: 'task-1',
      name: 'task.create',
      arguments: {
        title: '介绍一隅',
        goal: '生成带小鱼旁白的程序介绍视频',
        steps: [
          { title: '开始录屏', action: 'screen.record_start', source: 'desktop', fps: 30 },
          { title: '介绍首页', action: 'speech.say', text: '你好，我是小鱼。' },
          { title: '结束录屏', action: 'screen.record_stop', arguments: { recordingId: '{{steps.0.id}}' } },
          { title: '读取待办', action: 'tool.call', toolName: 'todo.list', arguments: {} },
        ],
      },
    }, services)
    expect(result).toMatchObject({ success: true })
    expect(created).toMatchObject({ title: '介绍一隅', status: 'queued', steps: [{ action: 'screen.record_start', fps: 30 }, { action: 'speech.say' }, { action: 'screen.record_stop' }, { action: 'tool.call', toolName: 'todo.list' }] })
  })

  it('reads personal modules only after their resource scope is granted', async () => {
    const current = fixture()
    current.data.planner.diaryEntries.push({ date: '2026-09-23', title: '今天', content: '完成了统一 Agent 接入', updatedAt: new Date().toISOString() })
    const locked = current.permissions.check(createCompanionToolRegistry().lookup('diary.search')!.definition, { query: 'Agent' })
    expect(locked.allowed).toBe(false)
    current.data.companion.permissions.diary = true
    const access = buildAgentAccess(current.data, [])
    const services = createAgentApplicationServices(current.data, access)
    const allowed = new AgentPermissionEngine({ policy: { autoAllow: ['read'] }, resourcePermissions: current.data.companion.permissions, access })
    expect(allowed.check(createCompanionToolRegistry().lookup('diary.search')!.definition, { query: 'Agent' }).allowed).toBe(true)
    await expect(createCompanionToolRegistry().execute({ id: 'diary-1', name: 'diary.search', arguments: { query: 'Agent' } }, services)).resolves.toMatchObject({ success: true, data: [{ date: '2026-09-23' }] })
  })

  it('covers every in-app data scope with full access while preserving encrypted-work and confirmation boundaries', () => {
    const current = fixture()
    current.data.companion.permissions.fullAccess = true
    const access = buildAgentAccess(current.data, [])
    const permissions = new AgentPermissionEngine({ policy: { autoAllow: ['read', 'presentation'] }, resourcePermissions: current.data.companion.permissions, access })
    const registry = createCompanionToolRegistry()
    for (const name of ['diary.search', 'experience.list', 'asset.list', 'web.search']) {
      expect(permissions.check(registry.lookup(name)!.definition, name === 'web.search' ? { query: '公开信息' } : {}).allowed).toBe(true)
    }
    expect(permissions.check(registry.lookup('experience.save')!.definition, { title: '作品', category: 'novel' })).toMatchObject({ allowed: false, requiresConfirmation: true })
    current.data.works[0].encrypted = true
    current.data.works[0].locked = true
    expect(buildAgentAccess(current.data, []).activeWorkAllowed).toBe(false)
  })

  it('allows controlled web search only after the internet permission is enabled', () => {
    const current = fixture()
    const tool = createCompanionToolRegistry().lookup('web.search')!.definition
    expect(current.permissions.check(tool, { query: '北京天气' }).allowed).toBe(false)
    current.data.companion.permissions.internet = true
    const access = buildAgentAccess(current.data, [])
    const permissions = new AgentPermissionEngine({ policy: { autoAllow: ['read'] }, resourcePermissions: current.data.companion.permissions, access })
    expect(permissions.check(tool, { query: '北京天气' }).allowed).toBe(true)
  })

  it('keeps computer tools behind the master switch, scoped grants and destructive confirmation', () => {
    const current = fixture()
    const registry = createCompanionToolRegistry()
    const screen = registry.lookup('screen.capture')!.definition
    const readFile = registry.lookup('file.read_text')!.definition
    const deleteFile = registry.lookup('file.delete')!.definition
    const disabled = new AgentPermissionEngine({
      policy: { autoAllow: ['read'] },
      resourcePermissions: current.data.companion.permissions,
      computer: current.data.companion.computer,
      access: current.access,
    })
    expect(disabled.check(screen, { source: 'desktop' }).allowed).toBe(false)

    current.data.companion.computer.enabled = true
    current.data.companion.computer.grants.push({
      id: 'grant-1',
      capability: 'file_read',
      targetKind: 'directory',
      target: 'D:/coding',
      mode: 'allow',
      createdAt: new Date().toISOString(),
    })
    const enabled = new AgentPermissionEngine({
      policy: { autoAllow: ['read'] },
      resourcePermissions: current.data.companion.permissions,
      computer: current.data.companion.computer,
      access: current.access,
    })
    expect(enabled.check(screen, { source: 'desktop' }).allowed).toBe(true)
    expect(enabled.check(readFile, { path: 'D:/coding/yiyu/README.md' }).allowed).toBe(true)
    expect(enabled.check(readFile, { path: 'D:/private/note.txt' }).requiresConfirmation).toBe(true)
    expect(enabled.check(deleteFile, { path: 'D:/coding/old.txt' })).toMatchObject({ allowed: false, requiresConfirmation: true })
  })
  it('keeps visual-state selection inside the typed low-risk tool boundary', async () => {
    const current = fixture()
    let selected = 'idle'
    const registry = createCompanionToolRegistry((state) => { selected = state })
    expect(registry.lookup('companion.set_state')?.definition).toMatchObject({ capability: 'presentation', risk: 'low' })
    await expect(registry.execute({ id: 'state-1', name: 'companion.set_state', arguments: { state: 'nodding' } }, current.services)).resolves.toMatchObject({ success: true })
    expect(selected).toBe('nodding')
    await expect(registry.execute({ id: 'state-2', name: 'companion.set_state', arguments: { state: 'unknown' } }, current.services)).resolves.toMatchObject({ success: false, error: { code: 'InvalidArguments' } })
  })
})

describe('agent runtime', () => {
  it('caps the default agent loop at eight tool calls', () => { expect(DEFAULT_MAX_TOOL_STEPS).toBe(8) })
  it('returns direct model text without invoking a tool', async () => {
    const current = fixture()
    const provider = new ScriptedProvider([{ type: 'text', text: '我在这里。' }])
    const result = await runAgent({ message: '你好', history: [], provider, registry: createCompanionToolRegistry(), ...current })
    expect(result.text).toBe('我在这里。')
    expect(result.audit).toHaveLength(0)
  })
  it('reports configured task narration truthfully to the model', async () => {
    const current = fixture()
    current.context.runtimeCapabilities = { ttsConfigured: true }
    const provider = new ScriptedProvider([{ type: 'text', text: '语音已经配置。' }])
    await runAgent({ message: '语音状态', history: [], provider, registry: createCompanionToolRegistry(), ...current })
    const system = provider.requests[0].messages.find((message) => message.role === 'system')?.content
    expect(system).toContain('TTS 已在应用中配置')
    expect(system).toContain('不得声称没有语音播放能力')
  })

  it('routes an explicit domain open through the real tool chain before asking the model to respond', async () => {
    const current = fixture()
    current.data.companion.computer.enabled = true
    const access = buildAgentAccess(current.data, [])
    const opened: { action?: string; target?: unknown } = {}
    const services = createAgentApplicationServices(current.data, access, {
      computer: { execute: async (request) => {
        opened.action = request.action
        opened.target = request.params?.target
        return { opened: true, target: request.params?.target, status: 'submitted_to_default_handler' }
      } },
    })
    const permissions = new AgentPermissionEngine({
      policy: { autoAllow: ['read'] },
      resourcePermissions: current.data.companion.permissions,
      computer: current.data.companion.computer,
      access,
    })
    const provider = new ScriptedProvider([{ type: 'text', text: '已交给 Windows 默认浏览器打开。' }])
    const result = await runAgent({ message: '打开 bilibili.com', history: [], provider, registry: createCompanionToolRegistry(), services, permissions, context: buildAgentContext(current.data, access) })
    expect(opened).toEqual({ action: 'app_open', target: 'https://bilibili.com' })
    expect(provider.requests).toHaveLength(1)
    expect(provider.requests[0].messages.at(-1)).toMatchObject({ role: 'tool', toolName: 'system.open' })
    expect(result.audit[0]).toMatchObject({ toolName: 'system.open', resultStatus: 'success' })
  })
  it('corrects a model that talks instead of using a tool for an explicit action', async () => {
    const current = fixture()
    current.data.companion.permissions.writeActions = true
    current.data.companion.permissions.todos = true
    current.data.companion.permissions.writePolicy = 'balanced'
    let created = ''
    current.services.createTodo = (title) => { created = title; return { created: true } }
    const provider = new ScriptedProvider([
      { type: 'text', text: '你可以去待办页面手动创建。' },
      { type: 'tool_call', call: { id: 'retry-write-1', name: 'todo.create', arguments: { title: '今晚散步' } } },
      { type: 'text', text: '已经创建“今晚散步”。' },
    ])
    const result = await runAgent({ message: '帮我创建一个今晚散步的待办', history: [], provider, registry: createCompanionToolRegistry(), ...current })
    expect(created).toBe('今晚散步')
    expect(provider.requests).toHaveLength(3)
    expect(provider.requests[1].messages.some((message) => message.role === 'system' && message.content.includes('上一响应没有调用工具'))).toBe(true)
    expect(result.audit[0]).toMatchObject({ toolName: 'todo.create', resultStatus: 'success' })
  })

  it('retries an explicit action only once and then returns a clarification', async () => {
    const current = fixture()
    const deltas: string[] = []
    const provider = new ScriptedProvider([
      { type: 'text', text: '我不能直接操作。' },
      { type: 'text', text: '你希望修改哪一条待办？' },
    ])
    const result = await runAgent({
      message: '帮我修改待办', history: [], provider, registry: createCompanionToolRegistry(), onTextDelta: (delta) => deltas.push(delta), ...current,
    })
    expect(provider.requests).toHaveLength(2)
    expect(result.text).toBe('你希望修改哪一条待办？')
    expect(deltas).toEqual(['你希望修改哪一条待办？'])
  })
  it('runs model to tool to result to model and records append-only events', async () => {
    const current = fixture()
    const provider = new ScriptedProvider([
      { type: 'tool_call', call: { id: 'call-1', name: 'character.search', arguments: { query: '外婆' } } },
      { type: 'text', text: JSON.stringify({version:1,blocks:[{type:'paragraph',text:'你写过外婆。'}]}) },
    ])
    const result = await runAgent({ message: '我写过外婆吗？', history: [], provider, registry: createCompanionToolRegistry(), ...current })
    expect(result.text).toContain('你写过外婆。')
    expect(result.text).toBe('你写过外婆。')
    expect(provider.requests[1].messages.findLast(message => message.role === 'tool')).toMatchObject({ role: 'tool', toolName: 'character.search' })
    expect(result.session.events.map((event) => event.type)).toEqual(['context', 'user', 'tool_call', 'tool_result', 'assistant'])
    expect(result.audit[0]).toMatchObject({ permissionDecision: 'allowed', resultStatus: 'success', toolName: 'character.search' })
  })

  it('resets provisional streamed text when the same model step becomes a tool call', async () => {
    const current = fixture()
    const events: string[] = []
    let step = 0
    const provider: AgentModelProvider = {
      id: 'streaming-tool-fixture',
      async testConnection() { return 'ok' },
      async generate(_request, options) {
        step += 1
        if (step === 1) {
          options?.onTextDelta?.('我先凭印象回答。')
          return { type: 'tool_call', call: { id: 'call-stream-1', name: 'character.search', arguments: { query: '外婆' } } }
        }
        options?.onTextDelta?.('查到你确实写过外婆。')
        return { type: 'text', text: JSON.stringify({version:1,blocks:[{type:'paragraph',text:'查到你确实写过外婆。'}]}) }
      },
    }
    const result = await runAgent({
      message: '我写过外婆吗？', history: [], provider, registry: createCompanionToolRegistry(),
      onTextDelta: (delta) => events.push(`delta:${delta}`), onTextReset: () => events.push('reset'), ...current,
    })
    expect(result.text).toContain('查到你确实写过外婆。')
    expect(events).toEqual(['delta:我先凭印象回答。', 'reset'])
  })
  it('returns permission denial to the model without running the tool', async () => {
    const current = fixture(false)
    const provider = new ScriptedProvider([
      { type: 'tool_call', call: { id: 'call-1', name: 'character.search', arguments: { query: '外婆' } } },
      { type: 'text', text: JSON.stringify({ version: 1, blocks: [{ type: 'paragraph', text: '人物资料尚未授权。' }] }) },
    ])
    const result = await runAgent({ message: '查人物', history: [], provider, registry: createCompanionToolRegistry(), ...current })
    expect(result.text).toContain('人物资料未授权')
    expect(result.text).toContain('无法确认查询结论')
    expect(result.audit[0]).toMatchObject({ permissionDecision: 'denied', errorCode: 'PermissionDenied' })
    expect(provider.requests[1].messages.findLast(message => message.role === 'tool')?.content).toContain('PermissionDenied')
  })

  it('executes an enabled write tool only after explicit confirmation', async () => {
    const current = fixture()
    current.data.companion.permissions.writeActions = true
    current.data.companion.permissions.todos = true
    current.data.companion.permissions.writePolicy = 'always_ask'
    let created = ''
    current.services.createTodo = (title) => { created = title; return { created: true } }
    const provider = new ScriptedProvider([
      { type: 'tool_call', call: { id: 'write-1', name: 'todo.create', arguments: { title: '今晚散步' } } },
      { type: 'text', text: '已经为你创建了待办。' },
    ])
    let requested = ''
    const result = await runAgent({
      message: '帮我加一个今晚散步的待办',
      history: [],
      provider,
      registry: createCompanionToolRegistry(),
      requestPermission: async ({ tool }) => { requested = tool.name; return true },
      ...current,
    })
    expect(requested).toBe('todo.create')
    expect(created).toBe('今晚散步')
    expect(result.audit[0]).toMatchObject({ permissionDecision: 'allowed', resultStatus: 'success' })
  })

  it('does not ask for confirmation when write access is disabled', async () => {
    const current = fixture()
    const provider = new ScriptedProvider([
      { type: 'tool_call', call: { id: 'write-2', name: 'todo.create', arguments: { title: '不应创建' } } },
      { type: 'text', text: '写入权限尚未开启。' },
    ])
    let confirmationRequested = false
    const result = await runAgent({
      message: '创建待办',
      history: [],
      provider,
      registry: createCompanionToolRegistry(),
      requestPermission: async () => { confirmationRequested = true; return true },
      ...current,
    })
    expect(confirmationRequested).toBe(false)
    expect(result.audit[0]).toMatchObject({ permissionDecision: 'denied', errorCode: 'PermissionDenied' })
  })

  it('asks for short spoken answers when the turn came from the microphone', async () => {
    const current = fixture()
    const provider = new ScriptedProvider([{ type: 'text', text: '简短回答。' }])
    await runAgent({ message: '今天怎么样', history: [], provider, registry: createCompanionToolRegistry(), responseMode: 'voice', voiceReplyLength: 'short', ...current })
    expect(provider.requests[0].messages.find((message) => message.role === 'system')?.content).toContain('2 至 4 句')
  })

  it('lets the model recover from invalid arguments', async () => {
    const current = fixture()
    const provider = new ScriptedProvider([
      { type: 'tool_call', call: { id: 'call-1', name: 'chapter.search', arguments: {} } },
      { type: 'text', text: '查询参数无效，请换一种问法。' },
    ])
    const result = await runAgent({ message: '搜索', history: [], provider, registry: createCompanionToolRegistry(), ...current })
    expect(result.text).toContain('参数无效')
    expect(result.audit[0].errorCode).toBe('InvalidArguments')
  })
  it('retries one malformed Tool argument response before creating a recording task', async () => {
    const current = fixture()
    current.data.companion.permissions.writeActions = true
    let created: unknown
    const services = createAgentApplicationServices(current.data, current.access, {
      createTask: (task) => { created = task; return task },
    })
    const permissions = new AgentPermissionEngine({
      policy: { autoAllow: ['read'] },
      resourcePermissions: current.data.companion.permissions,
      access: current.access,
    })
    const requests: AgentModelRequest[] = []
    let attempt = 0
    const provider: AgentModelProvider = {
      id: 'malformed-then-valid',
      testConnection: async () => 'ok',
      generate: async (request) => {
        requests.push(request)
        attempt += 1
        if (attempt === 1) throw new Error('MODEL_TOOL_ARGUMENTS_INVALID:模型返回了无法解析的 Tool 参数')
        if (attempt === 2) {
          return {
            type: 'tool_call',
            call: {
              id: 'task-retry',
              name: 'task.create',
              arguments: {
                title: '小鱼自我介绍',
                goal: '录制自我介绍视频',
                steps: [
                  { title: '开始录屏', action: 'screen.record_start', source: 'desktop', fps: 30 },
                  { title: '自我介绍', action: 'speech.say', text: '你好，我是小鱼。' },
                  { title: '停止录屏', action: 'screen.record_stop' },
                ],
              },
            },
          }
        }
        throw new Error('TASK_SHOULD_RETURN_WITHOUT_ANOTHER_MODEL_CALL')
      },
    }

    const result = await runAgent({
      message: '小鱼录个视频介绍一下自己',
      history: [],
      context: current.context,
      provider,
      registry: createCompanionToolRegistry(),
      permissions,
      services,
      requestPermission: async () => true,
    })

    expect(result.text).toContain('已创建')
    expect(created).toMatchObject({ status: 'queued' })
    expect((created as { steps: Array<{ action: string }> }).steps[0]).toMatchObject({ action: 'screen.record_start' })
    expect(requests).toHaveLength(2)
    expect(requests.every((request) => request.tools.map((tool) => tool.name).join(',') === 'task.create')).toBe(true)
    expect(requests[1].messages.some((message) => message.role === 'system' && message.content.includes('arguments 不是完整有效的 JSON'))).toBe(true)
  })

  it('stops safely when the model exceeds the tool-step limit', async () => {
    const current = fixture()
    const provider = new ScriptedProvider([
      { type: 'tool_call', call: { id: 'call-1', name: 'work.get_current', arguments: {} } },
      { type: 'tool_call', call: { id: 'call-2', name: 'work.get_current', arguments: {} } },
    ])
    const result=await runAgent({ message: '循环', history: [], provider, registry: createCompanionToolRegistry(), maxToolSteps: 1, ...current })
    expect(result.text).toContain('本轮已停止')
    expect(result.audit).toHaveLength(1)
    expect(result.text).toContain('最多 1 次')
  })

  it('normalizes provider failures as ModelError', async () => {
    const current = fixture()
    const provider = new ScriptedProvider([])
    await expect(runAgent({ message: '失败', history: [], provider, registry: createCompanionToolRegistry(), ...current })).rejects.toMatchObject({ code: 'ModelError' } satisfies Partial<AgentRuntimeError>)
  })

  it('keeps string errors returned by the Tauri boundary', async () => {
    const current = fixture()
    const provider: AgentModelProvider = {
      id: 'tauri-error',
      testConnection: async () => 'ok',
      generate: async () => { throw 'MODEL_HTTP_ERROR:400:tool_choice is not supported' },
    }
    await expect(runAgent({ message: '你好', history: [], provider, registry: createCompanionToolRegistry(), ...current }))
      .rejects.toMatchObject({ code: 'ModelError', message: 'MODEL_HTTP_ERROR:400:tool_choice is not supported' } satisfies Partial<AgentRuntimeError>)
  })

  it('cancels an in-flight model turn without waiting for the provider', async () => {
    const current = fixture()
    const controller = new AbortController()
    const provider: AgentModelProvider = {
      id: 'pending',
      testConnection: async () => 'ok',
      generate: () => new Promise(() => undefined),
    }
    const pending = runAgent({ message: '先停一下', history: [], provider, registry: createCompanionToolRegistry(), signal: controller.signal, ...current })
    controller.abort()
    await expect(pending).rejects.toMatchObject({ code: 'AgentCancelled' } satisfies Partial<AgentRuntimeError>)
  })
})

it('creates a future isolated browser check without reading the website during planning', async () => {
  const { scheduledRegistry } = await import('./scheduledIntent')
  const f = fixture()
  f.data.companion.permissions.writeActions = true
  const steps = [{ action: 'browser.query', title: '核对邮件', text: '查清华邮箱的未读数量' }]
  const schedule = { at: '2099-05-03T20:00:00+08:00', repeat: 'daily' }
  const provider = new ScriptedProvider([{ type: 'tool_call', call: {
    id: 'future', name: 'task.create', arguments: { title: '查邮件', goal: '核对邮件', steps, schedule },
  } }])
  let created: unknown
  const result = await runAgent({
    ...f, provider, history: [], message: '每天晚上八点检查清华邮箱', context: { ...f.context, page: 'scheduled-task' },
    registry: scheduledRegistry(createCompanionToolRegistry()), requestPermission: async () => true,
    services: { ...f.services, createTask: task => { created = task; return { taskId: task.id, title: task.title, status: task.status, stepCount: 1 } } },
  })
  expect(result.text).toContain('已安排定时任务')
  expect(created).toMatchObject({ schedule: { repeat: 'daily' }, steps: [{ action: 'browser.query', failurePolicy: 'ask' }] })
  expect(result.audit.map(item => item.toolName)).toEqual(['task.create'])
})
