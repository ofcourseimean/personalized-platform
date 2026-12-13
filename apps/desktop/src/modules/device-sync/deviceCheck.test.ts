import { describe, expect, it, vi } from 'vitest'
import { checkDevice, readPairing, SyncNetworkError, syncHttpError, type SyncState } from '@yiyu/sync'

const state: SyncState = {
  v: 1, cursor: 4, cursorOperationId: 'fixture-operation', baseline: {}, selected: {}, operations: [], pending: [],
  config: { url: 'https://hub.example', device: 'fixture-device', token: 'fixture-private-token', space: 'fixture-space', key: 'fixture-private-key', name: 'private name' },
}

describe('read-only device check', () => {
  it('distinguishes local and remote failures without including secrets or response fields', async () => {
    const request = vi.fn()
    expect(await checkDevice(null, request, false)).toEqual({ status: 'unpaired' })
    expect(await checkDevice(state, request, false)).toEqual({ status: 'offline' })
    expect(request).not.toHaveBeenCalled()
    request.mockRejectedValueOnce(new SyncNetworkError(state.config.token))
    expect(await checkDevice(state, request)).toEqual({ status: 'unreachable' })
    request.mockRejectedValueOnce(syncHttpError('/v1/check', 401))
    expect(await checkDevice(state, request)).toEqual({ status: 'unauthorized' })
    request.mockRejectedValueOnce(syncHttpError('/v1/check', 507))
    expect(await checkDevice(state, request)).toEqual({ status: 'full' })
    request.mockResolvedValueOnce({ v: 1, space: state.config.space, revoked: true, token: state.config.token })
    expect(await checkDevice(state, request)).toEqual({ status: 'revoked' })
    request.mockResolvedValueOnce({ unexpected: state.config.key })
    expect(await checkDevice(state, request)).toEqual({ status: 'unknown' })
    expect(() => readPairing('malformed fixture-private-token')).toThrow(/^邀请格式无效。请从原设备完整复制邀请。$/)
  })

  it('falls back on older hubs with only an empty exchange and omits unknown capabilities', async () => {
    const request = vi.fn().mockRejectedValueOnce(syncHttpError('/v1/check', 404)).mockResolvedValueOnce({
      space: state.config.space, cursor: 4, entries: [{ seq: 4, envelope: { id: state.cursorOperationId, body: 'private ciphertext' } }], more: true,
    })
    expect(await checkDevice(state, request)).toEqual({ status: 'verified', history: 'matched', more: true })
    expect(request).toHaveBeenLastCalledWith(state.config.url, '/v1/exchange', state.config.token, { after: 3, envelopes: [] }, { timeoutMs: 5000 })
    expect(state.cursor).toBe(4)
  })

  it('returns bounded metadata for current hubs', async () => {
    const request = vi.fn().mockResolvedValue({ v: 1, space: state.config.space, device: state.config.device,
      latest: 19, history: 'matched', full: true, config: true, link: { registered: true, peers: 1, name: 'private peer' } })
    expect(await checkDevice(state, request)).toEqual({ status: 'verified', remaining: 15, history: 'matched', full: true, config: true, link: { registered: true, peers: 1 } })
    expect(request).toHaveBeenCalledOnce()
  })
})
