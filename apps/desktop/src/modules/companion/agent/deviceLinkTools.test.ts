import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createSeedLibrary } from '../../../domain/seed'
import { createAgentApplicationServices } from './applicationServices'
import { buildAgentAccess } from './context'
import { AgentPermissionEngine } from './permission'
import { createCompanionToolRegistry } from './tools'

const mockState = vi.hoisted(() => ({
  client: null as null | {
    tick: ReturnType<typeof vi.fn>
    getSnapshot: () => {
      online: boolean
      peers: { id: string; name: string; seen: number; identity?: { platform: string; actions: string[] } }[]
    }
    sendTaskAndWait: ReturnType<typeof vi.fn>
  },
  notifications: [] as {
    route: { id: string }
    payload: { type: 'notification'; app: string; pkg: string; title: string; text: string; at: number; canReply: boolean }
  }[],
}))

vi.mock('../../device-link/runtime', () => ({
  getActiveDeviceLink: () => mockState.client,
  getRecentMirroredNotifications: () => mockState.notifications,
}))

describe('deviceLinkTools and permission rules', () => {
  beforeEach(() => {
    mockState.client = {
      tick: vi.fn(async () => {}),
      getSnapshot: () => ({
        online: true,
        peers: [
          {
            id: 'phone-1',
            name: '一加手机',
            seen: Date.now(),
            identity: { platform: 'android', actions: ['find_file', 'open_app', 'open_url', 'browser_query', 'assist'] },
          },
        ],
      }),
      sendTaskAndWait: vi.fn(async (_peerId, task) => ({
        task: { route: { id: 'task-1' }, payload: { type: 'task', action: task.action }, phase: 'completed', answer: `已处理：${task.goal}` },
        file: task.action === 'find_file'
          ? { payload: { type: 'file', name: '合同.pdf', size: 1280 }, transfer: 'verified', savedPath: 'C:\\Users\\demo\\Downloads\\一隅接收\\合同.pdf' }
          : undefined,
      })),
    }
    mockState.notifications = [
      { route: { id: 'n-1' }, payload: { type: 'notification', app: '微信', pkg: 'com.tencent.mm', title: '张三', text: '下午三点开会', at: 1700000000000, canReply: true } },
      { route: { id: 'n-2' }, payload: { type: 'notification', app: 'QQ', pkg: 'com.tencent.mobileqq', title: '李四', text: '文档发你了', at: 1700000001000, canReply: false } },
    ]
  })

  it('allows low-risk device.* tools automatically and requires confirmation only for remote assist', () => {
    const data = createSeedLibrary()
    const registry = createCompanionToolRegistry()
    const engine = new AgentPermissionEngine({
      policy: { autoAllow: ['read', 'presentation'] },
      resourcePermissions: data.companion.permissions,
      access: buildAgentAccess(data, []),
      modules: data.settings.modules,
    })

    expect(engine.check(registry.lookup('device.list_peers')!.definition, {}).allowed).toBe(true)
    expect(engine.check(registry.lookup('device.notifications')!.definition, { app: '微信' }).allowed).toBe(true)
    expect(engine.check(registry.lookup('device.run')!.definition, { action: 'find_file', goal: '合同' }).allowed).toBe(true)
    expect(engine.check(registry.lookup('device.run')!.definition, { action: 'open_app', goal: '微信' }).allowed).toBe(true)
    expect(engine.check(registry.lookup('device.run')!.definition, { action: 'browser_query', goal: '查一下天气' }).allowed).toBe(true)

    const assistDecision = engine.check(registry.lookup('device.run')!.definition, { action: 'assist', goal: '把微信文档转发一下' })
    expect(assistDecision.allowed).toBe(false)
    expect(assistDecision.requiresConfirmation).toBe(true)

    const disabledEngine = new AgentPermissionEngine({
      policy: { autoAllow: ['read'] },
      resourcePermissions: data.companion.permissions,
      access: buildAgentAccess(data, []),
      modules: data.settings.modules.map(m => m.id === 'companion' ? { ...m, enabled: false } : m),
    })
    expect(disabledEngine.check(registry.lookup('device.list_peers')!.definition, {}).allowed).toBe(false)
    expect(disabledEngine.check(registry.lookup('device.run')!.definition, { action: 'assist', goal: 'x' }).requiresConfirmation).toBeUndefined()
  })

  it('refreshes peer presence and treats a stale heartbeat as unknown', async () => {
    const data = createSeedLibrary()
    const registry = createCompanionToolRegistry()
    const services = createAgentApplicationServices(data, buildAgentAccess(data, []))
    const client = mockState.client!
    const view = client.getSnapshot()
    view.peers[0].seen = 0
    client.getSnapshot = () => view
    client.tick.mockImplementationOnce(async () => { view.peers[0].seen = Date.now() })
    const list = () => registry.execute({ id: 'peers', name: 'device.list_peers', arguments: {} }, services)
    expect((await list()).data).toMatchObject({ peers: [{ online: true }] })
    view.peers[0].seen = 0
    expect((await list()).data).toMatchObject({ peers: [{ online: null }] })
  })

  it('executes device.list_peers, device.notifications, and device.run with confirmation enforcement on assist', async () => {
    const data = createSeedLibrary()
    const registry = createCompanionToolRegistry()
    const services = createAgentApplicationServices(data, buildAgentAccess(data, []))

    const peersRes = await registry.execute({ id: '1', name: 'device.list_peers', arguments: {} }, services)
    expect(peersRes.success).toBe(true)
    expect((peersRes.data as { peers: { name: string }[] }).peers[0].name).toBe('一加手机')

    const notifyRes = await registry.execute({ id: '2', name: 'device.notifications', arguments: { app: '微信', query: '开会' } }, services)
    expect(notifyRes.success).toBe(true)
    expect(notifyRes.data).toHaveLength(1)
    expect((notifyRes.data as { sender: string }[])[0].sender).toBe('张三')

    const findRes = await registry.execute({ id: '3', name: 'device.run', arguments: { action: 'find_file', goal: '合同' } }, services)
    expect(findRes.success).toBe(true)
    expect((findRes.data as { file?: { name: string } }).file?.name).toBe('合同.pdf')
    expect(mockState.client?.sendTaskAndWait).toHaveBeenCalledWith('phone-1', { action: 'find_file', goal: '合同' }, { timeoutMs: 60_000 })

    const unconfirmedAssist = await registry.execute(
      { id: '4', name: 'device.run', arguments: { action: 'assist', goal: '打开设置' } },
      services,
      { confirmed: false },
    )
    expect(unconfirmedAssist.success).toBe(false)

    const confirmedAssist = await registry.execute(
      { id: '5', name: 'device.run', arguments: { action: 'assist', goal: '打开设置' } },
      services,
      { confirmed: true, signal: new AbortController().signal },
    )
    expect(confirmedAssist.success).toBe(true)
    expect(mockState.client?.sendTaskAndWait).toHaveBeenLastCalledWith(
      'phone-1',
      { action: 'assist', goal: '打开设置', confirmedBySender: true },
      { timeoutMs: 120_000, signal: expect.any(AbortSignal) },
    )
  })
})
