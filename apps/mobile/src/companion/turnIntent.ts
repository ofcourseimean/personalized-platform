const actions = ['find_file', 'open_app', 'open_url', 'browser_query', 'assist'] as const
const capabilityRequests = ['goal', 'device', 'application', 'phone_task', 'notifications', 'browser_query', 'find_file', 'file_choice'] as const
export type RoutedAction = (typeof actions)[number]
export type TurnIntent =
  | { mode: 'social'; mood: import('./stage/presentation').Mood }
  | { mode: 'none' | 'phone_task' | 'status' | 'resume_device' | 'resume_phone' | 'resume_query' | 'forget' }
  | { mode: 'need_capability'; capability: (typeof capabilityRequests)[number] }
  | { mode: 'notifications'; app: string; query: string }
  | { mode: 'choose_file'; choice: number }
  | { mode: 'device_run'; action: RoutedAction; goal: string }

const ordinary = { mode: 'none' } as const
const protectedOperation = /密码|验证码|口令|账户凭据|银行卡|付款|支付|转账|删(?:除|掉)|清空|提交敏感|password|passcode|captcha|credential|purchase|checkout|delete|payment/iu
const instructions = /^(?:(?:小鱼|请问)[，,、\s]*)?(?:怎么|如何|怎样|教我|能否教|告诉我怎么|介绍|解释|假如|如果|举例|假设|不要|不是|别|不用|请勿|取消|停止|what is|how (?:do|can|to)|show me how)|(?:教程|演示用语|这句话|翻译成)|(?:不要|不要再|不用|别(?:再)?|请勿|不必|取消|停止)[^。！？!?]{0,24}(?:做|开|查|看|搜|去|执行|发|传|代办|操作|用|选)|\b(?:do not|don't|stop|cancel)\b/iu

export function isExecutableTurn(prompt: string) {
  return !protectedOperation.test(prompt) && !instructions.test(prompt.trim())
}

// A read-only query may include a separate exclusion ("查未交，不用查补交").
// Keep it intact for the destination planner. Never infer a new goal from
// part of a refusal, or extend the exception to sending, writes or resume.
function filteredRead(prompt: string, goal: string) {
  if (!goal || !prompt.includes(goal) || protectedOperation.test(prompt)) return false
  const clauses = (text: string) => text.split(/[，,。；;！!？?\n]/u).map(part => part.trim()).filter(Boolean)
  const parts = clauses(prompt)
  const exclusions = parts.filter(part => /^(?:不用|不要|不必|无需|别)(?:查|看|搜).+/u.test(part))
  if (!exclusions.length || !exclusions.every(part => goal.includes(part))) return false
  const include = parts.filter(part => !exclusions.includes(part))
  // The provider already classified the full goal as a read. Require a
  // distinct, non-refusal clause, without prescribing its verb or word order.
  return include.every(isExecutableTurn) && clauses(goal).some(part =>
    !exclusions.includes(part) && /[\p{L}\p{N}]/u.test(part) && include.some(original => original.endsWith(part)))
}

export function readTurnIntent(raw: string, current: string, restore: (value: string) => string): TurnIntent {
  if (raw.length > 4200) return ordinary
  const value = JSON.parse(raw) as Record<string, unknown> | null
  const mode = value?.mode
  if (!value || typeof mode !== 'string' || Array.isArray(value)) return ordinary
  if (mode === 'social' && Object.keys(value).length === 2) {
    const mood = value.mood
    if (mood === 'warm' || mood === 'joy' || mood === 'gentle' || mood === 'sleepy' || mood === 'bye')
      return { mode, mood }
    return ordinary
  }
  const fields = mode === 'device_run' ? ['action', 'goal', ...(value.action === 'find_file' ? ['folder'] : [])]
    : mode === 'notifications' ? ['app', 'query'] : mode === 'choose_file' ? ['choice'] : []
  // A clarification renders only a local capability hint. Drop any provider
  // commentary, while rejecting unknown fields on executable proposals.
  if (mode !== 'need_capability' && Object.keys(value).some(key => key !== 'mode' && !fields.includes(key))) return ordinary
  const text = (field: string, max: number) => {
    const item = value?.[field]
    return typeof item === 'string' && item.length <= max ? restore(item.trim()) : ''
  }
  // Forgetting is local only. It cannot revoke a running task on another device.
  if (mode === 'forget') return { mode }
  if (!isExecutableTurn(current)) {
    if (mode === 'device_run' && value?.action === 'browser_query') {
      const goal = text('goal', 1800)
      if (goal.length <= 1800 && filteredRead(current, goal)) return { mode, action: 'browser_query', goal }
    }
    return ordinary
  }
  if (mode === 'need_capability') {
    const capability = capabilityRequests.find(item => item === value?.capability)
    return capability ? { mode, capability } : ordinary
  }
  if (mode === 'status') return { mode }
  if (mode === 'notifications') {
    const app = text('app', 60), query = text('query', 100)
    // Invalid filters must not silently turn into "read every notification".
    for (const [key, filter, max] of [['app',app,60], ['query',query,100]] as const) {
      if (value[key] === undefined || value[key] === '') continue
      if (!filter.replace(/[\s\p{P}]/gu,'') || filter.length > max || !current.toLowerCase().includes(filter.toLowerCase()))
        return { mode:'need_capability', capability:'notifications' }
    }
    return { mode, app, query }
  }
  if (mode === 'phone_task' || mode === 'resume_device' || mode === 'resume_phone' || mode === 'resume_query') return { mode }
  if (mode === 'choose_file' && Number.isInteger(value?.choice) && Number(value!.choice) >= 1 && Number(value!.choice) <= 12) {
    return { mode, choice: Number(value!.choice) }
  }
  const action = actions.find(item => item === value?.action)
  const goal = text('goal', 1800)
  if (mode === 'device_run' && action && goal && goal.length <= 1800 && current.includes(goal) && !protectedOperation.test(goal)) {
    if (action === 'find_file') {
      const folder = text('folder', 255)
      const valid = (name: string) => !!name && name.length <= 255 && name !== '.' && name !== '..'
        && !/[\\/:*?"<>|\p{C}]/u.test(name) && current.includes(name)
      if (!valid(goal)) return ordinary
      if (value?.folder !== undefined || /文件夹|目录/u.test(current.replace(goal, ''))) {
        if (!valid(folder)) return { mode: 'need_capability', capability: 'find_file' }
        return { mode, action, goal: folder + '/' + goal }
      }
    }
    if (action === 'open_url') {
      const url = new URL(goal)
      if (url.protocol !== 'https:' || url.username || url.password || [...url.searchParams.keys()].some(key => /token|secret|auth|session|key|signature/i.test(key))) return ordinary
    }
    return { mode, action, goal }
  }
  return ordinary
}

export function requestedOrdinal(text: string): number | undefined {
  const match = /^(?:(?:就|请)?(?:选|要|用|发|给我|下载)(?:我|给我)?[\s，,：:]*)?(?:第\s*)?([1-9]|1[0-2]|[一二三四五六七八九]|十[一二]?)(?:\s*(?:个|项|份|条|个文件))?(?:吧|就好)?[。!！]?$/u.exec(text.trim())
  if (!match || (!/第|个|选|项|份|下载|发/u.test(text) && !/^\d{1,2}$/u.test(text.trim()))) return
  const token = match[1]
  return /^\d/u.test(token) ? Number(token) : ['一','二','三','四','五','六','七','八','九','十','十一','十二'].indexOf(token) + 1
}

export function mentionsOrdinal(text: string, choice: number) {
  text = text.normalize('NFKC')
  if (!isExecutableTurn(text) || /不要|别选|不选|或者|同时|并且|然后|都要|比较|区别/u.test(text)) return false
  if (requestedOrdinal(text) === choice) return true
  const word = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二'][choice - 1]
  const explicit = [...text.matchAll(/第\s*(\d+|[一二三四五六七八九十]+)|(?<![\p{L}\d])(\d+)(?![\p{L}\d])/gu)]
  if (explicit.length !== 1 || !explicit[0][1]) return false
  const token = explicit[0][1] ?? explicit[0][2]
  return token === String(choice) || token === word
}
