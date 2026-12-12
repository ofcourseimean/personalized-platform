import { drawXiaoyu } from '../../../../packages/xiaoyu-art'
import type { MobileFrame } from './figurineMotion'

export type VoicePhase = 'idle' | 'listening' | 'thinking' | 'speaking' | 'error'

// Same proportion as Android PetSurfaceGeometry.SEAT_Y, even when status text is visible.
const contactY = 165 / 256
const seatedHip = 520
const standingFeet = 936

function water(c: CanvasRenderingContext2D, frame: MobileFrame) {
  const { seated, time, action } = frame.pose
  c.save()
  // The support changes from soles to hips. Hide the ring between those contacts.
  c.globalAlpha = (1 - frame.lift) * Math.max(0, 1 - 6 * Math.min(seated, 1 - seated))
  const width = 144 - 20 * seated
  const shadow = c.createRadialGradient(0, 0, 1, 0, 0, width)
  shadow.addColorStop(0, '#18225070')
  shadow.addColorStop(1, '#3c67ba00')
  c.save()
  c.scale(1, .14)
  c.fillStyle = shadow
  c.fillRect(-width, -width, width * 2, width * 2)
  c.restore()
  const glow = c.createLinearGradient(-width, 0, width, 0)
  glow.addColorStop(0, '#6386d900')
  glow.addColorStop(.25, '#80caf4')
  glow.addColorStop(.5, '#f7ffff')
  glow.addColorStop(.75, '#81b2ff')
  glow.addColorStop(1, '#6386d900')
  c.strokeStyle = glow
  c.lineWidth = 5
  c.beginPath()
  c.ellipse(0, 0, width, 10, 0, 0, Math.PI * 2)
  c.stroke()
  if (frame.landing < 1) {
    c.globalAlpha *= 1 - frame.landing
    c.beginPath()
    c.ellipse(0, 0, width * (1 + .55 * frame.landing), 4 + 16 * frame.landing, 0, 0, Math.PI * 2)
    c.stroke()
  }
  if (action === 'wave' || action === 'pet' || action === 'stretch') {
    c.globalAlpha *= frame.pose.strength
    for (let i = 0; i < 4; i++) {
      const t = time * 3 + i * 2.8
      c.save()
      c.translate((i % 2 ? -1 : 1) * (199 + 16 * Math.sin(t)), -(i < 2 ? 300 : 140) + 20 * Math.cos(t))
      c.scale(.7, 1)
      c.rotate(Math.PI / 4)
      c.fillStyle = '#f5feff'
      c.strokeStyle = '#72acdf'
      c.lineWidth = 3
      c.fillRect(-11, -11, 22, 22)
      c.strokeRect(-11, -11, 22, 22)
      c.restore()
    }
  }
  c.restore()
}

export function drawFigurine(c: CanvasRenderingContext2D, frame: MobileFrame, statusHeight: number) {
  const { width, height } = c.canvas
  const { seated } = frame.pose
  const pivot = standingFeet + (seatedHip - standingFeet) * seated
  // Leave space for lifted fingertips and for swinging shoes below the fixed seat.
  const scale = Math.min(width / 480, (height - statusHeight) / 984, height * (1 - contactY) / 365)
  // Lower the hips only once the standing legs have faded, keeping the shoes in view.
  const settle = Math.max(0, (seated - .58) / .42)
  const drop = settle * settle * (3 - 2 * settle)
  const standingTop = height - 960 * scale
  const seatedTop = height * contactY - seatedHip * scale
  const anchor = standingTop + (seatedTop - standingTop) * drop + pivot * scale
  c.clearRect(0, 0, width, height)
  c.save()
  c.translate(width / 2, anchor)
  c.scale(scale, scale)
  water(c, frame)
  c.translate(0, -14 * frame.lift)
  c.rotate(frame.tilt + .025 * Math.sin(frame.landing * Math.PI * 3) * (1 - frame.landing))
  c.translate(-240, -pivot)
  drawXiaoyu(c, frame.pose)
  c.restore()
}
