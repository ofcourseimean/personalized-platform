import { resolveField } from './pageStructure'
import { ExecutionSession } from '../task-kernel/session'
import type { BrowserReadRequest,BrowserSnapshot } from './native'
import type { BrowserTaskGoal } from './taskGoal'
import { checkBrowserEvidence } from './evidence'
import { checkBrowserParameter } from './parameters'
import { browserNativeError } from './nativeError'
import { BROWSER_AGENT_LIMITS } from './agentPolicy'
import { assertAttachmentChoice } from './attachmentSelection'
import { extractPageEvidence, supportsSummary, type PageEvidenceRequest } from './pageEvidence'
import { BrowserProgress } from './progress'

import { locateControls, type LocateRequest } from './locate'

interface Observation {origin?:string;tabId?:number;observationId:string;text:string;url:string;title:string;loading:boolean;truncated:boolean;loginState?:string;controls:Array<{id:string;operation:string;name?:string}>}
export interface BrowserEvidenceRequest {origin:string;tabId:number;observationId:string;quotes:string[];answer:string}
export class BrowserExecution {
  readonly session=new ExecutionSession('browser',BROWSER_AGENT_LIMITS.requests + 1)
  private readonly observations=new Map<string,Observation>()
  private readonly progress = new BrowserProgress()
  private readonly task:BrowserTaskGoal|undefined
  private readonly goal:string
  constructor(task:BrowserTaskGoal|undefined,goal:string){this.task=task;this.goal=goal}
  get limits() { return this.progress.limits }
  clearObservations() { this.observations.clear() }
  before(request:BrowserReadRequest){
    if (request.kind !== 'act') {
      this.session.transition(request.kind === 'ensure' ? 'preparing' : 'observing')
      return
    }
    const key=`${request.origin}:${request.tabId}`,page=this.observations.get(key),action=request.interaction
    const control = page?.controls.find(control => control.id === action?.elementId && control.operation === action?.operation)
    if(!page||!action||action.observationId!==page.observationId||page.loading||page.loginState&&page.loginState!=='continued'||!control)throw browserNativeError('BROWSER_STALE:')
    try {
      checkBrowserParameter(this.goal, action, control)
      if (action.operation === 'download') assertAttachmentChoice(this.goal, action.elementId, page.controls)
    } catch (error) {
      if (error instanceof Error) throw Object.assign(error, { browserCode: 'BROWSER_ARGUMENT' })
      throw error
    }
    const attempted = this.progress.check(page, control, action)
    this.session.transition('acting')
    this.observations.delete(key)
    return attempted
  }
  accept(request:BrowserReadRequest,result:BrowserSnapshot,attempted?: ReturnType<BrowserExecution['before']>){
    if (request.kind === 'act' && attempted && result.verified === true) {
      const receipt = result.data as { actionStatus?: string; nextTabId?: number } | undefined
      if (receipt?.actionStatus === 'dispatched') this.progress.dispatched(`${request.origin}:${receipt.nextTabId ?? request.tabId}`, attempted)
    }
    if(!['page','observe'].includes(request.kind)||result.verified!==true)return
    const page=result.data as Observation|undefined
    if (!page || typeof page.observationId !== 'string' || typeof page.text !== 'string') return
    const key = `${request.origin}:${request.tabId}`
    const observation = { ...page, controls: page.controls ?? [] }
    this.observations.set(key, observation)
    return this.progress.observe(key, observation)
  }
  observedLocation(input: Pick<BrowserEvidenceRequest, 'origin' | 'tabId' | 'observationId'>) {
    const page = this.observations.get(`${input.origin}:${input.tabId}`)
    return page?.observationId === input.observationId ? page.url : undefined
  }
  owns(input: Pick<BrowserEvidenceRequest, 'origin' | 'tabId' | 'observationId'>){return this.observations.get(`${input.origin}:${input.tabId}`)?.observationId===input.observationId}
  locate(input: LocateRequest) {
    const page = this.observations.get(`${input.origin}:${input.tabId}`)
    if (!page || page.observationId !== input.observationId || page.loading || page.loginState && page.loginState !== 'continued') {
      throw browserNativeError('BROWSER_STALE:')
    }
    return locateControls(this.goal, page.controls, input.terms)
  }
  extract(input: PageEvidenceRequest) {
    const page = this.observations.get(`${input.origin}:${input.tabId}`)
    if (!page || page.observationId !== input.observationId || page.loading || page.loginState && page.loginState !== 'continued') {
      throw browserNativeError('BROWSER_STALE:')
    }
    if(input.fieldId!==undefined){
      if(page.origin!==input.origin || page.tabId!==input.tabId || page.truncated || new URL(page.url).origin!==input.origin)
        return {excerpts:[],truncated:page.truncated}
      const field=resolveField(page.text,this.goal,input.fieldId,input.phrase)
      if(!supportsSummary(this.task?.summary,input.phrase,field?.value))
        return {excerpts:[],truncated:page.truncated}
      return {excerpts:field?[field.display]:[],anchor:field && JSON.stringify([page.title,field.anchor]),truncated:false}
    }
    if(this.task?.summary)return {excerpts:[],truncated:page.truncated}
    return { excerpts: extractPageEvidence(this.goal, page.text, input.phrase), truncated: page.truncated }
  }
  verify(input:BrowserEvidenceRequest){
    this.session.transition('verifying')
    const page=this.observations.get(`${input.origin}:${input.tabId}`)
    if(!page||page.observationId!==input.observationId||page.loading||page.loginState&&page.loginState!=='continued')throw new Error('没有当前可用页面证据，不能确认目标完成')
    if(!Array.isArray(input.quotes)||input.quotes.length>3)throw new Error('证据必须为1至3段当前页面文字')
    checkBrowserEvidence(this.goal,this.task?.stages?.find(stage => stage.origin === input.origin)?.objective ?? this.task?.objective,page.text,input.quotes,input.answer)
    if (!this.task?.stages || this.task.stages.at(-1)?.origin === input.origin) this.session.transition('verified')
    return {goalVerified:true,answer:input.answer,quotes:input.quotes,url:page.url,title:page.title,partial:page.truncated,scope:'current_page',verified:true}
  }
}
