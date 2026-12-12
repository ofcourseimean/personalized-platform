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
  phoneTaskReceipt(id) { assert.equal(id, calls.find(item => item[0] === 'phone')[1]); return JSON.stringify({ phase: 'completed', text: '文件管理显示 3 个结果。' }) },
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

outputPlan = { mode: 'phone_task' }
assert.match((await invoke('本机的 PDF 目录能帮我瞧瞧', { beforePhone: () => calls.push(['stop-mic']) })).reply, /确认/)
assert.equal(calls[0][0], 'stop-mic')
assert.match((await invoke('结果呢')).reply, /3 个结果/)
assert.match((await invoke('结果呢', { local: true })).reply, /暂无可关联的任务回执/)
assert.equal(calls.filter(item => item[0] === 'phone').length, 1)
resetTurnHistory(true)
assert.equal(await invoke('怎么在电脑上搜文件'), undefined)
phone = false
assert.equal(await invoke('本机的 PDF 目录能帮我瞧瞧'), undefined)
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
outputPlan = { mode: 'choose_file', choice: 2 }
assert.equal(await invoke('不要数学乙卷.pdf'), undefined)
assert.equal(calls.filter(item => item[0] === 'choose').length, 0)
// The refusal leaves the prior file list available for an explicit selection.
assert.match((await invoke('请把第二份拿给我，谢谢')).reply, /已核对保存/)
assert.deepEqual(calls.find(item => item[0] === 'choose'), ['choose', 'original-file-request', 'second'])

outputPlan = { mode: 'notifications', app: '微信' }
const notification = { payload: { type: 'notification', app: '微信', pkg: 'com.example', title: '室友', text: privateMarker } }
const received = await invoke('今天有新的微信提醒吗', { notifications: [notification] })
assert.match(received.reply, new RegExp(privateMarker))
assert.doesNotMatch(received.spoken, new RegExp(privateMarker))
const requests = JSON.stringify(plans)
assert.doesNotMatch(requests, /fixture-peer-|FICTIONAL-PRIVATE-NOTIFICATION/)
assert.match(requests, /期末复习/)
assert.deepEqual(plans[0].peers.map(peer => Object.keys(peer).sort()), peers.map(() => ['actions','mentioned','platform']))
console.log('Actual mobile router: phone receipt, isolated follow-up, remote device clarification, file selection, and private notification handling passed.')
