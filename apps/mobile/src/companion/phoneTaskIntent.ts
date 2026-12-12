import type { MobileNative } from '../native'

const explicit = /^(?:小鱼[，,、\s]*)?(?:请(?:你|帮我)?\s*)?(?:手机代办|用手机代办|帮我操作手机)([\s\S]*)$/u
const taskVerb = /(?:打开|查看|看看|查找|查一下|搜(?:索|一下)?|找一下|找找|筛选|翻到|定位|播放|切到|滚动|长按)/u
const howTo = /^(?:小鱼[，,、\s]*)?\s*(?:(?:请)?告诉我|怎么|如何|怎样|能否教我|教我|我想学|什么是|解释|你知道|为什么|如果)/u
const negated = /(?:不要|不用|不必|无需|禁止|别(?:再)?|取消(?:正在执行的)?|停止(?:正在执行的)?)[^。！？!?]{0,24}(?:打开|查看|搜|找|去|播放|操作手机|手机代办|切到|长按)/u
const remoteDevice = /(?:在|用|让|去|从|发到|传到)\s*(?:(?:我(?:的|那台)?|另(?:外)?一(?:台|部|个)?|那(?:台|部)?|其他|已配对的|远程)?\s*(?:电脑|PC|Windows|平板|笔记本|另一部手机|备用手机|其他设备)|(?:另(?:外)?一|那|备用|别的)(?:台|部)?手机)/iu

export const mentionsOtherDevice = (text: string) => remoteDevice.test(text)

export function phoneTaskGoal(text: string, apps: readonly string[] = []): string | undefined {
  const clean = text.trim()
  if (!clean || clean.length > 600 || howTo.test(clean) || negated.test(clean) || remoteDevice.test(clean)) return
  const match = explicit.exec(clean)
  if (match) {
    const suffix = match[1]
    if (!suffix || /^[：:,，。\s]|^(?:在|打开|查看|看看|查找|查一下|找|去|切到|把)/u.test(suffix)) {
      return suffix.replace(/^[：:,，。\s]+/u, '').trim()
    }
    return
  }
  if (!taskVerb.test(clean)) return
  if (/(?:怎么|如何|怎样|教程|是什么意思|是什么|吗[？?]?$)/u.test(clean) && !/帮我|替我|请|给我/u.test(clean)) return
  const mentions = apps.some(label => {
    if (label.length < 2) return false
    const name = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    // Latin app labels require token boundaries so "QQ" does not match "qqq".
    const token = /^[A-Za-z0-9]+$/u.test(label) ? `(?<![A-Za-z0-9])${name}(?![A-Za-z0-9])` : name
    const context = `(?:在|用|打开|看看|查看|看下|去|进|切到|切换到|进入)\\s*${token}|${token}(?:里|内|上|中).{0,25}${taskVerb.source}`
    return new RegExp(context, 'iu').test(clean)
  })
  return mentions ? clean : undefined
}

export function launchPhoneTask(text: string, native?: MobileNative, prepare?: () => void): boolean {
  if (!native?.openPhoneTask) return false
  let goal = phoneTaskGoal(text)
  if (goal === undefined && native.linkCapabilities?.() === 'assist') {
    try {
      const apps: unknown = JSON.parse(native.listLaunchableApps?.() ?? '[]')
      if (Array.isArray(apps)) {
        goal = phoneTaskGoal(text, apps.flatMap(item => typeof item?.label === 'string' ? [item.label] : []))
      }
    } catch { /* Ordinary conversation remains available when app discovery fails. */ }
  }
  if (goal === undefined) return false
  prepare?.()
  native.openPhoneTask(goal)
  return true
}
