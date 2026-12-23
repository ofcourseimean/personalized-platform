import { usePetShortcut } from './usePetShortcut'
import { useLibraryStore } from '../../../state/useLibraryStore'

export const PET_MODE_SHORTCUT = 'Control+Alt+Q'
export const PET_MODE_STATUS = 'yiyu:pet-mode-shortcut-status'
export const PET_MODE_REBIND = 'yiyu:pet-mode-shortcut-rebind'

export function isPetModeShortcut(value: string) {
  const keys = value.toLowerCase().split('+').map((key) => key.trim().replace(/^(commandorcontrol|ctrl)$/, 'control')).sort()
  return keys.join('+') === 'alt+control+q'
}
function report(message: string) {
  window.localStorage.setItem(PET_MODE_STATUS, message)
  window.dispatchEvent(new CustomEvent(PET_MODE_STATUS, { detail: message }))
}

export function usePetModeShortcut(_visibility: string, _quiet: string, _emergency: string, onSwitch: (pixel: boolean) => void) {
  usePetShortcut(PET_MODE_SHORTCUT, PET_MODE_REBIND, () => {
    const store = useLibraryStore.getState()
    const pixel = !store.data.companion.desktop.pixelPetEnabled
    store.setCompanionPixelPet(pixel)
    if (!useLibraryStore.getState().data.companion.desktop.visible) useLibraryStore.getState().setCompanionDesktop(true)
    onSwitch(pixel)
  }, bound => report(bound ? 'Ctrl+Alt+Q 已启用，切换桌宠和 WebM / 原角色。' : 'Ctrl+Alt+Q 注册失败，将自动重试。'))
}
