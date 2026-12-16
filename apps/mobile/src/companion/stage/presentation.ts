export type Mood = 'warm' | 'joy' | 'gentle' | 'sleepy' | 'bye'

// Only whole, unambiguous greetings may open before the model replies.
export function salutation(text: string): Mood | undefined {
  const words = text.replace(/[，。！？、,.!?～~\s]/gu, '').replace(/^小鱼(?:小鱼)?/u, '')
  if (!words && text.includes('小鱼')) return 'warm'
  if (
    /^(早|早上好|早安|早呀|你好|嗨|哈喽|中午好|下午好|晚上好|在吗|陪我聊聊)(啊|呀|啦)?(小鱼)?$/u.test(
      words,
    )
  )
    return 'joy'
  if (/^晚安(啦|呀)?(小鱼)?$/u.test(words)) return 'sleepy'
  if (/^(拜拜|再见|回去吧|先聊到这儿吧)(啦|呀)?(小鱼)?$/u.test(words)) return 'bye'
}
