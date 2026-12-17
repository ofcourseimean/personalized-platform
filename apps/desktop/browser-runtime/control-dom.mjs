// A fixed browser-side function shared by discovery and action revalidation.
// Playwright serializes it, so all browser helpers are scoped to this function.
export function describeElement(element, options) {
  const blocked = '[hidden],[inert],[aria-hidden="true"],[contenteditable]:not([contenteditable="false"])'
  const nextParent = node => node.parentElement ?? node.getRootNode().host
  const styles = new WeakMap()
  const styleOf = node => {
    if (!styles.has(node)) styles.set(node, getComputedStyle(node))
    return styles.get(node)
  }
  function visible(node) {
    if (!node.isConnected || !node.getClientRects().length) return false
    const box = node.getBoundingClientRect(), style = styleOf(node)
    if (box.width <= 0 || box.height <= 0 || ['hidden', 'collapse'].includes(style.visibility)) return false
    for (let parent = node; parent; parent = nextParent(parent)) {
      const css = styleOf(parent)
      if (parent.matches(blocked) || css.display === 'none' || css.contentVisibility === 'hidden' || css.opacity === '0') return false
      if (parent !== node && parent !== document.documentElement && parent !== document.body) {
        const clipsX = ['hidden', 'clip'].includes(css.overflowX), clipsY = ['hidden', 'clip'].includes(css.overflowY)
        if (clipsX || clipsY) {
          const clip = parent.getBoundingClientRect()
          if (clipsX && (clip.width <= 0 || box.right <= clip.left || box.left >= clip.right)
            || clipsY && (clip.height <= 0 || box.bottom <= clip.top || box.top >= clip.bottom)) return false
        }
      }
    }
    return true
  }
  function viewportArea(node) {
    const box = node.getBoundingClientRect()
    let left = Math.max(0, box.left), top = Math.max(0, box.top)
    let right = Math.min(innerWidth, box.right), bottom = Math.min(innerHeight, box.bottom)
    for (let parent = nextParent(node); parent && parent !== document.documentElement && parent !== document.body; parent = nextParent(parent)) {
      if (left >= right || top >= bottom) return 0
      const css = styleOf(parent), clipsX = css.overflowX && css.overflowX !== 'visible', clipsY = css.overflowY && css.overflowY !== 'visible'
      if (clipsX || clipsY) {
        const clip = parent.getBoundingClientRect()
        if (clipsX) { left = Math.max(left, clip.left); right = Math.min(right, clip.right) }
        if (clipsY) { top = Math.max(top, clip.top); bottom = Math.min(bottom, clip.bottom) }
      }
    }
    return Math.max(0, right - left) * Math.max(0, bottom - top)
  }
  function scrollDirections(node, page) {
    if (!node?.isConnected || node.clientHeight <= 0 || node.scrollHeight - node.clientHeight < 2) return []
    const ownOverflow = styleOf(node).overflowY
    const overflow = page && ownOverflow === 'visible' && document.body && node !== document.body ? styleOf(document.body).overflowY : ownOverflow
    if (page ? ['hidden', 'clip'].includes(overflow) : !['auto', 'scroll', 'overlay'].includes(overflow) || !visible(node) || !viewportArea(node)) return []
    if (node.matches('input,textarea,select,[contenteditable]')) return []
    return [...(node.scrollTop > 1 ? [-1] : []), ...(node.scrollHeight - node.clientHeight - node.scrollTop > 1 ? [1] : [])]
  }
  if (options?.mode === 'frame') return Boolean(element.contentDocument) && visible(element) && viewportArea(element) > 0
  if (options?.mode === 'scroll') {
    const page = options.page
    if (self.origin !== options.site || page !== (element === document.scrollingElement) || !scrollDirections(element, page).includes(options.direction)) return 'stale'
    const before = element.scrollTop
    element.scrollBy({ top: options.direction * Math.max(1, Math.floor(element.clientHeight * 0.9)), behavior: 'instant' })
    return element.scrollTop === before ? 'blocked' : 'moved'
  }
  if (options?.mode === 'scan') return discover()
  return describe(element)

  async function discover() {
    if (self.origin !== options.site || element !== document.documentElement) return null
    const selector = 'a[href],a[onclick],span[onclick],div[onclick],li[onclick],[tabindex="0"],button,input,select,[role="button"],[role="tab"],[role="menuitem"],[role="menuitemradio"],[role="menuitemcheckbox"],[role="combobox"],[role="option"],[role="checkbox"],[role="radio"],[role="gridcell"]'
    const controls = [[], [], [], [], []], regions = []
    const page = document.scrollingElement
    const directions = scrollDirections(page, true)
    const pages = directions.length ? [{ node: page, directions, page: true }] : []
    const stack = [document.createTreeWalker(element, NodeFilter.SHOW_ELEMENT)]
    let visited = 0
    // Batch the DOM walk instead of performing an IPC round trip per candidate.
    // Keep a bounded set in each priority so early links cannot crowd out controls.
    while (stack.length && visited < 24000) {
      const node = stack.at(-1).nextNode()
      if (!node) { stack.pop(); continue }
      if (++visited % 1000 === 0) await new Promise(resolve => setTimeout(resolve, 0))
      if (node.shadowRoot) stack.push(document.createTreeWalker(node.shadowRoot, NodeFilter.SHOW_ELEMENT))
      if (node.matches(selector)) {
        const info = describe(node)
        if (info) {
          const inViewport = viewportArea(node) > 0
          const dialog = node.closest('dialog[open],[role="dialog"][aria-modal="true"]')
          const rank = inViewport && dialog ? 0 : (inViewport ? 1 : 3) + (node.matches('a[href]') ? 1 : 0)
          if (controls[rank].length < options.limit) controls[rank].push({ node, info, rank })
        }
      }
      if (node !== page && node !== document.body) {
        const directions = scrollDirections(node, false)
        if (directions.length) {
          const area = viewportArea(node)
          const region = { node, directions, area, page: false }
          if (regions.length < 3 || area > regions.at(-1).area) {
            regions.push(region)
            regions.sort((a, b) => b.area - a.area)
            if (regions.length > 3) regions.pop()
          }
        }
      }
    }
    const candidates = controls.flat().slice(0, options.limit)
    for (const item of candidates) {
      const {node} = item
      item.region = node.closest('dialog,[role=dialog]') ? 'dialog'
        : node.closest('nav,[role=navigation]') ? 'navigation'
        : node.closest('aside,[role=complementary]') ? 'sidebar'
        : node.closest('header,[role=banner]') ? 'header'
        : node.closest('table,[role=grid],[role=table]') ? 'table'
        : node.closest('ul,ol,[role=list],[role=listbox]') ? 'list'
        : node.closest('main,[role=main]') ? 'main' : 'content'
      const box = node.getBoundingClientRect()
      const col = Math.floor((box.x+box.width/2)*3/innerWidth)
      const row = Math.floor((box.y+box.height/2)*3/innerHeight)
      item.cell = item.rank<=2 && col>=0 && col<3 && row>=0 && row<3 ? row*3+col+1 : 0
    }
    return {
      nodes: [...candidates, ...pages, ...regions].map(item => item.node),
      info: [...candidates, ...pages, ...regions].map(({ node: _node, ...metadata }) => metadata),
      truncated: stack.length > 0,
    }
  }

  function describe(element) {
    const clean = text => String(text??'').replace(/\s+/g,' ').trim().slice(0,100)
    if (!visible(element) || element.matches(':disabled,[aria-disabled="true"]')) return null
    const tag=element.tagName.toLowerCase(), type=(element.getAttribute('type')??'').toLowerCase()
    const labelled=(element.getAttribute('aria-labelledby')??'').split(/\s+/).slice(0,4).map(id=>(element.getRootNode().getElementById?.(id) ?? document.getElementById(id))?.textContent??'').join(' ')
    const name=clean(element.getAttribute('aria-label') || labelled.trim() || element.labels?.[0]?.innerText || (tag==='input'?element.getAttribute('placeholder'):element.innerText) || element.getAttribute('title'))
    // A message subject can impersonate a folder or an unread counter.
    if (element.closest('.j-mail,[data-mail-id],.mail-row,.mail-item,.mailItem,.gWel-list-item,tr:has(.subject),[role=row]:has([data-field=subject])')) return null
    const hint=`${name} ${element.getAttribute('name')??''} ${element.getAttribute('autocomplete')??''}`
    const role=element.getAttribute('role')??''
    const intent = /查看|浏览|收件|未读|已读|通知|公告|课程|作业|日程|动态|关注|直播|下一|上一|更多|展开|收起|搜索|查询|筛选|排序|时间|日期|全部|最新|最早|刷新|类别|类型|分组|学期|学年|页码|view|inbox|unread|next|previous|more|expand|collapse|search|filter|sort|date|refresh|categor(?:y|ies)|semester|group/i
    const filter = /搜索|查找|查询|筛选|过滤|排序|起始|开始|结束|截止|日期|月份|类别|类型|分组|学期|学年|页码|search|query|filter|keyword|sort|start|end|date|month|categor(?:y|ies)|semester|group/i
    const form=element.form ?? element.closest('form')
    const inReadForm = !form || form.method.toLowerCase()==='get' && !form.querySelector('input[type="password"]')
    if(/账号|账户|切换用户|选择用户|切换身份|account|username|credential|current-password|new-password|profile/i.test(hint))return null
    if (/password|passwd|密码|验证码|otp|one-time|credit|银行卡|身份证|token|secret|登录|登入|sign.?in|log.?in|发送|提交|保存|删除|清空|购买|支付|转账|授权|同意|退出|注销|订阅|退订|修改|编辑|上传|转发|回复|标为|标记|subscribe|send|submit|save|delete|remove|purchase|pay|logout|sign.?out|upload|reply|forward|mark.?as|edit/i.test(hint) || element.closest('[contenteditable="true"]')) return null
    const download = /下载|download/i.test(hint)
    if (inReadForm && !form && !element.hasAttribute('href') && ['a','span','div','li'].includes(tag)
      && /^(?:(?:\d+\s*)?(?:收件箱|inbox)|邮件中心|只看未读|仅看未读|未读(?:邮件)?|(?:[0-9]+\s*封)?未读邮件|下一页|上一页|unread)(?:[ (（]*[0-9]+[)）]?)?$/iu.test(name)
      && (element.hasAttribute('onclick') || element.tabIndex===0)) return {name,operation:'invoke'}
    if (tag==='a') {
      try {const url=new URL(element.href);if(url.origin!==location.origin || url.protocol!=='https:' || url.username || url.password || /logout|delete|remove|unsubscribe|purchase|payment|transfer|switch[_/-]?(?:account|user)|impersonat|reset[_/-]?password|支付|删除|转账/i.test(url.href))return null
        if (download || element.hasAttribute('download') || /\.(?:pdf|docx|xlsx|pptx)$/i.test(url.pathname)) return {name:name||'下载附件',operation:'download',href:url.href}
        // A canonical observed link has a direct, repeatable navigation target.
        // Query strings and in-page anchors retain regular click semantics.
        return {name:name||'查看链接',operation:!url.search&&!url.hash?'navigate':'invoke',href:url.href,...(element.target==='_blank'?{opensTab:true}:{})}
      } catch {return null}
    }
    if (download) return null
    const widget=element.closest('[role="listbox"],[role="menu"],[role="tablist"],[role="radiogroup"],[role="grid"],[role="group"],fieldset')
    const widgetLabel=widget ? `${widget.getAttribute('aria-label')??''} ${widget.querySelector('legend')?.textContent??''}` : ''
    const options=role==='option'&&widget?.getAttribute('role')==='listbox'
    const selectiveMenu=['menuitemradio','menuitemcheckbox'].includes(role)&&widget?.getAttribute('role')==='menu'&&filter.test(widgetLabel)
    if(tag==='input'&&['checkbox','radio'].includes(type)||['checkbox','radio'].includes(role)||selectiveMenu){
      if(!filter.test(`${hint} ${widgetLabel}`)&&!/(?:只看)/i.test(hint)||!inReadForm)return null
      return {name,operation:'invoke',checked:tag==='input'?element.checked:element.getAttribute('aria-checked')==='true'}
    }
    if ((tag==='input' && ['','text','search','date','month'].includes(type)) || tag==='select') {
      const searchable=!['date','month'].includes(type) && (type==='search'||role==='searchbox'||/搜索|查找|查询|search/i.test(hint))
      if(!inReadForm||!(searchable||filter.test(`${hint} ${widgetLabel}`)||['date','month'].includes(type)))return null
      if(tag==='select') {
        const choices = Array.from(element.options).filter(option => !option.matches(':disabled') && !option.hidden && option.value).slice(0,20).map(option=>clean(option.textContent))
        if (!choices.length || new Set(choices).size !== choices.length) return null
        return {name:name||'筛选选项',operation:'select',options:choices}
      }
      return {name:name||(searchable?'搜索':role==='combobox'?'筛选选项':'日期'),operation:searchable?'search':'fill',...(['date','month'].includes(type)?{format:type}:{})}
    }
    if (tag==='button' || ['button','tab','menuitem','combobox','option','gridcell'].includes(role) || ['button','submit'].includes(type)) {
      const dismiss=element.closest('[role="dialog"],dialog')&&/^(?:关闭|取消|返回|close|cancel|back)$/i.test(name)
      const calendar=widget?.getAttribute('role')==='grid'&&/(?:日期|日历|date|calendar)/i.test(widgetLabel)
        && /^\d{4}(?:[-/]\d{1,2}[-/]\d{1,2}|年\d{1,2}月\d{1,2}日)$/u.test(name)
      const safeTab=role==='tab'&&widget?.getAttribute('role')==='tablist'&&intent.test(widgetLabel)
      if (!inReadForm||(!options&&!dismiss&&!calendar&&!safeTab&&!intent.test(name))) return null
      return {name:calendar?`日期 ${name}`:!intent.test(name)&&(options||safeTab)?`选项 ${name}`:name,operation:'invoke'}
    }
    return null
  }
}
