import {drawFace} from './face'
import {choreography} from './choreography'
import {drawArm,drawLegs} from './limbs'

export type XiaoyuPose = {
  time:number; x:number; y:number
  action:'idle'|'wave'|'sleep'|'stretch'|'pet'|'talk'|'walk'
  strength:number; seated:number; mobile:boolean
}

const sources=[new URL('./poses.png',import.meta.url).href,new URL('./parts.png',import.meta.url).href,new URL('./seat.png',import.meta.url).href,new URL('./lining.png',import.meta.url).href]
let art:{body:HTMLImageElement; arms:HTMLImageElement; seat:HTMLImageElement; lining:HTMLCanvasElement}|undefined
let pending:Promise<void>|undefined
export function loadXiaoyu(){
  pending??=Promise.all(sources.map(async (src,index)=>{
    const img=new Image()
    img.src=src
    await img.decode()
    if(img.naturalWidth!==(index===1?1536:1024)||img.naturalHeight!==(index===1?1024:1536))throw Error('角色图层尺寸不匹配')
    return img
  })).then(([body,arms,seat,under])=>{art={body,arms,seat,lining:shoulderLayer(under)}}).catch(error=>{pending=undefined;throw error})
  return pending
}
type Ctx=CanvasRenderingContext2D

// Keep the original silhouette around the hair. Only sample the painted
// underlayer inside the shoulder seams, where lifting the arms reveals hair.
function shoulderLayer(image:HTMLImageElement) {
  const layer=document.createElement('canvas')
  layer.width=400
  layer.height=240
  const ctx=layer.getContext('2d')!
  ctx.translate(-320,-300)
  for(const x of [408,630]){
    ctx.save()
    ctx.translate(x,416)
    ctx.scale(1,1.53)
    const edge=ctx.createRadialGradient(0,0,54,0,0,79)
    edge.addColorStop(0,'#fff')
    edge.addColorStop(1,'#fff0')
    ctx.fillStyle=edge
    ctx.fillRect(-80,-80,160,160)
    ctx.restore()
  }
  ctx.globalCompositeOperation='source-in'
  ctx.drawImage(image,0,0)
  return layer
}
// Both poses share the same upper body, face and neck pivot.
function figure(c:Ctx, p:XiaoyuPose, seated:boolean) {
  if(!art)return
  const body=seated?art.seat:art.body
  const m=choreography(p)
  const scale=seated?.554:.625
  const center=seated?524:518
  const knee=seated?1028:985
  const neck=301
  c.save()
  c.translate(240,seated?520:936)
  c.scale(scale,scale)
  c.translate(-center,seated?-851:-1485)
  drawLegs(c,body,seated,m.steps,p.time)

  c.translate(center,knee+m.lift)
  c.rotate(m.lean)
  c.translate(-center,-knee)
  if(seated){
    c.drawImage(body,0,600,1024,435,0,600,1024,435)
    c.translate(524,600)
    c.scale(1.128,1.128)
    c.translate(-518,-530)
  }
  if(seated){
    // Continue the hanging locks below the waist, leaving the lap in front.
    c.save()
    c.clip(new Path2D('M0 300H1024V730H728L593 528H448L314 730H0Z'))
    c.drawImage(art.body,0,530,1024,200,0,530,1024,200)
    c.restore()
  }
  const split=seated?532:992
  c.drawImage(art.body,0,neck-38,1024,split-neck+38,0,neck-38,1024,split-neck+38)
  c.drawImage(art.lining,320,300)
  c.save()
  c.translate(518+p.x*6,neck+m.breath+p.y*4)
  c.rotate(m.head)
  c.translate(-518,-neck)
  c.drawImage(art.body,0,0,1024,neck,0,0,1024,neck)
  drawFace(c,art.body,p)
  c.restore()
  for(const side of [-1,1]){
    drawArm(c,art.arms,side,m.arm(side),seated)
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
