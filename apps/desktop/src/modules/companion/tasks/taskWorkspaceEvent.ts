export const taskWorkspaceEvent = 'yiyu:agent-task-workspace'

export function openAgentTaskWorkspace(taskId = '') {
  window.dispatchEvent(new CustomEvent(taskWorkspaceEvent, { detail: taskId }))
}
