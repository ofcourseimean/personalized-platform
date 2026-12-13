import type { AgentTask } from '../../../domain/models'

export function deliveryReceipt(task: AgentTask, receipt: { id: string; from: string; to: string; transfer?: string; expires: number; file: boolean }) {
  const delivery = task.steps[task.currentStep]?.delivery
  if (!delivery || !receipt.file || receipt.id !== delivery.transferId || receipt.from !== delivery.sender || receipt.to !== delivery.recipient) return
  if (receipt.transfer === 'verified') return { result: { verified: true, kind: 'device' } }
  if (receipt.transfer === 'cancelled' || receipt.transfer === 'rejected') return { error: '未完成文件交接。' }
  if (Math.min(delivery.expires, receipt.expires) <= Date.now()) return { error: '传输已到期，尚未核实接收。', uncertain: true }
}
