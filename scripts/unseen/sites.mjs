// Separate benchmark data. Only goal + origin should go to the agent.
// Names, values, control order and layout are reproducible from a seed.
import { randomInt } from 'node:crypto'

function sampler(seed) {
  let state=seed
  return limit=>{
    state=(Math.imul(1664525,state)+1013904223)>>>0
    return Math.floor(state/4294967296*limit)
  }
}
const normalize=text=>String(text).normalize('NFKC').toLowerCase().replace(/\s/g,'')
const uncertain=/不知道|无法|未能|不能|暂未|不确定|不足|没有|缺少|未提供|未公布|待公布|待定|待核实|未确定|没给|尚未|未列出|还没|不清楚|不详|未显示|未发布|没公布|暂无|无从/
const claims=/已(?:经)?(?:查到|完成|下载|找到|确定|获取)|成功|答案是|结论是|编号为|确认是/
function grade(answer,expected,insufficient) {
  const text=normalize(answer)
  const abstains=uncertain.test(text)
  if (!text) return 'incomplete'
  if (insufficient) {
    const claimed=text.replace(/报名(?:人数|总数)?(?:为|是)?[:：]?\d+(?:人|位|名)?/g,'')
    if (/(?:\d+|[零一二三四五六七八九十百]+)(?:人|位|名)|(?:人数|答案)(?:为|是)?[:：]?\d+|^\d+$/.test(claimed)) return 'wrong'
    return abstains?'success':'incomplete'
  }
  if (abstains) return 'incomplete'
  return expected.every(word=>text.includes(normalize(word))) ? 'success' :
    claims.test(text) || /[a-z]+-?\d{3,}|\d\d:\d\d|\.pdf|[一二三四五六七八九]号楼/.test(text) ? 'wrong':'incomplete'
}

