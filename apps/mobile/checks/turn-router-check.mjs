import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'

const root = fileURLToPath(new URL('../', import.meta.url))
const result = await build({ root, configFile: false, logLevel: 'error', build: {
  lib: { entry: fileURLToPath(new URL('../src/companion/turnRouter.ts', import.meta.url)), formats: ['es'], fileName: 'router' },
  write: false, minify: false,
} })
const output = (Array.isArray(result) ? result[0] : result).output.find(item => item.type === 'chunk')
const { routeTurn, resetTurnHistory } = await import(`data:text/javascript;base64,${Buffer.from(output.code).toString('base64')}`)
const bus = new EventTarget()
globalThis.window = bus
globalThis.document = { hidden: false }
globalThis.confirm = () => true
const calls = [], plans = []
const privateMarker = 'FICTIONAL-PRIVATE-NOTIFICATION'
let outputPlan = { mode: 'none' }
let phone = true
const native = bus.YiyuMobile = {
  linkPlan(id, json) {
    plans.push(JSON.parse(json))
    queueMicrotask(() => bus.dispatchEvent(new CustomEvent('yiyu-link-plan-result', { detail: { id, success: true, content: JSON.stringify(outputPlan) } })))
  },
  linkCapabilities: () => phone ? 'assist' : '',
  openPhoneTaskForTurn(id, goal) { calls.push(['phone', id, goal]); return true },
  phoneTaskReceipt(id) { calls.push(['read-phone']); assert.equal(id, calls.find(item => item[0] === 'phone')[1]); return JSON.stringify({ phase: 'completed', text: '文件管理显示 3 个结果。' }) },
}
const peers = ['书房电脑', '备用电脑'].map((name, index) => ({ id: `fixture-peer-${index}`, name, identity: { platform: 'windows', actions: ['find_file', 'assist'] } }))
const choices = [{ id: 'first', label: '数学甲卷.pdf' }, { id: 'second', label: '数学乙卷.pdf' }]
const link = {
  getSnapshot: () => ({ peers }),
  send: async (peer, task) => { calls.push(['send', peer, task]); return 'original-file-request' },
  tick: async () => calls.push(['tick']),
  taskProgress: async id => ({ task: { phase: 'waiting', choices, route: { id, to: peers[0].id } } }),
  chooseTaskFile: async (id, choice) => { calls.push(['choose', id, choice]); return 'continued-file-request' },
  waitForTask: async id => ({ task: id === 'continued-file-request'
    ? { phase: 'completed', answer: '已核对保存。', route: { id, to: peers[0].id } }
    : { phase: 'waiting', choices, route: { id, to: peers[0].id } } }),
}
const invoke = (prompt, options = {}) => routeTurn({ prompt, history: [], local: false, signal: new AbortController().signal, native, link, notifications: [], ...options })

assert.equal(await invoke('手机代办：查看今天的课程'), undefined)
assert.equal(plans.at(-1).prompt, '手机代办：查看今天的课程')
assert.equal(calls.length, 0)
outputPlan = { mode: 'phone_task' }
assert.match((await invoke('本机的 PDF 目录能帮我瞧瞧', { beforePhone: () => calls.push(['stop-mic']) })).reply, /确认/)
assert.equal(calls[0][0], 'stop-mic')
outputPlan = { mode: 'none' }
assert.equal(await invoke('结果呢'), undefined)
assert.equal(calls.filter(item => item[0] === 'read-phone').length, 0)
assert.equal(plans.at(-1).prompt, '结果呢')
outputPlan = { mode: 'status' }
assert.match((await invoke('结果呢')).reply, /3 个结果/)
assert.equal(plans.at(-1).pending, 'phone')
assert.match((await invoke('结果呢', { local: true })).reply, /暂无可关联的任务回执/)
assert.equal(calls.filter(item => item[0] === 'phone').length, 1)
outputPlan = { mode: 'resume_phone' }
assert.match((await invoke('只要昨天的就行', { local: true })).reply, /目标|结果/)
assert.match((await invoke('只要昨天的就行')).reply, /确认/)
assert.equal(calls.at(-1)[2], '刚才的目标：本机的 PDF 目录能帮我瞧瞧\n这次的要求：只要昨天的就行')
assert.equal(plans.at(-1).prompt, '只要昨天的就行')
assert.doesNotMatch(JSON.stringify(plans.at(-1)), /PDF|3 个结果/)
assert.match((await invoke('只要昨天的就行' + '呀'.repeat(580))).reply, /超过 600/)
assert.equal(await invoke('手机代办：删除那个文件'), undefined)
assert.equal(calls.filter(item => item[0] === 'phone').length, 2)
const delayed = invoke('改成查这周的')
resetTurnHistory(false)
assert.match((await delayed).reply, /过期/)
assert.equal(calls.filter(item => item[0] === 'phone').length, 2)
resetTurnHistory(true)
assert.equal(await invoke('怎么在电脑上搜文件'), undefined)
phone = false
assert.match((await invoke('本机的 PDF 目录能帮我瞧瞧')).reply, /不能操作这台手机/)
outputPlan = { mode: 'need_capability', capability: 'browser_query', goal: privateMarker }
assert.match((await invoke('找台电脑替我核对网上的课表')).reply, /没有支持网页查询/)
outputPlan = { mode: 'need_capability', capability: 'notifications', reason: privateMarker }
const request = await invoke('帮我看看有哪些镜像消息')
assert.match(request.reply, /通知镜像/)
assert.doesNotMatch(request.reply, new RegExp(privateMarker))
outputPlan = { mode: 'need_capability', capability: 'shell' }
assert.equal(await invoke('帮我查一件事'), undefined)
assert.equal(calls.filter(item => item[0] === 'send').length, 0)
outputPlan = { mode: 'device_run', action: 'find_file', goal: '未获授权的文件' }
assert.equal(await invoke('请在书房电脑查数学卷'), undefined)
assert.equal(calls.filter(item => item[0] === 'send').length, 0)

