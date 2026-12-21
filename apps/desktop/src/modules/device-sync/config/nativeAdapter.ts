import { availableConfig } from './availableConfig'
import { invoke } from '@tauri-apps/api/core'
import {
  ConfigHandoff,
  configContext,
  type ConfigNative,
  type PublicConfig,
  type SyncConfig,
} from '@yiyu/sync'
import { useLibraryStore } from '../../../state/useLibraryStore'
import { libraryRepository } from '../../../infrastructure/libraryRepository'
import { isDeviceSyncActive, transport } from '../runtime'

const run = <T>(operation: string, input: unknown = {}) =>
  invoke<T>('device_config_native', { operation, input })
function nativeFor(connection: SyncConfig): ConfigNative {
  return {
    authorize: async (request) => {
      await run('authorize', {
        request: JSON.stringify(request),
        context: configContext(request, connection.device, 1),
      })
    },
    revoke: async (request) => {
      await run('revoke', { context: configContext(request, connection.device, 1) })
    },
    identity: () => run('identity'),
    available: () => availableConfig(useLibraryStore.getState().data.companion, (config) =>
      run<PublicConfig>('available', config),
    ),
    seal: (_publicKey, context, config) => run('seal', { context, config }),
    apply: (context, packet) => run('apply', { context, packet }),
    detach: async () => {
      await run('detach')
    },
    state: () => run('state'),
    applyPublic: async (config) => {
      const store = useLibraryStore.getState()
      if (config.model && store.data.companion.provider.providerId === 'openai') {
        // A DeepSeek handoff may refresh its saved model, never switch a live OpenAI session.
        store.setCompanionProvider({ savedModels: { ...store.data.companion.provider.savedModels, deepseek: config.model.model } })
      } else if (config.model)
        store.setCompanionProvider({
          providerId: 'deepseek',
          endpoint: 'https://api.deepseek.com',
          model: config.model.model,
        })
      if (config.voice)
        store.setCompanionVoice({
          stt: {
            providerId: 'elevenlabs',
            endpoint: 'https://api.elevenlabs.io',
            model: config.voice.sttModel,
          },
          tts: {
            providerId: 'elevenlabs',
            endpoint: 'https://api.elevenlabs.io',
            model: config.voice.ttsModel,
            voice: config.voice.voice,
          },
        })
      // Existing wake, auto-speak, permissions and devices are deliberately untouched.
      await libraryRepository.save(useLibraryStore.getState().data)
    },
  }
}
let cached: { identity: string; url: string; client: ConfigHandoff } | undefined
export function desktopConfigHandoff(config: SyncConfig) {
  if (!('__TAURI_INTERNALS__' in window) || !isDeviceSyncActive(config)) return undefined
  const identity = `${config.space}/${config.device}`
  if (!cached || cached.identity !== identity || cached.url !== config.url) {
    cached?.client.close()
    cached = {
      identity,
      url: config.url,
      client: new ConfigHandoff(config, transport, nativeFor(config), () =>
        isDeviceSyncActive(config),
      ),
    }
  }
  return cached.client
}
export async function stopDesktopConfigHandoff() {
  cached?.client.close()
  cached = undefined
  if ('__TAURI_INTERNALS__' in window) await run('revoke-all')
}
