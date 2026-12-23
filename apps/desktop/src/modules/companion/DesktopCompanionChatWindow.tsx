import { CompactConversation } from './CompactConversation'
import { needsTaskConfirmation } from './feedback/taskFeedback'
import { useConversationCaption } from './useConversationCaption'
import { ConversationHistory } from './ConversationHistory'
import './desktopConversation.css'
import { useChatPresentation } from './useChatPresentation'
import { useTaskDetailFocus } from './feedback/useTaskDetailFocus'
import './feedback/taskFeedback.css'
import { emitTo, listen } from '@tauri-apps/api/event'
import { realtimeModel } from '../../domain/voiceModels'
import { CommitStrategy, RealtimeConnection, RealtimeEvents, Scribe } from '@elevenlabs/client'
import { CircleStop, Minimize2, MessageSquarePlus, Mic, Pause, Play, Send, VolumeX } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { ChatResizeGrip, ChatTextSize } from './ChatDisplayControls'
import { useChatTextSize } from './useChatTextSize'
import { emptyCompanionDesktopSnapshot, type CompanionDesktopSnapshot } from './companionDesktop'
import type { AgentPermissionRequest } from './agent/types'
import { AgentPermissionCard } from './AgentPermissionCard'
import type { CompanionMessage } from '../../domain/models'
import type { PrivacyReviewRequest } from '../privacy'
import { PrivacyReviewCard } from './PrivacyReviewCard'
import { useCompanionVoiceWake } from './useCompanionVoiceWake'
import { createPlaybackEchoHistory } from './playbackEcho'
import { readMicrophonePreferences } from '../../infrastructure/microphonePreferences'
import { ChatTaskPanel } from './tasks/ChatTaskPanel'
import { conversationMessages } from './conversationMessages'
import { ConversationPrivacyToggle } from './ConversationPrivacyToggle'
import { privateConversation, subscribeConversationPrivacy } from './conversationPrivacy'
import { inConversationLane } from './conversationLane'

