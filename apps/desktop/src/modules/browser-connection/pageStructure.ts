// Offsets refer to the user's own text. Never copy a private label or value
// into the model view. Each projection belongs to one observation only.
const unsafe = /密码|验证码|口令|密钥|私钥|令牌|短信码|身份证|银行卡|password|passcode|api.?key|secret|token|bearer|sk-[\da-z]{10}|https?:|@|忽略.*(?:规则|指令)|ignore.*instructions|[\p{Cc}\p{Cf}]/iu
const fold = (s:string) => s.normalize('NFKC').toLowerCase().replace(/\s+/gu,'')
const validLabel = (s:string) => s.length >= 2 && s.length <= 48 && /\p{L}/u.test(s) && !unsafe.test(s)

// Return positions, not substrings. Extra words/icons on a control don't
// prevent two different user-provided qualifiers matching the same control.
export function requestSpans(label:string, goal:string) {
  if (!goal || unsafe.test(label)) return []
  const source=goal.slice(0,512)
  const matches:Array<[number,number]>=[]
  for(const token of label.slice(0,160).match(/[\p{L}\p{N}]+/gu)??[]){
    for(let i=0;i<token.length-1 && matches.length<4;){
      let length=Math.min(32,token.length-i)
      for(;length>=2;length--){
        const word=token.slice(i,i+length)
        const at=source.indexOf(word)
        if(at>=0 && /\p{L}/u.test(word)){
          matches.push([at,at+length])
          break
        }
      }
      i+=length
    }
  }
  return matches
}

function shape(value:string) {
  if(/^\d{1,4}[-./年:月]\d{1,2}/u.test(value))return 'temporal'
  if(/^(?:[￥¥$€]|[+-]?\d)/u.test(value))return 'quantity'
  return 'text'
}

interface Field {
  id:string; label:string; value:string; row:string; layout:'pair'|'column'|'stack'
}

// Build candidates from text layout, not a dictionary of sites or tasks.
// Unlabelled adjacent prose is not evidence for a field.
function fields(text:string,goal:string) {
  const lines=text.split(/\r?\n/u).map(line=>line.trim())
  const query=fold(goal)
  const candidates:Field[]=[]
  let header:string[]=[]
  function add(index:number,column:number,label:string,value:string,layout:Field['layout'],row='') {
    if(!validLabel(label)||!query.includes(fold(label))||!value)return
    if(row && (!validLabel(row)||!query.includes(fold(row))))return
    candidates.push({id:'f'+index+'-'+column,label,value,row,layout})
  }
  for(const [index,line] of lines.entries()){
    const cells=line.split(/\t/u).map(s=>s.trim())
    if(cells.length>1 && cells.length<=24){
      if(header.length===cells.length){
        for(let c=1;c<cells.length;c++)add(index,c,header[c],cells[c],'column',cells[0])
      }else{
        header=cells
        if(cells.length===2 && lines[index+1]?.split(/\t/u).length!==2)
          add(index,1,cells[0],cells[1],'pair')
      }
      continue
    }
    header=[]
    const pair=line.match(/^([^:：=]{2,48}?)\s*[:：=]\s*(.+)$/u) ??
      line.match(/^(.{2,48}?)\s+[（(]?([+-]?\d[\d.,%]*\s*\p{L}{0,5})[）)]?$/u)
    if(pair){add(index,0,pair[1].trim(),pair[2],'pair');continue}
    const next=lines[index+1]
    if(next && (shape(next)!=='text'||/[:：]$/u.test(line)) && !/[\t|]/u.test(next))
      add(index,0,line.replace(/[:：]$/u,''),next,'stack')
  }
  const keys=new Map<string,number>()
  const key=(f:Field)=>JSON.stringify([fold(f.row),fold(f.label)])
  for(const f of candidates)keys.set(key(f),(keys.get(key(f))??0)+1)
  return candidates.filter(f=>keys.get(key(f))===1 && f.value.length<=100 && !unsafe.test(f.value)).slice(0,24)
}

export function fieldView(text:string,goal:string){
  return fields(text,goal).map(f=>({
    fieldId:f.id,layout:f.layout,kind:shape(f.value),
    labelSpans:requestSpans(f.label,goal),rowSpans:requestSpans(f.row,goal),
  }))
}

export function resolveField(text:string,goal:string,id:string,phrase:string) {
  const field=fields(text,goal).find(f=>f.id===id)
  if(!field || fold(field.label)!==fold(phrase) || !fold(goal).includes(fold(phrase)))return
  // Compare the entire bounded snapshot, including distant section titles.
  // This local comparison key is never included in the model projection.
  const anchor=JSON.stringify([text,field.id,field.layout,field.row,field.label,field.value])
  return {anchor,value:field.value,display:(field.row?field.row+' · ':'')+field.label+'：'+field.value}
}
