import { AudioFormat, CommitStrategy, RealtimeEvents, Scribe } from '@elevenlabs/client'
import { realtimeModel } from '../../domain/voiceModels'
import type { createPostWakeAudio } from './postWakeAudio'

export function openVoiceRecognition(token: string, audio: ReturnType<typeof createPostWakeAudio>, callbacks: {
  active: () => boolean
  ready: (truncated: boolean) => void
  partial: (text: string) => void
  committed: (text: string) => void
  error: (message: string) => void
  closed: () => void
}, model?: string) {
  const modelId = realtimeModel(model)
  // The installed SDK forwards this wire value unchanged but lacks the new enum member.
  const strategy = modelId === 'scribe_v3_live' ? 'turn_prediction' as CommitStrategy : CommitStrategy.VAD
  const connection = Scribe.connect({
    token, modelId, languageCode: 'zh', secondaryLanguages: ['en'],
    commitStrategy: strategy, audioFormat: AudioFormat.PCM_16000, sampleRate: 16_000,
    vadSilenceThresholdSecs: modelId === 'scribe_v3_live' ? 1.8 : 1.2, vadThreshold: 0.4, minSpeechDurationMs: 200, minSilenceDurationMs: 700,
    filterBackgroundAudio: false, noVerbatim: true,
  })
  connection.on(RealtimeEvents.SESSION_STARTED, () => {
    if (!callbacks.active()) return
    const truncated = audio.discardTruncated()
    audio.attach((audioBase64) => connection.send({ audioBase64, sampleRate: 16_000 }))
    callbacks.ready(truncated)
  })
  connection.on(RealtimeEvents.PARTIAL_TRANSCRIPT, (event) => { if (callbacks.active()) callbacks.partial(event.text) })
  connection.on(RealtimeEvents.COMMITTED_TRANSCRIPT, (event) => { if (callbacks.active()) callbacks.committed(event.text) })
  connection.on(RealtimeEvents.ERROR, (event) => { if (callbacks.active()) callbacks.error(event.error || '实时转写失败') })
  connection.on(RealtimeEvents.CLOSE, () => { if (callbacks.active()) { audio.detach(); callbacks.closed() } })
  return connection
}
