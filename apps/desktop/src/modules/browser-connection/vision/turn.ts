import type { AgentPermissionRequest, AgentToolCall } from '../../companion/agent/types'
import { validateArguments } from '../../companion/agent/toolRegistry'
import { loadVision,type VisionConfig } from './config'
import type { Analysis, Box, Capture, Preview, View, VisionInvoke, VisualRequest } from './types'
import { targets, publicTarget, validBox, visualTool, type Target } from './policy'
import { localBrowserFailure } from '../nativeError'

type Active={clip?:Box;image:Capture;targets:Target[];evidence:string;view:View}
type Outcome={data?:unknown;next?:AgentToolCall;stop?:string;verified?:string;uncertain?:boolean;denied?:boolean}
type Review=(request:AgentPermissionRequest)=>Promise<boolean>
const obsolete={stop:'图像与当前页面或目标不一致，旧定位已作废。请重新观察后再操作。'}
const declined={denied:true,stop:'本次视觉请求未获确认，已停止。'}
const actions:Record<string,string>={click:'点击标记 1',hover:'悬停至标记 1',key:'按键',drag:'从标记 1 拖到标记 2'}
const clean=(value:string)=>value.replace(/[\p{Cc}<>*_~\x60[\]#]/gu,' ').replace(/https?:\/\/\S+/giu,'[链接]').trim().slice(0,480)

// Keep images, recognition output and tickets out of assistant messages and tool arguments.
export class VisualTurn {
  private current?:Active
  private sequence=0
  private attempts=0
  private moved=false
  private models=0
  private readonly config:VisionConfig
  private readonly invoke:VisionInvoke
  private readonly ask:Review
  private readonly goal:string
  private readonly guard:()=>void
  private readonly settings:()=>VisionConfig
  constructor(goal:string,invoke:VisionInvoke,ask:Review,guard:()=>void,settings=loadVision){
    this.settings=settings
    this.config=settings()
    this.invoke=invoke
    this.ask=ask
    this.goal=goal
    this.guard=guard
  }
  reset(){this.current=undefined}
  tool(view?:View) {
    if(!view||this.attempts>=12||this.config.mode==='off')return
    return visualTool(this.config.mode==='model'&&this.models<3,this.current?this.sequence:undefined)
  }
  private check(){
    this.guard()
    if(JSON.stringify(this.settings())!==JSON.stringify(this.config))throw Error('授权已变化')
  }
  private async approve(active:Active,preview:Omit<Preview,'image'>){
    this.check()
    const ok=await this.ask({
      tool:visualTool(false),call:{name:'browser.visual',id:crypto.randomUUID(),arguments:{}},
      visualPreview:{...preview,image:'data:image/png;base64,'+active.image.imageBase64},
    })
    this.check()
    return ok
  }
  private async observe(view:View,operation:string,clip?:Box):Promise<Outcome>{
    this.reset()
    if(clip&&!validBox(clip))return obsolete
    const image=await this.invoke<Capture>(view,{kind:'visual_capture',...(clip?{clip}:{})})
    this.check()
    if(!image.ticket||image.observationId!==view.observationId||image.mime!=='image/png'||!image.imageBase64)return obsolete
    const active:Active={clip,image,view,targets:[],evidence:''}
    let analysis:Analysis={}
    if(operation==='model'||operation==='ocr'){
      const {endpoint,model,reuseCompanionKey}=this.config
      if(operation==='model'){
        if(this.goal.length>1000)return {stop:'视觉服务只接收短目标。请缩小本次查询范围。'}
        if(!await this.approve(active,{title:'允许视觉模型查看这张图吗？',accept:'发送这一次',
          detail:view.origin+' · '+model+'\n接收地址 '+endpoint+'\n随图发送的目标为「'+this.goal+'」。已遮盖 '+image.masked+' 处，请核对其余内容可分享。'}))return declined
        this.models++
      }
      analysis=await this.invoke<Analysis>(view,{kind:'analyze',mode:operation,ticket:image.ticket,confirmed:true,
        ...(operation==='model'?{endpoint,model,goal:this.goal,...(reuseCompanionKey?{reuseCompanionKey:true}:{})}:{})})
      this.check()
    }
    active.targets=targets(image,analysis)
    active.evidence=clean(analysis.evidence??analysis.lines?.map(row=>row.text).join(' ')??'')
    this.current=active
    return {data:{frame:++this.sequence,changed:image.changed,masked:image.masked,
      ...(operation==='inspect'?{accessibility:image.structure??[]}:{}),
      targets:active.targets.map((t,i)=>publicTarget(t,i,this.goal,active.targets)),canReview:!!active.evidence}}
  }
  async run(view:View,call:AgentToolCall):Promise<Outcome>{
    const tool=this.tool(view)
    const args=tool&&validateArguments(tool,call.arguments)
    if(!args)return obsolete
    this.attempts++
    let sent=false
    const next={id:crypto.randomUUID(),name:'browser.observe',arguments:{origin:view.origin,tabId:view.tabId}}
    try {
      this.check()
      const op=String(args.operation)
      if(['inspect','ocr','model'].includes(op)){
        if(Object.keys(args).some(k=>!['clip','operation'].includes(k)))return obsolete
        return await this.observe(view,op,args.clip as Box|undefined)
      }
      const active=this.current
      this.reset()
      if(!active||args.frame!==this.sequence||active.view.observationId!==view.observationId||
         active.view.origin!==view.origin||active.view.tabId!==view.tabId||args.clip)return obsolete
      if(op==='review'){
        if(!active.evidence||Object.keys(args).length!==2)return obsolete
        // The displayed observation is evidence for a person, never a model-granted success.
        const confirmed=await this.approve(active,{title:'图中信息符合本次查询吗？',accept:'我已核对',
          detail:this.goal+'\n'+view.origin+' · 图中候选内容\n'+active.evidence})
        if(!confirmed)return declined
        const fresh=await this.invoke<{actionStatus:string;changed:boolean}>(view,{
          kind:'visual_act',action:'review',ticket:active.image.ticket,confirmed:true,
        })
        this.check()
        if(fresh.actionStatus!=='reviewed'||fresh.changed!==false)return obsolete
        return {verified:'你已核对本次图像。识别内容为「'+active.evidence+'」'}
      }
      const start=active.targets[Number(args.target)-1],end=active.targets[Number(args.to)-1]
      if(op==='key'?(!args.key||args.target||args.to):(!start||args.key||(op==='drag'?!end||start.x===end.x&&start.y===end.y:!!args.to)))return obsolete
      const proposal:VisualRequest={kind:'visual_act',confirmed:true,action:op,ticket:active.image.ticket,
        ...(op==='key'?{key:String(args.key)}:start.id!==undefined?{targetId:start.id}:{x:start.x,y:start.y}),
        ...(end?{toX:end.x,toY:end.y}:{})}
      if(!await this.approve(active,{title:'核对网页操作',accept:'执行一次',start,end,
        detail:view.origin+'\n'+this.goal+'\n'+actions[op]+' '+(args.key??clean(start?.name??''))+'。若涉及提交或敏感操作，请停止。'}))return declined
      sent=true
      const result=await this.invoke<{actionStatus:string;changed:boolean}>(view,proposal)
      this.check()
      if(result.actionStatus==='moved'){
        if(this.moved)return {stop:'图形在鼠标移入后持续变化，未按下鼠标。请接手核对。'}
        this.moved=true
        return {data:{hovered:true,dispatched:false,requiresNewPreview:true},next}
      }
      if(result.actionStatus!=='dispatched')return {stop:'网页动作结果待核对，没有重发。',uncertain:true}
      return {data:{dispatched:true,changed:result.changed,requiresVerification:true},next}
    }catch(error){
      this.reset()
      const code=(error as {browserCode?:string})?.browserCode
      if(code==='BROWSER_STALE'||code==='BROWSER_ACTION_BLOCKED')return {data:{stale:true,dispatched:false},next}
      return sent?{stop:'网页操作结果尚未核实，请检查现场。已停止，未重发。',uncertain:true}:{stop:localBrowserFailure(error)}
    }
  }
}
