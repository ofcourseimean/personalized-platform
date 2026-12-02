import type { LinkAction, TaskPhase } from '@yiyu/sync'

export const actionLabel: Record<LinkAction, string> = { open_app: '打开应用', open_url: '打开网页', assist: '交给小鱼代办', request_file: '请对方发文件', open_file: '打开已收文件' }
export const phaseLabel: Record<TaskPhase, string> = { queued: '待发出', received: '已送达', waiting: '等待处理', running: '处理中', submitted: '系统已接手', completed: '已完成', failed: '未完成', cancelled: '已取消', uncertain: '结果待核对', expired: '已过期' }
