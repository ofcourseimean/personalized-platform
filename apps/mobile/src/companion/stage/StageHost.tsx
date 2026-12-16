import { lazy, Suspense, useEffect } from 'react'
import { createPortal } from 'react-dom'
import { useStage, visit, dismiss } from './state'
import { currentVoice, voiceActive } from '../voiceState'
import { stopConversation } from '../conversation'

const Rose = lazy(() => import('./Rose'))
export function StageHost() {
  const stage = useStage()
  useEffect(() => {
    const open = () => {
      if (stage.enabled) visit()
    }
    window.addEventListener('yiyu-visit', open)
    return () => window.removeEventListener('yiyu-visit', open)
  }, [stage.enabled])
  useEffect(() => {
    if (stage.view === 'closed') return
    const close = () => {
      dismiss()
      if (voiceActive(currentVoice().phase)) stopConversation()
    }
    window.addEventListener('yiyu-stage-lock', close)
    return () => window.removeEventListener('yiyu-stage-lock', close)
  }, [stage.view])
  return stage.view === 'closed'
    ? null
    : createPortal(
        <Suspense fallback={null}>
          <Rose />
        </Suspense>,
        document.body,
      )
}