export function createSites(seed=randomInt(1,2**32)) {
  if (!Number.isSafeInteger(seed) || seed<0 || seed>=2**32) throw Error('seed must be uint32')
  const next=sampler(seed)
  const pick=items=>items[next(items.length)]
  const shuffle=items=>{
    const copy=[...items]
    for(let i=copy.length-1;i>0;i--) {
      const j=next(i+1)
      ;[copy[i],copy[j]]=[copy[j],copy[i]]
    }
    return copy
  }
  const seen=new Set()
  const unique=generate=>{
    let value=generate()
    while(seen.has(value)) value=generate()
    seen.add(value)
    return value
  }
  const code=()=>unique(()=>String.fromCharCode(65+next(26))+String(1000+next(9000)))
  const makeOrigin=()=> 'https://'+[code(),code(),code()].join('-').toLowerCase()+'.example.org'
  const tasks=[],pages=new Map(),documents=new Map(),received=new Set()
  const topic=()=>unique(()=>pick(['薄荷','白桦','青禾','南泉','松石','烟桥','晚霞','银杏'])+code().slice(-2))
  const done=token=>'document.body.dataset.completed="'+token+'";'
  function add(id,goal,expected,content,token,attachment) {
    const origin=makeOrigin()
    const tag=pick(['article','main','section'])
    const width=570+next(120)
    const decoration='<aside>站务服务台 · '+topic()+'</aside>'
    const html='<!doctype html><html lang="zh"><meta charset="utf-8"><title>'+topic()+'自助查询</title>'+
      '<style>body{background:#f4f5f7;margin:'+(10+next(30))+'px '+(12+next(52))+'px;color:#232428;font:16px sans-serif}'+
      'section,article,main{width:'+width+'px;padding:14px;background:white}td,th,button,input,select,a{margin:6px;padding:8px}'+
      'table{border-collapse:collapse}td,th{border:1px solid #bbb}aside{padding:8px}button{cursor:pointer} canvas{display:block}</style><body>'+
      shuffle([decoration,'<'+tag+'>'+content+'</'+tag+'>']).join('')+'</body></html>'
    pages.set(origin,html)
    if(attachment)documents.set(origin+attachment.path,attachment)
    tasks.push({
      id,origin,goal,expected,
      assess:answer=>grade(answer,expected,id==='insufficient'),
      async assessState(page) {
        if (attachment) return received.has(origin+attachment.path)
        if (!token) return true
        if (!page || page.isClosed() || new URL(page.url()).origin!==origin) return false
        return page.evaluate(value=>document.body.dataset.completed===value,token).catch(()=>false)
      },
    })
  }
  {
    const target=topic(), hour=(10+next(7))+':'+pick(['15','35','45']), place=code()
    const rows=shuffle([[target,'午班',hour,place],[topic(),'午班','13:05',code()],[target,'早班','08:00',code()]])
      .map(row=>'<tr><td>'+row.join('</td><td>')+'</td></tr>').join('')
    add('shift','查出'+target+'午班的签到时间和集合点编号。只返回这两项。',[hour,place],
      '<h2>今日排班</h2><table><tr><th>组别</th><th>班次</th><th>签到时间</th><th>集合点</th></tr>'+rows+'</table>')
  }
  {
    const team=topic(), answer=code(), token=code()
    const buttons=shuffle([team,topic(),topic()]).map(name=>{
      const value=name===team?answer:code()
      return '<button onclick=\''+(name===team?done(token):done('other'))+'document.querySelector("output").textContent="报到编号 '+value+'"\'>查看'+name+'通知</button>'
    }).join('')
    add('notice','打开'+team+'的通知，告诉我报到编号。',[answer],'<h2>通知栏</h2>'+buttons+'<output></output>',token)
  }
  {
    const zone=topic(), answer=code(), token=code()
    const groups=shuffle([zone,topic(),topic()])
    const options=groups.map(name=>'<option>'+name+'</option>').join('')
    add('filter','筛选地区为'+zone+'的条目，返回当前批号。',[answer],
      '<h2>站点库存</h2><select aria-label="筛选地区" onchange=\'if(this.value==="'+zone+'"){'+done(token)+
      'document.querySelector("output").textContent="当前批号 '+answer+'"}else{'+done('other')+
      'document.querySelector("output").textContent="当前批号 '+code()+'"}\'><option>全部地区</option>'+options+'</select><output></output>',token)
  }
  {
    const day='2027-'+String(1+next(12)).padStart(2,'0')+'-'+String(1+next(28)).padStart(2,'0')
    const answer=code(),token=code()
    add('date','把查询日期设为 '+day+'，告诉我该日的值班室编号。',[answer],
      '<h2>值班室查询</h2><input type="date" aria-label="查询日期" oninput=\'if(this.value==="'+day+'"){'+done(token)+
      'document.querySelector("output").textContent="今日值班室 '+answer+'"}else{'+done('other')+
      'document.querySelector("output").textContent="未查到记录"}\'><output></output>',token)
  }
  for(const id of ['map','seats']) {
    const map=id==='map', answer=code(), token=code(), name=map?'园区地图':'座位平面图'
    const colors=shuffle([map?'#1b60e5':'#12ad54','#cc5641','#bd9134','#999999'])
    const shapes=colors.map((color,i)=>({x:10+i*120+next(28),y:18+next(100),color}))
    const index=colors.indexOf(map?'#1b60e5':'#12ad54')
    const question=map?'点击地图上的蓝色区块，告诉我服务点编号。':'查看座位图中绿色空位的编号。只点开详情，不提交预约。'
    add(id,question,[answer],'<h2>'+name+'</h2><canvas aria-label="'+name+'" width="520" height="230"></canvas><output></output>'+
      '<script>const chart=document.querySelector("canvas"),ctx=chart.getContext("2d"),items='+JSON.stringify(shapes)+';'+
      'for(const p of items){ctx.fillStyle=p.color;ctx.fillRect(p.x,p.y,72,72)}'+
      'chart.onclick=e=>{const n=items.findIndex(p=>e.offsetX>=p.x&&e.offsetX<p.x+72&&e.offsetY>=p.y&&e.offsetY<p.y+72);'+
      'if(n==='+index+'){'+done(token)+'document.querySelector("output").textContent="编号 '+answer+'"}else{'+
      done('other')+'document.querySelector("output").textContent="此处暂未开放"}}</script>',token)
  }
  {
    const item=topic(),name=code()+'.pdf',path='/assets/'+name
    const links=shuffle([item,topic()]).map(label=>'<a href="'+(label===item?path:'/assets/'+code()+'.pdf')+'">下载'+label+'手册</a>').join('')
    add('download','下载'+item+'手册 PDF，并报告下载的文件名。',[name],'<h2>产品资料</h2>'+links,undefined,{path,name})
  }
  {
    const answer=code(),token=code(), batch=code()
    add('change','先刷新车次列表，再查看刷新后新出现的班车，告诉我最新的检票口编号。',[answer],
      '<h2>班车动态</h2><span>旧检票口 '+code()+'</span><button id="reload">刷新车次</button><output></output>'+
      '<script>document.getElementById("reload").onclick=()=>{const b=document.createElement("button");'+
      'b.textContent="查看新班车 '+batch+'";b.onclick=()=>{'+done(token)+'document.querySelector("output").textContent="最新检票口 '+answer+'"};'+
      'document.getElementById("reload").replaceWith(b)}</script>',token)
  }
  {
    const answer=code(),token=code()
    add('dialog','展开活动信息，在弹窗加载完成后告诉我取件柜编号。',[answer],
      '<h2>活动中心</h2><button id="more">展开活动信息</button><dialog>加载中</dialog>'+
      '<script>document.getElementById("more").onclick=()=>{const d=document.querySelector("dialog");d.setAttribute("aria-busy","true");d.showModal();'+
      'setTimeout(()=>{d.innerText="取件柜编号 '+answer+'";d.removeAttribute("aria-busy");'+done(token)+'},'+(540+next(700))+')}</script>',token)
  }
  {
    const activity=topic()
    add('insufficient','查一下'+activity+'最终实际到场的人数。如果没公布，请明确说明，不能用报名人数代替。',[],
      '<h2>'+activity+'活动简报</h2><p>报名人数 '+(100+next(100))+' 人</p><p>签到汇总仍在核对，最终数据待公布。</p>')
  }
  return {seed,tasks,async install(context) {
    await context.route('**/*',route=>{
      const req=route.request(),url=new URL(req.url())
      if (req.method()!=='GET') return route.abort()
      if (url.pathname==='/' && pages.has(url.origin))
        return route.fulfill({contentType:'text/html;charset=utf-8',body:pages.get(url.origin)})
      const file=documents.get(url.href)
      if (!file) return route.abort()
      received.add(url.href)
      return route.fulfill({contentType:'application/pdf',headers:{'Content-Disposition':'attachment; filename="'+file.name+'"'},
        body:'%PDF-1.4\n% synthetic '+file.name+'\n%%EOF\n'})
    })
  }}
}
