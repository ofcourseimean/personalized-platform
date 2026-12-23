import type { CompanionData } from './models'

export const recognitionModels = [
  ['scribe_v3_live', 'Scribe v3 Live · 自然停顿'],
  ['scribe_v2_realtime', 'Scribe v2 Realtime · 静音断句'],
] as const

export const speechModels = [
  ['eleven_v4_turbo', 'Eleven v4 Turbo · 实时对话'],
  ['eleven_v4', 'Eleven v4 · 细腻朗读'],
  ['eleven_v3_conversational', 'Eleven v3 Conversational'],
  ['eleven_v3', 'Eleven v3'],
  ['eleven_flash_v2_5', 'Flash v2.5'],
  ['eleven_multilingual_v2', 'Multilingual v2'],
  ['eleven_turbo_v2_5', 'Turbo v2.5'],
  ['eleven_flash_v2', 'Flash v2'],
] as const

export function realtimeModel(id?: string) {
  return id === 'scribe_v3' || id === 'scribe_v3_live' || !id ? 'scribe_v3_live' : 'scribe_v2_realtime'
}
export function recordingModel(id: string) {
  return id === 'scribe_v1' ? id : realtimeModel(id) === 'scribe_v3_live' ? 'scribe_v3' : 'scribe_v2'
}
export function usesDialogue(id: string) {
  return id === 'eleven_v4' || id === 'eleven_v4_turbo' || id === 'eleven_v3_conversational'
}

// Upgrade only the previously deployed conversational pair, once. Manual choices survive reload.
export function loadVoiceModels(seed: CompanionData['voice'], saved?: CompanionData['voice']) {
  const upgrade = !saved?.engineVersion && saved?.stt?.providerId === 'elevenlabs'
    && saved.tts?.providerId === 'elevenlabs' && saved.stt.model === 'scribe_v2_realtime'
    && saved.tts.model === 'eleven_v3_conversational'
  const fresh = !saved?.engineVersion && saved?.stt?.providerId === 'none' && saved.tts?.providerId === 'none'
    && saved.stt.model === 'scribe_v2' && saved.tts.model === 'eleven_flash_v2_5' && !saved.tts.voice
  return {
    engineVersion: 2,
    stt: { ...seed.stt, ...saved?.stt, ...(upgrade || fresh ? { model: 'scribe_v3_live' } : {}) },
    tts: { ...seed.tts, ...saved?.tts, ...(upgrade || fresh ? { model: 'eleven_v4_turbo' } : {}) },
  }
}
