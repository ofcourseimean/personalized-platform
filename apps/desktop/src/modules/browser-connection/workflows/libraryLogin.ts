import { createCompanionProvider } from '../../../infrastructure/companionProvider'
import { useLibraryStore } from '../../../state/useLibraryStore'
import { beijingTime } from '../../companion/agent/context'
import type { CompanionTurnOptions } from '../../companion/companionConversation'
import { createPrivacyProtectedProvider } from '../../privacy'
import { assertExternalAiAllowed } from '../../trust/trustPolicy'
import type { LocalSession } from './local'

type Recovery = 'wait' | 'recheck' | 'handoff'
type Observation = {state:string;reason?:string;stage?:string}

// No provider DOM, login reason, identifiers or user conversation. The model
// can choose only a timing strategy for rechecking the business site.
async function recovery(afterNavigation:boolean,options:CompanionTurnOptions,guard:()=>void):Promise<Recovery> {
  const {data}=useLibraryStore.getState()
  const {provider,browser}=data.companion
  const trust=data.settings.trust
  if(!browser?.semanticRouting || !trust.externalAiProcessing || provider.providerId==='mock')return 'recheck'
  const assertAllowed=()=>{
    guard()
    const current=useLibraryStore.getState().data
    if(current.companion.provider!==provider||current.settings.trust!==trust)throw Error('模型或隐私设置已变化')
    assertExternalAiAllowed(provider.providerId,trust,'companion')
  }
  const timeout=AbortSignal.timeout(6000)
  const signal=options.signal?AbortSignal.any([options.signal,timeout]):timeout
  try {
    assertAllowed()
    const model=createPrivacyProtectedProvider(createCompanionProvider(provider),{
      trust:{...trust,outboundProtection:true},assertAllowed,destination:provider.providerId,
      purpose:'选择网页复查时机',reviewEachRequest:browser.confirmQueryEgress,requestReview:options.requestPrivacyReview,
    })
    const result=await model.generate({
      context:{page:'browser-query',companion:{name:'小鱼'},localTime:beijingTime(new Date())},
      messages:[
        {role:'system',content:'只选择一次业务页面复查策略。刚跳转可返回 wait，立即复查返回 recheck，需本人确认返回 handoff。只输出一个选项，不能指定操作或判断是否成功。'},
        {role:'user',content:afterNavigation?'跳转后还没有新的业务证据。':'业务页面状态未明确，尚未开始操作。'},
      ],tools:[],
    },{signal})
    assertAllowed()
    const choice=result.type==='text'?result.text.trim():''
    if(choice==='wait'||choice==='recheck'||choice==='handoff')return choice
    return 'handoff'
  } catch {
    options.signal?.throwIfAborted()
    guard()
    return 'handoff'
  }
}

export async function libraryPreview<T extends Observation>(session:LocalSession,venue:number,
  options:CompanionTurnOptions,observe:()=>Promise<T>,guard:()=>void):Promise<T|Observation> {
  const authorized=useLibraryStore.getState().data.companion.browser?.identitySites?.includes(session.origin)
  let result:Observation|T=await observe()
  if(!authorized)return result
  let attempted=false
  if(result.state==='login'&&result.reason==='library_required'&&!options.resumeBrowserTask){
    guard()
    // Never include seatLogin in the retryable observation loop.
    const login=await session.request<Observation>({kind:'seatLogin',venue})
    guard()
    attempted=true
    if(login.state==='verify')result=await observe()
    else if(login.state==='login')result=login
    else throw Error('图书馆登录回执无效')
  }
  const pending=result.state==='login'&&['managed_pending','library_unknown'].includes(result.reason??'')
  const unknown=result.state==='blocked'&&result.stage==='entry'&&result.reason==='account_unknown'
  if(!pending&&!unknown)return result
  const check=()=>{session.guard();guard()}
  const choice=await recovery(attempted,options,check)
  check()
  if(choice==='handoff')return unknown?{state:'login',reason:'library_unknown'}:result
  if(choice==='wait')await new Promise(resolve=>setTimeout(resolve,900))
  check()
  const fresh=await observe()
  if(fresh.state==='login'&&fresh.reason==='library_required'&&pending)return result
  if(fresh.state==='blocked'&&fresh.reason==='account_unknown')return {state:'login',reason:'library_unknown'}
  return fresh
}
