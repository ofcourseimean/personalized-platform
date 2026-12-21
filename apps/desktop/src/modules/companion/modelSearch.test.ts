import { afterEach, expect, it, vi } from 'vitest'
import { createSeedLibrary } from '../../domain/seed'
import { selectChatService } from '../../domain/chatProviders'
import { useLibraryStore } from '../../state/useLibraryStore'
import { createLiveCompanionApplicationServices } from './liveApplicationServices'
import { buildAgentAccess } from './agent/context'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke }))
afterEach(() => { invoke.mockReset(); vi.unstubAllGlobals() })

it.each(['deepseek','openai'])('sends only the public query to %s and blocks an in-flight service change', async id => {
  vi.stubGlobal('__TAURI_INTERNALS__', {})
  const data = createSeedLibrary()
  data.companion.provider = selectChatService(data.companion.provider, id)
  data.settings.trust.externalAiProcessing = true
  data.companion.permissions.internet = true
  useLibraryStore.setState({data})
  const services = createLiveCompanionApplicationServices(data, buildAgentAccess(data, []))
  invoke.mockResolvedValueOnce([{provider:id, title:'公开资料', url:'https://example.org/', snippet:'摘要'}])
  await services.searchWeb!('公开资料')
  expect(invoke).toHaveBeenCalledWith('web_search', {provider:id, fallbackToBing:false, query:'公开资料'})
  const pending = services.searchWeb!('第二次查询')
  useLibraryStore.setState({data:{...data, companion:{...data.companion, provider:selectChatService(data.companion.provider, 'mock')}}})
  await expect(pending).rejects.toThrow('联网权限或服务已变化')
  expect(invoke).toHaveBeenCalledTimes(1)
})
