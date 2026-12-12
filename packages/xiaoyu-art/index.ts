import {drawFace} from './face'
import {choreography} from './choreography'
import {sleeve,step} from './limbs'

export type XiaoyuPose = {
  time:number; x:number; y:number
  action:'idle'|'wave'|'sleep'|'stretch'|'pet'|'talk'|'walk'
  strength:number; seated:number; mobile:boolean
}

const sources=[new URL('./poses.png',import.meta.url).href,new URL('./parts.png',import.meta.url).href]
let art:HTMLImageElement[]|undefined
let pending:Promise<void>|undefined
export function loadXiaoyu(){
  pending??=Promise.all(sources.map(async src=>{
    const img=new Image()
    img.src=src
    await img.decode()
    if(img.naturalWidth!==1536||img.naturalHeight!==1024)throw Error('角色图层尺寸不匹配')
    return img
  })).then(images=>{art=images}).catch(error=>{pending=undefined;throw error})
  return pending
}
type Ctx=CanvasRenderingContext2D

// Local coordinates use the armless torso atlas. The two faces have separate
// iris/lid masks and the same neck pivot, so seated transitions keep eye contact.
function figure(c:Ctx, p:XiaoyuPose, seated:boolean) {
  if(!art)return
  const [poses,parts]=art
  const m=choreography(p), t=p.time
  const atlas=seated?poses:parts, offset=seated?798:0
  function layer(x:number,y:number,w:number,h:number){
    c.drawImage(atlas,x+offset,y,w,h,x,y,w,h)
  }
  c.save()
  c.translate(240, seated?520:936)
  c.scale(seated?.836:.901,seated?.836:.901)
  c.translate(-345,seated?-523:-1012)
  if(seated){
    c.save()
    c.translate(345,535)
    c.rotate(.042*Math.sin(t*1.86)+.019*Math.sin(t*3.2))
    c.translate(-345,-535)
    layer(274,530,155,394)
    c.restore()
  }else step(c,parts,m.steps)

  c.save()
  c.translate(345,410+m.lift)
  c.rotate(m.lean);c.translate(-345,-410)
  c.save()
  const skirt=seated?'M84 190H610V840H413V560H284V840H84Z':'M98 190H599V870H411V638Q345 662 280 642V870H98Z'
  c.clip(new Path2D(skirt))
  layer(85,190,520,688)
  c.restore()

  // Keep the floating end of each side lock on its own pivot.
  for(const side of [-1,1]){
    c.save()
    c.translate(345+side*106,214)
    c.rotate(side*(.011+.01*Math.sin(t*1.9+side*.38))+p.x*.009)
    c.translate(-345-side*106,-214)
    const x=side<0?96:464
    layer(x,216,126,263)
    c.restore()
    c.save()
    const joint=m.arm(side)
    // Hidden shoulder cap underneath the raised arm.
    const patchX=side<0?254:397
    c.clip(new Path2D('M'+patchX+' 249q22 15 44 0v37h-44Z'))
    c.drawImage(parts,side<0?198:449,269,49,50,patchX,248,45,39)
    c.restore()
    sleeve(c,parts,side,joint)
  }
  c.save()
  c.translate(345+p.x*4,202+m.breath+p.y*3)
  c.rotate(m.head)
  c.translate(-345,-202)
  layer(182,0,307,211)
  c.translate(seated?-798:-72,0)
  drawFace(c,poses,seated,p)
  c.restore()
  c.restore()
  c.restore()
}

export function drawXiaoyu(ctx:Ctx,pose:XiaoyuPose){
  if(!art)throw Error('角色图层尚未就绪')
  const mix=Math.min(1,Math.max(0,(pose.seated-.32)/.36))
  if(mix<1){
    ctx.save();ctx.globalAlpha*=1-mix
    figure(ctx,pose,false)
    ctx.restore()
  }
  if(mix>0){
    ctx.save();ctx.globalAlpha*=mix
    figure(ctx,pose,true)
    ctx.restore()
  }
}
