import { useState } from 'react'
import type { ConfigScope } from '@yiyu/sync'

export const services = ['model', 'voice'] as const

export function useConfigScopes() {
  return useState<ConfigScope[]>(() => [...services])
}
