import type { CompanionPetSide, CompanionPetStyle } from './models'

export function normalizeCompanionPetStyle(value: unknown): CompanionPetStyle {
  return value === 'full' ? 'full' : 'pixel'
}

export function normalizeCompanionPetSide(value: unknown): CompanionPetSide {
  return value === 'left-edge' || value === 'bottom-edge' ? value : 'right-edge'
}
