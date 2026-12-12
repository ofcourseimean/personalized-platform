import type { AgentTool } from '../../companion/agent/toolRegistry'
import { useLibraryStore } from '../../../state/useLibraryStore'
import { configureManagedBrowser } from '../managed/native'
import { browserNative } from '../native'
import type { FormPreview } from './model'
import { requestReview } from './panel'

const replies = {
  verified: '已提交表单，网站返回了成功标记和业务回执编号。',
  submitted: '网站已响应提交，尚不能确认办理成功。请先核对网站记录，我不会重复提交。',
  uncertain: '无法确认网站是否收到表单。请先核对网站记录，避免重复提交。',
  cancelled: '核对已取消或过期，没有提交表单。',
  changed: '网页在核对期间发生了变化，没有提交。请重新检查目标页面。',
  invalid: '网站的字段或附件格式校验未通过，没有提交。请检查必填项和文档类型。',
  unavailable: '当前没有可安全提交的普通表单，或页面已变化。请在目标表单页重新发起，没有提交。',
}
export function formReply(result: unknown) {
  const status = (result as {status?:string} | undefined)?.status
  return status && Object.hasOwn(replies,status) ? replies[status as keyof typeof replies] : replies.unavailable
}

export function createFormTool(goal: string): AgentTool {
  let used = false
  let previews = 0
  return {
    definition: {
      name:'browser.review_form', scope:'web', capability:'external', risk:'medium',
      description:'根据最新观察打开本机表单核对面板，由用户选择附件和确认提交。只传引用，不传字段、文件、路径或指令。',
      inputSchema:{type:'object',additionalProperties:false,required:['origin','tabId','observationId'],
        properties:{origin:{type:'string'},tabId:{type:'number'},observationId:{type:'string',minLength:1}}},
    },
    async execute({origin,tabId,observationId}, services, {signal}) {
      if (used || previews >= 2 || !services.browserFormTarget || typeof origin!=='string'||typeof tabId!=='number'||typeof observationId!=='string') return {status:'unavailable'}
      const ref = {origin,tabId,observationId}
      const check = services.browserFormTarget
      const controller = new AbortController()
      const abort = () => controller.abort()
      signal?.addEventListener('abort',abort)
      const unsubscribe = useLibraryStore.subscribe(()=>{ try { check(ref) } catch { abort() } })
      let committing = false
      try {
        if (signal?.aborted) return {status:'cancelled'}
        check(ref)
        const {epoch:expectedEpoch} = await configureManagedBrowser()
        check(ref)
        if (controller.signal.aborted) return {status:'cancelled'}
        previews++
        const preview = await browserNative<FormPreview>('managed_browser_form',{expectedEpoch,request:{kind:'preview',...ref}})
        check(ref)
        if (preview.origin!==origin || new URL(preview.destination).origin!==origin || controller.signal.aborted) return {status:'unavailable'}
        used = true
        const approved = await requestReview(preview,goal,controller.signal)
        if (!approved || controller.signal.aborted) return {status:'cancelled'}
        check(ref)
        committing = true
        const receipt = await browserNative<{status:string}>('managed_browser_form',{expectedEpoch,
          request:{kind:'commit',origin,tabId,previewId:preview.previewId,confirmed:true,...approved}})
        return {status:['verified','submitted'].includes(receipt.status) ? receipt.status : 'uncertain'}
      } catch (error) {
        const code = (error as {browserCode?:string} | null)?.browserCode
        const recoverable = !used && !committing && previews < 2 && !controller.signal.aborted
        if (code==='BROWSER_STALE') return {status:'changed', ...(recoverable?{recoverable:true}:{})}
        if (code==='BROWSER_FORM_UNAVAILABLE') return {status:'unavailable',...(recoverable?{recoverable:true}:{})}
        if (code==='BROWSER_ACTION_BLOCKED') return {status:'unavailable'}
        if (code==='BROWSER_ARGUMENT' && committing) return {status:'invalid'}
        return {status:committing ? 'uncertain' : 'unavailable'}
      } finally {
        unsubscribe()
        signal?.removeEventListener('abort',abort)
      }
    },
  }
}
