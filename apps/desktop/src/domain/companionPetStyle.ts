import type { CompanionPetSide, CompanionPetStyle } from './models'

export function normalizeCompanionPetStyle(_value: unknown): CompanionPetStyle {
  return 'pixel'
}

export function normalizeCompanionPetSide(value: unknown): CompanionPetSide {
  return value === 'left-edge' || value === 'bottom-edge' ? value : 'right-edge'
}
