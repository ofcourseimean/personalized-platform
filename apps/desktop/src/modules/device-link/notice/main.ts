import { Channel, invoke } from '@tauri-apps/api/core'
import { createPresenter, type LinkNotice } from './presenter'
import { loadDeviceLinkSettings } from '../settings'
import './notice.css'

const presenter = createPresenter(document.getElementById('notice')!, id => {
  void invoke('link_notice_hide', { id }).catch(() => {})
})
const channel = new Channel<LinkNotice>()
channel.onmessage = notice => {
  presenter.show(notice)
  if (!loadDeviceLinkSettings().desktopNotifyOnMessage) presenter.dismiss()
}
window.addEventListener('storage', () => {
  if (!loadDeviceLinkSettings().desktopNotifyOnMessage) presenter.dismiss()
})
void invoke('link_notice_subscribe', { onNotice: channel }).catch(() => presenter.dismiss())
