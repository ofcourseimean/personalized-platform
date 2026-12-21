import { CheckCircle2, KeyRound, Sparkles, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { chatServices, isChatService, selectChatService, type ChatService } from '../../domain/chatProviders'
import { createCompanionProvider, deleteCompanionKey, hasCompanionKey, storeCompanionKey } from '../../infrastructure/companionProvider'
import { useLibraryStore } from '../../state/useLibraryStore'
import { assertExternalAiAllowed } from '../trust/trustPolicy'

export function CompanionSettingsSection() {
  const { data, setCompanionProvider } = useLibraryStore()
  const provider = data.companion.provider
  const id = provider.providerId
  return <section className="settings-section intelligence-section">
    <div className="settings-title"><Sparkles /><div><h3 data-settings-anchor="OpenAI ChatGPT DeepSeek GPT API Key">对话模型</h3><p>对话、想法工坊、朝问和任务规划共用。切换时保留各自的模型与密钥。</p></div></div>
    <div className="settings-subsection">
      <label className="setting-row"><div><strong>服务提供方</strong><span>{isChatService(id) ? chatServices[id].endpoint : '本地模拟不调用在线模型'}</span></div>
        <select aria-label="对话服务" value={id} onChange={event => setCompanionProvider(selectChatService(provider, event.target.value))}>
          <option value="mock">本地模拟 · 离线</option><option value="deepseek">DeepSeek</option><option value="openai">OpenAI · ChatGPT 系列</option>
          {id === 'custom' && <option value="custom" disabled>自定义服务暂不可用</option>}
        </select>
      </label>
      {isChatService(id) && <ModelCredentials key={id} service={id} />}
    </div>
  </section>
}

function ModelCredentials({ service }: { service: ChatService }) {
  const { data, setCompanionProvider } = useLibraryStore()
  const [message, setMessage] = useState('')
  const [key, setKey] = useState('')
  const [saved, setSaved] = useState(false)
  const [busy, setBusy] = useState(false)
  const { label, model } = chatServices[service]
  useEffect(() => {
    let current = true
    void hasCompanionKey(service).then(ok => { if (current) setSaved(ok) }).catch(() => setMessage('无法检查本机密钥'))
    return () => { current = false }
  }, [service])
  async function run(action: 'test' | 'save' | 'delete') {
    setBusy(true)
    try {
      if (action === 'test') {
        assertExternalAiAllowed(service, data.settings.trust, 'companion')
        setMessage('正在测试连接…')
        setMessage(await createCompanionProvider(data.companion.provider).testConnection())
      } else {
        if (action === 'save') await storeCompanionKey(key.trim(), service)
        else await deleteCompanionKey(service)
        setKey('')
        setSaved(action === 'save')
        setMessage(action === 'save' ? '密钥已保存在本机。' : '本机密钥已删除。')
      }
    } catch (error) { setMessage(action === 'test' ? error instanceof Error ? error.message : String(error).slice(0, 180) : '本机密钥更新失败') }
    finally { setBusy(false) }
  }
  return <>
    <label className="setting-row"><div><strong>模型 ID</strong><span>默认 {model}，需支持工具调用。</span></div>
      <input disabled={busy} value={data.companion.provider.model} placeholder={model} onChange={event => { setMessage(''); setCompanionProvider({ model: event.target.value.trim() }) }} /></label>
    <div className="secret-setting"><KeyRound />
      <input type="password" autoComplete="off" aria-label={label + ' API Key'} disabled={busy} value={key} placeholder={saved ? '已保存，输入新密钥可替换' : '输入 ' + label + ' API Key'} onChange={event => setKey(event.target.value)} />
      <button disabled={busy || !key.trim()} onClick={() => void run('save')}>{saved ? '替换' : '保存'}</button>
      {saved && <button disabled={busy} title="删除当前服务密钥" onClick={() => void run('delete')}><Trash2 size={14} /></button>}
    </div>
    <div className="provider-test"><button disabled={busy || !!key || !data.companion.provider.model} className="ghost-button" onClick={() => void run('test')}><CheckCircle2 size={14} />测试连接</button>
      <span role="status">{message || (service === 'openai' ? '使用 OpenAI API 密钥，与 ChatGPT 订阅分开计费。' : '密钥仅用于所选官方服务。')}</span></div>
  </>
}
