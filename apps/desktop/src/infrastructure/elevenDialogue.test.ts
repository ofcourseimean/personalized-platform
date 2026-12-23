import { afterEach, expect, it, vi } from 'vitest'
import { playDialogue, receiveDialogue } from './elevenDialogue'
import { loadVoiceModels, recordingModel, realtimeModel } from '../domain/voiceModels'
import type { CompanionData } from '../domain/models'
import { createReplySpeechQueue } from '../modules/companion/companionReplySpeech'

const token = vi.hoisted(() => vi.fn(async () => 'temporary-token'))
vi.mock('@tauri-apps/api/core', () => ({ invoke: token }))
class Socket {
  static current: Socket
  url: string
  constructor(url: string) { this.url = url; Socket.current = this }
  onopen?: () => void
  onmessage?: (event: { data: string }) => void
  send = vi.fn()
  close = vi.fn()
  emit(frame: object) { this.onmessage?.({ data: JSON.stringify(frame) }) }
}
const request = { text: '你好', model: 'eleven_v4_turbo', voice: 'abcdefghijk' }
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks() })

it('migrates the conversational pair once without overriding a later downgrade', () => {
  const saved = { stt: { providerId: 'elevenlabs', model: 'scribe_v2_realtime' },
    tts: { providerId: 'elevenlabs', model: 'eleven_v3_conversational', voice: 'unchanged' } } as CompanionData['voice']
  const updated = loadVoiceModels(saved, saved)
  expect(updated.stt.model).toBe('scribe_v3_live')
  expect(updated.tts).toMatchObject({ model: 'eleven_v4_turbo', voice: 'unchanged' })
  expect(loadVoiceModels(saved, { ...saved, engineVersion: 2 }).tts.model).toBe('eleven_v3_conversational')
  expect(recordingModel('scribe_v3_live')).toBe('scribe_v3')
  expect(recordingModel('scribe_v2_realtime')).toBe('scribe_v2')
  expect(realtimeModel('scribe_v3')).toBe('scribe_v3_live')
  expect(realtimeModel('scribe_v2')).toBe('scribe_v2_realtime')
})

it('uses one short-lived token, sends one voice and accepts audio before the final frame', async () => {
  vi.stubGlobal('WebSocket', Socket)
  const write = vi.fn()
  const result = receiveDialogue({ ...request, signal: new AbortController().signal }, 'pcm_24000', write)
  await vi.waitFor(() => expect(Socket.current?.onopen).toBeTypeOf('function'))
  expect(token).toHaveBeenCalledWith('elevenlabs_dialogue_token')
  const socket = Socket.current
  socket.onopen!()
  expect(socket.url).toBe('wss://api.elevenlabs.io/v1/text-to-dialogue/stream-input?model_id=eleven_v4_turbo&output_format=pcm_24000')
  expect(socket.send.mock.calls.map(([frame]) => JSON.parse(frame))).toEqual([
    { voices: [request.voice], single_use_token: 'temporary-token' },
    { inputs: [{ text: '你好', voice_id: request.voice }] }, { close_socket: true },
  ])
  socket.emit({ audio: 'AQI=' })
  expect(write).toHaveBeenCalledWith(new Uint8Array([1, 2]))
  socket.emit({ is_final: true })
  await result
  expect(socket.close).toHaveBeenCalled()
})
it.each(['invalid_token_type', { code: 'invalid_token_type' }])('reports a rejected dialogue token without disclosing provider details (%j)', async error => {
  vi.stubGlobal('WebSocket', Socket)
  const result = receiveDialogue({ ...request, signal: new AbortController().signal }, 'pcm_24000', vi.fn())
  await vi.waitFor(() => expect(Socket.current?.onmessage).toBeTypeOf('function'))
  Socket.current.emit({ error, message: 'private-request-data' })
  await expect(result).rejects.toThrow(/^ElevenLabs 对话接口收到的临时令牌类型不匹配，请更新一隅桌面版。$/)
  expect(Socket.current.close).toHaveBeenCalledOnce()
})

it('cancels queued audio and ignores late packets after interruption', async () => {
  vi.stubGlobal('WebSocket', Socket)
  const close = vi.fn(async () => {}), start = vi.fn()
  vi.stubGlobal('AudioContext', class {
    resume = async () => {}
    close = close
    currentTime = 0
    createBuffer() { return { duration: 1, getChannelData: () => new Float32Array(1) } }
    createBufferSource() { return { start, connect: vi.fn() } }
  })
  const began = vi.fn()
  const playback = playDialogue(request, began)
  await vi.waitFor(() => expect(Socket.current?.onmessage).toBeTypeOf('function'))
  const socket = Socket.current
  socket.emit({ audio: 'AQI=' })
  expect(began).toHaveBeenCalledOnce()
  playback.stop()
  socket.emit({ audio: 'AwQ=' })
  await playback.result
  expect(start).toHaveBeenCalledOnce()
  expect(close).toHaveBeenCalled()
  expect(socket.close).toHaveBeenCalled()
})
it('does not count an empty final frame as successful playback', async () => {
  vi.stubGlobal('WebSocket', Socket)
  const result = receiveDialogue({ ...request, signal: new AbortController().signal }, 'pcm_24000', vi.fn())
  await vi.waitFor(() => expect(Socket.current?.onmessage).toBeTypeOf('function'))
  Socket.current.emit({ is_final: true })
  await expect(result).rejects.toThrow('语音流未完成')
})
it('streams protected text once while respecting summary mode and paragraph stops', async () => {
  const stream = vi.fn(), synthesize = vi.fn()
  await createReplySpeechQueue({ provider: { synthesize }, stream, limit: 220, play: vi.fn(), isActive: () => true,
    sanitize: text => text.replace('姓名', '某人'), onLimit: vi.fn() }).speak('姓名。你好！\n\n略过。')
  expect(stream).toHaveBeenCalledOnce()
  expect(stream.mock.calls[0][0]).toMatch(/^某人。\s*你好！$/)
  expect(synthesize).not.toHaveBeenCalled()
})

it('stops even while the native token request is pending', async () => {
  const controller = new AbortController()
  let complete!: (token: string) => void
  token.mockImplementationOnce(() => new Promise<string>(resolve => { complete = resolve }))
  const create = vi.fn()
  vi.stubGlobal('WebSocket', create)
  const reading = receiveDialogue({ ...request, signal: controller.signal }, 'pcm_24000', vi.fn())
  controller.abort()
  await expect(reading).rejects.toMatchObject({ name: 'AbortError' })
  complete('too-late')
  await Promise.resolve()
  expect(create).not.toHaveBeenCalled()
})
