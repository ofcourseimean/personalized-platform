import type { CompanionPetStyle } from '../../../../domain/models'
import type { PixelPoint } from '../types'

export interface ArtEye {
  x: number; y: number; rx: number; ry: number; angle: number
  irisX: number; irisY: number; irisRx: number; irisRy: number
}
export type ArtPolygon = [number, number][]
export interface ArtProfile {
  style: CompanionPetStyle; label: string; src: string
  width: number; height: number; edgeX: number; edgeY?: number; floating?: boolean; pixelated: boolean
  hands: ArtPolygon[]; eyes: ArtEye[]
  placement?: { scale:number;x:number;y:number }
}
const hands: ArtPolygon[] = [
  [[.87, .37], [1, .37], [1, .49], [.90, .49]],
  [[.86, .58], [1, .58], [1, .75], [.89, .75]],
]
export const ART_PROFILES: Record<'pixel', ArtProfile> = {
  pixel: {
    style: 'pixel', label: '像素半身', src: new URL('./assets/pixel.png', import.meta.url).href,
    width: 1024, height: 1536, edgeX: 966, pixelated: true, hands,
    eyes: [
      { x: 540, y: 496, rx: 46, ry: 23, angle: -.29, irisX: 541, irisY: 494, irisRx: 33, irisRy: 28 },
      { x: 706, y: 434, rx: 44, ry: 26, angle: -.40, irisX: 711, irisY: 431, irisRx: 31, irisRy: 30 },
    ],
  },
}
export const PET_STYLES = Object.values(ART_PROFILES)
export const PET_CHOICES = [
  {style:'pixel', label:ART_PROFILES.pixel.label},
  {style:'full', label:'全身'},
] as const
export function artPlacement(profile: ArtProfile) {
  if(profile.placement)return profile.placement // v2 atlas calibration; old profiles unchanged
  if (profile.floating) {
    const scale = Math.min(188 / profile.width, 236 / profile.height)
    return { scale, x: (192 - profile.width * scale) / 2, y: 2 }
  }
  if (profile.edgeY) {
    const scale = Math.min(188 / profile.width, 236 / profile.edgeY)
    return { scale, x: (192 - profile.width * scale) / 2, y: 240 - profile.edgeY * scale }
  }
  const scale = Math.min(188 / profile.width, 236 / profile.height)
  // Anchor the grasped edge, not the PNG's transparent bounding rectangle.
  // Finger tips and ribbon ends may intentionally extend beyond the right clip.
  return { scale, x: 192 - profile.edgeX * scale, y: 2 }
}
export function artEyeCenter(profile: ArtProfile): PixelPoint {
  const placement = artPlacement(profile)
  return {
    x: placement.x + profile.eyes.reduce((n, eye) => n + eye.x, 0) / profile.eyes.length * placement.scale,
    y: placement.y + profile.eyes.reduce((n, eye) => n + eye.y, 0) / profile.eyes.length * placement.scale,
  }
}
