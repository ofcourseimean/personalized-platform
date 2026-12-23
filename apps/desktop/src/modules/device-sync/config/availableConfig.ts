import { handoffModels, type ConfigScope, type PublicConfig } from '@yiyu/sync'
import type { CompanionData } from '../../../domain/models'

type Source = {
  provider: CompanionData['provider']
  voice: Pick<CompanionData['voice'], 'stt' | 'tts'>
}

const transcription = ['scribe_v1', 'scribe_v2', 'scribe_v2_realtime', 'scribe_v3', 'scribe_v3_live']
const synthesis = [
  'eleven_multilingual_v2', 'eleven_flash_v2', 'eleven_flash_v2_5', 'eleven_turbo_v2_5',
  'eleven_v3', 'eleven_v3_conversational', 'eleven_v4', 'eleven_v4_turbo',
]

export async function availableConfig(
  { provider, voice: { stt, tts } }: Source,
  checkKeys: (config: PublicConfig) => Promise<PublicConfig>,
) {
  const config: PublicConfig = {}
  const unavailable: Partial<Record<ConfigScope, string>> = {}
  const model = handoffModels.find((id) => id === provider.model.trim())
  if (provider.providerId !== 'deepseek' ||
    !['https://api.deepseek.com', 'https://api.deepseek.com/v1'].includes(provider.endpoint.replace(/\/$/, '')))
    unavailable.model = provider.providerId === 'openai' ? 'OpenAI 密钥仅在本机使用，请在另一台设备单独配置' : '请在 AI 伙伴设置中选择 DeepSeek 官方服务'
  else if (!model)
    unavailable.model = 'DeepSeek 模型不支持交接，请检查模型 ID，例如 deepseek-flash'
  else config.model = { model }

  const voice = tts.voice.trim(), sttModel = stt.model.trim(), ttsModel = tts.model.trim()
  if (stt.providerId !== 'elevenlabs' || tts.providerId !== 'elevenlabs')
    unavailable.voice = '请将语音识别和朗读都设置为 ElevenLabs'
  else if (!/^[A-Za-z0-9_-]{10,100}$/.test(voice))
    unavailable.voice = '请在 ElevenLabs 语音设置中填写有效的 Voice ID'
  else if (!transcription.includes(sttModel))
    unavailable.voice = 'ElevenLabs 识别模型不支持交接，请检查模型 ID，例如 scribe_v3_live'
  else if (!synthesis.includes(ttsModel))
    unavailable.voice = 'ElevenLabs 朗读模型不支持交接，请检查模型 ID，例如 eleven_v4_turbo'
  else config.voice = { voice, sttModel, ttsModel }

  const available = await checkKeys(config)
  if (config.model && !available.model) unavailable.model = '请在本机保存 DeepSeek 对话 API Key'
  if (config.voice && !available.voice) unavailable.voice = '请在本机保存 ElevenLabs 语音 API Key'
  return { ...available, unavailable }
}
