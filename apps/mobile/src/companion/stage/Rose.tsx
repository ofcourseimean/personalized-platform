import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ChevronDown, Ellipsis, MessageCircle, Mic, Square, X } from 'lucide-react'
import { Chat } from '../../Chat'
import { conversationSnapshot, stopConversation, subscribeConversation } from '../conversation'
import { currentVoice, useVoice, voiceActive } from '../voiceState'
import { dismiss, preferences, useStage } from './state'
import { Backdrop } from './Backdrop'
import { startMotion, type PerformanceState } from './motion'
import { touch } from './touch'
import './rose.css'

function close() {
  if (voiceActive(currentVoice().phase)) stopConversation()
  dismiss()
}

export default function Rose() {
  const stage = useStage(),
    voice = useVoice()
  const native = window.YiyuMobile
  const active = voiceActive(voice.phase)
  const conversation = useSyncExternalStore(subscribeConversation, conversationSnapshot)
  const dialog = useRef<HTMLDialogElement>(null),
    canvas = useRef<HTMLCanvasElement>(null)
  const [sheet, open] = useState<'chat' | 'tools' | ''>('')
  const [motion, animate] = useState(
    () =>
      !matchMedia('(prefers-reduced-motion: reduce)').matches &&
      preferences.get('yiyu.mobile.roseMotion') !== 'false',
  )
  const [keep, pin] = useState(false)
  const [camera, track] = useState(false)
  const [note, notify] = useState('')
  const [captions, subtitle] = useState(() => preferences.get('yiyu.mobile.captions') === 'true')
  const [ready, loaded] = useState<boolean>()
  const [still, rest] = useState(false)
  const [hint, help] = useState(!preferences.get('yiyu.mobile.metRose'))
  const [state] = useState<PerformanceState>(() => ({
    phase: voice.phase,
    mood: stage.mood,
    touched: performance.now(),
    motion,
    zoom: stage.view === 'voice' ? 1.62 : 0.88,
    tilt: { x: 0, y: 0 },
    reaction: '',
    until: 0,
    side: 1,
    mouth: 0,
    sampled: -1000,
  }))
  useEffect(() => {
    const view = dialog.current!
    view.showModal()
    const el = canvas.current!
    const release = startMotion(el, state, loaded)
    const unbind = touch(el, state, {
      controls: () => open('tools'),
      chat: () => open('chat'),
      captions: () => subtitle((value) => !value),
      close,
    })
    const hintTimeout = setTimeout(() => {
      help(false)
      preferences.set('yiyu.mobile.metRose', '1')
    }, 5300)
    const sample = (event: Event) => {
      const detail = (event as CustomEvent).detail
      if (detail.kind === 'mouth' && detail.session === currentVoice().session) {
        state.mouth = detail.value
        state.sampled = performance.now()
      }
      if (detail.kind === 'tilt') {
        state.tilt = detail
        if (detail.shake && !state.gaze && state.motion && performance.now() > state.until) {
          state.until = performance.now() + 920
          state.reaction = 'surprised'
          state.touched = performance.now()
        }
      }
      if (detail.kind === 'face') state.face = detail.found ? detail : undefined
      if (detail.kind === 'camera') {
        track(detail.on)
        if (!detail.on) state.face = undefined
        notify(detail.note)
      }
      if (detail.kind === 'power') {
        pin(detail.on)
        notify(detail.note)
      }
    }
    window.addEventListener('yiyu-stage', sample)
    return () => {
      clearTimeout(hintTimeout)
      window.removeEventListener('yiyu-stage', sample)
      release()
      unbind()
      view.close()
      native?.stageVisible?.(false, false, false)
    }
  }, [state, native])
  useEffect(() => {
    state.motion = motion
    native?.stageVisible?.(true, motion, keep)
    preferences.set('yiyu.mobile.roseMotion', String(motion))
  }, [motion, keep, state, native])
  useEffect(() => {
    preferences.set('yiyu.mobile.captions', String(captions))
  }, [captions])
  useEffect(() => {
    state.phase = conversation.busy ? 'thinking' : voice.phase
    state.mood = stage.mood
    state.touched = performance.now()
    rest(false)
    if (stage.mood === 'bye' && stage.caption && (voice.phase === 'listening' || voice.phase === 'idle')) {
      const timer = setTimeout(close, 950)
      return () => clearTimeout(timer)
    }
  }, [state, conversation.busy, voice.phase, stage.mood, stage.caption, stage.turn])
  useEffect(() => {
    const back = (e: Event) => {
      e.preventDefault()
      if (sheet) open('')
      else close()
    }
    const timer = setInterval(() => {
      const idle = performance.now() - state.touched
      rest(idle > 22000 && !active && !camera)
      if (stage.view === 'voice' && !active && !keep && !camera && !sheet && idle > 9000) dismiss()
    }, 1000)
    window.addEventListener('yiyu-back', back, true)
    return () => {
      clearInterval(timer)
      window.removeEventListener('yiyu-back', back, true)
    }
  }, [sheet, stage.view, active, keep, camera, state])
  return (
    <dialog
      className="rose"
      ref={dialog}
      aria-label="小鱼 · 蔷薇结"
      aria-modal="true"
      data-motion={motion && !still}
      data-phase={voice.phase}
      onPointerDown={() => {
        state.touched = performance.now()
        rest(false)
      }}
      onCancel={(event) => {
        event.preventDefault()
        if (sheet) open('')
        else close()
      }}
    >
      <Backdrop />
      {ready !== true && <img className="rose-fallback" src="./rose/portrait.png" alt="小鱼" />}
      <canvas ref={canvas} aria-label="轻抚头发，双指缩放，上划聊天，下划离开" />
      <div className="rose-nav">
        <button aria-label="离开" onClick={close}>
          <X />
        </button>
        <button aria-label="外观与互动" onClick={() => open('tools')}>
          <Ellipsis />
        </button>
      </div>
      <div className="rose-dock">
        {captions && stage.caption && (
          <div className="rose-sub" aria-live="polite">
            {stage.caption}
          </div>
        )}
        {voice.phase === 'error' ? (
          <small>{voice.note}</small>
        ) : ready === false ? (
          <small>动画未能加载，已显示原画。</small>
        ) : (
          hint && !active && <small>双指缩放 · 轻点留白切换字幕 · 上划聊天</small>
        )}
        <div>
          <button aria-label="对话记录与文字" onClick={() => open('chat')}>
            <MessageCircle />
          </button>
          <button
            className="rose-voice"
            disabled={!native?.startVoice || (!active && conversation.busy)}
            aria-label={active ? '结束语音' : '和小鱼说话'}
            onClick={() => (active ? stopConversation() : native?.startVoice?.())}
          >
            {active ? <Square size={15} fill="currentColor" /> : <Mic />}
          </button>
          {voice.phase === 'speaking' && native?.interruptVoice && (
            <button aria-label="打断朗读，继续说话" onClick={() => native.interruptVoice?.(voice.session)}>
              <Mic />
            </button>
          )}
          <span className="rose-phase" aria-live="polite">
            {active
              ? { listening: '在听', thinking: '思考中', speaking: '说话中', idle: '', error: '' }[
                  voice.phase
                ]
              : ''}
          </span>
        </div>
      </div>
      {sheet && (
        <div className="rose-shade" onClick={() => open('')}>
          <section className="rose-sheet" onClick={(event) => event.stopPropagation()}>
            <button aria-label="收起" className="rose-collapse" onClick={() => open('')}>
              <ChevronDown />
            </button>
            {sheet === 'chat' ? (
              <Chat />
            ) : (
              <div className="rose-tools">
                <h2>蔷薇结</h2>
                <p>摸摸头发，点一下脸颊，或轻轻晃动手机。双指可自由缩放，下划离开。</p>
                <div>
                  {['全身', '半身', '近景'].map((label, i) => (
                    <button
                      key={label}
                      onClick={() => {
                        state.zoom = [0.88, 1.62, 2.45][i]
                        open('')
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <label>
                  <input type="checkbox" checked={captions} onChange={() => subtitle(!captions)} />
                  语音字幕
                </label>
                <label>
                  <input type="checkbox" checked={motion} onChange={() => animate(!motion)} />
                  轻晃、倾斜与流光
                </label>
                {native?.stageCamera && (
                  <label>
                    <input
                      type="checkbox"
                      checked={camera}
                      onChange={() => native.stageCamera?.(!camera)}
                    />
                    这次跟随我的脸
                  </label>
                )}
                <p>仅用前置镜头在本机定位人脸，不保存图像。离开或切到后台即关闭。</p>
                {native?.stageVisible && (
                  <label>
                    <input type="checkbox" checked={keep} onChange={() => pin(!keep)} />
                    充电时保持亮屏 · 最长 30 分钟
                  </label>
                )}
                <p role="status">{note}</p>
              </div>
            )}
          </section>
        </div>
      )}
    </dialog>
  )
}
