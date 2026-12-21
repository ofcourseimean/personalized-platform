import { useState } from 'react'
import { chatServices, type ChatService } from '../../../desktop/src/domain/chatProviders'
import { chatSettings } from '../chatSettings'

export function ModelSettings() {
  const status = chatSettings()
  const [id, select] = useState<ChatService>(status.active)
  const [draft, edit] = useState('')
  const [model, setModel] = useState(status.openai.model)
  const [message, tell] = useState('')
  const { label } = chatServices[id]
  const { saved } = status[id]
  function update(clear: boolean) {
    if (clear && !confirm('删除本机的 ' + label + ' 密钥？')) return
    const ok = window.YiyuMobile?.configureChat?.(id, model, draft.trim(), clear)
    edit('')
    tell(!ok ? '未能更新。请先结束手机代办，再检查模型 ID 和密钥。' : clear ? '已删除本机密钥。' : '已启用 ' + label + '。')
  }
  return <section className="paper-card">
    <h2>模型服务</h2>
    <p className="footnote">当前使用 {chatServices[status.active].label} · {status[status.active].saved ? status[status.active].model : '未配置密钥'}</p>
    <label>对话、想法工坊与手机代办
      <select value={id} onChange={event => {
        select(event.target.value as ChatService)
        setModel(status.openai.model)
        edit('')
        tell('')
      }}>
        <option value="deepseek">DeepSeek</option>
        <option value="openai">OpenAI · ChatGPT 系列</option>
      </select>
    </label>
    {id === 'openai' && <label>模型 ID<input value={model} onChange={event => setModel(event.target.value)} /></label>}
    <label>{label} API Key
      <input type="password" autoComplete="off" value={draft} placeholder={saved ? '已保存，留空沿用' : '输入本机密钥'} onChange={event => edit(event.target.value)} />
    </label>
    <button disabled={!window.YiyuMobile?.configureChat || (!saved && !draft.trim()) || (id === 'openai' && !model.trim())} onClick={() => update(false)}>保存并使用</button>
    {saved && <button onClick={() => update(true)}>删除本机密钥</button>}
    <p role="status">{message}</p>
    <p className="footnote">{id === 'openai' ? 'OpenAI API 与 ChatGPT 订阅分开计费，密钥仅在本机使用。' : '可沿用电脑交接的 DeepSeek 配置。输入新密钥会替换本机交接配置。'}密钥由 Android Keystore 保护。</p>
  </section>
}
