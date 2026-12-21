import { useLibraryStore } from '../../../state/useLibraryStore'
import { hasCompanionKey } from '../../../infrastructure/companionProvider'
import { localBrowserFailure,browserNativeError } from '../nativeError'
import { useEffect,useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { visionChatService,endpoints,isLocal,loadVision,saveVision,validConfig,validEndpoint,type VisionMode } from './config'
import { clearHints,hintCount } from './experience'
import './vision.css'

export function VisionSettings(){
  const [value,edit]=useState(loadVision)
  const [secret,setSecret]=useState('')
  const [saved,mark]=useState(false)
  const [notice,tell]=useState('')
  const [count,setCount]=useState(hintCount)
  const [busy,setBusy]=useState(false)
  const {mode,endpoint,model,learn,reuseCompanionKey}=value
  const service=visionChatService(endpoint)
  const matches=useLibraryStore(s=>s.data.companion.provider.providerId===service)
  const label=service==='openai'?'OpenAI':'DeepSeek'
  const [testing,askTest]=useState(false)
  const local=isLocal(endpoint)
  useEffect(()=>{
    let current=true
    mark(false)
    if(mode==='model'&&validEndpoint(endpoint)&&'__TAURI_INTERNALS__' in window)
      void (reuseCompanionKey&&service?hasCompanionKey(service):invoke<boolean>('managed_browser_vision_key',{endpoint,action:'has'})).then(ok=>{if(current)mark(ok)}).catch(()=>{})
    return ()=>{current=false}
  },[endpoint,mode,reuseCompanionKey,service])
  function change(patch:Partial<typeof value>){
    tell('');askTest(false)
    const next={...value,...patch}
    // Hidden drafts must never prevent revoking model access.
    if(next.mode!=='model'&&!validConfig(next))edit({...loadVision(),mode:next.mode,learn:next.learn})
    else edit(next)
    if(patch.endpoint!==undefined||patch.mode!==undefined||patch.reuseCompanionKey!==undefined){setSecret('');mark(false)}
  }
  async function probe(){
    askTest(false)
    if(!validConfig(value)||secret||JSON.stringify(value)!==JSON.stringify(loadVision()))return tell('请先保存有效的视觉服务配置。')
    const {settings,companion}=useLibraryStore.getState().data
    if(reuseCompanionKey&&companion.provider.providerId!==service)return tell('对话服务已变更，请检查密钥选择。')
    if(!local&&(!settings.trust.externalAiProcessing||!(companion.permissions.internet||companion.permissions.fullAccess)))return tell('外部测试需要联网和外部 AI 处理授权。')
    if(!local&&!saved)return tell('请先保存模型密钥。')
    setBusy(true)
    try{
      const result=await invoke<{matched:boolean}>('managed_browser_vision_probe',{endpoint,model,reuseCompanionKey:!!reuseCompanionKey,confirmed:true})
      tell(result.matched?'测试通过，模型定位到了合成图中的目标。':'模型返回了结果，但没有准确定位。请核对模型是否支持识图。')
    }catch(error){tell(localBrowserFailure(browserNativeError(error)))}
    finally{setBusy(false)}
  }
  async function apply(remove=false){
    askTest(false)
    if(!remove&&!validConfig(value))return tell('请填写可用的模型 ID 和本机接口地址。')
    setBusy(true)
    try {
      if(remove){
        await invoke('managed_browser_vision_key',{endpoint,action:'delete'})
        setSecret('');mark(false);tell('已删除这个地址的密钥。')
        return
      }
      if(mode==='model'&&reuseCompanionKey&&!matches)return tell('当前对话与视觉服务不同，请改用独立密钥。')
      if(mode==='model'&&!reuseCompanionKey&&secret.trim()){
        await invoke('managed_browser_vision_key',{endpoint,action:'store',key:secret.trim()})
        mark(true);setSecret('')
      }else if(mode==='model'&&!local&&!saved)return tell('请先保存所选服务的密钥。')
      saveVision(value)
      if(!learn){clearHints();setCount(0)}
      tell('设置已保存在本机，下一轮生效。')
    }catch{tell('未能完成保存，请检查本机安全存储和接口地址。')}
    finally{setBusy(false)}
  }
  return <details className="browser-install-options browser-advanced">
    <summary data-settings-anchor="视觉辅助与执行经验 网页看图">视觉辅助与执行经验</summary>
    <div className="browser-install-body vision-settings">
      <label>网页视觉辅助<select value={mode} disabled={busy} onChange={e=>change({mode:e.target.value as VisionMode})}>
        <option value="off">关闭</option><option value="local">本机识字与控件定位</option><option value="model">本机识字与独立视觉模型</option>
      </select></label>
      <small>仅限已允许页面操作的网站。截图留在本机，发送给独立模型前展示图片、目标和地址。视觉点击、拖动及按键需逐次确认。敏感信息可能未完全遮挡。</small>
      {mode==='model'&&<>
        <label>视觉服务<select disabled={busy} value={local?'local':Object.keys(endpoints).find(k=>endpoints[k as keyof typeof endpoints]===endpoint)??'local'}
          onChange={e=>{
            const selected=e.target.value as keyof typeof endpoints
            change({endpoint:endpoints[selected],model:selected==='DeepSeek'?'deepseek-flash':selected==='OpenAI'?'gpt-5.4-mini':'',reuseCompanionKey:false})
          }}>
          {Object.keys(endpoints).map(k=><option key={k} value={k}>{k==='local'?'本机兼容服务':k}</option>)}
        </select></label>
        <label>完整接口地址<input value={endpoint} disabled={busy} readOnly={validEndpoint(endpoint)&&!local} onChange={e=>change({endpoint:e.target.value})}/></label>
        <label>模型 ID<input placeholder="填写支持图片输入的模型 ID" value={model} disabled={busy} onChange={e=>change({model:e.target.value.trim()})}/></label>
        {service&&<label><span><input type="checkbox" checked={!!reuseCompanionKey} disabled={busy||!matches&&!reuseCompanionKey}
          onChange={e=>change({reuseCompanionKey:e.target.checked})}/> 使用当前 {label} 对话密钥{!matches?'（请先切换到同一对话服务）':''}</span></label>}
        {!reuseCompanionKey&&<div className="vision-actions"><input type="password" autoComplete="off" aria-label="独立视觉密钥" disabled={busy}
          placeholder={saved?'已安全保存，输入可替换':local?'本机密钥（可选）':'视觉服务密钥'} value={secret} onChange={e=>setSecret(e.target.value)}/>
          {saved&&<button type="button" disabled={busy} onClick={()=>void apply(true)}>删除密钥</button>}
        </div>}
        {testing?<div className="vision-actions">
          <small>发送一张程序生成的图形到 {endpoint}，不含窗口或网页数据。外部接口可能收取一次调用费用。</small>
          <button type="button" onClick={()=>askTest(false)}>取消</button>
          <button type="button" onClick={()=>void probe()}>发送测试图</button>
        </div>:<button type="button" disabled={busy} onClick={()=>askTest(true)}>测试识图</button>}
        <small>密钥仅用于上方完整地址。外部服务可能收费，每轮最多发送三张图。本机服务使用带端口的回环地址。</small>
      </>}
      <label><span><input type="checkbox" checked={learn} disabled={busy} onChange={e=>change({learn:e.target.checked})}/> 记住同站同类任务的观察方式</span>
        <small>只在本机保存方法名和站点类别摘要，最多 40 条、30 天。关闭并保存后清空，不保留页面内容。</small></label>
      <div className="vision-actions"><button type="button" disabled={busy} onClick={()=>void apply()}>保存设置</button>
        <button type="button" disabled={!count||busy} onClick={()=>{clearHints();setCount(0);tell('已清空执行经验。')}}>清空经验（{count}）</button></div>
      <small role="status">{notice}</small>
    </div>
  </details>
}