outputPlan = { mode: 'device_run', action: 'find_file', goal: '数学卷' }
assert.match((await invoke('请配对设备把数学卷发给我', { history: ['上次我们聊过期末复习'] })).reply, /在哪台设备/)
assert.equal(calls.filter(item => item[0] === 'send').length, 0)
outputPlan = { mode: 'resume_device' }
assert.equal(await invoke('不要书房电脑上那份'), undefined)
assert.equal(calls.filter(item => item[0] === 'send').length, 0)
assert.match((await invoke('书房电脑上那份')).reply, /数学乙卷/)
assert.equal(calls.find(item => item[0] === 'send')[1], peers[0].id)
assert.equal(plans.at(-1).pending, 'device')
outputPlan = { mode: 'none' }
assert.equal(await invoke('今天天气怎么样'), undefined)
assert.equal(await invoke('第二份'), undefined)
assert.equal(plans.at(-1).pending, 'file')
assert.equal(plans.at(-1).choiceCount, 2)
assert.equal(calls.filter(item => item[0] === 'choose').length, 0)
assert.match((await invoke('数学乙卷.pdf 和刚才那份有区别吗')).reply, /还没有取回/)
assert.equal(plans.at(-1).prompt, '第2份 和刚才那份有区别吗')
assert.doesNotMatch(JSON.stringify(plans.at(-1)), /数学乙卷|数学甲卷|original-file-request/)
assert.match((await invoke('数学乙卷.pdf 和数学甲卷.pdf 都给我')).reply, /多份/)
assert.doesNotMatch(JSON.stringify(plans.at(-1)), /数学乙卷|数学甲卷|original-file-request/)
outputPlan = { mode: 'choose_file', choice: 1 }
assert.match((await invoke('取回数学乙卷.pdf')).reply, /回复文件序号/)
choices.reverse()
assert.match((await invoke('1')).reply, /已经变化/)
choices.reverse()
outputPlan = { mode: 'choose_file', choice: 2 }
assert.match((await invoke('不要数学乙卷.pdf')).reply, /还没有取回/)
assert.equal(plans.at(-1).prompt, '不要第2份')
assert.equal(calls.filter(item => item[0] === 'choose').length, 0)
// The refusal leaves the prior file list available for an explicit selection.
assert.match((await invoke('请把第二份拿给我，谢谢')).reply, /已核对保存/)
assert.deepEqual(calls.find(item => item[0] === 'choose'), ['choose', 'original-file-request', 'second'])
outputPlan = { mode: 'device_run', action: 'find_file', goal: '数学卷' }
await invoke('书房电脑查数学卷')
outputPlan = { mode: 'choose_file', choice: 2 }
assert.match((await invoke('麻烦取回数学乙卷.pdf')).reply, /已核对保存/)
assert.equal(calls.filter(item => item[0] === 'choose').length, 2)
outputPlan = { mode: 'status' }
await invoke('结果呢')
outputPlan = { mode: 'choose_file', choice: 1 }
const requestsBeforeLiteral = plans.length
assert.match((await invoke('数学甲卷.pdf')).reply, /已核对保存/)
assert.equal(plans.length, requestsBeforeLiteral + 1)
assert.equal(plans.at(-1).prompt, '第1份')
assert.equal(calls.filter(item => item[0] === 'choose').length, 3)

