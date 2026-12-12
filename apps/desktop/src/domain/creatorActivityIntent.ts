import { bilibiliReference } from './liveStatusIntent'

const platform = /^(?:在|从|到|去)?\s*(?:b\s*站|哔哩哔哩|哔哩|bilibili)\s*(?:上|里|那边)?的?\s*/iu
const where = /(?:在|于)\s*(?:b\s*站|哔哩哔哩|哔哩|bilibili)\s*(?:上|里|那边)?的?\s*$/iu
const action = /^(?:(?:请问|请|麻烦|帮我|替我|给我|我想知道|我想|能帮我|能不能|可不可以|去)[，,\s]*)*(?:(?:查一下|查一查|查看|查询|查查|查下|查|看一下|看看|看)(?:一下)?[，,\s]*)?/u
const target = /^(.{2,60}?)(?:的)?\s*(?:(?:最新|最近|最后|刚刚)(?:发布的|发的|发布了|发了|更新了)?(?:一条|那条)?(?:动态|更新)|(?:刚刚|最近|最新|最后)(?:发布了|发布的|发了|发的|更新了)(?:什么|啥)(?:动态)?)(?:是(?:啥|什么|哪一条)|什么(?:内容)?|说了什么|发了什么|内容是什么|什么时候发的|几点发的|吗|呢|呀|啊)?$/u
const excluded = /^(?:别|不[要用]|我?不想|无需|如果|假如|如何|怎么|为什么|讨论|解释)/u
const multiple = /(?:微博|抖音|虎牙|斗鱼|小红书|快手|知乎|贴吧|Github|YouTube|Twitch|Instagram|顺便|然后|并且|并发|转发|再对比)/iu
const cleanRequest = (message: string) => message.normalize('NFKC').trim().replace(/[。！？!?]+$/u, '')
  .replace(/(?:[,，]\s*)?(?:可以吗|行吗)$/u,'').trim()

export interface CreatorActivityTarget { name?: string; uid?: string }

export function creatorActivityName(message: string, hasBilibili: boolean) {
  const clean = cleanRequest(message).replace(action, '').replace(platform, '').replace(action, '')
  const namedPlatform = bilibiliReference.test(message) || /^(?:up\s*主|主播)/iu.test(clean)
  if (!namedPlatform && (!hasBilibili || !clean.includes('动态'))) return
  if (excluded.test(clean) || multiple.test(clean) || /[,，。;；?？\n@]|https?:/iu.test(clean)) return
  const name = target.exec(clean)?.[1]?.trim().replace(where, '').replace(/^(?:up\s*主|[男女]?主播)\s*/iu, '').replace(/^[「『“"]+|[」』”"]+$/gu, '').trim()
  if (!name || /^(?:在|从|到|去)\S{2,20}(?:上|里|的)/u.test(name)
    || /(?:我关注|我的|关注的|所有|哪个|谁|哪[些个位]|\p{Cc}|密码|令牌|验证码)/u.test(name)) return
  return name
}

export function creatorActivityTarget(message: string, hasBilibili: boolean): CreatorActivityTarget | undefined {
  const clean = cleanRequest(message).replace(action, '')
  if (excluded.test(clean) || multiple.test(clean)) return
  const links = clean.match(/https?:\/\/[^\s，。；;"'\\<>）)！？]+/giu) ?? []
  if (links.length === 1 && /(?:最新|最近|最后|新发|刚发).{0,12}动态/u.test(clean)) {
    try {
      const url = new URL(links[0])
      const uid = /^\/([1-9]\d{0,18})(?:\/dynamic)?\/?$/iu.exec(url.pathname)?.[1]
      if (uid && url.origin === 'https://space.bilibili.com' && !url.username && !url.password && !url.hash
        && [...url.searchParams.keys()].every(key => ['spm_id_from','vd_source'].includes(key))) return { uid }
    } catch { /* Malformed pasted links do not provide an identity. */ }
  }
  const name = creatorActivityName(message, hasBilibili)
  return name ? { name } : undefined
}
