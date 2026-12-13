import { SyncHttpError, SyncNetworkError } from './connection'
import type { Exchange, SyncState, Transport } from './types'

export type DeviceCheck =
  | { status: 'unpaired' | 'offline' | 'unreachable' | 'unauthorized' | 'revoked' | 'unknown' | 'mismatch' | 'full' }
  | {
    status: 'verified'
    history: 'matched' | 'unknown' | 'mismatch'
    remaining?: number
    more?: boolean
    full?: boolean
    config?: boolean
    link?: { registered: boolean; peers: number }
  }

/** Only dedicated read requests or an empty exchange for hubs without the check route. */
export async function checkDevice(state: SyncState | null, transport: Transport, online = true): Promise<DeviceCheck> {
  if (!state) return { status: 'unpaired' }
  if (!online) return { status: 'offline' }
  const { config, cursor, cursorOperationId } = state
  const call = (path: string, body: unknown) => transport(config.url, path, config.token, body, { timeoutMs: 5000 })
  try {
    const result = await call('/v1/check', { cursor, operationId: cursorOperationId }) as {
      v?: unknown; space?: unknown; device?: unknown; latest?: unknown; history?: unknown; full?: unknown
      config?: unknown; link?: { registered?: unknown; peers?: unknown }; revoked?: unknown
    }
    if (result?.v !== 1 || typeof result.space !== 'string') return { status: 'unknown' }
    if (result.space !== config.space) return { status: 'mismatch' }
    if (result.revoked === true) return { status: 'revoked' }
    if (result.device !== config.device) return { status: 'mismatch' }
    const { history, latest, full, link } = result
    if ((history !== 'matched' && history !== 'unknown' && history !== 'mismatch') || !count(latest)
      || typeof full !== 'boolean' || typeof result.config !== 'boolean'
      || !link || typeof link.registered !== 'boolean' || !count(link.peers)) return { status: 'unknown' }
    return {
      status: 'verified', history, remaining: history === 'mismatch' ? undefined : Math.max(0, latest - cursor),
      full, config: result.config, link: { registered: link.registered, peers: link.peers },
    }
  } catch (error) {
    if (!(error instanceof SyncHttpError) || error.status !== 404) return fromError(error)
  }
  try {
    const after = cursorOperationId ? cursor - 1 : cursor
    const result = await call('/v1/exchange', { after, envelopes: [] }) as Exchange
    if (!result || typeof result.space !== 'string' || !Array.isArray(result.entries) || result.entries.length > 4
      || typeof result.more !== 'boolean' || (result.more && !result.entries.length)
      || result.cursor !== after + result.entries.length
      || result.entries.some((row, index) => row?.seq !== after + index + 1)) return { status: 'unknown' }
    if (result.space !== config.space) return { status: 'mismatch' }
    const history = cursorOperationId ? result.entries[0]?.envelope?.id === cursorOperationId ? 'matched' : 'mismatch'
      : cursor ? 'unknown' : 'matched'
    return { status: 'verified', history, more: result.more || result.cursor > cursor }
  } catch (error) { return fromError(error) }
}

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}
function fromError(error: unknown): DeviceCheck {
  if (error instanceof SyncNetworkError) return { status: 'unreachable' }
  if (error instanceof SyncHttpError) {
    if (error.status === 401) return { status: 'unauthorized' }
    if (error.status === 409) return { status: 'mismatch' }
    if (error.status === 507) return { status: 'full' }
  }
  return { status: 'unknown' }
}
