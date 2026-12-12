import { useLibraryStore } from '../../../state/useLibraryStore'
import type { BrowserTaskGoal } from '../taskGoal'

type Channel='main'|'desktop'
type Pending={channel:Channel;goal:string;origin:string;epoch:number;identity:string;expires:number;ready?:boolean;resumeTask?:BrowserTaskGoal}
let pending:Pending|undefined,resuming:Pending|undefined,timer:ReturnType<typeof setTimeout>|undefined
const receivers=new Map<Channel,(goal:string)=>boolean>()
const identity=()=>{const {data}=useLibraryStore.getState();return JSON.stringify([data.companion.browser,data.companion.provider,data.settings.trust,data.companion.permissions])}
/** One local continuation, never page contents, credentials, IDs or model output. */
export function cancelBrowserHandoff(){pending=undefined;resuming=undefined;clearTimeout(timer);timer=undefined}
export function armBrowserHandoff(channel:Channel,goal:string,origin:string,epoch:number,resumeTask?:BrowserTaskGoal){
  cancelBrowserHandoff()
  if(!goal.trim()||goal.length>1200||/密码|password|Bearer\s|token\s*[:=]|[?&#]/iu.test(goal))return
  pending={channel,goal,origin,epoch,identity:identity(),expires:Date.now()+300000,resumeTask}
  timer=setTimeout(cancelBrowserHandoff,300000)
}
export function receiveBrowserHandoff(channel:Channel,receive:(goal:string)=>boolean){
  receivers.set(channel,receive)
  if(pending?.ready&&pending.channel===channel)deliver()
  return ()=>{if(receivers.get(channel)===receive)receivers.delete(channel)}
}
export function waitingBrowserHandoff(){return pending?.ready===true}
export function takeBrowserHandoffPlan(channel:Channel,goal:string) {
  const task=resuming
  if(!task||task.channel!==channel||task.goal!==goal.trim()||task.expires<=Date.now()||task.identity!==identity())return
  cancelBrowserHandoff()
  return task.resumeTask
}
function deliver(){
  const task=pending
  if(!task?.ready)return false
  if(task.expires<=Date.now()||task.identity!==identity()){cancelBrowserHandoff();return false}
  const receive=receivers.get(task.channel)
  if(!receive)return false
  pending=undefined
  resuming=task.resumeTask?task:undefined
  const accepted=receive(task.goal)===true
  if(!accepted)cancelBrowserHandoff()
  return accepted
}
export function resumeAfterLogin(origin:unknown,epoch:number){
  const task=pending
  if(!task)return false
  // Finishing a different site's login must not consume or resume this task.
  if(task.origin!==origin)return false
  if(task.epoch!==epoch||task.expires<=Date.now()||task.identity!==identity()){cancelBrowserHandoff();return false}
  task.ready=true;return deliver()
}
