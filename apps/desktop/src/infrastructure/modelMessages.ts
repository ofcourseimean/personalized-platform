import type { AgentMessage } from '../modules/companion/agent/types'

// The native bridge accepts 80 messages including the provider's context.
// Compact only the outbound projection. Never trim the audit or pending calls.
export function modelMessages(input: AgentMessage[]) {
  const limit = 79
  if (input.length <= limit) return input
  const messages: AgentMessage[] = []
  for (const message of input) {
    const previous = messages.at(-1)
    if (message.role === 'system' && previous?.role === 'system') {
      messages[messages.length-1] = {role:'system',content:previous.content+'\n\n'+message.content}
    } else messages.push(message)
  }
  if (messages.length <= limit) return messages

  // Remove complete, older observation pairs first. Preserve actions, user
  // goals, constraints and the most recent evidence for verification.
  const retained = messages.slice()
  for (let i = 0; retained.length >= limit && i < retained.length - 6;) {
    const call = retained[i].toolCall, result = retained[i+1]
    if (call && /^browser\.(?:tabs|observe|read_page|locate)$/u.test(call.name)
      && result.role === 'tool' && result.toolCallId === call.id) {
      retained.splice(i,2)
    } else i++
  }
  if (retained.length >= limit) {
    const last = retained.findLastIndex(message => message.role === 'user')
    if (last > 0 && retained.slice(0,last).every(message => !message.toolCall && message.role !== 'tool')) {
      const current = retained.filter((message,index) => index >= last || message.role === 'system')
      if (current.length < limit) retained.splice(0,retained.length,...current)
    }
  }
  if (retained.length >= limit) throw new Error('MODEL_CONTEXT_LIMIT:这次任务步骤过多，已保留操作记录，请缩小查询范围。')
  return [...retained, {role:'system' as const,content:'部分早期上下文已省略。只依据当前可核验的结果作答，不重复已经派发的操作。'}]
}
