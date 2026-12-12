import type { AgentTask } from '../../../domain/models'
import { createComputerService } from '../../../infrastructure/computerService'
import { createTextToSpeechProvider } from '../../../infrastructure/companionVoiceProvider'
import { useLibraryStore } from '../../../state/useLibraryStore'
import { PrivacySession } from '../../privacy'
import { assertExternalAiAllowed } from '../../trust/trustPolicy'
import { taskAbortError, waitForTaskRead } from './taskRun'

interface PreparedSpeech {
  blob: Blob
  path?: string
}

export interface RecordingContext {
  id: string
  path: string
  startedAt: number
  narration: Array<{ path: string; startMs: number }>
}

export function waitFor(durationMs: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(taskAbortError())
    const cancel = () => {
      window.clearTimeout(timer)
      reject(taskAbortError())
    }
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', cancel)
      resolve()
    }, durationMs)
    signal.addEventListener('abort', cancel, { once: true })
  })
}

export function playAudio(blob: Blob, signal: AbortSignal, audioRef: { current?: HTMLAudioElement }) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(taskAbortError())
    const url = URL.createObjectURL(blob)
    const audio = new Audio(url)
    audioRef.current = audio
    let settled = false
    const finish = (error?: unknown) => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', cancel)
      if (audioRef.current === audio) audioRef.current = undefined
      URL.revokeObjectURL(url)
      if (error) reject(error)
      else resolve()
    }
    const cancel = () => {
      audio.pause()
      finish(taskAbortError())
    }
    audio.onended = () => finish()
    audio.onerror = () => finish(new Error('VOICE_PLAYBACK_FAILED:旁白播放失败'))
    signal.addEventListener('abort', cancel, { once: true })
    void audio.play().catch(finish)
  })
}

export function resultRecord(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('任务动作没有返回有效结果')
  return value as Record<string, unknown>
}

export async function prepareSpeech(task: AgentTask, signal: AbortSignal) {
  const speechSteps = task.steps.filter(step => step.action === 'speech.say' && step.status !== 'skipped'
    && (step.status !== 'completed' || task.steps.some(item => item.action === 'screen.record_start')))
  if (!speechSteps.length) return new Map<string, PreparedSpeech>()
  const data = useLibraryStore.getState().data
  const voice = data.companion.voice
  if (voice.tts.providerId === 'none' || !voice.tts.voice) throw new Error('请先在 AI 伙伴设置中配置伙伴的语音合成')
  assertExternalAiAllowed(voice.tts.providerId, data.settings.trust, 'voice')
  const provider = createTextToSpeechProvider(voice.tts)
  const privacy = new PrivacySession(data.settings.trust.privateDictionary)
  const needsFiles = task.steps.some((step) => step.action === 'screen.record_start')
  if (needsFiles && !data.companion.computer.enabled) throw new Error('请先在 AI 伙伴设置中开启电脑能力')
  const computer = createComputerService(data.companion.computer)
  const prepared = new Map<string, PreparedSpeech>()
  try {
    for (const step of speechSteps) {
      if (signal.aborted) throw taskAbortError()
      const spoken = data.settings.trust.outboundProtection ? privacy.sanitize(step.text ?? '').text : step.text ?? ''
      const blob = await waitForTaskRead(() => provider.synthesize(spoken), signal)
      let path: string | undefined
      if (needsFiles) {
        const bytes = [...new Uint8Array(await blob.arrayBuffer())]
        signal.throwIfAborted()
        const saved = resultRecord(await computer.execute({ action: 'media_narration_save', params: { bytes } }, false))
        path = typeof saved.path === 'string' ? saved.path : undefined
        if (!path) throw new Error('旁白音频没有返回保存路径')
      }
      prepared.set(step.id, { blob, path })
    }
    return prepared
  } catch (error) {
    const paths = [...prepared.values()].flatMap((item) => item.path ? [item.path] : [])
    if (paths.length) await computer.execute({ action: 'media_narration_cleanup', params: { paths } }, false).catch(() => undefined)
    throw error
  }
}