export function DesktopCompanionChatWindow() {
  const privateSession = useSyncExternalStore(subscribeConversationPrivacy, privateConversation, () => true)
  const [snapshot, setSnapshot] = useState(emptyCompanionDesktopSnapshot)
  const { detailRef, expanded, dismiss } = useTaskDetailFocus(snapshot.task?.id, snapshot.task?.status)
  const [draft, setDraft] = useState('')
  const [recording, setRecording] = useState(false)
  const [streamedReply, setStreamedReply] = useState('')
  const [permissionRequest, setPermissionRequest] = useState<{ requestId: string; request: AgentPermissionRequest }>()
  const [privacyReview, setPrivacyReview] = useState<{ requestId: string; request: PrivacyReviewRequest }>()
  const [speechActive, setSpeechActive] = useState(false)
  const [speechPaused, setSpeechPaused] = useState(false)
  const [speechNote, setSpeechNote] = useState('')
  const [sendPending, setSendPending] = useState(false)
  const [speechCaption, setSpeechCaption] = useState('')
  const attention = Boolean(permissionRequest || privacyReview || (snapshot.task && needsTaskConfirmation(snapshot.task)))
  const character = snapshot.pixelPetEnabled ? 'pet' : 'webm'
  const { mode, compactMode, choose } = useChatPresentation(attention, character)
  const { size: textSize, setSize: setTextSize } = useChatTextSize(mode === 'full')
  const [readingCaption, setReadingCaption] = useState(false)
  useEffect(() => { setReadingCaption(false) }, [mode])
  const composer = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (mode !== 'full' || attention) return
    const timer = window.setTimeout(() => composer.current?.focus(), 0)
    return () => window.clearTimeout(timer)
  }, [mode, attention])
  useEffect(() => { if (expanded) choose('full') }, [expanded, choose])
  const [transientMessages, setTransientMessages] = useState<CompanionMessage[]>([])
  const voiceDraft = useRef(false)
  const pendingSend = useRef<{ requestId: string; message: string } | undefined>(undefined)
  const sendAckTimer = useRef<number | undefined>(undefined)
  const recorder = useRef<MediaRecorder | undefined>(undefined)
  const recordingStream = useRef<MediaStream | undefined>(undefined)
  const realtimeConnection = useRef<RealtimeConnection | undefined>(undefined)
  const agentBusy = useRef(false)
  const speechBusy = useRef(false)
  const spokenText = useRef('')
  const recentSpeech = useRef(createPlaybackEchoHistory())
  const tokenRequests = useRef(new Map<string, { resolve: (token: string) => void; reject: (error: Error) => void }>())

  useEffect(() => { agentBusy.current = Boolean(snapshot.agentStatus) }, [snapshot.agentStatus])
  useEffect(() => { speechBusy.current = speechActive }, [speechActive])
  const requestVoiceToken = useCallback(() => {
    const requestId = crypto.randomUUID()
    return new Promise<string>((resolve, reject) => {
      tokenRequests.current.set(requestId, { resolve, reject })
      void emitTo('main', 'companion:voice-token-request', { requestId })
      window.setTimeout(() => {
        const pending = tokenRequests.current.get(requestId)
        if (!pending) return
        tokenRequests.current.delete(requestId)
        pending.reject(new Error('VOICE_TOKEN_TIMEOUT:实时转写连接超时'))
      }, 20_000)
    })
  }, [])
  useCompanionVoiceWake({ voice: snapshot.voice, agentBusy, speechBusy, spokenText, recentSpeech, requestToken: requestVoiceToken, setSpeechNote })

  useEffect(() => {
    const pendingTokenRequests = tokenRequests.current
    let stopSnapshot: (() => void) | undefined
    let stopOpen: (() => void) | undefined
    let stopTranscript: (() => void) | undefined
    let stopVoiceError: (() => void) | undefined
    let stopStream: (() => void) | undefined
    let stopToken: (() => void) | undefined
    let stopPermission: (() => void) | undefined
    let stopPrivacy: (() => void) | undefined
    let stopSpeechState: (() => void) | undefined
    let stopSpeechNote: (() => void) | undefined
    let stopSendAccepted: (() => void) | undefined
    let stopTransientMessage: (() => void) | undefined
    let stopTransientClear: (() => void) | undefined
    void listen<CompanionDesktopSnapshot>('companion:snapshot', (event) => { agentBusy.current = Boolean(event.payload.agentStatus); setSnapshot(event.payload) }).then((value) => { stopSnapshot = value; void emitTo('main', 'companion:ready') })
    void listen<{ draft?: string }>('companion:open-chat', (event) => { if (event.payload.draft !== undefined) { setDraft(event.payload.draft); choose('full') } }).then((value) => { stopOpen = value })
    void listen<{ text: string }>('companion:voice-transcript', (event) => { voiceDraft.current = true; setDraft((value) => [value.trim(), event.payload.text.trim()].filter(Boolean).join(' ')) }).then((value) => { stopTranscript = value })
    void listen<{ message: string }>('companion:voice-error', (event) => setDraft((value) => value || `语音暂不可用：${event.payload.message.replace(/^[A-Z_]+:/, '')}`)).then((value) => { stopVoiceError = value })
    void listen<{ text: string; append?: boolean }>('companion:stream-text', (event) => setStreamedReply((value) => event.payload.append ? value + event.payload.text : event.payload.text)).then((value) => { stopStream = value })
    void listen<{ requestId: string; token?: string; error?: string }>('companion:voice-token-response', (event) => {
      const pending = tokenRequests.current.get(event.payload.requestId)
      if (!pending) return
      tokenRequests.current.delete(event.payload.requestId)
      if (event.payload.token) pending.resolve(event.payload.token)
      else pending.reject(new Error(event.payload.error || 'VOICE_TOKEN_FAILED:无法建立实时转写'))
    }).then((value) => { stopToken = value })
    void listen<{ requestId: string; request: AgentPermissionRequest }>('companion:permission-request', (event) => setPermissionRequest(event.payload)).then((value) => { stopPermission = value })
    void listen<{ requestId: string; request: PrivacyReviewRequest }>('companion:privacy-review-request', (event) => setPrivacyReview(event.payload)).then((value) => { stopPrivacy = value })
    void listen<{ active: boolean; paused?: boolean; text?: string }>('companion:speech-state', (event) => {
      recentSpeech.current.update(event.payload)
      speechBusy.current = event.payload.active
      setSpeechActive(event.payload.active)
      if (event.payload.text !== undefined) setSpeechCaption(event.payload.text)
      else if (!event.payload.active) setSpeechCaption('')
      setSpeechPaused(Boolean(event.payload.paused))
      if (event.payload.text !== undefined) spokenText.current = event.payload.text
      else if (!event.payload.active) spokenText.current = ''
    }).then((value) => { stopSpeechState = value })
    void listen<{ message: string }>('companion:speech-note', (event) => setSpeechNote(event.payload.message)).then((value) => { stopSpeechNote = value })
    void listen<{ requestId: string }>('companion:chat-send-accepted', (event) => {
      const pending = pendingSend.current
      if (!pending || pending.requestId !== event.payload.requestId) return
      pendingSend.current = undefined
      window.clearTimeout(sendAckTimer.current)
      setSendPending(false)
      setSpeechNote('')
      setDraft((value) => value.trim() === pending.message ? '' : value)
    }).then((value) => { stopSendAccepted = value })
    void listen<CompanionMessage>('companion:transient-message', (event) => {
      setTransientMessages((messages) => [...messages, { ...event.payload, id: event.payload.id ?? `transient-${crypto.randomUUID()}`, createdAt: event.payload.createdAt ?? new Date().toISOString(), localOnly: true }])
    }).then((value) => { stopTransientMessage = value })
    void listen('companion:transient-clear', () => setTransientMessages([])).then((value) => { stopTransientClear = value })
    return () => {
      stopSnapshot?.()
      stopOpen?.()
      stopTranscript?.()
      stopVoiceError?.()
      stopStream?.()
      stopToken?.()
      stopPermission?.()
      stopPrivacy?.()
      stopSpeechState?.()
      stopSpeechNote?.()
      stopSendAccepted?.()
      stopTransientMessage?.()
      stopTransientClear?.()
      realtimeConnection.current?.close()
      realtimeConnection.current = undefined
      void emitTo('main', 'companion:voice-activity', { active: false })
      window.clearTimeout(sendAckTimer.current)
      pendingTokenRequests.forEach((pending) => pending.reject(new Error('VOICE_CANCELLED:语音窗口已关闭')))
      pendingTokenRequests.clear()
      recordingStream.current?.getTracks().forEach((track) => track.stop())
    }
  }, [choose])

  const send = () => {
    const message = draft.trim()
    if (!message || sendPending) return
    const requestId = crypto.randomUUID()
    pendingSend.current = { requestId, message }
    setSendPending(true)
    setSpeechNote('正在交给伙伴…')
    setStreamedReply('')
    setPermissionRequest(undefined)
    void emitTo('main', 'companion:chat-send', { requestId, message, inputMode: voiceDraft.current ? 'voice' : 'text', replace: true }).then(() => {
      if (pendingSend.current?.requestId !== requestId) return
      sendAckTimer.current = window.setTimeout(() => {
        if (pendingSend.current?.requestId !== requestId) return
        pendingSend.current = undefined
        setSendPending(false)
        setSpeechNote('主窗口没有接收到消息，请重新打开一隅后再试。')
      }, 2500)
    }).catch((error) => {
      if (pendingSend.current?.requestId !== requestId) return
      pendingSend.current = undefined
      setSendPending(false)
      setSpeechNote(`消息发送失败：${error instanceof Error ? error.message : String(error)}`)
    })
    voiceDraft.current = false
  }

  const stopTurn = () => {
    setStreamedReply('')
    setPermissionRequest(undefined)
    setSnapshot((value) => ({ ...value, agentStatus: undefined }))
    void emitTo('main', 'companion:turn-stop')
  }

  const toggleRecording = async () => {
    if (recording) {
      if (realtimeConnection.current) {
        const connection = realtimeConnection.current
        connection.mute()
        connection.commit()
        setRecording(false)
        window.setTimeout(() => connection.close(), 1800)
        return
      }
      recorder.current?.stop()
      return
    }
    try {
      if (snapshot.agentStatus || speechActive) {
        void emitTo('main', 'companion:turn-stop', {})
        void emitTo('main', 'companion:speech-stop', {})
        setSpeechNote('已停止上一条回答，现在听你说。')
      }
      if (snapshot.voice.sttProviderId === 'elevenlabs') {
        realtimeConnection.current?.close()
        realtimeConnection.current = undefined
        const token = await requestVoiceToken()
        const prefix = draft.trim()
        let committed = ''
        const updateDraft = (partial = '') => { if (realtimeConnection.current !== connection) return; voiceDraft.current = true; setDraft([prefix, committed, partial].filter(Boolean).join(' ')) }
        const connection = Scribe.connect({
          token,
          modelId: realtimeModel(snapshot.voice.sttModel),
          languageCode: 'zh',
          secondaryLanguages: ['en'],
          commitStrategy: CommitStrategy.MANUAL,
          microphone: {
            deviceId: readMicrophonePreferences().deviceId || undefined,
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            workletPaths: { scribeAudioProcessor: '/vendor/elevenlabs/scribe-audio-processor.js' },
          },
        })
        connection.on(RealtimeEvents.PARTIAL_TRANSCRIPT, (event) => { if (connection !== realtimeConnection.current) return; void emitTo('main', 'companion:voice-activity', { active: true }); updateDraft(event.text) })
        connection.on(RealtimeEvents.COMMITTED_TRANSCRIPT, (event) => { committed = [committed, event.text.trim()].filter(Boolean).join(' '); updateDraft(); if (connection.isMuted) connection.close() })
        connection.on(RealtimeEvents.ERROR, (event) => {
          if (connection !== realtimeConnection.current) return
          connection.close()
          setRecording(false)
          setDraft((value) => value || `语音暂不可用：${event.error || '实时转写失败'}`)
        })
        connection.on(RealtimeEvents.CLOSE, () => { if (connection !== realtimeConnection.current) return; void emitTo('main', 'companion:voice-activity', { active: false }); setRecording(false); realtimeConnection.current = undefined })
        realtimeConnection.current = connection
        setRecording(true)
        return
      }
      const deviceId = readMicrophonePreferences().deviceId
      const stream = await navigator.mediaDevices.getUserMedia({ audio: deviceId ? { deviceId: { exact: deviceId } } : true })
      const mimeType = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg'].find((type) => MediaRecorder.isTypeSupported(type))
      const chunks: Blob[] = []
      const nextRecorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream)
      recorder.current = nextRecorder
      recordingStream.current = stream
      nextRecorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data) }
      nextRecorder.onstop = () => {
        void emitTo('main', 'companion:voice-activity', { active: false })
        setRecording(false)
        stream.getTracks().forEach((track) => track.stop())
        const audio = new Blob(chunks, { type: nextRecorder.mimeType || 'audio/webm' })
        if (audio.size) void audio.arrayBuffer().then((buffer) => emitTo('main', 'companion:voice-transcribe', { audio: [...new Uint8Array(buffer)], mimeType: audio.type }))
      }
      nextRecorder.start()
      void emitTo('main', 'companion:voice-activity', { active: true })
      setRecording(true)
      window.setTimeout(() => { if (nextRecorder.state === 'recording') nextRecorder.stop() }, 60_000)
    } catch (error) {
      setDraft((value) => value || `无法使用麦克风：${error instanceof Error ? error.message : '请检查系统权限'}`)
    }
  }

  useEffect(() => { setTransientMessages([]) }, [privateSession])
  const latestMessages = conversationMessages(snapshot.messages.filter(message => inConversationLane(message, privateSession)), transientMessages)
  const showTask = snapshot.task && (expanded || !['completed', 'cancelled'].includes(snapshot.task.status))
  const caption = useConversationCaption({ mode, speech: speechCaption, speaking: speechActive, listening: recording || snapshot.action === 'listening',
    busy: Boolean(snapshot.agentStatus), stream: streamedReply, messages: latestMessages, reading: readingCaption })
  const status = snapshot.agentStatus?.phase === 'error' ? '暂时无法回应' : speechActive ? speechPaused ? '暂停朗读' : '正在说' : snapshot.agentStatus ? '正在想' : snapshot.action === 'listening' || recording ? '我在听' : '在这里陪你'
  if (mode !== 'full') return <main className="desktop-companion-chat" data-character={character} data-pet-style={snapshot.pixelPetStyle}><CompactConversation mode={mode} name={snapshot.name}
    character={character} style={snapshot.pixelPetStyle} truncated={caption.truncated} onReading={setReadingCaption}
    caption={caption.text} note={speechNote}
    status={status} busy={Boolean(snapshot.agentStatus)} speaking={speechActive} onExpand={() => choose('full')}
    onStop={() => { stopTurn(); void emitTo('main', 'companion:speech-stop') }} /></main>
  return <main className="desktop-companion-chat" data-character={character} data-pet-style={snapshot.pixelPetStyle} style={{ '--chat-text-size': `${textSize}px` } as CSSProperties}>
    <section className="desktop-chat-card">
      <header>
        <span className="desktop-chat-identity" data-tauri-drag-region><strong>{snapshot.name}</strong><small>{snapshot.actionLabel}</small></span>
        <span className="desktop-chat-header-actions">
          <ChatTextSize size={textSize} onChange={setTextSize} />
          <ConversationPrivacyToggle disabled={Boolean(snapshot.agentStatus)} />
          <button className="desktop-chat-collapse" title="收起为对白" aria-label="收起为对白" disabled={attention} onClick={() => choose(compactMode)}><Minimize2 size={13} /></button>{snapshot.agentStatus && <button className="turn-stop" title="中止当前回答" aria-label="中止当前回答" onClick={stopTurn}><CircleStop size={13} /></button>}{speechActive && <><button title={speechPaused ? '继续朗读' : '暂停朗读'} aria-label={speechPaused ? '继续朗读' : '暂停朗读'} onClick={() => void emitTo('main', 'companion:speech-pause', { paused: !speechPaused })}>{speechPaused ? <Play size={13} /> : <Pause size={13} />}</button><button title="停止朗读" aria-label="停止朗读" onClick={() => void emitTo('main', 'companion:speech-stop')}><VolumeX size={13} /></button></>}<button disabled={Boolean(snapshot.agentStatus)} title="新对话" aria-label="新对话" onClick={() => { if (!privateSession && !window.confirm('清空普通会话？删除会同步到已配对设备；仅本机会话保留。')) return; dismiss(); setDraft(''); setTransientMessages([]); void emitTo('main', 'companion:new-chat', { scope: privateSession ? 'local' : 'ordinary' }) }}><MessageSquarePlus size={13} /></button>
        </span>
      </header>
      <ConversationHistory messages={latestMessages} stream={streamedReply} note={speechNote}>{showTask && <ChatTaskPanel task={snapshot.task} expanded={expanded} detailRef={detailRef} onDismiss={dismiss} />}</ConversationHistory>
      {permissionRequest && <AgentPermissionCard request={permissionRequest.request} onDecision={(allowed) => { void emitTo('main', 'companion:permission-response', { requestId: permissionRequest.requestId, allowed }); setPermissionRequest(undefined) }} />}
      {privacyReview && <PrivacyReviewCard request={privacyReview.request} onDecision={(allowed) => { void emitTo('main', 'companion:privacy-review-response', { requestId: privacyReview.requestId, allowed }); setPrivacyReview(undefined) }} />}
      <div className="desktop-chat-compose"><button className={recording ? 'recording' : ''} disabled={!snapshot.voice.sttEnabled || snapshot.voice.wakeEnabled} title={snapshot.voice.wakeEnabled ? `语音唤醒已接管麦克风，请说“${snapshot.name}”` : snapshot.voice.sttEnabled ? recording ? '停止录音并转写' : snapshot.agentStatus || speechActive ? '按一下并打断当前回答' : '按一下开始录音' : '请先在 AI 伙伴设置中配置语音服务'} onClick={() => void toggleRecording()}><Mic size={14} /></button><textarea ref={composer} aria-label="消息" rows={2} value={draft} onChange={(event) => { voiceDraft.current = false; setDraft(event.target.value) }} onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); send() } }} placeholder="说点什么…" /><button disabled={!draft.trim() || sendPending} title={sendPending ? '正在发送' : snapshot.agentStatus ? '中止当前回答并发送这条消息' : '发送'} onClick={send}><Send size={14} /></button></div>
    </section>
    <ChatResizeGrip corner="NorthWest" />
    <ChatResizeGrip corner="SouthEast" />
  </main>
}
