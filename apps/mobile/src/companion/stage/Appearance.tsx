import { useEffect, useState } from 'react'
import { chooseRose, useStage, visit } from './state'
import { useVoice, voiceActive } from '../voiceState'
import './appearance.css'

export function Appearance() {
  const { enabled } = useStage()
  const voice = useVoice()
  const [wake, setWake] = useState({ active: false, note: '' })
  useEffect(() => {
    const update = (event: Event) => setWake((event as CustomEvent<typeof wake>).detail)
    window.addEventListener('yiyu-wake', update)
    return () => {
      window.removeEventListener('yiyu-wake', update)
      window.YiyuMobile?.wakeListen?.(false)
    }
  }, [])
  return (
    <div className="rose-choice">
      <div className="rose-print">
        <img src="./rose/portrait.png" alt="" />
        <strong>蔷薇结</strong>
        <span>小鱼 · 全屏外观</span>
        <button onClick={visit}>见见小鱼</button>
      </div>
      <label>
        <input
          type="checkbox"
          checked={enabled}
          onChange={(event) => {
            if (!event.target.checked) window.YiyuMobile?.wakeListen?.(false)
            chooseRose(event.target.checked)
          }}
        />
        问候和闲聊时，和她见面
      </label>
      <p className="footnote">
        沿用小鱼的记忆与声音。开启后，点桌面组件也可见面。任务只用语音回应，悬浮形态单独设置。
      </p>
      {enabled && window.YiyuMobile?.wakeListen && (
        <>
          <button
            disabled={voiceActive(voice.phase)}
            onClick={() => window.YiyuMobile?.wakeListen?.(!wake.active)}
          >
            {wake.active ? '停止等待唤醒' : '等我喊「小鱼」 · 1 分钟'}
          </button>
          <p className="footnote" role="status">
            {wake.note ||
              '需要设备支持离线中文识别。仅在此页等待。单独说“小鱼”或“早上好”，等她回应后再说指令。唤醒句交给对话模型，之后的语音由 ElevenLabs 识别及朗读。'}
          </p>
        </>
      )}
    </div>
  )
}
