import { recognitionModels, realtimeModel, speechModels } from '../../domain/voiceModels'
import { KeyRound, Mic2, Trash2, Volume2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useLibraryStore } from '../../state/useLibraryStore'
import { deleteCompanionVoiceKey, hasCompanionVoiceKey, storeCompanionVoiceKey } from '../../infrastructure/companionVoiceProvider'

type VoiceProvider = 'none' | 'elevenlabs' | 'custom'

export function VoiceServiceSettings() {
  const { data, setCompanionVoice } = useLibraryStore()
  const voice = data.companion.voice
  const provider = voice.stt.providerId === voice.tts.providerId ? voice.tts.providerId : 'custom'
  const [key, setKey] = useState('')
  const [keySaved, setKeySaved] = useState(false)
  const [message, setMessage] = useState('启用后，录音和朗读文本将发送给所选语音服务。')

  useEffect(() => {
    void hasCompanionVoiceKey().then(setKeySaved).catch(() => setMessage('暂时无法检查语音密钥'))
  }, [])

  const chooseProvider = (providerId: VoiceProvider) => {
    setKey('')
    if (providerId === 'elevenlabs') {
      setCompanionVoice({
        stt: { providerId, endpoint: 'https://api.elevenlabs.io/v1/speech-to-text', model: voice.stt.model || 'scribe_v3_live' },
        tts: { providerId, endpoint: 'https://api.elevenlabs.io/v1/text-to-speech', model: voice.tts.model || 'eleven_v4_turbo' },
      })
    } else {
      setCompanionVoice({ stt: { providerId }, tts: { providerId }, autoSpeak: providerId === 'none' ? false : voice.autoSpeak, wakeEnabled: providerId === 'none' ? false : voice.wakeEnabled })
    }
  }

  const saveKey = async () => {
    try {
      await storeCompanionVoiceKey(key.trim())
      setKey('')
      setKeySaved(true)
      setMessage('ElevenLabs API Key 已由 Windows 安全存储保护。')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '语音密钥保存失败')
    }
  }

  return <section className="settings-section voice-settings">
    <div className="voice-settings-body">
      <label className="setting-row"><div><strong>语音服务</strong><span>同一入口管理语音识别和语音合成</span></div><select value={provider} onChange={(event) => chooseProvider(event.target.value as VoiceProvider)}><option value="none">关闭</option><option value="elevenlabs">ElevenLabs</option><option value="custom">其他 Provider（预留）</option></select></label>
      {provider === 'elevenlabs' && <>
        <label className="setting-row"><div><strong>Voice ID</strong><span>使用 ElevenLabs 声音库中的 Voice ID</span></div><input value={voice.tts.voice} placeholder="例如 JBFqnCBsd6RMkjVDRZzb" onChange={(event) => setCompanionVoice({ tts: { voice: event.target.value.trim() } })} /></label>
        <div className="compact-settings-grid">
          <label className="setting-row"><div><strong><Volume2 size={13} />朗读模型</strong><span>v4 系列边生成边播，按所选模型计费</span></div>
            <select aria-label="朗读模型" value={voice.tts.model} onChange={event => setCompanionVoice({ tts: { model: event.target.value } })}>
              {!speechModels.some(([id]) => id === voice.tts.model) && <option value={voice.tts.model}>{voice.tts.model}</option>}
              {speechModels.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
          </label>
          <label className="setting-row"><div><strong><Mic2 size={13} />识别模型</strong><span>唤醒对话自动断句，手动听写由你结束</span></div>
            <select aria-label="识别模型" value={realtimeModel(voice.stt.model)} onChange={event => setCompanionVoice({ stt: { model: event.target.value } })}>
              {recognitionModels.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
          </label>
        </div>
        <div className="secret-setting"><KeyRound /><input type="password" autoComplete="off" value={key} placeholder={keySaved ? '语音 Key 已安全保存；输入可替换' : '输入 ElevenLabs API Key'} onChange={(event) => setKey(event.target.value)} /><button disabled={!key.trim()} onClick={() => void saveKey()}>{keySaved ? '替换' : '保存'}</button>{keySaved && <button title="删除 ElevenLabs 密钥" onClick={() => void deleteCompanionVoiceKey().then(() => { setKeySaved(false); setMessage('ElevenLabs API Key 已删除。') })}><Trash2 size={14} /></button>}</div>
      </>}
      <p className="voice-provider-note">{message}</p>
    </div>
  </section>
}
