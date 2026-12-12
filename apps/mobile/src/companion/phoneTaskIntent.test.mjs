import assert from 'node:assert/strict'
import test from 'node:test'
import { launchPhoneTask, phoneTaskGoal } from './phoneTaskIntent.ts'

const apps = ['微信', 'QQ', '文件管理']

test('local commands route through a named installed app or the manual app picker', () => {
  for (const request of ['帮我在微信里搜一下课程通知', '微信里帮我找一下报名通知', '看看QQ里的通知', '用文件管理打开数学卷']) {
    assert.equal(phoneTaskGoal(request, apps), request)
  }
  assert.equal(phoneTaskGoal('手机代办：在微信里找课程通知', apps), '在微信里找课程通知')
  assert.equal(phoneTaskGoal('手机代办', apps), '')
  assert.equal(phoneTaskGoal('在浏览器里搜附近书店', apps), undefined)
  assert.equal(phoneTaskGoal('在QQQ里搜通知', apps), undefined)
})

test('instructions for other devices, questions and negative commands stay in conversation', () => {
  for (const request of [
    '不要在微信里搜一下课程通知',
    '小鱼，别打开微信',
    '别再去QQ里查了',
    '停止手机代办',
    '怎么用微信查看通知',
    '如何让小鱼打开微信',
    '在电脑上用微信查一下',
    '帮我在平板上打开微信',
    '用另外一部手机在微信里搜索',
    '手机代办：用另一台手机打开微信',
  ]) assert.equal(phoneTaskGoal(request, apps), undefined, request)
})

test('only the personal build auto-routes ordinary app commands and voice can release the microphone first', () => {
  const calls = []
  const bridge = {
    openPhoneTask: goal => calls.push(goal),
    listLaunchableApps: () => JSON.stringify(apps.map(label => ({ label }))),
    linkCapabilities: () => 'assist',
  }
  assert.equal(launchPhoneTask('帮我在微信里搜一下课程通知', bridge, () => calls.push('stop voice')), true)
  assert.deepEqual(calls, ['stop voice', '帮我在微信里搜一下课程通知'])
  bridge.linkCapabilities = () => ''
  assert.equal(launchPhoneTask('帮我在微信里搜一下课程通知', bridge), false)
  assert.equal(launchPhoneTask('手机代办', bridge), true)
  assert.equal(calls.at(-1), '')
})
