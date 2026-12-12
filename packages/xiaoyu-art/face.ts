import type { XiaoyuPose } from './index'

// The four eyes share head roll, but not the shape of the outer canthus.
// Coordinates are in the 1536 × 1024 illustration, before the head transform.
const eyes = [
  [380, 149.7, -1],
  [431.6, 137, 1],
  [1107, 150.25, -1],
  [1159, 137.6, 1],
] as const
const roll = -.235
const irisCache = new WeakMap<HTMLImageElement, HTMLCanvasElement[]>()

type Ctx = CanvasRenderingContext2D
type Eye = (typeof eyes)[number]

function irisOf(img: HTMLImageElement, [x, y, side]: Eye) {
  // Local space points out toward the temple on either side. Retain the
  // original catchlight and watercolor texture without reading back pixels.
  const tile = document.createElement('canvas')
  tile.width = tile.height = 48
  const c = tile.getContext('2d')!
  c.setTransform(2, 0, 0, 2, 24, 24)
  c.beginPath()
  c.ellipse(-.4, -.5, 8.83, 8.96, -.13 * side, 0, Math.PI * 2)
  c.clip()
  // Continue the iris behind the original pink lower lid and dark lashes.
  const base = c.createLinearGradient(0, -8, 0, 9)
  base.addColorStop(0, '#241b59')
  base.addColorStop(.35, '#1b42b3')
  base.addColorStop(.7, '#67bbfc')
  base.addColorStop(1, '#c8f5ff')
  c.fillStyle = base
  c.fillRect(-12, -12, 24, 24)
  const visible = side < 0
    ? 'M-10-5 C-3-8 6-5 10-.8 L9 8 Q-4 9-10 2Z'
    : 'M-10-4 C-6-7 4-7 10-4 L9 6 Q1 10-10 6Z'
  c.clip(new Path2D(visible))
  c.scale(side, 1)
  c.rotate(-roll)
  c.drawImage(img, x - 16, y - 16, 32, 32, -16, -16, 32, 32)
  return tile
}

function blink(t: number) {
  const phase = t % 15.9
  return Math.max(pulseAt(phase, 2.8), pulseAt(phase, 6.48),
    pulseAt(phase, 6.78), pulseAt(phase, 11.2), pulseAt(phase, 14.9))
}

function pulseAt(phase: number, peak: number) {
  const delta = phase - peak
  const f = Math.min(1, Math.abs(delta) / (delta < 0 ? .095 : .15))
  return 1 - f * f * (3 - 2 * f)
}

function skinUnderLashes(c: Ctx, left: boolean) {
  const skin = c.createLinearGradient(-12, 0, 20, 4)
  skin.addColorStop(0, '#ffe9e7')
  skin.addColorStop(.33, '#ffe4e0')
  skin.addColorStop(.72, '#ffd9d4')
  skin.addColorStop(.95, '#ecb6b4')
  skin.addColorStop(1, '#bb8b95')
  c.fillStyle = skin
  c.fill(new Path2D(left
    ? 'M-13-4 Q-10-12 4-13 Q19-14 20-5 L23 2 24 10 15 9 Q9 13-5 8 Q-15 3-13-4'
    : 'M-15-1 Q-13-15 9-13 L17-10 21-6 23-4 21-2 18 0 Q13 12-4 9 Q-16 7-15-1'))
  // The silhouette of the side lock continues behind the lash tips.
  const strand = c.createLinearGradient(13, 1, 26, 7)
  strand.addColorStop(0, '#a4b3e8')
  strand.addColorStop(.6, '#daddfa')
  strand.addColorStop(1, '#ebecff')
  c.fillStyle = strand
  c.strokeStyle = '#986884'
  c.lineWidth = 1.3
  const lock = new Path2D(left
    ? 'M19-6 Q20 5 15 12 L24 10 25 5 29-3 23-4'
    : 'M18-8 Q20 0 12 8 L24 0 25-5')
  c.fill(lock)
  c.stroke(new Path2D(left ? 'M19-6 Q20 5 15 12' : 'M18-8 Q20 0 12 8'))
  const soft = c.createLinearGradient(0, -11, 0, 9)
  soft.addColorStop(0, '#ffdecd00')
  soft.addColorStop(.45, '#fff7f688')
  soft.addColorStop(.78, '#ed9c9644')
  soft.addColorStop(1, '#f9afa900')
  c.fillStyle = soft
  c.beginPath()
  c.ellipse(1, 0, 15, 10, 0, 0, 2 * Math.PI)
  c.fill()
}

