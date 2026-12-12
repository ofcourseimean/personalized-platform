import { useEffect, useRef, useState } from 'react'
import { drawXiaoyu,loadXiaoyu } from '../../../../../../../packages/xiaoyu-art'
import { PixelPetRenderer } from '../PixelPetRenderer'
import type { PixelPetV2Props } from '../v2/PixelPetV2Renderer'
import type { PixelPoint } from '../types'
import { createFullMotion, placement, type Gesture } from './motion'
import { useRendererLease } from '../v2/useRendererLease'

function seat(ctx:CanvasRenderingContext2D, amount:number) {
  if(amount<.01)return
  ctx.save()
  ctx.globalAlpha=amount
  const glow=ctx.createLinearGradient(-45,0,525,0)
  for(const [stop,color] of [[0,'#9dc4ff00'],[.2,'#8bace8'],[.45,'#dbeaff'],[.8,'#9caee3'],[1,'#b9dfff00']] as const) glow.addColorStop(stop,color)
  ctx.fillStyle=glow
  ctx.beginPath()
  ctx.moveTo(-45,501);ctx.quadraticCurveTo(240,535,525,501)
  ctx.quadraticCurveTo(240,568,-45,501);ctx.fill()
  ctx.fillStyle='#fff'
  for(const x of [4,474]){
    ctx.beginPath();ctx.moveTo(x,477);ctx.lineTo(x+4,501);ctx.lineTo(x+18,505);ctx.lineTo(x+4,509)
    ctx.lineTo(x,530);ctx.lineTo(x-4,509);ctx.lineTo(x-18,505);ctx.lineTo(x-4,501);ctx.fill()
  }
  ctx.restore()
}

export function FullBody(props:PixelPetV2Props & {gesture?:Gesture}) {
  const el=useRef<HTMLCanvasElement>(null),latest=useRef(props),preview=useRef<PixelPoint|null>(null),pat=useRef(0)
  const {active=true,desktop,scale=1,pixelRatio=1,headGeometry}=props
  const [ready,setReady]=useState(false)
  const [failed,setFailed]=useState(false)
  latest.current=props
  useRendererLease(Boolean(desktop&&props.enhancements.enabled),active&&ready&&!failed)
  useEffect(()=>{
    if(failed)return
    if(!ready){
      let live=true
      void loadXiaoyu().then(()=>{if(live)setReady(true)},()=>{if(live)setFailed(true)})
      return ()=>{live=false}
    }
    const ctx=el.current?.getContext('2d')
    if(!ctx){setFailed(true);return}
    const frame=createFullMotion(), reduced=window.matchMedia?.('(prefers-reduced-motion: reduce)')
    let raf=0, last=-Infinity
    const paint=(now:number)=>{
      const p=latest.current
      const model=frame({now,settings:p.enhancements,placement:p.pose??'float',screen:p.cameraScreen?.current,
        pointer:desktop?p.pointer?.current??null:preview.current,camera:p.camera?.current??null,
        conversation:p.conversation??'idle',dragging:Boolean(p.dragging),engaged:Boolean(p.engaged),
        pat:p.headPat?.current??pat.current,response:p.response?.current??0,reduced:Boolean(reduced?.matches),
        previewPose:p.restPreview?'sleep':p.previewPose,gesture:p.gesture})
      const {top,head}=placement(model.seated)
      if(headGeometry)headGeometry.current=head
      ctx.setTransform(1,0,0,1,0,0);ctx.clearRect(0,0,768,960)
      ctx.save()
      try {
        ctx.translate(144,top*4)
        seat(ctx,model.seated)
        drawXiaoyu(ctx,model)
      } finally {ctx.restore()}
    }
    const tick=(now:number)=>{
      if(!active||document.hidden)return
      if(now-last>= (reduced?.matches?250:32)){
        try {paint(now);last=now}
        catch(error){latest.current.onRenderError?.(error);setFailed(true);return}
      }
      raf=requestAnimationFrame(tick)
    }
    const resume=()=>{cancelAnimationFrame(raf);tick(performance.now())}
    if(!failed){resume();document.addEventListener('visibilitychange',resume)}
    return ()=>{cancelAnimationFrame(raf);document.removeEventListener('visibilitychange',resume);if(headGeometry)headGeometry.current=null}
  },[active,desktop,failed,headGeometry,ready])
  if(failed)return <PixelPetRenderer {...props} style="pixel" pointer={props.enhancements.enabled?undefined:props.pointer}/>
  return <canvas ref={el} width={768} height={960} className="pixel-pet-canvas art-pet-smooth full-pet-canvas"
    style={{width:192*scale/pixelRatio,height:240*scale/pixelRatio}} data-pixel-pet-style="full"
    data-pixel-pet-pose={props.pose} role="img" aria-label={`${props.name??'小鱼'}，全身桌宠`}
    onPointerMove={event=>{if(!desktop&&!props.enhancements.enabled){
      const rect=event.currentTarget.getBoundingClientRect()
      preview.current={x:(event.clientX-rect.left)*192/rect.width,y:(event.clientY-rect.top)*240/rect.height}
    }}} onPointerLeave={()=>{preview.current=null}} onClick={()=>{if(!desktop)pat.current++}}/>
}
