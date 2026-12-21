import type { LibraryData } from './models'

type Provider = LibraryData['companion']['provider']
export const chatServices = {
  deepseek: { label: 'DeepSeek', endpoint: 'https://api.deepseek.com', model: 'deepseek-flash' },
  openai: { label: 'OpenAI', endpoint: 'https://api.openai.com/v1', model: 'gpt-5.4-mini' },
} as const
export type ChatService = keyof typeof chatServices
export function isChatService(id: string): id is ChatService {
  return id === 'openai' || id === 'deepseek'
}
export function chatLabel(id: string) {
  return isChatService(id) ? chatServices[id].label : id === 'mock' ? '本地模拟' : '未支持的服务'
}
export function selectChatService(previous: Provider, id: string): Provider {
  const savedModels = { ...previous.savedModels }
  if (isChatService(previous.providerId) && previous.model.trim()) savedModels[previous.providerId] = previous.model.trim()
  if (!isChatService(id)) return { providerId: 'mock', model: 'mock-companion-v1', endpoint: '', savedModels }
  return { providerId: id, endpoint: chatServices[id].endpoint, model: savedModels[id] || chatServices[id].model, savedModels }
}
