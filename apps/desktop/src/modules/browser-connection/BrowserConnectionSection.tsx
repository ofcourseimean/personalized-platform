import { ManagedBrowserSection } from './managed/ManagedBrowserSection'
import './browser.css'

export function BrowserConnectionSection() {
  return <section className="settings-section browser-settings-page">
    <ManagedBrowserSection />
  </section>
}
