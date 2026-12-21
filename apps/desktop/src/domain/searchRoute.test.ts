import { it, expect } from 'vitest'
import { createSeedLibrary } from './seed'
import { selectChatService } from './chatProviders'
import { searchRoute } from './searchRoute'

it('follows the authorized model without using a fallback provider and restores model preferences', () => {
  const library = createSeedLibrary()
  const chat = library.companion
  expect(searchRoute(library)).toEqual({providerId:'bing',fallbackToBing:false})
  chat.provider = selectChatService(chat.provider, 'deepseek')
  library.settings.trust.externalAiProcessing = true
  chat.provider.model = 'deepseek-v4-pro'
  expect(searchRoute(library).providerId).toBe('deepseek')
  chat.provider = selectChatService(chat.provider, 'openai')
  expect(chat.provider.model).toBe('gpt-5.4-mini')
  expect(searchRoute(library)).toEqual({providerId:'openai',fallbackToBing:false})
  library.settings.trust.externalAiProcessing = false
  expect(() => searchRoute(library)).toThrow('隐私')
  library.settings.webSearch = {providerId:'bocha',fallbackToBing:true}
  expect(searchRoute(library)).toEqual(library.settings.webSearch)
  chat.provider = selectChatService(chat.provider, 'deepseek')
  expect(chat.provider.model).toBe('deepseek-v4-pro')
})
