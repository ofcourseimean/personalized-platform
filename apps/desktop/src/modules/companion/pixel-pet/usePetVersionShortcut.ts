import { usePetShortcut } from './usePetShortcut'
import { useLibraryStore } from '../../../state/useLibraryStore'
import { PET_VERSION_REBIND, PET_VERSION_SHORTCUT, PET_VERSION_STATUS } from './petShortcutKeys'

function report(message: string) {
  localStorage.setItem(PET_VERSION_STATUS, message)
  window.dispatchEvent(new CustomEvent(PET_VERSION_STATUS, { detail: message }))
}
export function usePetVersionShortcut(_visibility: string, _quiet: string, _emergency: string) {
  usePetShortcut(PET_VERSION_SHORTCUT, PET_VERSION_REBIND, () => {
    const store = useLibraryStore.getState(), desktop = store.data.companion.desktop
    if (!desktop.pixelPetEnabled || desktop.pixelPetStyle !== 'pixel') {
      report('请先启用像素半身桌宠，再切换两个版本。')
      return
    }
    store.setCompanionPixelEnhancements({ enabled: !desktop.pixelEnhancements?.enabled })
    report('Ctrl+Alt+A 已启用，切换原版和 2.0 追踪版。')
  }, bound => report(bound ? 'Ctrl+Alt+A 已启用，切换原版和 2.0 追踪版。' : 'Ctrl+Alt+A 未能绑定，将自动重试。'))
}
