import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { CompanionMessage } from '../../domain/models'
import { CompanionRichText } from './CompanionRichText'
import { MessageCopyButton } from './MessageCopyButton'

/** Follow new replies only while the reader is already at the bottom. */
export function ConversationHistory({ messages, stream, note, children }: {
  messages: CompanionMessage[]; stream: string; note: string; children?: ReactNode
}) {
  const viewport = useRef<HTMLDivElement>(null)
  const following = useRef(true)
  const [unread, setUnread] = useState(false)
  const latestId = messages.at(-1)?.id, latestText = messages.at(-1)?.content
  const jump = () => {
    const node = viewport.current
    if (node) node.scrollTop = node.scrollHeight
    following.current = true; setUnread(false)
  }
  useEffect(() => {
    const node = viewport.current
    if (!node) return
    const selection = window.getSelection()
    const selecting = selection && !selection.isCollapsed && (node.contains(selection.anchorNode) || node.contains(selection.focusNode))
    if (following.current && !selecting) node.scrollTop = node.scrollHeight
    else setUnread(true)
  }, [latestId, latestText, stream, note])
  return <div className="desktop-chat-history">
    <div ref={viewport} className="desktop-chat-messages" onScroll={() => {
      const node = viewport.current
      if (!node) return
      following.current = node.scrollHeight - node.scrollTop - node.clientHeight < 40
      if (following.current) setUnread(false)
    }}>
      {children}
      {messages.map(message => <div className={`desktop-chat-turn ${message.role}`} key={message.id}>
        <div className={`desktop-chat-message chat-message-body ${message.role}`}><CompanionRichText text={message.content} /></div>
        <MessageCopyButton text={message.content} />
      </div>)}
      {stream && <div className="desktop-chat-turn companion">
        <div className="desktop-chat-message chat-message-body companion streaming"><CompanionRichText text={`${stream}▋`} /></div>
      </div>}
      {!messages.length && !stream && !children && <p className="empty">想说什么都可以。</p>}
      {note && <small className="desktop-speech-note" role="status">{note}</small>}
    </div>
    {unread && <button className="desktop-chat-latest" onClick={jump}>回到最新回复 ↓</button>}
  </div>
}
