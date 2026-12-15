import { clearConversationContexts } from './agent/turnContext'
import { selectCompanionTask } from './feedback/taskFeedback'
import { BookmarkPlus, CircleStop, LockKeyhole, Send, Sparkles, Trash2 } from 'lucide-react'
import { useEffect,useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { cancelBrowserHandoff,receiveBrowserHandoff } from '../browser-connection/managed/handoff'
import { useLibraryStore } from '../../state/useLibraryStore'
import { buildAgentAccess, buildAgentContext, type AgentRuntimeStatus } from './agent'
import { sendCompanionTurn } from './companionConversation'
import { CompanionRichText } from './CompanionRichText'
import { MessageCopyButton } from './MessageCopyButton'
import type { AgentPermissionRequest } from './agent/types'
import { AgentPermissionCard } from './AgentPermissionCard'
import type { CompanionMessage } from '../../domain/models'
import type { PrivacyReviewRequest } from '../privacy'
import { PrivacyReviewCard } from './PrivacyReviewCard'
import { AgentTaskCard } from './tasks/AgentTaskCard'
import { openAgentTaskWorkspace } from './tasks/taskWorkspaceEvent'
import { conversationMessages } from './conversationMessages'
import { isLegacyBrowserSummary } from './browserHistorySummary'
import { ConversationPrivacyToggle } from './ConversationPrivacyToggle'
import { clearLiveStatusTarget } from './liveStatusSession'
import { privateConversation, subscribeConversationPrivacy } from './conversationPrivacy'
import { inConversationLane } from './conversationLane'

const phaseLabel = (status: AgentRuntimeStatus | undefined) => {
  if (!status) return ''
  if (status.phase === 'thinking') return '正在思考…'
  if (status.phase === 'using_tool') return `正在查询：${status.toolName}`
  if (status.phase === 'waiting_permission') return `等待允许：${status.toolName}`
  if (status.phase === 'responding') return '正在整理回答…'
  return status.message
}

export function CompanionPanel() {
  const privateSession = useSyncExternalStore(subscribeConversationPrivacy, privateConversation, () => true)
  const { data, temporaryCompanionWorkIds, grantTemporaryCompanionWork, clearCompanionMessages, addCompanionMemory, pauseAgentTask, resumeAgentTask, confirmAgentTaskStep, cancelAgentTask } = useLibraryStore()
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [agentStatus, setAgentStatus] = useState<AgentRuntimeStatus>()
  const [streamedReply, setStreamedReply] = useState('')
  const [transientMessages, setTransientMessages] = useState<CompanionMessage[]>([])
  const [permissionRequest, setPermissionRequest] = useState<{ request: AgentPermissionRequest; resolve: (allowed: boolean) => void }>()
  const [privacyReview, setPrivacyReview] = useState<{ request: PrivacyReviewRequest; resolve: (allowed: boolean) => void }>()
  const activeTurn = useRef<{ id: string; controller: AbortController } | undefined>(undefined)
  const work = data.works.find((item) => item.id === data.session.activeWorkId)
  const chapterAuthorized = data.companion.permissions.chapterIds.includes(data.session.activeChapterId)
  const access = useMemo(() => buildAgentAccess(data, temporaryCompanionWorkIds), [data, temporaryCompanionWorkIds])
  const context = useMemo(() => buildAgentContext(data, access), [data, access])
  const encryptedAuthorized = Boolean(work && (data.companion.permissions.workIds.includes(work.id) || chapterAuthorized))
  const hasTemporaryGrant = Boolean(work && temporaryCompanionWorkIds.includes(work.id))
  const encryptedNeedsGrant = Boolean(work?.encrypted && !work.locked && encryptedAuthorized && !hasTemporaryGrant)
  const [selectedTask, setSelectedTask] = useState('')
  const tasks = data.companion.tasks.filter(item => item.status !== 'cancelled')
  const task = tasks.find(item => item.id === selectedTask) ?? selectCompanionTask(tasks)
  const savedMessages = data.companion.messages.filter(message => !isLegacyBrowserSummary(message) && inConversationLane(message, privateSession))
  const previousPrivacy = useRef(privateSession)
  useEffect(() => {
    if (previousPrivacy.current !== privateSession) clearConversationContexts()
    previousPrivacy.current = privateSession
    setTransientMessages([])
  }, [privateSession])
  const stopTurn = () => {
    cancelBrowserHandoff('main')
    activeTurn.current?.controller.abort()
    activeTurn.current = undefined
    permissionRequest?.resolve(false)
    privacyReview?.resolve(false)
    setPermissionRequest(undefined)
    setPrivacyReview(undefined)
    setBusy(false)
    setAgentStatus(undefined)
    setStreamedReply('')
  }
  const send = async (resumedMessage?:string) => {
    const message = resumedMessage??draft.trim(); if (!message || activeTurn.current || busy) return
    const turn = { id: crypto.randomUUID(), controller: new AbortController() }
    activeTurn.current = turn
    setDraft(''); setBusy(true); setError(''); setStreamedReply('')
    try {
      await sendCompanionTurn(message, {
        resumeBrowserTask:resumedMessage!==undefined,
        signal: turn.controller.signal,
        onTransientMessage: (message) => { if (activeTurn.current?.id === turn.id) setTransientMessages((messages) => [...messages, message]) },
        onStatus: (status) => { if (activeTurn.current?.id === turn.id) setAgentStatus(status) },
        onTextDelta: (delta) => { if (activeTurn.current?.id === turn.id) setStreamedReply((value) => value + delta) },
        onTextReset: () => { if (activeTurn.current?.id === turn.id) setStreamedReply('') },
        requestPermission: (request) => new Promise((resolve) => setPermissionRequest({ request, resolve })),
        requestPrivacyReview: (request) => new Promise((resolve) => setPrivacyReview({ request, resolve })),
      })
    }
    catch (reason) {
      if (!turn.controller.signal.aborted && activeTurn.current?.id === turn.id) setError(reason instanceof Error ? reason.message : '伙伴暂时无法回应')
    }
    finally {
      if (activeTurn.current?.id === turn.id) {
        activeTurn.current = undefined
        setBusy(false)
        setAgentStatus(undefined)
        setStreamedReply('')
      }
    }
  }
  const resume=useRef<(goal:string)=>boolean>(()=>false)
  resume.current=goal=>{if(activeTurn.current||busy)return false;void send(goal);return true}
  useEffect(()=>receiveBrowserHandoff('main',goal=>resume.current(goal)),[])
  return <section className="companion-panel context-section">
    <header>
      <div className="companion-panel-identity"><span className={`companion-avatar ${data.companion.expression} hair-${data.companion.appearance.hair} outfit-${data.companion.appearance.outfit}`}>隅</span><span><strong>{data.companion.name}</strong><small>{context.activeChapter?.title ?? context.activeWork?.title ?? '未授权任何创作上下文'}</small></span></div>
      <div className="companion-panel-actions">
        <ConversationPrivacyToggle disabled={busy} />
        <button onClick={() => openAgentTaskWorkspace(task?.id)}>任务工作区</button>
        {savedMessages.length + transientMessages.length > 0 && <button aria-label="清空伙伴对话" onClick={() => {
          if (!privateSession && !window.confirm('清空普通会话？删除会同步到已配对设备；仅本机会话保留。')) return
          clearLiveStatusTarget(privateSession ? 'main:private' : 'main:ordinary')
          clearConversationContexts()
          clearCompanionMessages(privateSession ? 'local' : 'ordinary')
          setTransientMessages([])
        }}><Trash2 size={13} /></button>}
      </div>
    </header>
    {encryptedNeedsGrant && <button className="temporary-grant" onClick={() => grantTemporaryCompanionWork(work!.id, true)}><LockKeyhole size={13} />仅本次解锁会话允许读取《{work!.title}》</button>}
    {hasTemporaryGrant && work?.encrypted && <button className="temporary-grant" onClick={() => grantTemporaryCompanionWork(work.id, false)}><LockKeyhole size={13} />撤销本次会话的文稿读取权限</button>}
    {tasks.length > 1 && <select aria-label="查看其他任务" value={tasks.some(item => item.id === selectedTask) ? selectedTask : ''} onChange={event => setSelectedTask(event.target.value)}>
      <option value="">跟随当前任务</option>
      {tasks.slice().reverse().map(item => <option key={item.id} value={item.id}>{item.schedule ? '定时 · ' : ''}{item.title}</option>)}
    </select>}
    {task && <AgentTaskCard task={task} onPause={() => pauseAgentTask(task.id)} onResume={() => resumeAgentTask(task.id)} onConfirm={() => confirmAgentTaskStep(task.id)} onCancel={() => cancelAgentTask(task.id)}
      onReviewDelivery={() => openAgentTaskWorkspace(task.id)} />}
    <div className="companion-messages">
      {conversationMessages(savedMessages.slice(-8), transientMessages).map(message => <div className={message.role} key={message.id}>
        <div className="companion-message-meta">
          <small>{message.role === 'user' ? '你' : data.companion.name}</small>
          {message.role === 'companion' && !transientMessages.some(item => item.id === message.id) && <button className="remember-message" disabled={Boolean(work?.encrypted)} title={work?.encrypted ? '加密作品对话不能保存为普通长期记忆' : '保存为可治理记忆'} onClick={() => addCompanionMemory(message.content, 'conversation', '伙伴对话', work?.id)}><BookmarkPlus size={12} />记住</button>}
          <MessageCopyButton text={message.content} />
        </div>
        <div className="chat-message-body"><CompanionRichText text={message.content} /></div>
      </div>)}
      {streamedReply && <div className="companion streaming"><small>{data.companion.name}</small><div className="chat-message-body"><CompanionRichText text={`${streamedReply}▋`} /></div></div>}
      {!savedMessages.length && !transientMessages.length && !streamedReply && <div className="companion-empty"><Sparkles size={18} /><p>我不会主动读取内容。你可以在权限中心决定这次谈话带上什么。</p></div>}
    </div>
    {permissionRequest && <AgentPermissionCard request={permissionRequest.request} onDecision={(allowed) => { permissionRequest.resolve(allowed); setPermissionRequest(undefined) }} />}
    {privacyReview && <PrivacyReviewCard request={privacyReview.request} onDecision={(allowed) => { privacyReview.resolve(allowed); setPrivacyReview(undefined) }} />}
    {agentStatus && <p className="companion-agent-status">{phaseLabel(agentStatus)}</p>}
    {error && <p className="companion-error">{error}</p>}
    <div className="companion-compose"><textarea aria-label="给伙伴留言" rows={2} value={draft} onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); if (!busy) void send() } }} placeholder={busy ? '可以先写下下一句话，或中止当前回答' : '说点什么…'} />{busy ? <button className="companion-stop" aria-label="中止当前回答" title="中止当前回答" onClick={stopTurn}><CircleStop size={15} /></button> : <button aria-label="发送给伙伴" disabled={!draft.trim()} onClick={() => void send()}><Send size={14} /></button>}</div>
  </section>
}
