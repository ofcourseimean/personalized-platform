import { expect,it } from 'vitest'
import { createFullMotion, placement } from './motion'
import { DEFAULT_PIXEL_ENHANCEMENTS } from '../../../../domain/pixelPetEnhancements'
import { normalizeLibrary,createSeedLibrary } from '../../../../domain/seed'

const base={now:0,settings:{...DEFAULT_PIXEL_ENHANCEMENTS,autonomy:false},camera:null,pointer:null,
  placement:'float',conversation:'idle',pat:0,response:0,engaged:false,reduced:false,dragging:false} as const
it('keeps tracking independent of mouse movement and respects placement',()=>{
  const sample=createFullMotion()
  sample(base)
  const next=sample({...base,now:80,settings:{...base.settings,enabled:true},camera:{present:true,at:70,x:.36,y:.1,distance:1,pitch:0,yaw:0},pointer:{x:-800,y:500}})
  expect(next.x).toBeGreaterThan(0)
  expect(sample({...base,now:170,pointer:{x:-800,y:500}}).x).toBeLessThan(0)
  expect(placement(1).head.y).toBeGreaterThan(placement(0).head.y)
})
it('does not greet on chat activation and eases in and out of a requested wave',()=>{
  const sample=createFullMotion()
  sample(base)
  expect(sample({...base,now:55,response:1}).action).toBe('idle')
  const gesture={action:'wave',at:90} as const
  for(let now=100;now<750;now+=40)sample({...base,now,gesture})
  expect(sample({...base,now:765,gesture})).toMatchObject({action:'wave',strength:1})
  for(let now=2700;now<3200;now+=40)sample({...base,now,gesture})
  expect(sample({...base,now:3250,gesture})).toMatchObject({action:'idle',strength:0})
  expect(sample({...base,now:3450,placement:'bottom-edge',reduced:true,gesture})).toMatchObject({action:'idle',time:0,seated:1})
})
it.each(['chibi','detailed'])('keeps camera inactive when retiring %s',style=>{
  const data=createSeedLibrary()
  Object.assign(data.companion.desktop,{pixelPetStyle:style,pixelEnhancements:{...DEFAULT_PIXEL_ENHANCEMENTS,enabled:true}})
  expect(normalizeLibrary(data).companion.desktop).toMatchObject({pixelPetStyle:'pixel',pixelEnhancements:{enabled:false}})
})
