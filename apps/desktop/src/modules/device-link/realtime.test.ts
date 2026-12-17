// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { SyncNetworkError } from '@yiyu/sync'
import { setup } from './linkTestFixture'

describe('realtime notification delivery', () => {
  it('reconnects once on a lost idle poll without delaying a single notification', async () => {
    const { A, B, owner } = await setup()
    const transport = A.options.transport
    let waits = 0
    A.options.transport = async (...args) => {
      const request = args[3] as { operation: string; wait?: number }
      if (request.operation === 'poll' && request.wait && ++waits === 1) throw new SyncNetworkError('idle reset')
      return transport(...args)
    }
    const received = vi.fn()
    A.options.onIncomingEvent = received
    try {
      A.startRealtime(2000)
      await B.sendNotification(owner.device, {
        app: '微信', pkg: 'com.tencent.mm', title: 'fixture', text: 'private', at: Date.now(), key: 'n3', canReply: false,
      })
      await B.flushOutbox()
      await vi.waitFor(() => expect(received).toHaveBeenCalledOnce())
      const timing = A.getSnapshot().notificationTiming
      expect(timing?.retried).toBe(true)
      expect(timing?.processingMs).toBeGreaterThanOrEqual(0)
      expect(JSON.stringify(timing)).not.toContain('private')
      await A.clearNotifications()
      expect(A.getSnapshot().notificationTiming).toBeUndefined()
    } finally {
      A.stop()
    }
  })

  it.each([true, false])('bounds idle poll retries after network failure (%s)', async transient => {
    const { A } = await setup()
    let attempts = 0
    A.options.transport = async () => {
      attempts++
      throw transient ? new SyncNetworkError('network') : new Error('denied')
    }
    try {
      A.startRealtime()
      await vi.waitFor(() => expect(A.getSnapshot().online).toBe(false))
      expect(attempts).toBe(transient ? 2 : 1)
    } finally {
      A.stop()
    }
  })

  it('receives one notification after an empty poll without waiting for a history scan', async () => {
    const { A, B, owner } = await setup()
    const entries = A.vault.entries
    let release!: () => void
    const blockedHistory = new Promise<void>(resolve => { release = resolve })
    const received = vi.fn()
    A.options.onIncomingEvent = received
    A.vault.entries = async <T>(prefix: string) => {
      if (prefix === 'rows/' && !received.mock.calls.length) await blockedHistory
      return entries<T>(prefix)
    }
    const transport = A.options.transport
    let first = true
    let empty!: () => void
    const returnedEmpty = new Promise<void>(resolve => { empty = resolve })
    A.options.transport = async (...args) => {
      const request = args[3] as { operation: string; wait?: number }
      if (first && request.operation === 'poll' && request.wait) {
        first = false
        // Simulate an idle long-poll timeout just before a phone notification.
        const response = await transport(args[0], args[1], args[2], { ...request, wait: 0 })
        empty()
        return response
      }
      return transport(...args)
    }
    try {
      A.startRealtime(2000)
      await returnedEmpty
      const id = await B.sendNotification(owner.device, {
        app: 'QQ', pkg: 'com.tencent.mobileqq', title: 'test', text: 'single', at: Date.now(), key: 'n2', canReply: false,
      })
      await B.flushOutbox()
      await vi.waitFor(() => expect(received).toHaveBeenCalledOnce())
      expect(received.mock.calls[0][0].route.id).toBe(id)
    } finally {
      A.stop()
      release()
    }
  })

  it('drains a second message queued during a send without waiting for the next poll', async () => {
    const { A, B, owner } = await setup()
    const transport = B.options.transport
    let resume!: () => void
    const blocked = new Promise<void>(resolve => { resume = resolve })
    let sends = 0
    B.options.transport = async (...args) => {
      if ((args[3] as {operation:string}).operation === 'send' && ++sends === 1) await blocked
      return transport(...args)
    }
    const first = await B.sendSnippet(owner.device, 'first')
    await vi.waitFor(() => expect(sends).toBe(1))
    const direct = B.flush(first)
    expect(B.flush(first)).toBe(direct)
    const second = await B.sendSnippet(owner.device, 'second')
    resume()
    await direct
    await vi.waitFor(() => expect(sends).toBe(2))
    await B.flushOutbox()
    expect(sends).toBe(2)
    await A.tick()
    expect((await A.row(second))?.payload).toMatchObject({text:'second'})
  })

  it('delivers an incoming phone notification while a desktop send is still blocked', async () => {
    const { A, B, owner, mobile } = await setup()
    const original = A.options.transport
    let release!: () => void
    const blocked = new Promise<void>(resolve => { release = resolve })
    let sending = false
    A.options.transport = async (...args) => {
      if ((args[3] as { operation:string }).operation === 'send') {
        sending = true
        await blocked
      }
      return original(...args)
    }
    const received = vi.fn()
    A.options.onIncomingEvent = received
    try {
      await A.sendSnippet(mobile.device, 'stalled')
      await vi.waitFor(() => expect(sending).toBe(true))
      A.startRealtime(2000)
      const id = await B.sendNotification(owner.device, {
        app:'微信', pkg:'com.tencent.mm', title:'test', text:'now', at:Date.now(), key:'n1', canReply:false,
      })
      await B.flushOutbox()
      await vi.waitFor(() => expect(received).toHaveBeenCalledOnce())
      expect(received.mock.calls[0][0].route.id).toBe(id)
    } finally {
      A.stop()
      release()
      await A.flushOutbox()
    }
  })
})

