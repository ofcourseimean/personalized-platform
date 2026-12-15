import type { DeviceLinkClient } from './client'
import type { LinkTaskLifecycle } from './task-lifecycle'
import type { LinkOutbox } from './types'

const errorText = (error: unknown) => error instanceof Error ? error.message : '联动暂不可用。'

export class LinkOutboxDelivery {
  private flushing?: Promise<void>
  private flushAgain = false
  private readonly active = new Map<string, Promise<void>>()
  private readonly client: DeviceLinkClient
  private readonly tasks: LinkTaskLifecycle
  private readonly signal: AbortSignal
  private readonly ensureReady: () => Promise<void>
  private readonly report: (error: string) => void

  constructor(client: DeviceLinkClient, tasks: LinkTaskLifecycle, signal: AbortSignal,
    ready: () => Promise<void>, report: (error: string) => void) {
    this.client = client
    this.tasks = tasks
    this.signal = signal
    this.ensureReady = ready
    this.report = report
  }

  flush(id: string) {
    // Direct file uploads and the background drain can request the same offer.
    const existing = this.active.get(id)
    if (existing) return existing
    const work = this.deliver(id).finally(() => { this.active.delete(id) })
    this.active.set(id, work)
    return work
  }

  private async deliver(id: string) {
    const item = await this.tasks.exclusive(id, async () => {
      const path = `outbox/${id}`
      const pending = await this.client.vault.get<LinkOutbox>(path)
      if (pending?.taskAttempted === false && pending.packet.expires > Date.now()) {
        await this.client.vault.set(path, { ...pending, taskAttempted: true })
      }
      return pending
    })
    if (!item) return
    if (item.packet.expires <= Date.now()) {
      await this.client.update(id, row => row.phase === 'queued' ? { ...row, phase: 'expired' } : row)
    } else {
      const result = await this.client.call<{ stored: boolean }>('send', { envelope: item.packet, fileSize: item.fileSize })
      if (!result.stored) throw Error('云中枢未确认已收件。')
      await this.client.update(id, row => row.phase === 'queued' ? { ...row, phase: 'waiting' } : row)
    }
    await this.client.vault.set(`outbox/${id}`, undefined)
  }

  flushOutbox(): Promise<void> {
    if (this.signal.aborted) return Promise.resolve()
    if (this.flushing) {
      // An enqueue can race the snapshot below. Remember the wakeup rather
      // than waiting for a new inbound event or the long poll to time out.
      this.flushAgain = true
      return this.flushing
    }
    this.flushing = (async () => {
      try {
        await this.ensureReady()
        const attempted = new Set<string>()
        let deliveryError = ''
        do {
          this.flushAgain = false
          const pending = (await this.client.vault.entries<LinkOutbox>('outbox/'))
            .filter(item => !attempted.has(item.packet.id)).slice(0, 32)
          for (const item of pending) {
            if (this.signal.aborted) return
            attempted.add(item.packet.id)
            try { await this.flush(item.packet.id) }
            catch (error) { deliveryError = errorText(error) }
          }
        } while (this.flushAgain && !this.signal.aborted)
        if (deliveryError) this.report(deliveryError)
      } catch (error) {
        this.report(errorText(error))
      } finally {
        this.flushing = undefined
      }
    })()
    return this.flushing
  }
}
