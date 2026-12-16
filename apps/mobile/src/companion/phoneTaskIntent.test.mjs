import assert from 'node:assert/strict'
import test from 'node:test'
import { mentionsOtherDevice } from './phoneTaskIntent.ts'
import { readTurnIntent, mentionsOrdinal } from './turnIntent.ts'

const proposal = (prompt, mode) => readTurnIntent(JSON.stringify({ mode }), prompt, text => text)

test('the model can decline a literal command and accept unfamiliar phrasing', () => {
  for (const prompt of ['手机代办：在微信里找课程通知', '帮我在微信里搜一下课程通知', '打开文件管理里的数学卷']) {
    assert.deepEqual(proposal(prompt, 'none'), { mode: 'none' })
  }
  assert.deepEqual(proposal('本机上那份作业能替我瞧一眼吗', 'phone_task'), { mode: 'phone_task' })
})

test('negations, instructions and protected operations cannot authorize actions', () => {
  for (const prompt of [
    '不要在微信里搜一下课程通知', '小鱼，别打开微信', '别再去QQ里查了', '停止手机代办',
    '怎么用微信查看通知', '如何让小鱼打开微信', '帮我把文件删除', '帮我输入验证码',
  ]) assert.deepEqual(proposal(prompt, 'phone_task'), { mode: 'none' }, prompt)
})

test('explicit remote targets cannot be substituted with the local phone', () => {
  for (const prompt of [
    '在电脑上用微信查一下', '帮我在平板上打开微信', '用另外一部手机在微信里搜索',
    '手机代办：用另一台手机打开微信',
  ]) assert.equal(mentionsOtherDevice(prompt), true, prompt)
})

test('a model-selected read may include filters, without authorizing writes or stripping negations', () => {
  const request = (prompt, goal = prompt, action = 'browser_query') =>
    readTurnIntent(JSON.stringify({ mode: 'device_run', action, goal }), prompt, text => text)
  for (const prompt of ['只看网络学堂未完成作业，不用查补交', '不要查补交，只查未交', '查本周活动，别看往期', '邮箱昨天来信了吗，不用查今天']) {
    assert.deepEqual(request(prompt), { mode: 'device_run', action: 'browser_query', goal: prompt })
    assert.deepEqual(request(prompt, prompt, 'assist'), { mode: 'none' })
  }
  for (const prompt of [
    '不要查补交', '不要查邮箱，停止操作', '别看成绩，帮我输入验证码', '别查作业，删除文件',
    '不要在电脑上查作业', '不要发送，看看作业', '如何查看未交，不用查补交',
  ]) assert.deepEqual(request(prompt), { mode: 'none' }, prompt)
  assert.deepEqual(request('查本周活动，不用查往期','查本周活动'), { mode: 'none' })
  const goal = '查本周活动，不用查往期'
  assert.deepEqual(request('让书房电脑'+goal+'。',goal), { mode: 'device_run', action: 'browser_query', goal })
})

test('file selection needs a single matching reference and a valid model proposal',()=>{
  assert.equal(mentionsOrdinal('排第２的那张就行',2),true)
  assert.equal(mentionsOrdinal('排第十二的那张就行',12),true)
  for(const prompt of ['第十一还是第二份','别选第二份','第二十份','第二和第三份','不要第二份','给我第一份'])
    assert.equal(mentionsOrdinal(prompt,2),false,prompt)
  assert.equal(readTurnIntent('{"mode":"choose_file","choice":2,"device":"other"}','第二份',s=>s).mode,'none')
})

test('folder words in a filename are not a missing folder',()=>{
  const plan={mode:'device_run',action:'find_file',goal:'课程目录.pdf'}
  const read=prompt=>readTurnIntent(JSON.stringify(plan),prompt,s=>s)
  assert.deepEqual(read('电脑里的课程目录.pdf给我'),plan)
  assert.equal(read('家教文件夹里的课程目录.pdf给我').mode,'need_capability')
})

test('invalid notification filters do not broaden the result to every app',()=>{
  const plan={mode:'notifications',app:'微信',query:'讲座'}
  const read=change=>readTurnIntent(JSON.stringify({...plan,...change}),'微信最近有讲座提醒吗',s=>s)
  assert.deepEqual(read({}),plan)
  for(const change of [{app:'QQ'},{query:7},{query:'讲'.repeat(120)},{app:' '}]){
    assert.equal(read(change).mode,'need_capability')
  }
})