describe('phone foreground handoff', () => {
  it('dispatches repeated launches once per new id, discards the stale foreground poll and drains immediately on resume', async () => {
    const launch = vi.fn(async () => ({phase:'submitted' as const,answer:'已提交给系统'}))
    const { A, B, mobile } = await setup({ onBTask:launch })
    async function request() {
      const id = await A.send(mobile.device,{type:'task',action:'open_app',goal:'bilibili'})
      await A.flushOutbox()
      return id
    }
    const first = await request()
    await B.tick()
    await vi.waitFor(async () => expect((await B.row(first))?.phase).toBe('submitted'))
    const second = await request()
    const transport = B.options.transport
    let release!: () => void
    const blocked = new Promise<void>(resolve => { release = resolve })
    let pending = false
    B.options.transport = async (...args) => {
      const result = await transport(...args)
      if (!pending && (args[3] as {operation: string}).operation === 'poll') {
        pending = true
        await blocked
      }
      return result
    }
    const oldPoll = B.tick()
    await vi.waitFor(() => expect(pending).toBe(true))
    B.pauseReceiving(true)
    release()
    await oldPoll
    await B.tick()
    expect(await B.row(second)).toBeUndefined()
    expect(launch).toHaveBeenCalledTimes(1)
    B.pauseReceiving(false)
    await Promise.all([B.tick(), B.tick()])
    await vi.waitFor(async () => expect((await B.row(second))?.phase).toBe('submitted'))
    await B.tick()
    await B.flushOutbox()
    await A.tick()
    expect(first).not.toBe(second)
    expect((await A.row(first))?.phase).toBe('submitted')
    expect((await A.row(second))?.phase).toBe('submitted')
    expect(launch).toHaveBeenCalledTimes(2)
  })

  it('joins a concurrent refresh instead of returning a stale peer list',async () => {
    const {A} = await setup()
    const transport = A.options.transport
    let release!: () => void
    const blocked = new Promise<void>(resolve => { release = resolve })
    A.options.transport = async (...args) => {
      await blocked
      return transport(...args)
    }
    const first = A.tick()
    const second = A.tick()
    release()
    expect(second).toBe(first)
    await second
    expect(A.getSnapshot().online).toBe(true)
  })
})
