import type { XiaoyuPose } from '../../../../packages/xiaoyu-art'
import type { VoicePhase } from './figurine'

export type PetAction = 'idle' | 'lift' | 'land' | 'sit' | 'stand' | 'edge' | 'pet' | 'stretch' | 'walk'
export interface PetInput {
  phase: VoicePhase
  seated: boolean
  edge: string
  resting: boolean
  action: PetAction
  actionKey: number
  greeting: number
  contact: boolean
}
export interface MobileFrame {
  pose: XiaoyuPose
  lift: number
  landing: number
  tilt: number
}
const clamp = (n: number) => Math.max(0, Math.min(1, n))
function ease(n: number) {
  const t = clamp(n)
  return t * t * (3 - 2 * t)
}

// A continuous timeline survives native status refreshes and interrupted gestures.
export function mobileMotion() {
  let last = -Infinity, started = -Infinity, greetingAt = -Infinity
  let actionKey = 0, greetingKey = 0, seated = 0, seatFrom = 0, seatTarget = 0, seatAt = -Infinity
  let x = 0, y = 0, lift = 0, tilt = 0, strength = 0
  let action: XiaoyuPose['action'] = 'idle'
  return (input: PetInput, now: number, active: boolean): MobileFrame => {
    const { edge, phase, resting, contact } = input
    const gesture = input.action
    const dt = Math.max(0, now - last)
    const snap = !active || dt > 500
    last = now
    if (actionKey !== input.actionKey) {
      started = now
      actionKey = input.actionKey
      greetingAt = -Infinity
    }
    if (greetingKey !== input.greeting) {
      greetingAt = now
      greetingKey = input.greeting
    }
    const elapsed = now - started
    const lifted = active && gesture === 'lift'
    const near = lifted && contact
    const walking = active && gesture === 'walk' && elapsed < 900
    const waving = active && now - greetingAt < 1550
    const stretching = active && gesture === 'stretch' && elapsed < 1780
    const seat = lifted ? (near ? .92 : 0) : Number(input.seated && !walking)
    if (snap) seated = seatFrom = seatTarget = seat
    if (seatTarget !== seat) {
      seatTarget = seat
      seatAt = now
      seatFrom = seated
    }
    seated = seatFrom + (seat - seatFrom) * ease((now - seatAt) / 320)
    const follow = snap ? 1 : 1 - Math.exp(-dt / 105)
    const side = edge === 'left-edge' ? 1 : edge === 'right-edge' ? -1 : 0
    const thinking = phase === 'thinking'
    const lookX = lifted ? 0 : thinking ? .4 : phase === 'listening' ? 0 : side * .55
    const lookY = near ? .9 : lifted ? -.75 : thinking || edge === 'bottom-edge' ? -.55 : -.08
    x += (lookX - x) * follow
    y += (lookY - y) * follow
    lift += (Number(lifted) - lift) * follow
    const lean = lifted ? Math.sin(elapsed / 205) * .046 : -side * .022
    tilt += (lean - tilt) * follow
    const landing = active && ['land', 'sit', 'edge', 'stand'].includes(gesture) ? clamp(elapsed / 640) : 1
    let next: XiaoyuPose['action'] = 'idle'
    if (resting) next = 'sleep'
    else if (lifted) next = 'stretch'
    else if (waving) next = 'wave'
    else if (walking) next = 'walk'
    else if (active && gesture === 'pet' && elapsed < 1350) next = 'pet'
    else if (stretching) next = 'stretch'
    else if (phase === 'speaking') next = 'talk'
    // Return through neutral before the rig switches from one limb action to another.
    if (snap) { action = next; strength = next === 'idle' ? 0 : 1 }
    else if (action !== next && strength > 0) strength = Math.max(0, strength - dt / 140)
    else {
      action = next
      strength = next === 'idle' ? 0 : clamp(strength + dt / 230)
    }
    return {
      pose: { time: active ? now / 1000 : 0, x, y, action, strength: ease(strength), seated, mobile: true },
      lift, landing, tilt,
    }
  }
}
