import type { LinkAction, TaskPhase } from '@yiyu/sync'

export const actionLabel: Record<LinkAction, string> = {
  open_app: '打开应用',
  open_url: '打开网页',
  assist: '小鱼代办',
  request_file: '请求文件',
  find_file: '查找并回传文件',
  browser_query: '远程网页查询',
  notify_reply: '回复通知',
  open_file: '打开已收文件',
}

export const phaseLabel: Record<TaskPhase, string> = {
  queued: '待发出',
  received: '已送达',
  waiting: '等待后续',
  running: '执行中',
  submitted: '已发出',
  completed: '已完成',
  failed: '未完成',
  cancelled: '已取消',
  uncertain: '结果待核对',
  expired: '已过期',
}
