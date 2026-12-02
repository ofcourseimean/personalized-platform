import { getCurrentWindow } from '@tauri-apps/api/window'
import { Type } from 'lucide-react'
import { chatTextSizes } from './useChatTextSize'

export function ChatTextSize({ size, onChange }: { size: number; onChange: (size: number) => void }) {
  return <label className="desktop-chat-text-size" title="聊天字号（Ctrl++ / Ctrl+-）">
    <Type size={13} aria-hidden="true" />
    <select aria-label="聊天字号" value={size} onChange={event => onChange(Number(event.target.value))}>
      {chatTextSizes.map(value => <option key={value} value={value}>{value}</option>)}
    </select>
  </label>
}

export function ChatResizeGrip({ corner }: { corner: 'NorthWest' | 'SouthEast' }) {
  return <div className="desktop-chat-resize" data-corner={corner} title="拖动调整聊天窗口大小" aria-hidden="true" onPointerDown={event => {
    if (event.button !== 0 || !('__TAURI_INTERNALS__' in window)) return
    event.preventDefault()
    void getCurrentWindow().startResizeDragging(corner).catch(() => undefined)
  }} />
}
