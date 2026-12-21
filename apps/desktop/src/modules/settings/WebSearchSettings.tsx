import { Globe2, KeyRound, ShieldCheck, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { deleteWebSearchKey, hasWebSearchKey, searchWeb, storeWebSearchKey } from '../../infrastructure/webSearch'
import { chatLabel, isChatService } from '../../domain/chatProviders'
import { searchLabel, searchRoute, type SearchPreference } from '../../domain/searchRoute'
import { useLibraryStore } from '../../state/useLibraryStore'

export function WebSearchSettings() {
  const route = useLibraryStore(s => s.data.settings.webSearch.providerId + ':' + s.data.companion.provider.providerId)
  return <SearchOptions key={route} />
}

function SearchOptions() {
  const { data, setCompanionPermissions, setWebSearchSettings } = useLibraryStore()
  const { providerId } = data.settings.webSearch
  const service = data.companion.provider.providerId
  const follows = providerId === 'model'
  const permissions = data.companion.permissions
  const [webDiagnostic, setWebDiagnostic] = useState('尚未测试联网查询。')
  const [testing, setTesting] = useState(false)
  const [webKey, setWebKey] = useState('')
  const [webKeySaved, setWebKeySaved] = useState(false)
  useEffect(() => {
    if (providerId === 'bing' || providerId === 'model') { setWebKeySaved(false); return }
    void hasWebSearchKey(providerId).then(setWebKeySaved).catch(() => setWebDiagnostic('无法检查本机密钥'))
  }, [providerId])

  const chooseWebSearchProvider = (providerId: SearchPreference) => {
    setWebSearchSettings({ providerId, fallbackToBing: false })
  }
  const saveWebKey = async () => {
    const provider = data.settings.webSearch.providerId
    if (provider === 'bing' || provider === 'model') return
    try {
      await storeWebSearchKey(provider, webKey)
      setWebKey('')
      setWebKeySaved(true)
      setWebDiagnostic('搜索服务 API Key 已由 Windows 安全存储保护。')
    } catch (error) { setWebDiagnostic(error instanceof Error ? error.message : '搜索密钥保存失败') }
  }
  const removeWebKey = async () => {
    const provider = data.settings.webSearch.providerId
    if (provider === 'bing' || provider === 'model') return
    try { await deleteWebSearchKey(provider) }
    catch { setWebDiagnostic('删除失败，请重试。'); return }
    setWebKeySaved(false)
    setWebDiagnostic('搜索服务 API Key 已删除。')
  }
  const checkWebSearch = async () => {
    if (testing) return
    setTesting(true)
    const started = performance.now()
    setWebDiagnostic('正在测试所选搜索服务……')

    try {
      const results = await searchWeb('一隅 软件', searchRoute(data))
      const actual = results[0]?.provider
      if (!actual) throw new Error('没有收到可核验的网页结果。')
      const route = actual === 'bing-fallback' ? 'Bing' : searchLabel(actual)
      setWebDiagnostic(`${route} · ${results.length} 条结果 · ${Math.round(performance.now() - started)} ms`)
    } catch (error) {
      const code = error instanceof Error ? error.message : 'WEB_SEARCH_UNKNOWN'
      if (code.startsWith('WEB_SEARCH_KEY_MISSING')) setWebDiagnostic(follows ? '请在上方保存对话服务的密钥。' : '请先保存搜索密钥。')
      else if (code.startsWith('WEB_SEARCH_HTTP')) setWebDiagnostic('服务拒绝请求，请检查密钥、搜索权限和余额（HTTP ' + code.split(':').at(-1) + '）。')
      else if (code.startsWith('WEB_SEARCH_EMPTY')) setWebDiagnostic('没有收到可核验的网页结果。')
      else setWebDiagnostic(code)
    } finally { setTesting(false) }
  }

  return <section className="settings-section intelligence-section">
    <div className="settings-title"><Globe2 /><div><h3 data-settings-anchor="公开搜索服务 联网搜索 联网查询 腾讯云 博查 Bing 诊断">公开搜索服务</h3><p>只发送查询词。搜索可能单独计费，登录网站仍使用已授权浏览器。</p></div></div>
    <div className="permission-list">
          <div><Globe2 /><span><strong>联网查询</strong><small>{permissions.fullAccess ? '完整程序权限已包含联网查询。' : '允许小鱼使用公开搜索服务。查询词会经过外发保护。'}</small></span><button aria-label="允许伙伴联网查询" disabled={permissions.fullAccess} aria-pressed={permissions.fullAccess || permissions.internet} className={permissions.fullAccess || permissions.internet ? 'switch on' : 'switch'} onClick={() => setCompanionPermissions({ internet: !permissions.internet })}><i /></button></div>
          <div className="web-search-provider"><Globe2 /><span><strong>搜索服务</strong><small>{follows ? isChatService(service) ? '复用 ' + chatLabel(service) + ' 密钥' + (service === 'openai' ? ' · gpt-5.4-mini' : '') : service === 'mock' ? '本地模拟下使用免密钥的 Bing 公开搜索' : '请先选择在线对话服务' : '正在使用独立服务，可切换为跟随对话模型'}</small></span><select aria-label="搜索服务" value={providerId} onChange={(event) => chooseWebSearchProvider(event.target.value as SearchPreference)}><option value="model">跟随对话模型</option><optgroup label="独立搜索 · 兼容旧配置"><option value="tencent">腾讯云 · 轻量版</option><option value="bocha">博查 Web Search</option><option value="bing">Bing · 无密钥</option></optgroup></select></div>
          {!follows && providerId !== 'bing' && <div className="web-search-key"><KeyRound /><span><strong>搜索 API Key</strong><small>{webKeySaved ? '已安全保存；输入新 Key 可替换' : '只保存在 Windows 安全存储中'}</small></span><span className="web-search-key-actions"><input type="password" autoComplete="off" value={webKey} placeholder={webKeySaved ? '已保存' : '输入 API Key'} onChange={(event) => setWebKey(event.target.value)} /><button disabled={!webKey} onClick={() => void saveWebKey()}>{webKeySaved ? '替换' : '保存'}</button>{webKeySaved && <button title="删除搜索服务密钥" onClick={() => void removeWebKey()}><Trash2 size={14} /></button>}</span></div>}
          {!follows && providerId !== 'bing' && <div className="web-search-fallback"><ShieldCheck /><span><strong>失败时应急降级</strong><small>所选服务不可用时临时使用 Bing RSS，并在诊断中明确标注</small></span><button aria-label="允许搜索失败时应急降级" aria-pressed={data.settings.webSearch.fallbackToBing} className={data.settings.webSearch.fallbackToBing ? 'switch on' : 'switch'} onClick={() => setWebSearchSettings({ fallbackToBing: !data.settings.webSearch.fallbackToBing })}><i /></button></div>}
          <div className="web-search-diagnostic"><Globe2 /><span><strong>联网诊断</strong><small>{webDiagnostic}</small></span><button className="ghost-button quiet" disabled={testing} onClick={() => void checkWebSearch()}>测试</button></div>
    </div>
  </section>
}
