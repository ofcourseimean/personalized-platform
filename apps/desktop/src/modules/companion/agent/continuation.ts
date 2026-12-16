import { parseList,type ListFollowup } from '../../browser-connection/workflows/listSelection'

export type Continuation =
  | {mode:'continue';task:'browser';list?:ListFollowup;repeat?:true}
  | {mode:'continue';task:'transfer'|'folder';choice?:number}
  | {mode:'continue';task:'live'|'schedule'}

export function continuation(raw:Record<string,unknown>):Continuation|undefined {
  const {task,choice}=raw
  const size=Object.keys(raw).length
  const mode='continue'
  if (size===2 && (task==='browser'||task==='transfer'||task==='folder'||task==='live'||task==='schedule'))return {mode,task}
  if (size!==3)return
  if (task==='browser') {
    if(raw.repeat===true)return {mode,task,repeat:true}
    const list=parseList(raw.list,true)
    if(list)return {mode,task,list}
  }
  if ((task==='transfer'||task==='folder') && typeof choice==='number' && Number.isInteger(choice) &&
    choice>=1 && choice<=(task==='transfer'?8:5))return {mode,task,choice}
}

// A selection may refer only to an actual displayed ordinal. A model guess
// alone cannot select a device, file or folder. Names stay on this device.
export function referencesChoice(text:string,index:number) {
  const normalized=text.normalize('NFKC')
  const matches=[...normalized.matchAll(/第\s*([一二三四五六七八]|\d+)(?![一二三四五六七八九十\d])|(?<![\p{L}\d])([1-8])(?![\p{L}\d])/gu)]
  if(matches.length!==1 || /不要|别|取消|不用|不选|换成|如果|假如|怎么|如何|解释|举例|翻译|或者|同时|并且|然后|\b(?:not|cancel|instead)\b/iu.test(normalized))return false
  const token=matches[0][1]??matches[0][2]
  return (Number(token)||'一二三四五六七八'.indexOf(token)+1)===index
}
