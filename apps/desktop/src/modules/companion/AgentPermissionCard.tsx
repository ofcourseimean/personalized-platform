import { PreviewCard } from '../browser-connection/vision/PreviewCard'
import { ShieldCheck } from 'lucide-react'
import { describeAgentPermission } from './agent/permissionCopy'
import type { AgentPermissionRequest } from './agent/types'

interface AgentPermissionCardProps {
  request: AgentPermissionRequest
  onDecision: (allowed: boolean) => void
}

export function AgentPermissionCard({ request, onDecision }: AgentPermissionCardProps) {
  if (request.visualPreview) return <PreviewCard preview={request.visualPreview} onDecision={onDecision}/>
  const copy = describeAgentPermission(request)
  const fullPreview = request.call.name === 'device.run'
  return <section className={fullPreview ? 'agent-confirmation-card privacy-review-full-preview' : 'agent-confirmation-card'} role="alertdialog" aria-label={copy.title}>
    <header>
      <span className="agent-confirmation-icon"><ShieldCheck size={14} /></span>
      <span><small>需要你的确认</small><strong>{copy.title}</strong></span>
    </header>
    <div className="agent-confirmation-summary">
      <strong>{copy.subject || request.tool.description}</strong>
      {copy.detail && <p>{copy.detail}</p>}
      {fullPreview && <small>对端小鱼可能将任务和过滤后的界面信息交给其配置的模型。</small>}
    </div>
    <footer>
      <small>仅允许这一次</small>
      <span><button onClick={() => onDecision(false)}>暂不执行</button><button className="primary-button" onClick={() => onDecision(true)}>允许这次</button></span>
    </footer>
  </section>
}
