export interface MobileNative {
  offerStage?(): boolean
  stageVisible?(visible: boolean, motion: boolean, keep: boolean): void
  stageCamera?(on: boolean): void
  stageTap?(): void
  wakeListen?(start: boolean): void
  linkCapabilities?(): string
  linkDownloadAccess?(): 'unsupported' | 'denied' | 'granted'
  openLinkDownloadSettings?(): void
  linkRun?(id: string, action: string, value: string): void
  linkRunConfirmed?(id: string, action: string, value: string, confirmedBySender: boolean): void
  linkRunRemoteTask?(id: string, from: string, expires: number, action: string, goal: string, confirmed: boolean): boolean
  linkCancelTask?(id: string, from: string): boolean
  linkBufferedEvents?(): string
  linkAcknowledgeBufferedEvents?(ids: string): boolean
  clearLinkNativeConfig?(): boolean
  linkStage?(id: string, name: string, bytes: string): boolean
  linkSave?(id: string): void
  linkDiscard?(id: string): void
  linkAutoSave?(id: string, name: string, mime: string): string
  linkCommitReceivedFile?(id: string, route: string, payload: string): string
  linkReceivedFiles?(space: string, device: string): string
  linkRetainFileOffer?(envelope: string): boolean
  linkCancelFile?(route: string): boolean
  linkOpenSaved?(target: string): boolean
  linkPublicKey?(): string
  linkSeal?(peerId: string, peerPublicKey: string, aadB64: string, dataB64: string): string
  linkOpen?(peerId: string, peerPublicKey: string, aadB64: string, ivB64: string, bodyB64: string): string
  syncLinkNativeConfig?(configJson: string): boolean
  drainLinkBackgroundEvents?(): string
  linkReplyNotification?(key: string, text: string): string
  linkMirrorStatus?(): string
  openNotificationListenerSettings?(): void
  openLinkAppSettings?(): void
  setLinkMirrorConfig?(json: string): boolean
  listLaunchableApps?(): string
  setLinkKeepAlive?(enabled: boolean): boolean
  linkPlan?(id: string, requestJson: string): void
  cancelLinkPlan?(id: string): void
  showPet(): void
  hidePet(): void
  chatSettings?(): string
  configureChat?(id: string, model: string, key: string, clear: boolean): boolean
  saveApiKey(value: string): boolean
  configHandoff?(operation: string, input: string): string
  chat(id: string, prompt: string): void
  chatWithContext?(id: string, material: string): void
  voiceReady?(): void
  startVoice?(): void
  stopVoice?(): void
  interruptVoice?(session: string): void
  voiceEngines?(): string
  saveVoiceEngines?(key: string, voice: string, stt: string, tts: string, interrupt: boolean): boolean
  voiceReply?(session: string, text: string): void
  voiceReject?(session: string): void
  voiceConfigured?(): boolean
  saveVoiceConfig?(key: string, voiceId: string): boolean
  clearVoiceConfig?(): boolean
  ideaRound?(id: string, material: string): void
  configurePet?(style: string, scale: number, motion: boolean): boolean
  desktopSenseStatus?(): string
  setDesktopSense?(enabled: boolean): void
  openPhoneTask?(goal: string): void
  openPhoneTaskForTurn?(id: string, goal: string): boolean
  phoneTaskReceipt?(id: string): string
  phoneTaskStatus?(): string
  phoneTaskAccess?(): 'unsupported' | 'disabled' | 'connecting' | 'connected' | 'unknown'
  phoneModelConfigured?(): boolean
  openPhoneTaskAccess?(): void
  stopPhoneTask?(): void
}
declare global {
  interface Window {
    YiyuMobile?: MobileNative
  }
}
