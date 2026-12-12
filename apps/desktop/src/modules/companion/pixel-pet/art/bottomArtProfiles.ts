import type { ArtProfile } from './artProfiles'

// New static mother textures; each pose has its own source-eye calibration.
export const BOTTOM_ART_PROFILES: Record<'pixel', ArtProfile> = {
  pixel: {
    style: 'pixel', label: '像素半身', src: new URL('./assets/pixel-bottom-v1.png', import.meta.url).href,
    width: 1024, height: 1536, edgeX: 512, edgeY: 1280, pixelated: true,
    hands: [[[.02, .75], [.98, .75], [.98, .84], [.02, .84]]],
    eyes: [
      { x: 464, y: 720, rx: 49, ry: 24, angle: -.28, irisX: 468, irisY: 718, irisRx: 33, irisRy: 30 },
      { x: 662, y: 646, rx: 50, ry: 28, angle: -.37, irisX: 664, irisY: 646, irisRx: 32, irisRy: 30 },
    ],
  },
}
