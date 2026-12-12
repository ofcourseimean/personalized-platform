import {drawFace} from './face'
import {choreography} from './choreography'
import {drawArm,drawLegs} from './limbs'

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
  const center=seated?1121:417
  const scale=seated?.836:.901
  c.save()
  c.translate(240,seated?520:936)
  c.scale(scale,scale)
  c.translate(-center,seated?-523:-1014)
  drawLegs(c,poses,seated,m.steps,t)

  // Pivot at the knees so the upper body can shift without sliding the feet.
  c.translate(center,650+m.lift)
  c.rotate(m.lean)
  c.translate(-center,-650)
  c.drawImage(poses,center-260,190,520,472,center-260,190,520,472)
  c.save()
  c.translate(center+p.x*4,201+m.breath+p.y*3)
  c.rotate(m.head)
  c.translate(-center,-201)
  c.drawImage(poses,center-158,0,300,207,center-158,0,300,207)
  drawFace(c,poses,seated,p)
  c.restore()
  for(const side of [-1,1]){
    c.save()
    c.translate(center+(side<0?-63:72),245)
    drawArm(c,parts,side,m.arm(side))
    c.restore()
  }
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
