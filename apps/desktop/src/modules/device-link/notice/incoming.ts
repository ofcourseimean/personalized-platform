import type { DeviceLinkOptions } from '@yiyu/sync'
import { loadDeviceLinkSettings } from '../settings'

type ShowNotice = (source: string, title: string, body: string) => void

export function desktopNoticeHandler(show: ShowNotice): NonNullable<DeviceLinkOptions['onIncomingEvent']> {
  return (row, receipt) => {
    if (!loadDeviceLinkSettings().desktopNotifyOnMessage) return
    const { payload } = row
    if (payload.type === 'notification') {
      show(payload.app.trim() || '手机', payload.title.trim() || '新消息', payload.text)
    } else if (payload.type === 'file' && row.transfer === 'verified') {
      const title = receipt ? `${receipt.receivedBy} 已接收文件` : row.savedPath ? '文件已保存' : '已收到文件'
      show('跨端快传', title, payload.name)
    }
  }
}
