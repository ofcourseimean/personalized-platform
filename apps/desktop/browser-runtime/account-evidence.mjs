// Account evidence is scoped to the current document. Do not return page
// text, identity, link destinations, input values or session data.
import { setTimeout as sleep } from 'node:timers/promises'
import { inspectLogin } from './login-dom.mjs'

// Accessible names are shared by observation and the isolated provider tab.
// An unfamiliar label alone cannot authorize an arbitrary JS button.
export function loginEntry(page) {
  const name=/^(?:(?:统一认证|账号|用户|立即)?\s*登\s*[录入]|sign\s*in|log\s*in)$/i
  return page.getByRole('link',{name}).or(page.getByRole('button',{name})).filter({visible:true})
}

function accountControls({site,hasEntry}) {
  if (self.origin!==site || !document.body || document.readyState==='loading') return 'unknown'
  const visible=node=>node.getClientRects().length && !node.closest('[hidden],[inert],[aria-hidden=true]') &&
    node.checkVisibility({opacityProperty:true,visibilityProperty:true})
  const example='article,[role=article],pre,code,blockquote,template,script,style,textarea,[contenteditable]'
  const normalize=text=>text.normalize('NFKC').replace(/\s+/g,'').toLowerCase()
  const entry=/^(?:(?:统一认证|账号|用户|立即)?登[录入]|signin|login)$/
  const exit=/^(?:退出登录|注销登录|安全退出|登出|signout|logout)$/
  const controls=document.querySelectorAll('a,button,[role=link],[role=button],[role=menuitem],[onclick]')
  let login=hasEntry, logout=false
  for (const node of [...controls].slice(0,1200)) {
    if (!visible(node) || node.closest(example)) continue
    const names=[node.innerText,node.getAttribute('aria-label'),node.title].filter(Boolean).map(normalize)
    login ||= names.some(name=>entry.test(name))
    logout ||= names.some(name=>exit.test(name))
    if(node.matches('a[href]')) {
      try {
        const url=new URL(node.href,document.baseURI)
        if(url.origin===site && /\/(?:logout|sign[-_]?out)\/?$/i.test(url.pathname))logout=true
      }catch{ /* unusable link */ }
    }
  }
  // Some sites render the account menu as plain text. Accept isolated
  // sign-out markers in the header, never an account label in article prose.
  const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT)
  let header='',node,remaining=160
  while(header.length<500 && remaining-- && (node=walker.nextNode())) {
    const parent=node.parentElement
    if(!parent || parent.closest(example) || !visible(parent))continue
    const text=node.textContent.trim()
    if(text)header+=' '+text.slice(0,500)
  }
  header=header.trim().normalize('NFKC').slice(0,500)
  const account=/(?:^|\s)(?:我的|个人|用户)中心\s*(?:退出登录|注销登录|安全退出)(?:\s|$)/u.test(header)
    || /^(?:退出登录|注销登录|安全退出)(?:\s|$)/u.test(header)
  login ||= entry.test(normalize(header))
  if(login && (logout||account))return 'conflict'
  if(login)return 'entry'
  return logout||account?'active':'unknown'
}

export async function accountEvidence(page,site) {
  const url=page.url()
  if(page.isClosed()||new URL(url).origin!==site)throw Error('BROWSER_TAB_CHANGED')
  const inspection=await page.evaluateHandle(inspectLogin)
  let form
  try { form=await inspection.evaluate(result=>result.status) }
  finally { await inspection.dispose().catch(()=>{}) }
  if(page.url()!==url)throw Error('BROWSER_TAB_CHANGED')
  if(form!=='none')return form==='needs_user'?'challenge':'form'
  const hasEntry=await loginEntry(page).count()>0
  const result=await page.evaluate(accountControls,{site,hasEntry})
  if (page.url()!==url)throw Error('BROWSER_TAB_CHANGED')
  return result
}

// Hydration can replace a guest header with account controls. Wait for
// consistent evidence on the same page before considering any login attempt.
export async function waitForAccount(page,site) {
  let prior
  for (let i=0;i<10;i++) {
    if(i)await sleep(180)
    const state=await accountEvidence(page,site)
    if(state==='challenge'||state==='form')return state
    if(state===prior && (state==='active'||state==='entry' && i>=3))return state
    prior=state
  }
  return prior==='conflict'?'conflict':'unknown'
}
