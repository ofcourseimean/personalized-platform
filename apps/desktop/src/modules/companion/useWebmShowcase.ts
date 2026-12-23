import { isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getAllWindows } from '@tauri-apps/api/window'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { CompanionData } from '../../domain/models'
import type { CompanionDesktopSnapshot } from './companionDesktop'
import { needsTaskConfirmation } from './feedback/taskFeedback'
import { usePetShortcut } from './pixel-pet/usePetShortcut'
import { showcaseLibrary, showcaseSnapshot } from './webmShowcase'

export const SHOWCASE_TOGGLE = 'yiyu:webm-showcase'
export const SHOWCASE_STATUS = 'yiyu:webm-showcase-status'

function report(message: string) {
  window.sessionStorage.setItem(SHOWCASE_STATUS, message)
  window.dispatchEvent(new CustomEvent(SHOWCASE_STATUS, { detail: message }))
}

export function useWebmShowcase(source: CompanionDesktopSnapshot, desktop: CompanionData['desktop'], blocked: () => boolean) {
  const library = useMemo(() => showcaseLibrary(source, desktop), [source, desktop])
  const available = Boolean(library.idle?.length)
  const [active, setActive] = useState(false)
  const busy = Boolean(source.task && needsTaskConfirmation(source.task))
  const toggle = () => {
    if (!available) return report('请先添加基础待机 WebM。')
    if (!active && (busy || blocked())) return report('请先处理小鱼正在等待的确认。')
    setActive(value => !value)
  }
  const latest = useRef(toggle)
  latest.current = toggle
  usePetShortcut(available ? 'Control+Alt+W' : '', 'yiyu:webm-showcase-rebind', toggle, bound => {
    report(bound ? '' : 'Ctrl+Alt+W 被占用，可点按钮开始，按 Esc 退出。')
  })
  useEffect(() => {
    if (!isTauri()) return
    const start = () => latest.current()
    window.addEventListener(SHOWCASE_TOGGLE, start)
    const stop = listen('companion:showcase-end', () => setActive(false))
    return () => {
      window.removeEventListener(SHOWCASE_TOGGLE, start)
      void stop.then(dispose => dispose())
    }
  }, [])
  useEffect(() => { setActive(false) }, [desktop.visible, desktop.pixelPetEnabled, busy, available])

  // Serialize entry and restoration, even for a quick double toggle.
  const queue = useRef(Promise.resolve())
  useEffect(() => {
    if (!active) return
    let disposed = false
    const restore: (() => Promise<void>)[] = []
    queue.current = queue.current.then(async () => {
      const all = await getAllWindows()
      const portrait = all.find(item => item.label === 'companion')
      if (!portrait) throw new Error('missing portrait')
      for (const label of ['main', 'companion-chat']) {
        const item = all.find(candidate => candidate.label === label)
        if (item && await item.isVisible() && !await item.isMinimized() && !disposed) {
          await item.hide()
          restore.push(() => item.show())
        }
      }
      if (!disposed) {
        await portrait.show()
        if (!disposed) await portrait.setFocus()
      }
    }).catch(() => {
      if (!disposed) {
        report('未能聚焦桌面形象，请稍后再试。')
        setActive(false)
      }
    })
    return () => {
      disposed = true
      queue.current = queue.current.then(async () => {
        for (const show of restore) await show().catch(() => undefined)
      })
    }
  }, [active])
  return useMemo(() => active ? showcaseSnapshot(source, library) : source, [active, source, library])
}