function drawEye(c: Ctx, eye: Eye, iris: HTMLCanvasElement, pose: XiaoyuPose,
  shut: number, joy: number) {
  const [x, y, side] = eye
  const left = side < 0
  c.save()
  c.translate(x, y)
  c.rotate(roll)
  c.scale(side, 1)
  const open = 1 - shut
  const lift = 7 * joy
  const inner = -2 + shut * (6 - lift * .36)
  const outer = (left ? 5.7 : -1.2) * open + shut * (3 - lift * .4)
  const arch = (left ? -8.9 : -8.25) * open + (8 - lift * 1.5) * shut
  const upper = `M-12 ${inner} C-8 ${arch} 10 ${arch} 14.8 ${outer}`
  if (shut > .006) skinUnderLashes(c, left)
  if (open > .02) {
    const lower = (left ? 10.8 : 11.65) * open + (8 - lift * 1.5) * shut
    const innerCurve = lower - (left ? 1.1 : 0) * open
    const rim = ` C10 ${lower} -8 ${innerCurve} -12 ${inner}`
    const contour = new Path2D(upper + rim + 'Z')
    c.save()
    c.strokeStyle = '#cf8e8978'
    c.lineWidth = .76
    c.stroke(new Path2D(`M14.8 ${outer}` + rim))
    c.clip(contour)
    // Repaint the hidden sclera under the iris, keeping warm reflections at
    // the corners and a soft cool shadow directly below the upper eyelid.
    const white = c.createLinearGradient(-13, 0, 15, 0)
    white.addColorStop(0, '#f0ccd2')
    white.addColorStop(.2, '#fffafd')
    white.addColorStop(.67, '#fff')
    white.addColorStop(1, '#c2aed3')
    c.fillStyle = white
    c.fillRect(-14, -12, 32, 24)
    const dx = (pose.x * .972 - pose.y * .233) * 3.27 * side
    const dy = (pose.x * .233 + pose.y * .972) * 1.87 + .45
    c.drawImage(iris, dx - 12.3, dy - 12.8, 24.6, 26)
    const shade = c.createLinearGradient(0, arch, 0, arch + 6.5)
    shade.addColorStop(0, '#270c4b9c')
    shade.addColorStop(1, '#3a185a00')
    c.fillStyle = shade
    c.fillRect(-13, -12, 30, 24)
    c.fillStyle = '#ffffffc9'
    c.beginPath()
    c.arc(dx, dy - 4, 1.18, 0, Math.PI * 2)
    c.fill()
    c.restore()
  }
  if (shut <= .006) {
    c.strokeStyle = '#381739aa'
    c.lineWidth = 1.05
    c.stroke(new Path2D(upper))
  } else {
    // Lashes rotate onto the new lid, never leaving a second line behind.
    const line = c.createLinearGradient(-12, 0, 19, 0)
    line.addColorStop(0, '#9b534a')
    line.addColorStop(.46, '#26152c')
    line.addColorStop(1, '#61283a')
    c.fillStyle = line
    c.fill(new Path2D(upper + ` Q17 ${outer} 20 ${outer - 2}
      Q17 ${outer + 2} 14.8 ${outer + 2.3}
      C10 ${arch + 2.8} -8 ${arch + 2.6} -12 ${inner}`))
    c.save()
    c.translate(14, outer + 1)
    c.rotate((left ? .68 : .15) * open - shut * .28)
    c.fill(new Path2D('M-3 .4 Q0 .4 2-3 L1 .2 5-1 3 1 6 1 Q2 2-2 1.5'))
    c.restore()
    c.translate(0, -3.1)
    c.strokeStyle = '#bd65554a'
    c.lineWidth = .75
    c.stroke(new Path2D(upper))
  }
  c.restore()
}

