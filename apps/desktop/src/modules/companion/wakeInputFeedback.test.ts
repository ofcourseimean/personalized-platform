import { afterEach, expect, it, vi } from 'vitest'
import { createWakeInputFeedback } from './wakeInputFeedback'

afterEach(() => vi.useRealTimers())

it('distinguishes missing audio, quiet input and received sound without keeping a recording', () => {
  vi.useFakeTimers()
  const show = vi.fn()
  const input = createWakeInputFeedback('蓝牙耳机', show)
  input.connecting()
  expect(show).toHaveBeenLastCalledWith('正在连接语音识别 · 蓝牙耳机')
  input.ready(false)
  vi.advanceTimersByTime(4000)
  expect(show).toHaveBeenLastCalledWith(expect.stringContaining('中断'))
  vi.advanceTimersByTime(3900)
  input.level(0.002)
  vi.advanceTimersByTime(100)
  expect(show).toHaveBeenLastCalledWith(expect.stringContaining('音量很低'))
  vi.advanceTimersByTime(3900)
  input.level(0.13)
  vi.advanceTimersByTime(100)
  expect(show).toHaveBeenLastCalledWith(expect.stringContaining('收到声音'))
  input.stop()
  vi.advanceTimersByTime(5000)
  expect(show).toHaveBeenCalledTimes(5)
})
