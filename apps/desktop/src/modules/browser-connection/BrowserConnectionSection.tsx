import { configureEdge, browserScope } from './backend'
import { useEffect, useState } from 'react'
import { Globe2, Link2, Square, ShieldCheck } from 'lucide-react'
import { useLibraryStore } from '../../state/useLibraryStore'
import { browserOrigin } from '../../domain/browser'
import { browserConnectionEnabled } from './authority'
import { browserNative, type BrowserConnectionStatus } from './native'
import { connectBrowserSites } from './setup'
import { BrowserSiteCard } from './BrowserSiteCard'
import { TrustedClickInstallation } from './TrustedClickInstallation'
import { BrowserRecordingCard } from './recording/BrowserRecordingCard'
import { BrowserQueryOptions } from './BrowserQueryOptions'
import { BrowserSiteRoutingSettings } from './BrowserSiteRoutingSettings'
import './browser.css'
import { ManagedBrowserSection } from './managed/ManagedBrowserSection'
export function BrowserConnectionSection() {
  const overrides=useLibraryStore(state=>state.data.companion.browser?.profiles?.some(p=>p.useEdge))
  const backend=useLibraryStore(state=>state.data.companion.browser?.backend)
  return <section className="settings-section browser-settings-page">
    <label className="browser-backend-select">
      <span><strong>查询方式</strong><small>{backend === 'managed' ? '独立会话，在后台打开网页。' : '使用 Edge 扩展，沿用日常浏览器的登录。'}</small></span>
      <select aria-label="浏览器工作方式" value={backend ?? 'edge'}
        onChange={event => useLibraryStore.getState().setCompanionBrowser({ backend: event.target.value === 'managed' ? 'managed' : undefined })}>
        <option value="managed">小鱼专用浏览器</option>
        <option value="edge">Edge 扩展（兼容）</option>
      </select>
    </label>
    {backend === 'managed' ? <ManagedBrowserSection /> : <EdgeConnectionSection />}
    {backend === 'managed' && overrides && <details><summary>连接指定网站的 Edge 扩展</summary><EdgeConnectionSection /></details>}
  </section>
}
function EdgeConnectionSection() {
  const settings = useLibraryStore(state => state.data.companion.browser)
  const trust = useLibraryStore(state => state.data.settings.trust.externalAiProcessing)
  const [status, setStatus] = useState<BrowserConnectionStatus>()
  const [code, setCode] = useState(''), [path, setPath] = useState(''), [site, setSite] = useState(''), [error, setError] = useState('')
  const [busy,setBusy]=useState(false),[openSite,setOpenSite]=useState(true)
  const enabled = settings?.enabled ?? false, sites = browserScope(settings,false).sites
  const waiting = sites.filter(value => !status?.browserSites.includes(value))
  const blocked = busy || status?.setupPending === true
  useEffect(() => {
    if (!('__TAURI_INTERNALS__' in window)) return
    let disposed = false
    const refresh = () => { void browserNative<BrowserConnectionStatus>('browser_bridge_status').then(value => { if (!disposed) { setStatus(value); if (value.paired) setCode('') } }).catch(() => undefined) }
    refresh(); const interval = window.setInterval(refresh, 3000)
    return () => { disposed = true; clearInterval(interval) }
  }, [])
  const run = async (action: () => Promise<void>) => { if(busy)return;setBusy(true);setError(''); try { await action() } catch (reason) { setError(reason instanceof Error ? reason.message : '浏览器连接失败') } finally{setBusy(false)} }
  const queue = async(next:string[],target?:string)=>{setStatus(await connectBrowserSites(next,openSite?target:undefined))}
  const addSites = async(next: string[],target?:string) => {
    const configured=useLibraryStore.getState().data.companion.browser
    if(configured?.backend==='managed') throw Error('请在常用网站的「网站选项」中指定使用日常 Edge。')
    const current=configured?.sites??[]
    useLibraryStore.getState().setCompanionBrowser({ sites: [...new Set([...current, ...next])] });setSite('')
    if(status?.paired)await queue(next,target)
    else setError('网站已保存。完成首次扩展安装和配对后，点击网站旁的连接即可在Edge确认，不必重复填写域名。')
  }
  const connect = async () => {
    const current = useLibraryStore.getState().data.companion.browser
    await configureEdge(current,browserConnectionEnabled())
    const value = await browserNative<{code:string}>('browser_bridge_connect'); setCode(value.code)
  }
  return <div className="browser-connection-body browser-direct">
      <div className="setting-row"><div><strong>让小鱼访问已授权网站</strong><span>沿用这个 Edge 的登录状态，网站只在下方添加。</span></div><button type="button" aria-label="允许读取已登录浏览器" aria-pressed={enabled} className={enabled ? 'switch on' : 'switch'} onClick={() => useLibraryStore.getState().setCompanionBrowser({ enabled: !enabled })}><i /></button></div>
      {!trust && <p className="browser-note">外部模型处理当前关闭，AI浏览器查询不会执行；示范学习仍可只在本机记录操作步骤。</p>}
      {enabled && <>
        <div className="browser-connection-status"><span className={`browser-status-dot ${status?.online ? 'online' : ''}`}/><span>{status?.online ? 'Edge 已在线' : status?.paired ? '已配对，等待 Edge 上线' : '先连接 Edge 扩展'}</span>{status?.online && <small>只访问下方网站</small>}</div>
        <details className="browser-install-options" open={!status?.paired}><summary>{status?.paired ? '扩展管理' : '首次连接'}<small>{status?.paired ? '更新、重新配对' : '只需设置一次'}</small></summary><div className="browser-install-body">
        <div className="browser-actions"><button type="button" disabled={busy} onClick={() => void run(async () => setPath(await browserNative<string>('browser_bridge_export')))}><Globe2 size={14} />准备Edge扩展文件</button>{!status?.paired ? <button type="button" disabled={busy} onClick={() => void run(connect)}><Link2 size={14} />生成连接码</button> : <button type="button" disabled={busy} onClick={() => void run(async () => { await browserNative('browser_bridge_disconnect'); setCode(''); setStatus(undefined) })}>断开配对</button>}<button type="button" disabled={busy} onClick={() => void run(async () => { await browserNative('browser_bridge_cancel') })}><Square size={12} />停止读取</button></div>
        <p className="browser-note">在 Edge 打开 edge://extensions → 开发人员模式 → 加载解压缩的扩展，选择下方目录并输入连接码。连接后自动维护，不必每次重新安装。</p>
        {status?.updateRequired&&<p className="browser-note" role="status">扩展需要更新（{status.extensionVersion??'旧版本'} → {status.expectedVersion}）。旧扩展本次需在Edge重新加载一次；之后自动更新。加载了其他目录的副本时，请改用下面的一隅目录。</p>}
        {(path||status?.extensionPath) && <label>扩展目录<input readOnly value={path||status?.extensionPath||''} onFocus={event => event.currentTarget.select()} /></label>}
        {code && <label>连接码（10分钟内有效，请复制到Edge扩展）<input className="browser-code" readOnly value={code} onFocus={event => event.currentTarget.select()} autoComplete="off" /></label>}
        </div></details>
        <TrustedClickInstallation/>
        <BrowserQueryOptions/>
        <BrowserSiteRoutingSettings onChooseSite={setSite}/>
        <div className="browser-sites-heading"><strong>已添加的网站 <small>{sites.length}</small></strong>{sites.length > 0 && <button type="button" disabled={blocked} onClick={() => void run(async()=>{if(!status?.paired)throw new Error('请先完成上方Edge扩展连接，已添加的网站会保留。');const targets=waiting.length?waiting:sites;await queue(targets,targets.length===1?targets[0]:undefined)})}><Link2 size={13}/>连接已添加网站</button>}</div>
        <div className="browser-sites">{sites.map(value => <BrowserSiteCard key={value} site={value} connected={status?.browserSites.includes(value)??false} updateRequired={status?.updateRequired} busy={blocked} onConnect={()=>void run(()=>queue([value],value))}/>)}</div>
        {!sites.length && <div className="browser-sites-empty"><Globe2 size={22}/><span>添加一个常用网站<small>邮箱、学校门户或其他已登录网站</small></span></div>}
        {settings?.backend!=='managed'&&<form className="browser-add-site" onSubmit={event=>{event.preventDefault();void run(async()=>{const value=site.trim();const origin=browserOrigin(/^https?:\/\//u.test(value)?value:`https://${value}`);await addSites([origin],origin)})}}><input aria-label="授权网站域名" value={site} onChange={event => setSite(event.target.value)} placeholder="网站域名，如 mails.tsinghua.edu.cn" autoComplete="off" spellCheck={false}/><button type="submit" disabled={blocked||!site.trim()}>添加并连接</button></form>}
        <label className="browser-open-site"><input type="checkbox" checked={openSite} onChange={event=>setOpenSite(event.target.checked)}/>连接后打开目标网站</label>
        <BrowserRecordingCard/>
        {status?.setupPending&&<p className="browser-note" role="status">已发起本次连接，Edge将打开确认页。点击确认即可，不必重复输入域名；取消或超时后可重试。</p>}
        <p className="browser-privacy-note"><ShieldCheck size={14}/><span>不读取Cookie或密码。普通规划只给模型固定控件语义和必要统计；明确要求理解正文时，节选仍需单独审查发送。最小信息也属于外发，自动脱敏并非绝对保护。登录、导航与检索分别授权，不包含发送、删除或支付。</span></p>
      </>}
      {error && <p role="alert">{error}</p>}
  </div>
}
