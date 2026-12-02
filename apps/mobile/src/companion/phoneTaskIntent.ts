export function phoneTaskGoal(text: string): string | undefined {
  const match = /^(?:小鱼[，,、\s]*)?(?:请(?:你|帮我)?\s*)?(?:手机代办|用手机代办|帮我操作手机)([\s\S]*)$/u.exec(text.trim())
  if (!match) return
  const suffix = match[1]
  if (!suffix || /^[：:,，。\s]|^(?:在|打开|查看|看看|查找|查一下|找|去|切到|把)/u.test(suffix)) {
    return suffix.replace(/^[：:,，。\s]+/u, '').trim()
  }
}
