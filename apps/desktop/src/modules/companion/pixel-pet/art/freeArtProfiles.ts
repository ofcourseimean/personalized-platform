import type { ArtProfile } from './artProfiles'

// Relaxed half-body poses, not side-grip images suspended in empty space.
export const FREE_ART_PROFILES: Record<'pixel', ArtProfile> = {
  pixel: {
    style: 'pixel', label: '像素半身', src: new URL('./assets/pixel-free-v1.png', import.meta.url).href,
    width: 1024, height: 1536, edgeX: 512, floating: true, pixelated: true, hands: [],
    eyes: [
      { x: 465, y: 489, rx: 49, ry: 25, angle: -.3, irisX: 466, irisY: 488, irisRx: 31, irisRy: 28 },
      { x: 638, y: 421, rx: 49, ry: 28, angle: -.35, irisX: 639, irisY: 420, irisRx: 31, irisRy: 29 },
    ],
  },
}
