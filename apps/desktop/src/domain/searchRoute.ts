import type { LibraryData } from './models'
import { chatLabel, isChatService, type ChatService } from './chatProviders'

export type SearchPreference = LibraryData['settings']['webSearch']['providerId']
export type SearchProvider = Exclude<SearchPreference, 'model'> | ChatService
export function searchLabel(provider: SearchProvider) {
  if (isChatService(provider)) return chatLabel(provider) + ' 联网搜索'
  return { bing: 'Bing', tencent: '腾讯云', bocha: '博查' }[provider]
}
export function searchRoute(data: LibraryData) {
  const { providerId, fallbackToBing } = data.settings.webSearch
  if (providerId === 'tencent' || providerId === 'bocha' || providerId === 'bing') return { providerId, fallbackToBing } as const
  const chat = data.companion.provider.providerId
  // The offline simulator has no API key. Keep its public-only, keyless
  // route separate from failures on paid services, which never fall back.
  if (providerId === 'model' && chat === 'mock') return { providerId: 'bing', fallbackToBing: false } as const
  if (providerId !== 'model' || !isChatService(chat)) throw new Error('请先选择在线对话模型，或在模型服务中选择独立搜索')
  if (!data.settings.trust.externalAiProcessing) throw new Error('隐私设置已关闭外部 AI 处理，模型联网搜索已暂停')
  return { providerId: chat, fallbackToBing: false } as const
}
