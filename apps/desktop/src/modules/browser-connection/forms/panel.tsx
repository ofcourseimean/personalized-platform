import { createRoot } from 'react-dom/client'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { FormReview } from './review'
import type { Approval, FormPreview } from './model'

let reviewing = false
export async function requestReview(preview: FormPreview, goal: string, signal: AbortSignal) {
  if (reviewing || signal.aborted) return
  reviewing = true
  try {
    if ('__TAURI_INTERNALS__' in window) {
      const main = getCurrentWindow()
      await main.show(); await main.unminimize(); await main.setFocus()
    }
    if (signal.aborted) return
    return await new Promise<Approval | undefined>(resolve => {
      const node = document.body.appendChild(document.createElement('div'))
      const root = createRoot(node)
      let done = false
      function finish(approval?: Approval) {
        if (done) return
        done = true
        signal.removeEventListener('abort',cancel)
        clearTimeout(timer)
        queueMicrotask(()=>{ root.unmount(); node.remove(); resolve(approval) })
      }
      const cancel = () => finish()
      const timer = setTimeout(cancel, 89000)
      signal.addEventListener('abort',cancel)
      root.render(<FormReview preview={preview} goal={goal} finish={finish}/>)
    })
  } finally { reviewing = false }
}
