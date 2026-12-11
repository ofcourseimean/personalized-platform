export interface DeviceLinkLocalSettings {
  allowRemoteControl: boolean
  allowRemoteAssist: boolean
  keepOnlineInTray: boolean
  autoDownloadFiles: boolean
  autoDownloadLimitMb: number
  receiveDir: string
  desktopNotifyOnMessage: boolean
}

const KEY = 'yiyu.device-link.settings.v1'

export const DEFAULT_DEVICE_LINK_SETTINGS: DeviceLinkLocalSettings = {
  allowRemoteControl: true,
  allowRemoteAssist: true,
  keepOnlineInTray: true,
  autoDownloadFiles: true,
  autoDownloadLimitMb: 64,
  receiveDir: '',
  desktopNotifyOnMessage: true,
}

export function loadDeviceLinkSettings(): DeviceLinkLocalSettings {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return { ...DEFAULT_DEVICE_LINK_SETTINGS }
    const parsed = JSON.parse(raw) as Partial<DeviceLinkLocalSettings>
    return {
      allowRemoteControl: parsed.allowRemoteControl ?? DEFAULT_DEVICE_LINK_SETTINGS.allowRemoteControl,
      allowRemoteAssist: parsed.allowRemoteAssist ?? DEFAULT_DEVICE_LINK_SETTINGS.allowRemoteAssist,
      keepOnlineInTray: parsed.keepOnlineInTray ?? DEFAULT_DEVICE_LINK_SETTINGS.keepOnlineInTray,
      autoDownloadFiles: parsed.autoDownloadFiles ?? DEFAULT_DEVICE_LINK_SETTINGS.autoDownloadFiles,
      autoDownloadLimitMb: typeof parsed.autoDownloadLimitMb === 'number' && parsed.autoDownloadLimitMb >= 1 && parsed.autoDownloadLimitMb <= 64
        ? Math.round(parsed.autoDownloadLimitMb) : DEFAULT_DEVICE_LINK_SETTINGS.autoDownloadLimitMb,
      receiveDir: typeof parsed.receiveDir === 'string' ? parsed.receiveDir.trim() : '',
      desktopNotifyOnMessage: parsed.desktopNotifyOnMessage ?? DEFAULT_DEVICE_LINK_SETTINGS.desktopNotifyOnMessage,
    }
  } catch {
    return { ...DEFAULT_DEVICE_LINK_SETTINGS }
  }
}

export function saveDeviceLinkSettings(next: Partial<DeviceLinkLocalSettings>): DeviceLinkLocalSettings {
  const merged = { ...loadDeviceLinkSettings(), ...next }
  try { localStorage.setItem(KEY, JSON.stringify(merged)) } catch { /* ignore */ }
  return merged
}
