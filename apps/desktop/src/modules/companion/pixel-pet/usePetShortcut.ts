import { isTauri } from '@tauri-apps/api/core'
import { register, unregister } from '@tauri-apps/plugin-global-shortcut'
import { useEffect, useRef } from 'react'

const queues = new Map<string, Promise<void>>()

// Never unregister a key unless this instance finished registering it.
export function usePetShortcut(key: string, rebind: string, onPress: () => void, onStatus: (bound: boolean) => void) {
  const callbacks = useRef({ onPress, onStatus })
  callbacks.current = { onPress, onStatus }
  useEffect(() => {
    if (!isTauri() || !key) return
    let disposed = false, bound = false, held = false
    let generation = 0
    let retry: number | undefined
    const enqueue = (work: () => Promise<void>) => {
      queues.set(key, (queues.get(key) ?? Promise.resolve()).catch(() => undefined).then(work))
    }
    const release = async () => {
      if (bound) await unregister(key).catch(() => undefined)
      bound = false
      held = false
    }
    const bind = () => enqueue(async () => {
      window.clearTimeout(retry)
      if (disposed) return
      if (bound) await release()
      if (disposed) return
      const current = ++generation
      try {
        await register(key, event => {
          if (disposed || current !== generation || !bound) return
          if (event.state !== 'Pressed') { held = false; return }
          if (held) return
          held = true
          callbacks.current.onPress()
        })
        bound = true
      } catch {
        if (!disposed) retry = window.setTimeout(bind, 5000)
      }
      if (!disposed) callbacks.current.onStatus(bound)
    })
    bind()
    window.addEventListener(rebind, bind)
    return () => {
      disposed = true
      window.removeEventListener(rebind, bind)
      window.clearTimeout(retry)
      enqueue(release)
    }
  }, [key, rebind])
}
