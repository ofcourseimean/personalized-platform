import { useEffect, useRef, useState } from 'react'
import { loadXiaoyu } from '../../../../packages/xiaoyu-art'
import { drawFigurine } from './figurine'
import { mobileMotion, type PetInput } from './figurineMotion'

export function InkMark({ label }: { label: string }) {
  return <div className="ink-mark" role="img" aria-label={label}><i /><i /><i /></div>
}

export function Figurine(props: PetInput & { motion: boolean; status?: string }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [art, setArt] = useState<'loading' | 'ready' | 'failed'>('loading')
  const timeline = useRef(mobileMotion())
  const { phase, greeting, seated, resting, action, actionKey, edge, contact, motion, status } = props
  useEffect(() => {
    let mounted = true
    void loadXiaoyu().then(
      () => { if (mounted) setArt('ready') },
      () => { if (mounted) setArt('failed') },
    )
    return () => { mounted = false }
  }, [])
  useEffect(() => {
    if (art !== 'ready') return
    const element = canvas.current
    const context = element?.getContext('2d')
    if (!element || !context) { setArt('failed'); return }
    const sample = timeline.current
    const input = { phase, greeting, seated, resting, action, actionKey, edge, contact }
    const preference = matchMedia('(prefers-reduced-motion: reduce)')
    let frame = 0, last = -Infinity, statusHeight = 0, interval = 1000 / 24
    const draw = (time: number) => {
      if (document.hidden) return
      const active = motion && !resting && !preference.matches
      if (time - last >= interval) {
        last = time
        const state = sample(input, time, active)
        try {
          drawFigurine(context, state, statusHeight)
        } catch {
          setArt('failed')
          return
        }
        const posture = state.pose.seated === 1 ? 'seated' : state.pose.seated === 0 ? 'standing' : 'moving'
        const label = posture + '-' + state.pose.action
        if (element.dataset.frame !== label) element.dataset.frame = label
        const idle = phase === 'idle' && state.pose.action === 'idle' && posture !== 'moving' && state.landing === 1
        interval = 1000 / (idle ? 12 : 24)
      }
      if (active) frame = requestAnimationFrame(draw)
    }
    const refresh = () => {
      cancelAnimationFrame(frame)
      if (document.hidden) return
      const ratio = Math.min(devicePixelRatio || 1, 3, 960 / Math.max(1, element.clientHeight))
      const width = Math.max(1, Math.round(element.clientWidth * ratio))
      const height = Math.max(1, Math.round(element.clientHeight * ratio))
      if (element.width !== width) element.width = width
      if (element.height !== height) element.height = height
      statusHeight = status ? Math.min(element.height * .32, 17 * ratio) : 0
      last = -Infinity
      draw(performance.now())
    }
    const observer = new ResizeObserver(refresh)
    observer.observe(element)
    preference.addEventListener('change', refresh)
    document.addEventListener('visibilitychange', refresh)
    refresh()
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      preference.removeEventListener('change', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [art, phase, greeting, motion, seated, resting, action, actionKey, edge, contact, status])
  if (art !== 'ready')
    return <InkMark label={art === 'loading' ? '小鱼正在加载' : '小鱼形象未加载，已切换到轻墨'} />
  return <canvas ref={canvas} role="img" aria-label={resting ? '小鱼在休息' : '小鱼'} />
}
