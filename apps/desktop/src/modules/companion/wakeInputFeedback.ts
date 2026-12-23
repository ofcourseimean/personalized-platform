// Local hints for the first utterance. Never gate audio or issue a command
// based on volume, a timer, or an interim transcript.
export function createWakeInputFeedback(label: string | undefined, show: (message: string) => void) {
  const input = label?.trim() || '当前麦克风'
  let timer: number | undefined
  let lastFrame: number | undefined
  let peak = 0
  const stop = () => {
    window.clearInterval(timer)
    timer = undefined
  }
  const check = () => {
    if (lastFrame === undefined || Date.now() - lastFrame > 2000) {
      show(`收音中断，请检查耳机连接 · ${input}`)
    } else if (peak < 0.01) {
      show(`输入音量很低，请检查静音和收音设备 · ${input}`)
    } else {
      show(`收到声音，等待识别文字 · ${input}`)
    }
  }
  return {
    connecting() {
      stop()
      show(`正在连接语音识别 · ${input}`)
    },
    // The monitor supplies a normalized meter (5 × RMS) from the active capture.
    level(value: number) {
      lastFrame = Date.now()
      peak = Math.max(peak, value)
    },
    ready(overflowed: boolean) {
      stop()
      show(overflowed ? '连接耗时较长，请再说一遍。' : `我在听 · ${input}`)
      timer = window.setInterval(check, 4000)
    },
    stop,
  }
}
