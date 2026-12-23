import { invoke } from '@tauri-apps/api/core'
import { usesDialogue } from '../domain/voiceModels'

export interface VoiceStream {
  stop(): void
  pause(paused: boolean): void
}
export interface DialogueOptions {
  text: string
  model: string
  voice: string
  signal: AbortSignal
}

const invalid = () => new Error('ElevenLabs 返回的音频数据不完整或格式异常。')

// Only expose known error categories. Provider messages can contain request details.
function dialogueError(frame: { error: unknown; code?: string; status?: string }) {
  const error = frame.error
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : error
  if ([code, frame.code, frame.status].includes('invalid_token_type')) {
    return new Error('ElevenLabs 对话接口收到的临时令牌类型不匹配，请更新一隅桌面版。')
  }
  return new Error('ElevenLabs 拒绝了这次语音合成请求。')
}
export async function receiveDialogue({ voice, model, text, signal }: DialogueOptions,
  format: 'pcm_24000' | 'mp3_44100_128', write: (chunk: Uint8Array<ArrayBuffer>) => void) {
  if (!usesDialogue(model) || !/^[\w-]{10,100}$/.test(voice) || !text.trim() || [...text].length > 5000)
    throw new Error('请检查朗读模型、Voice ID 和文本长度。')
  signal.throwIfAborted()
  const token = await new Promise<string>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    void invoke<string>('elevenlabs_dialogue_token').then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', abort))
  })
  signal.throwIfAborted()
  await new Promise<void>((resolve, reject) => {
    const socket = new WebSocket('wss://api.elevenlabs.io/v1/text-to-dialogue/stream-input?model_id=' + model + '&output_format=' + format)
    let bytes = 0, done = false
    let timer: ReturnType<typeof setTimeout>
    const abort = () => finish(signal.reason)
    const finish = (error?: unknown) => {
      if (done) return
      done = true
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      socket.onclose = socket.onerror = socket.onopen = socket.onmessage = null
      socket.close()
      if (error) reject(error)
      else resolve()
    }
    const resetTimer = () => {
      clearTimeout(timer)
      timer = setTimeout(() => finish(new Error('ElevenLabs 语音流等待超时，30 秒内未收到新的音频。')), 30000)
    }
    signal.addEventListener('abort', abort, { once: true })
    resetTimer()
    socket.onerror = socket.onclose = () => finish(new Error('ElevenLabs 语音连接在合成完成前中断。'))
    socket.onopen = () => {
      try {
        socket.send(JSON.stringify({ voices: [voice], single_use_token: token }))
        socket.send(JSON.stringify({ inputs: [{ text, voice_id: voice }] }))
        socket.send(JSON.stringify({ close_socket: true }))
      } catch { finish(invalid()) }
    }
    socket.onmessage = ({ data }) => {
      if (done || signal.aborted) return
      try {
        if (typeof data !== 'string' || data.length > 12_000_000) throw invalid()
        const frame = JSON.parse(data)
        if (frame.error) return finish(dialogueError(frame))
        if (frame.audio) {
          const chunk = Uint8Array.from(atob(frame.audio), c => c.charCodeAt(0))
          bytes += chunk.length
          if (bytes > 32_000_000) throw invalid()
          if (chunk.length) {
            try { write(chunk) }
            catch { return finish(new Error('已收到 ElevenLabs 音频，但本机处理音频失败。')) }
            resetTimer()
          }
        }
        if (frame.is_final === true) finish(bytes ? undefined : new Error('ElevenLabs 语音流未完成，服务端未返回音频。'))
      } catch { finish(invalid()) }
    }
  })
}

// Task narration needs an MP3 file. Conversational replies instead schedule PCM as it arrives.
export async function dialogueFile(options: DialogueOptions) {
  const parts: BlobPart[] = []
  await receiveDialogue(options, 'mp3_44100_128', bytes => parts.push(bytes))
  return new Blob(parts, { type: 'audio/mpeg' })
}

export function playDialogue(request: Omit<DialogueOptions, 'signal'>, started: () => void) {
  const controller = new AbortController()
  const context = new AudioContext()
  let next = 0, pending = 0, tail: number | undefined
  let resolveDrain: () => void
  const drained = new Promise<void>(resolve => { resolveDrain = resolve })
  let stopped = false
  const stop = () => {
    if (stopped) return
    stopped = true
    controller.abort()
    resolveDrain()
    if (context.state !== 'closed') void context.close().catch(() => {})
  }
  const pause = (paused: boolean) => {
    if (context.state === 'closed') return
    void (paused ? context.suspend() : context.resume()).catch(stop)
  }
  let complete = false
  const result = (async () => {
    try {
      await context.resume()
      await receiveDialogue({ ...request, signal: controller.signal }, 'pcm_24000', bytes => {
        let chunk = bytes
        if (tail !== undefined) {
          chunk = new Uint8Array(bytes.length + 1)
          chunk[0] = tail
          chunk.set(bytes, 1)
        }
        tail = chunk.length % 2 ? chunk.at(-1) : undefined
        const samples = Math.floor(chunk.length / 2)
        if (!samples) return
        const buffer = context.createBuffer(1, samples, 24000)
        const view = new DataView(chunk.buffer, chunk.byteOffset)
        const channel = buffer.getChannelData(0)
        for (let i = 0; i < samples; i++) channel[i] = view.getInt16(i * 2, true) / 32768
        const source = context.createBufferSource()
        source.buffer = buffer
        source.connect(context.destination)
        if (!next) started()
        next = Math.max(next, context.currentTime + 0.02)
        pending++
        source.onended = () => { source.disconnect(); if (--pending === 0 && complete) resolveDrain() }
        source.start(next)
        next += buffer.duration
      })
      if (tail !== undefined || !next) throw invalid()
      complete = true
      if (pending) await drained
    } catch (error) {
      if (!controller.signal.aborted) throw error
    } finally { stop() }
  })()
  return { stop, pause, result }
}
