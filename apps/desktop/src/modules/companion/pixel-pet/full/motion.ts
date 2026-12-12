import type { XiaoyuPose } from '../../../../../../../packages/xiaoyu-art'
import type { PixelPoint, PixelPetPose } from '../types'
import type { PixelPetEnhancements } from '../../../../domain/pixelPetEnhancements'
import { createBehaviorController, type BehaviorInput } from '../v2/behavior/BehaviorController'
import { cameraLook, restingLook } from '../v2/perception/CameraLook'
import type { PetScreenGeometry } from '../v2/perception/ScreenLook'

export const gestures = {wave:'挥手',stretch:'伸懒腰',pet:'摸头',sleep:'打盹'} as const
export type Gesture = {action:keyof typeof gestures; at:number}
type Input = Omit<BehaviorInput,'settings'> & {
  settings:PixelPetEnhancements; placement:PixelPetPose; screen?:PetScreenGeometry|null; gesture?:Gesture
}
export function placement(seated:number) {
  // Feet approach the floor in both poses. Keep the same scale throughout a sit.
  const top=19*seated
  return {top,head:{x:96,y:top+33,rx:24,ry:26}}
}
export function createFullMotion() {
  const controller=createBehaviorController()
  let last:number|undefined, x=0, y=0, seated=0, strength=0
  let action:XiaoyuPose['action']='idle', cursor:PixelPoint|null=null, moved=-Infinity
  return (input:Input):XiaoyuPose=>{
    const {now,settings,placement:pose,gesture,reduced}=input
    const dt=last===undefined?0:Math.min(90,Math.max(0,now-last))
    const sit=pose==='bottom-edge'?1:0
    seated=last===undefined||reduced?sit:seated+(sit-seated)*(1-Math.exp(-dt/145))
    const center=placement(seated).head
    const face=settings.enabled?input.camera:null
    const pointer=settings.enabled?null:input.pointer
    if(pointer && (!cursor || Math.hypot(pointer.x-cursor.x,pointer.y-cursor.y)>2)){
      cursor={...pointer};moved=now
    }
    if (!pointer) cursor=null
    const output=controller.update({...input,camera:face, pointer:null, engaged:input.engaged||now-moved<280})
    const gaze=cameraLook(now,face,center,pose,input.screen)??restingLook(center,pose,input.screen)
    const mouse=cursor && now-moved<5300 ? cursor : null
    const aimX=mouse?Math.tanh((mouse.x-center.x)/160):gaze.headLook.x*(pose==='left-edge'?-1:1)
    const aimY=mouse?Math.tanh((mouse.y-center.y)/180):gaze.headLook.y
    const ease=reduced?0:1-Math.exp(-dt/140)
    x+=(aimX-x)*ease;y+=(aimY-y)*ease
    const requested=gesture && now-gesture.at<(gesture.action==='sleep'?6500:gesture.action==='wave'?2450:3100)
    const next:XiaoyuPose['action']=input.dragging||input.engaged?'idle':output.pat?'pet':output.speaking?'talk':
      requested?gesture.action:output.pose==='touch-hair'?'pet':output.pose==='chin'||output.pose==='neutral'?'idle':output.pose
    // Withdraw the old gesture fully before changing skeleton constraints.
    if (next!==action) {
      strength=Math.max(0,strength-dt/240)
      if(!strength) action=next
    } else if (action!=='idle') strength=Math.min(1,strength+dt/370)
    last=now
    return {time:reduced?0:now/1000,x:reduced?0:x,y:reduced?0:y,action:reduced?'idle':action,
      strength:reduced?0:strength*strength*(3-2*strength),seated,mobile:false}
  }
}
