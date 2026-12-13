import { capture, planApplication, receive, resolve } from './engine'
import type { Exchange, Records, SyncProgress, SyncState, Transport } from './types'
import { stableJson } from './types'
import { serverUrl } from './connection'
import { open } from './crypto'
import { historyOf } from './history'

export interface SyncAdapter {
  read(): Records
  /** False means the editor is busy; retain the remote changes for the next pass. */
  apply(records: Records): Promise<boolean>
  persist(state: SyncState): Promise<void>
  committed?(state: SyncState): void
  transport: Transport
}
export class SyncClient {
  private queue: Promise<unknown> = Promise.resolve()
  private pendingCaptures = 0
  state: SyncState
  private adapter: SyncAdapter
  constructor(state: SyncState, adapter: SyncAdapter) {
    this.state = state
    this.adapter = adapter
  }
  private run<T>(job: () => Promise<T>): Promise<T> {
    const result = this.queue.then(job, job)
    this.queue = result.catch(() => undefined)
    return result
  }
  private async commit(next: SyncState) {
    await this.adapter.persist(next)
    this.state = next
    this.adapter.committed?.(next)
  }
  /** A capture supplier is evaluated inside the queue against the currently committed library. */
  capture(records: Records | (() => Records)) {
    this.pendingCaptures++
    return this.run(async () => {
      try {
        await this.recoverApplication()
        await this.captureCurrent(typeof records === 'function' ? records() : records)
      } finally {
        this.pendingCaptures--
      }
    })
  }
  private async captureCurrent(records: Records) {
    const next = draft(this.state)
    if (await capture(next, records)) await this.commit(next)
  }
  private async recoverApplication() {
    const application = this.state.application
    if (!application) return
    const observed = this.adapter.read()
    const baseline = { ...this.state.baseline }, selected = { ...this.state.selected }
    // If app storage committed before the sync journal did, recognize only
    // values actually present now. Diverging local edits retain their ancestry.
    for (const key of new Set([...Object.keys(application.records), ...Object.keys(baseline)])) {
      const value = application.records[key]
      if (value === observed[key] || stableJson(value) === stableJson(observed[key])) {
        if (value) baseline[key] = value
        else delete baseline[key]
        if (application.selected[key]) selected[key] = application.selected[key]
      }
    }
    await this.commit({ ...this.state, baseline, selected, application: undefined })
  }
  private async apply(): Promise<boolean> {
    if (this.pendingCaptures) return false
    const application = planApplication(this.state)
    if (stableJson(application.records) === stableJson(this.state.baseline)) {
      if (stableJson(application.selected) !== stableJson(this.state.selected)) {
        await this.commit({ ...this.state, selected: application.selected })
      }
      return true
    }
    await this.commit({ ...this.state, application })
    if (this.pendingCaptures || !(await this.adapter.apply(application.records))) {
      await this.commit({ ...this.state, application: undefined })
      return false
    }
    await this.commit({ ...this.state, baseline: application.records, selected: application.selected, application: undefined })
    return true
  }
  sync(onCaptured?: () => void, batchBudgetMs = Infinity): Promise<SyncProgress> {
    return this.run(async () => {
      const previous = this.state
      await this.recoverApplication()
      await this.captureCurrent(this.adapter.read())
      onCaptured?.()
      const deadline = performance.now() + batchBudgetMs
      let pages = 0, more = true, pending = draft(this.state), dirty = false
      while (pages < 64 && (more || pending.pending.length) && (pages === 0 || performance.now() < deadline)) {
        const sending = pending.pending.slice(0, 4)
        const response = (await this.adapter.transport(
          pending.config.url,
          '/v1/exchange',
          pending.config.token,
          { after: pending.cursor, envelopes: sending, space: pending.config.space, operationId: pending.cursorOperationId },
        )) as Exchange
        if (
          response?.space !== pending.config.space ||
          !Array.isArray(response.entries) || response.entries.length > 4 ||
          typeof response.more !== 'boolean' || (response.more && !response.entries.length) ||
          response.cursor !== pending.cursor + response.entries.length ||
          response.entries.some((row, index) => row.seq !== pending.cursor + index + 1)
        ) throw new Error('中枢身份或同步历史不匹配，未跳过记录。')
        for (const row of response.entries) {
          await receive(pending, row.envelope)
          pending.cursor = row.seq
          pending.cursorOperationId = row.envelope.id
        }
        const acknowledged = new Set(sending.map((item) => item.id))
        if (acknowledged.size) pending.pending = pending.pending.filter((item) => !acknowledged.has(item.id))
        more = response.more
        pages++
        dirty ||= Boolean(response.entries.length || acknowledged.size || pending.more !== more)
        pending.more = more
        if (dirty && pages % 16 === 0) {
          dirty = false
          await this.commit(pending)
          pending = draft(pending)
        }
      }
      if (dirty) await this.commit(pending)
      if (more || pending.pending.length) return { status: 'exchanging', pages, cursor: this.state.cursor }
      const applied = await this.apply()
      if (applied && (!previous.lastCaughtUp || previous.cursor !== this.state.cursor || previous.more || previous.baseline !== this.state.baseline)) {
        await this.commit({ ...this.state, lastCaughtUp: new Date().toISOString() })
      }
      return { status: applied ? 'caught-up' : 'awaiting-application', pages, cursor: this.state.cursor }
    })
  }
  async syncForeground(
    keepGoing: () => boolean,
    onProgress: (progress: SyncProgress) => void,
    onCaptured?: () => void,
  ) {
    // Leave additional pages to the normal poll after this foreground burst.
    for (let round = 0; round < 8; round++) {
      const progress = await this.sync(onCaptured, 2000)
      onProgress(progress)
      if (progress.status !== 'exchanging' || !keepGoing()) return
      await new Promise<void>(resolve => setTimeout(resolve, 0))
      if (!keepGoing()) return
    }
  }
  resolve(key: string, choice: string) {
    return this.run(async () => {
      await this.recoverApplication()
      const next = draft(this.state)
      await resolve(next, key, choice)
      await this.commit(next)
      await this.apply()
    })
  }
  idle() {
    return this.queue
  }
  /** Read-only probe first; keep identity, encryption key, history and outbox intact. */
  moveEndpoint(raw: string) {
    return this.run(async () => {
      const url = serverUrl(raw)
      if (url === this.state.config.url) return
      const { cursor, config } = this.state
      const after = Math.max(0, cursor - 1)
      const proof = (await this.adapter.transport(url, '/v1/exchange', config.token, {
        after,
        envelopes: [],
      })) as Exchange
      if (
        proof?.space !== config.space ||
        !Array.isArray(proof.entries) ||
        proof.entries.length > 4 ||
        typeof proof.more !== 'boolean' ||
        proof.cursor !== (proof.entries.at(-1)?.seq ?? after)
      )
        throw new Error('目标不是原中枢的有效历史，原连接未改变。')
      for (const [index, row] of proof.entries.entries()) {
        if (row.seq !== after + index + 1) throw new Error('目标中枢历史不连续，原连接未改变。')
        const operation = await open(row.envelope, config.key, config.space)
        if (
          cursor &&
          row.seq === cursor &&
          ((this.state.cursorOperationId && operation.id !== this.state.cursorOperationId)
            || stableJson(historyOf(this.state).byId.get(operation.id)) !== stableJson(operation))
        )
          throw new Error('目标中枢不是已收到的历史，原连接未改变。')
      }
      if (cursor && !proof.entries.length)
        throw new Error('目标中枢备份较旧，未回退同步历史，原连接未改变。')
      const next = { ...this.state, config: { ...this.state.config, url } }
      await this.commit(next)
    })
  }
}

function draft(state: SyncState): SyncState {
  return { ...state, operations: [...state.operations], pending: [...state.pending], selected: { ...state.selected } }
}
