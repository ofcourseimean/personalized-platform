import { useEffect, useState } from 'react'

const sizeKey = 'yiyu.companion.chat-text-size.v1'
export const chatTextSizes = [12, 13, 16, 19, 22]
export const defaultChatTextSize = 13

function readSize() {
  try {
    const saved = Number(window.localStorage.getItem(sizeKey))
    if (chatTextSizes.includes(saved)) return saved
  } catch { /* Optional preference. */ }
  return defaultChatTextSize
}

export function useChatTextSize(enabled: boolean) {
  const [size, setSize] = useState(readSize)
  useEffect(() => {
    try { window.localStorage.setItem(sizeKey, String(size)) } catch { /* Optional preference. */ }
  }, [size])
  useEffect(() => {
    if (!enabled) return
    const adjust = (event: KeyboardEvent) => {
      if (!event.ctrlKey || event.altKey || !['+', '=', '-', '0'].includes(event.key)) return
      event.preventDefault()
      if (event.key === '0') return setSize(defaultChatTextSize)
      const shift = event.key === '-' ? -1 : 1
      setSize(current => chatTextSizes[Math.max(0, Math.min(chatTextSizes.length - 1, chatTextSizes.indexOf(current) + shift))])
    }
    window.addEventListener('keydown', adjust)
    return () => window.removeEventListener('keydown', adjust)
  }, [enabled])
  return { size, setSize }
}
