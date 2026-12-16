import assert from 'node:assert/strict'
import test from 'node:test'
import { salutation } from './presentation.ts'
import { readTurnIntent } from '../turnIntent.ts'

test('only entire greetings open before routing', () => {
  assert.equal(salutation('小鱼，小鱼！'), 'warm')
  assert.equal(salutation('早上好，小鱼。'), 'joy')
  assert.equal(salutation('小鱼晚安'), 'sleepy')
  assert.equal(salutation('再见啦'), 'bye')
  assert.equal(salutation('小鱼再见！'), 'bye')
  for (const line of [
    '小鱼，早上好，查一下天气',
    '小鱼干还有多少',
    '“早安”用英语怎么说',
    '你好，打开日历',
    '嗯',
  ]) {
    assert.equal(salutation(line), undefined)
  }
})

test('social affect is a closed, non-executable proposal', () => {
  const parse = (data) => readTurnIntent(JSON.stringify(data), '想找你聊一会儿', (s) => s)
  for (const mood of ['warm', 'joy', 'gentle', 'sleepy', 'bye']) {
    assert.deepEqual(parse({ mode: 'social', mood }), { mode: 'social', mood })
  }
  for (const extra of [
    { mood: 'unknown' },
    { mood: 'warm', action: 'open_app' },
    { mood: 'joy', goal: 'go' },
  ]) {
    assert.deepEqual(parse({ mode: 'social', ...extra }), { mode: 'none' })
  }
})
