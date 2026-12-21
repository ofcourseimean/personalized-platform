import { chatServices, type ChatService } from '../../desktop/src/domain/chatProviders'
import './native'

type Status = { active: ChatService } & Record<ChatService, { model: string; saved: boolean }>
export function chatSettings(): Status {
  const value = JSON.parse(window.YiyuMobile?.chatSettings?.() || '{}')
  if (value.deepseek && value.openai) return value
  return {
    active: 'deepseek',
    deepseek: { model: chatServices.deepseek.model, saved: false },
    openai: { model: chatServices.openai.model, saved: false },
  }
}
export const currentChatLabel = () => chatServices[chatSettings().active].label