function lips(c: Ctx, seated: boolean, pose: XiaoyuPose, joy: number) {
  const { action, strength, time } = pose
  if (strength <= 0 || (action !== 'talk' && action !== 'sleep' && joy <= 0)) return
  const syllable = Math.max(0, .46 + .38 * Math.sin(time * 16) + .16 * Math.cos(time * 28))
  const gap = action === 'talk' ? syllable * 8.5 * strength : joy * 2
  const smile = 2 + joy * 2.3 - (action === 'sleep' ? strength * 2 : 0)
  c.save()
  c.translate(seated ? 1139 : 411.5, seated ? 173 : 172.65)
  c.rotate(-.21)
  c.save()
  c.scale(1, .49)
  const patch = c.createRadialGradient(0, 0, 10, 0, 0, 16)
  patch.addColorStop(0, '#ffedeb')
  patch.addColorStop(1, '#ffedeb00')
  c.fillStyle = patch
  c.fillRect(-16, -16, 32, 32)
  c.restore()
  c.scale(1 - .028 * gap, 1)
  const paint = c.createLinearGradient(0, 0, 0, gap + smile)
  paint.addColorStop(0, '#812d42')
  paint.addColorStop(.54, '#bb5059')
  paint.addColorStop(.61, '#fc8e91')
  paint.addColorStop(1, '#ffb9b7')
  const mouth = new Path2D(`M-10-1 Q0 ${smile} 10-1 Q0 ${smile + gap * 2} -10-1Z`)
  c.fillStyle = paint
  c.fill(mouth)
  c.strokeStyle = '#b7565d'
  c.lineWidth = .85
  c.stroke(mouth)
  if (gap > 3) {
    c.globalAlpha *= Math.min(1, (gap - 3) / 1.4)
    c.fillStyle = '#fff4f4'
    c.fill(new Path2D('M-7 .25 Q0 2 7 .25 Q0 4.7 -7 .25'))
  }
  c.restore()
}

export function drawFace(ctx: Ctx, img: HTMLImageElement, seated: boolean, pose: XiaoyuPose): void {
  if (!img.naturalWidth) return
  let layers = irisCache.get(img)
  if (!layers) {
    layers = eyes.map(eye => irisOf(img, eye))
    irisCache.set(img, layers)
  }
  const { action, strength, time } = pose
  const joy = action === 'pet' ? strength : action === 'wave' ? .72 * strength : 0
  const closing = action === 'sleep' || action === 'pet' || action === 'stretch'
  const shut = Math.max(blink(time), closing ? strength : 0)
  const first = seated ? 2 : 0
  for (let i = first; i < first + 2; i++) {
    const eye = eyes[i]
    if (shut > .006 || Math.abs(pose.x) + Math.abs(pose.y) > .025) {
      drawEye(ctx, eye, layers[i], pose, shut, joy)
    }
    if (joy) {
      ctx.save()
      ctx.translate(eye[0], eye[1] + 13)
      ctx.scale(1, .52)
      const blush = ctx.createRadialGradient(0, 0, 0, 0, 0, 17)
      blush.addColorStop(0, '#ff77769c')
      blush.addColorStop(1, '#ff777600')
      ctx.fillStyle = blush
      ctx.globalAlpha *= joy
      ctx.fillRect(-17, -17, 34, 34)
      ctx.restore()
    }
  }
  lips(ctx, seated, pose, joy)
}
