import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createKey, handoffModels, type ConfigChannel, type PublicConfig } from '@yiyu/sync'
import { mobileConfigHandoff } from '../../../../../mobile/src/configHandoff'
import { desktopConfigHandoff } from './nativeAdapter'
import { availableConfig } from './availableConfig'

const { storage, invoke, transport } = vi.hoisted(() => ({
  storage: new Map<string, unknown>(), invoke: vi.fn(), transport: vi.fn(),
}))
vi.mock('../../../../../../packages/sync/src/config-handoff/storage', () => ({
  configLocal: async (key: string, value?: unknown) => {
    if (value !== undefined) storage.set(key, structuredClone(value))
    return structuredClone(storage.get(key))
  },
}))
vi.mock('@tauri-apps/api/core', () => ({ invoke }))
vi.mock('../runtime', () => ({ isDeviceSyncActive: () => true, transport }))
vi.mock('../../../infrastructure/libraryRepository', () => ({ libraryRepository: {} }))
vi.mock('../../../state/useLibraryStore', () => ({
  useLibraryStore: { getState: () => ({ data: { companion } }) },
}))

const voice = '0123456789abcdefghij'
const companion = {
  provider: { providerId: 'deepseek', model: 'deepseek-flash', endpoint: 'https://api.deepseek.com' },
  voice: {
    stt: { providerId: 'elevenlabs', model: 'scribe_v2_realtime', endpoint: 'https://api.elevenlabs.io/v1/speech-to-text' },
    tts: { providerId: 'elevenlabs', model: 'eleven_v3_conversational', endpoint: 'https://api.elevenlabs.io/v1/text-to-speech', voice },
  },
} as const
const expected = {
  model: { model: 'deepseek-flash' },
  voice: { voice, sttModel: 'scribe_v2_realtime', ttsModel: 'eleven_v3_conversational' },
}

beforeEach(() => {
  storage.clear()
  vi.clearAllMocks()
  vi.stubGlobal('crypto', webcrypto)
  vi.stubGlobal('__TAURI_INTERNALS__', {})
})
afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.removeItem('yiyu.mobile.voice-id')
})

it('approves both scopes, delivers only ciphertext and keeps Android following the original settings', async () => {
  const common = { key: createKey(), space: crypto.randomUUID(), url: 'https://hub.example', token: 'fictional' }
  let channel: ConfigChannel
  let sealed: PublicConfig | undefined
  const publicKey = 'A'.repeat(124)
  vi.stubGlobal('fetch', async (_url: string, { body }: { body: string }) => {
    const data = JSON.parse(body)
    if (data.operation === 'request') channel = { request: data.request, source: null, packet: null, acknowledged: 0 }
    if (data.operation === 'ack') channel.acknowledged = data.sequence
    return Response.json({ channels: [channel] })
  })
  transport.mockImplementation(async (_url, _path, _token, data) => {
    if (data.operation === 'deliver') {
      channel.packet = data.packet
      channel.source = data.packet.value.source
    }
    return { channels: [structuredClone(channel)] }
  })
  const phoneNative = vi.fn((operation: string) => {
    const values: Record<string, unknown> = { identity: publicKey, state: {}, available: sealed, apply: sealed }
    return JSON.stringify({ ok: operation in values, value: values[operation] })
  })
  vi.stubGlobal('YiyuMobile', { configHandoff: phoneNative })
  let hasVoiceKey = false
  invoke.mockImplementation(async (_command, { operation, input }) => {
    if (operation === 'available') return { ...(hasVoiceKey ? input : { model: input.model }), revision: 'local-only' }
    if (operation === 'authorize') return true
    if (operation === 'seal') {
      sealed = input.config
      return { ephemeral: publicKey, iv: 'A'.repeat(16), body: 'A'.repeat(48) }
    }
    throw new Error('unexpected operation')
  })

  const desktop = desktopConfigHandoff({ ...common, name: '电脑', device: crypto.randomUUID() })!
  const phone = mobileConfigHandoff({ ...common, name: '安卓', device: crypto.randomUUID() })!
  await phone.request(['model', 'voice'], true)
  const [pending] = await desktop.tick()
  const { code } = await phone.status()
  await expect(desktop.approve(pending, code)).rejects.toThrow(/未发送任何配置.*保存 ElevenLabs 语音 API Key.*仅申请可用服务/)
  expect(invoke.mock.calls.map(([, call]) => call.operation)).toEqual(['available'])
  expect(await desktop.sending()).toEqual([])

  hasVoiceKey = true
  await desktop.approve(pending, code)
  expect(sealed).toEqual(expected)
  expect(invoke.mock.calls.map(([, call]) => call.operation)).toContain('authorize')
  expect(JSON.stringify(transport.mock.calls)).not.toMatch(/local-only|deepseek-flash|scribe_v2|eleven_v3|0123456789abcdefghij/)
  await phone.tick()
  await phone.tick()
  expect((await phone.status()).incoming).toMatchObject({ applied: expected, sequence: 1 })
  expect(localStorage.getItem('yiyu.mobile.voice-id')).toBe(voice)
  expect(channel!.acknowledged).toBe(1)
  expect(phoneNative.mock.calls.filter(([operation]) => operation === 'apply')).toHaveLength(1)
  expect(phoneNative.mock.calls.some(([operation]) => operation === 'detach')).toBe(false)
})

it.each(handoffModels)('accepts official model %s without handing over its endpoint', async (model) => {
  const result = await availableConfig({ ...companion, provider: { ...companion.provider, model } }, async (value) => value)
  expect(result.model).toEqual({ model })
})

it('rejects lookalike endpoints and unknown identifiers before checking keys', async () => {
  const check = vi.fn(async (value: PublicConfig) => value)
  const result = await availableConfig({
    provider: { ...companion.provider, endpoint: 'https://api.deepseek.com.invalid' },
    voice: { ...companion.voice, tts: { ...companion.voice.tts, model: 'eleven_unknown' } },
  }, check)
  expect(check).toHaveBeenCalledWith({})
  expect(result.unavailable.model).toContain('DeepSeek 官方')
  expect(result.unavailable.voice).toContain('ElevenLabs 朗读模型')
})

it('allows Live and Turbo handoff without transferring microphone behaviour', async () => {
  const result = await availableConfig({
    ...companion,
    voice: {
      stt: { ...companion.voice.stt, model: 'scribe_v3_live' },
      tts: { ...companion.voice.tts, model: 'eleven_v4_turbo' },
    },
  }, async value => value)
  expect(result.voice).toEqual({ voice, sttModel: 'scribe_v3_live', ttsModel: 'eleven_v4_turbo' })
})
