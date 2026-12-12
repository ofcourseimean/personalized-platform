import type { XiaoyuPose } from './index'

// Shoulder, elbow (world rotation), wrist, head and torso keys in degrees.
// Blend by pose weight so interruptions retrace the same safe arc.
type Key = readonly [number,number,number,number,number,number]
const greeting:Key[]=[
  [0, 5,-31,-8,0,0],[.18,17,2,-6,1,1],[.43,13,66,-12,4,2],
  [.75,25,128,5,6,2],[1,31,164,1,5,1],
]
const reaching:Key[]=[
  [0,5,-31,-8,0,0],[.28,14,39,0,1,0],[.56,21,122,7,2,-1],
  [.83,66,169,6,1,-2],[1,111,185,0,-3,-1],
]
const bashful:Key[]=[
  [0,5,-31,-8,0,0],[.3,11,-25,1,-2,0],[.67,5,-36,4,-4,1],[1,0,-28,8,-6,1],
]
function sample(keys:Key[], strength:number) {
  let i=1
  while(i<keys.length-1 && strength>keys[i][0])i++
  const a=keys[i-1],b=keys[i]
  const f=(strength-a[0])/(b[0]-a[0])
  return a.map((v,j)=>v+(b[j]-v)*f)
}
export function choreography(p:XiaoyuPose) {
  const t=p.time, a=p.action, w=p.strength
  const wave=a==='wave'?w:0, stretch=a==='stretch'?w:0, sleep=a==='sleep'?w:0
  const steps=a==='walk'?w*Math.sin(t*9):0
  const breath=Math.sin(t*1.95)*1.6 + .4*Math.sin(t*3.9)
  const sway=wave*Math.sin(t*8.4)
  const keys=a==='stretch'?reaching:a==='pet'?bashful:greeting
  const [,upper,lower,wrist,roll,lean]=sample(keys,a==='pet'||wave||stretch?w:0)
  const rad=Math.PI/180
  const arm=(side:number)=>{
    const moving=side===-1||!wave
    const rest=1-(moving ? Math.max(wave,stretch,a==='pet'?w:0) : 0)
    const left=side<0
    const relaxed=p.seated>.5 ? (left?-25:-31) : (left?12:9)
    const drift=Math.sin(1.4*t+side)*1.3

    return {
      open:moving ? Math.min(1,Math.max(0,(wave+stretch-.48)*4)) : 0,
      upper:-side*((moving?upper:5)+rest*(p.seated>.5?-4:5)+.45*breath+side*steps*7)*rad,
      lower:-side*((moving?lower:-31)+rest*(31+relaxed+drift)+side*steps*13+(moving?sway*5:0))*rad,
      wrist:-side*((moving?wrist+sway*13:-8)+rest*5)*rad,
    }
  }
  return {arm,steps,breath,
    lift:4*sleep-6*stretch-3*Math.abs(steps),
    head:rad*(roll*.63+3.6*p.x-3*sleep+.4*breath),
    lean:rad*(lean*.6+.47*Math.sin(t*.92)+p.x*.8+sleep*1.6)}
}
