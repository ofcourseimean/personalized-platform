import { Check, CircleAlert, Copy } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import './messageCopy.css'

async function copyMessage(text: string) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch { /* Fall back for WebViews that reject the Clipboard API. */ }

  const selection = window.getSelection()
  const ranges = selection ? Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index).cloneRange()) : []
  const focused = document.activeElement
  const field = document.createElement('textarea')
  field.value = text
  field.readOnly = true
  field.className = 'chat-clipboard-field'
  document.body.append(field)
  try {
    field.select()
    return document.execCommand('copy')
  } catch {
    return false
  } finally {
    field.remove()
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true })
    if (selection && ranges.length) {
      selection.removeAllRanges()
      ranges.forEach(range => selection.addRange(range))
    }
  }
}

export function MessageCopyButton({ text }: { text: string }) {
  const [feedback, setFeedback] = useState('')
  const timer = useRef<number | undefined>(undefined)
  const request = useRef(0)
  useEffect(() => () => {
    request.current++
    window.clearTimeout(timer.current)
  }, [])

  const copy = async () => {
    const currentRequest = ++request.current
    window.clearTimeout(timer.current)
    setFeedback('')
    const copied = await copyMessage(text)
    if (request.current !== currentRequest) return
    setFeedback(copied ? '已复制' : '复制失败，请选中文字后按 Ctrl+C')
    timer.current = window.setTimeout(() => setFeedback(''), copied ? 1800 : 4500)
  }

  const copied = feedback === '已复制'
  const Icon = copied ? Check : feedback ? CircleAlert : Copy
  return <span className="chat-message-copy">
    <button type="button" title={feedback || '复制消息'} aria-label="复制消息" onClick={() => void copy()}>
      <Icon size={13} aria-hidden="true" />
    </button>
    <span className="chat-copy-feedback" role="status" data-copied={copied || undefined}>{feedback}</span>
  </span>
}
