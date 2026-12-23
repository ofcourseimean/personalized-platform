import { afterEach, expect, it, vi } from 'vitest'
import { createPostWakeAudio } from './postWakeAudio'
import { openVoiceRecognition } from './voiceRecognition'

afterEach(() => vi.unstubAllGlobals())

it('does not transcribe a truncated instruction after a slow handshake', () => {
  const send = vi.fn(), ready = vi.fn()
  let start!: () => void
  vi.stubGlobal('WebSocket', class extends EventTarget {
    static OPEN = 1
    readyState = 1
    send = send
    constructor() {
      super()
      start = () => this.dispatchEvent(new MessageEvent('message', { data: '{"message_type":"session_started"}' }))
    }
    close() {}
  })
  const audio = createPostWakeAudio()
  const session = openVoiceRecognition('temporary', audio, {
    active: () => true, ready, partial: vi.fn(), committed: vi.fn(), error: vi.fn(), closed: vi.fn(),
  })
  for (let i = 0; i < 9; i++) audio.push(Array(16000).fill(0.1))
  start()
  expect(ready).toHaveBeenCalledWith(true)
  expect(send).not.toHaveBeenCalled()
  audio.push(Array(1600).fill(0.2))
  expect(send).toHaveBeenCalledOnce()
  session.close()
})

it.each([
  ['scribe_v3_live', 'turn_prediction', '1.8'],
  ['scribe_v2_realtime', 'vad', '1.2'],
])('passes %s and its segmentation strategy through the installed SDK', (model, strategy, silence) => {
  const opened: URL[] = []
  vi.stubGlobal('WebSocket', class extends EventTarget {
    constructor(url: string) { super(); opened.push(new URL(url)) }
    close() {}
  })
  const session = openVoiceRecognition('temporary', createPostWakeAudio(), {
    active: () => true, ready: vi.fn(), partial: vi.fn(), committed: vi.fn(), error: vi.fn(), closed: vi.fn(),
  }, model)
  expect(opened).toHaveLength(1)
  expect(opened[0].origin).toBe('wss://api.elevenlabs.io')
  expect(opened[0].searchParams.get('model_id')).toBe(model)
  expect(opened[0].searchParams.get('commit_strategy')).toBe(strategy)
  expect(opened[0].searchParams.get('vad_silence_threshold_secs')).toBe(silence)
  session.close()
})
