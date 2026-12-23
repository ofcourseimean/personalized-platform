import { supportsNameWake } from '../../domain/companionIdentity'
import { normalizePixelEnhancements } from '../../domain/pixelPetEnhancements'
import { selectCompanionTask } from './feedback/taskFeedback'
import type { CompanionVideoLibrary, AgentTask, Asset, CompanionData, CompanionDesktopMode, CompanionMessage, CompanionVideoPlacements, CompanionVideoState, CompanionVisual } from '../../domain/models'
import { normalizeCompanionPetSide, normalizeCompanionPetStyle } from '../../domain/companionPetStyle'
import type { AgentRuntimeStatus } from './agent'
import { isLegacyBrowserSummary } from './browserHistorySummary'

export interface CompanionDesktopSnapshot {
  showcase?: CompanionVideoLibrary
  name: string
  expression: CompanionData['expression']
  appearance: CompanionData['appearance']
  action: CompanionVideoState
  actionLabel: string
  pixelPetSide?: CompanionData['desktop']['pixelPetSide']
  pixelPetStyle?: CompanionData['desktop']['pixelPetStyle']
  pixelPetEnabled: boolean
  pixelEnhancements?: import('../../domain/pixelPetEnhancements').PixelPetEnhancements
  desktopVisible: boolean
  desktopMode: CompanionDesktopMode
  visual: CompanionVisual
  videoPlacements: CompanionVideoPlacements
  assetMimeTypes: Record<string, string>
  previewVideoAssetIds: string[]
  messages: CompanionMessage[]
  voice: { sttEnabled: boolean; sttModel?: string; sttProviderId: CompanionData['voice']['stt']['providerId']; ttsEnabled: boolean; wakeEnabled: boolean; wakeWord: string; wakeSensitivity: CompanionData['voice']['wakeSensitivity']; conversationMode: CompanionData['voice']['conversationMode']; speakerVerification: boolean }
  agentStatus?: AgentRuntimeStatus
  task?: AgentTask
}

export const emptyCompanionDesktopSnapshot: CompanionDesktopSnapshot = {
  name: '小鱼',
  expression: 'calm',
  appearance: { hair: 'ink', outfit: 'linen' },
  action: 'idle',
  actionLabel: '在这一隅陪着你',
  pixelPetEnabled: false,
  pixelPetStyle: 'pixel',
  pixelPetSide: 'right-edge',
  desktopVisible: false,
  desktopMode: 'interactive',
  visual: { type: 'portrait' },
  videoPlacements: {},
  assetMimeTypes: {},
  previewVideoAssetIds: [],
  messages: [],
  voice: { sttEnabled: false, sttProviderId: 'none', ttsEnabled: false, wakeEnabled: false, wakeWord: '小鱼', wakeSensitivity: 'standard', conversationMode: 'short', speakerVerification: true },
}

export function companionVisualAssetIds(snapshot: CompanionDesktopSnapshot) {
  const activeIds = snapshot.visual.type === 'portrait'
    ? snapshot.visual.assetId ? [snapshot.visual.assetId] : []
    : snapshot.visual.type === 'video' ? [
    ...Object.values(snapshot.visual.videos).filter((id): id is string => Boolean(id)),
    ...Object.values(snapshot.visual.clips ?? {}).flatMap((ids) => ids),
  ] : []
  return [...new Set([...activeIds, ...snapshot.previewVideoAssetIds])]
}

export function companionBlobAssetIds(snapshot: CompanionDesktopSnapshot) {
  return snapshot.visual.type === 'portrait' && snapshot.visual.assetId
    ? [snapshot.visual.assetId]
    : []
}

export function companionDesktopSnapshot(companion: CompanionData, _activeView: string, _playing: boolean, assets: Asset[] = [], overrideAction?: CompanionVideoState, agentStatus?: AgentRuntimeStatus, externalAiAllowed = true, desktopModeOverride?: CompanionDesktopMode): CompanionDesktopSnapshot {
  const interactionAction: CompanionVideoState = agentStatus?.phase === 'responding' ? 'speaking' : 'idle'
  const action: CompanionVideoState = overrideAction === 'listening' || overrideAction === 'speaking'
    ? overrideAction
    : interactionAction !== 'idle'
      ? interactionAction
      : overrideAction ?? 'idle'
  const storedVisual = companion.desktop.visual ?? { type: 'portrait', assetId: companion.appearance.portraitAssetId }
  const visual = storedVisual.type === 'video' ? { ...storedVisual, clips: companion.desktop.videoClips ?? storedVisual.clips } : storedVisual
  const previewVideoAssetIds = [...new Set([
    ...Object.values(companion.desktop.videoAssets ?? {}).filter((id): id is string => Boolean(id)),
    ...Object.values(companion.desktop.videoClips ?? {}).flatMap((ids) => ids),
  ])]
  const ids = new Set(companionVisualAssetIds({ ...emptyCompanionDesktopSnapshot, visual, previewVideoAssetIds }))
  const assetMimeTypes = Object.fromEntries(assets.filter((asset) => !asset.deletedAt && ids.has(asset.id)).map((asset) => [asset.id, asset.mimeType]))
  const labels: Record<CompanionVideoState, string> = { celebrating: '一起庆祝', clothes_adjust: '整理衣服', concerned: '认真关切', greeting: '向你问好', hair_adjust: '整理头发', hands_behind_sway: '双手背后轻轻摇晃', hands_clasped: '调整手部姿态', idle: '在这一隅陪着你', lean_forward: '轻轻探身向前', listening: '正在倾听', looking: '看看周围', nodding: '认真点头', playful_sway: '轻快地左右摇晃', shy: '有一点害羞', sleepy: '有些困倦', speaking: '正在回应', stretching: '舒展一下', yawning: '打个哈欠' }
  const task = selectCompanionTask(companion.tasks)
  return { name: companion.name, pixelPetSide: normalizeCompanionPetSide(companion.desktop.pixelPetSide), pixelPetStyle: normalizeCompanionPetStyle(companion.desktop.pixelPetStyle), pixelPetEnabled: companion.desktop.pixelPetEnabled ?? false, pixelEnhancements:normalizePixelEnhancements(companion.desktop.pixelEnhancements), desktopVisible: companion.desktop.visible, videoPlacements: companion.desktop.videoPlacements ?? {}, previewVideoAssetIds, desktopMode: desktopModeOverride ?? companion.desktop.mode, expression: companion.expression, appearance: companion.appearance, action, actionLabel: agentStatus?.phase === 'error' ? agentStatus.message : labels[action], visual, assetMimeTypes, messages: companion.messages.filter(message => !isLegacyBrowserSummary(message)).slice(-100), voice: { sttEnabled: externalAiAllowed && companion.voice.stt.providerId !== 'none', sttModel: companion.voice.stt.model, sttProviderId: companion.voice.stt.providerId, ttsEnabled: externalAiAllowed && companion.voice.tts.providerId !== 'none' && Boolean(companion.voice.tts.voice), wakeEnabled: externalAiAllowed && companion.voice.wakeEnabled && supportsNameWake(companion.name), wakeWord: companion.name, wakeSensitivity: companion.voice.wakeSensitivity, conversationMode: companion.voice.conversationMode, speakerVerification: companion.voice.speakerVerification }, agentStatus, task }
}
