import type {AgentToolCall, AgentToolResult} from '../../companion/agent/types'
import type {RouteHints} from './experience'

const regions=['sidebar','navigation','header','dialog','table','list','main','content']
const operations=['navigate','invoke','search','select','scroll','fill']
export const navigationKinds=regions.flatMap(region=>operations.map(operation=>region+'/'+operation))
type Control={id:string;region?:string;operation:string}
type Page={observationId?:string;controls?:Control[];actionStatus?:string;loading?:boolean;loginState?:string}

// Carry the broad role and operation across a receipt, never the control name,
// query text or target reference. Only a subsequent observation can credit it.
export class NavigationMemory {
  private current?:Page
  private pending?:string
  private readonly hints:RouteHints
  constructor(hints:RouteHints){this.hints=hints}
  observe(call:AgentToolCall,result:AgentToolResult){
    const data=result.data as {verified?:boolean;data?:Page;pageProgress?:string}|undefined
    const page=data?.data
    const ok=result.success&&data?.verified===true
    if(call.name==='browser.act'){
      const args=call.arguments as {observationId?:string;elementId?:string;operation?:string}
      const control=this.current?.controls?.find(c=>c.id===args?.elementId&&c.operation===args.operation)
      if(control&&args.observationId===this.current?.observationId&&control.region){
        const hint=control.region+'/'+control.operation
        if(navigationKinds.includes(hint)){
          if(ok&&page?.actionStatus==='dispatched')this.pending=hint
          else if(result.error?.browserCode==='BROWSER_NO_PROGRESS')this.hints.observe(hint,false)
        }
      }
      this.current=undefined
    }else if(call.name==='browser.observe'||call.name==='browser.read_page'){
      this.current=ok&&page?.observationId&&!page.loading&&(!page.loginState||page.loginState==='continued')?page:undefined
      if(this.pending&&this.current){
        this.hints.observe(this.pending,data?.pageProgress!=='unchanged')
        this.pending=undefined
      }
    }else if(call.name==='browser.ensure_page'||call.name==='browser.tabs'){
      this.current=undefined
      this.pending=undefined
    }
  }
}