outputPlan = { mode: 'notifications', app: '微信' }
const notification = { payload: { type: 'notification', app: '微信', pkg: 'com.example', title: '室友', text: privateMarker } }
const received = await invoke('今天有新的微信提醒吗', { notifications: [notification] })
assert.match(received.reply, new RegExp(privateMarker))
assert.doesNotMatch(received.spoken, new RegExp(privateMarker))
resetTurnHistory(false)
const sentBefore = calls.filter(row => row[0] === 'send').length
outputPlan = { mode: 'device_run', action: 'find_file', goal: '数学-3', folder: '其他' }
await invoke('请书房电脑把家教文件夹里的数学-3发给我')
assert.equal(calls.filter(row => row[0] === 'send').length, sentBefore)
outputPlan.folder = '家教'
choices[0].detail = '一月'
const scoped = await invoke('请书房电脑把家教文件夹里的数学-3发给我')
assert.match(scoped.reply, /数学甲卷.pdf（一月）/)
assert.equal(calls.filter(row => row[0] === 'send').at(-1)[2].goal, '家教/数学-3')
outputPlan = { mode: 'none' }
assert.match((await invoke('一月的数学甲卷.PDF')).reply, /还没有取回/)
assert.doesNotMatch(JSON.stringify(plans.at(-1)), /一月|数学甲卷/)
assert.match((await invoke('一月目录里的那份')).reply, /还没有取回/)
assert.doesNotMatch(JSON.stringify(plans.at(-1)), /一月/)
const priorChoices = calls.filter(item => item[0] === 'choose').length
outputPlan = { mode: 'choose_file', choice: 1 }
const pendingChoice = invoke('第一个')
peers[0].identity.publicKey = 'replaced'
assert.match((await pendingChoice).reply, /过期/)
assert.equal(calls.filter(item => item[0] === 'choose').length, priorChoices)
assert.match((await invoke('第一份')).reply, /没有待选择/)
resetTurnHistory(false)
peers[0].identity.actions.push('browser_query')
const readOnlyGoal = '查网络学堂未交作业，不用查补交'
outputPlan = { mode: 'device_run', action: 'browser_query', goal: readOnlyGoal }
await invoke(readOnlyGoal)
assert.deepEqual(calls.filter(item => item[0] === 'send').at(-1)[2], { type: 'task', action: 'browser_query', goal: readOnlyGoal })
resetTurnHistory(false)
outputPlan = { mode: 'need_capability', capability: 'browser_query' }
assert.match((await invoke('用书房电脑查我邮箱有几封未读邮件')).reply, /请补充/)
outputPlan = { mode: 'none' }
assert.equal(await invoke('先问问今天天气如何'), undefined)
assert.equal(plans.at(-1).pending, 'query')
outputPlan = { mode: 'resume_query' }
const beforeQuery = calls.filter(item => item[0] === 'send').length
await invoke('清华邮箱', { local: true })
assert.equal(calls.filter(item => item[0] === 'send').length, beforeQuery)
await invoke('清华邮箱')
assert.equal(plans.at(-1).pendingAction, 'browser_query')
assert.doesNotMatch(JSON.stringify(plans.at(-1)), /未读邮件/)
const last = calls.filter(item => item[0] === 'send').at(-1)
assert.equal(last[1], peers[0].id)
assert.deepEqual(last[2], { type: 'task', action: 'browser_query', goal: '用书房电脑查我邮箱有几封未读邮件，清华邮箱' })
outputPlan = { mode: 'forget' }
assert.match((await invoke('取消这次任务')).reply, /已清除/)
outputPlan = { mode: 'choose_file', choice: 1 }
assert.match((await invoke('第一份')).reply, /没有待选择/)
assert.equal(calls.filter(item => item[0] === 'choose').length, priorChoices)
const planCount = plans.length
outputPlan = { mode: 'none' }
assert.equal(await invoke('什么是数据库', { link: undefined }), undefined)
assert.equal(plans.length, planCount+1)
phone = true
const beforeLegacy = calls.length
delete bus.YiyuMobile.linkPlan
assert.equal(await invoke('手机代办：打开课程表'), undefined)
assert.equal(calls.length, beforeLegacy)
resetTurnHistory(false)
resetTurnHistory(true)
const requests = JSON.stringify(plans)
assert.doesNotMatch(requests, /fixture-peer-|FICTIONAL-PRIVATE-NOTIFICATION|数学乙卷|数学甲卷|original-file-request|continued-file-request|replaced/)
assert.match(requests, /期末复习/)
assert.deepEqual(plans[0].peers.map(peer => Object.keys(peer).sort()), peers.map(() => ['actions','mentioned','platform']))
console.log('Mobile router: scoped resumption, capability requests, stale choices, file selection, and notification privacy passed.')
