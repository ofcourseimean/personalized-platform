import { authenticatePage, openTaskEntry } from './authentication.mjs'
import { learningAuthorized, learningIdentity } from './learning-identity.mjs'
import { settlePage } from './page-readiness.mjs'

const site = 'https://learn.tsinghua.edu.cn'
const entry = site + '/f/wlxt/index/course/student/'

// The three student list queries use POST with a single course filter. This
// page guard composes with the existing context policy via route.fallback().
export function assignmentListRequest(request) {
  if (['GET','HEAD','OPTIONS'].includes(request.method())) return true
  if (request.method() !== 'POST' || request.resourceType() !== 'fetch') return false
  const url = new URL(request.url())
  return url.origin === site && !url.username && !url.password &&
    /^\/b\/wlxt\/kczy\/zy\/student\/zyList(?:Wj|Yjwg|Ypg)$/.test(url.pathname) &&
    [...url.searchParams.keys()].join() === '_csrf'
}

export async function readAssignments(engine) {
  if (!engine.sites.includes(site)) throw Error('BROWSER_SITE_PERMISSION')
  if (engine.recorder || ['login','recording'].includes(engine.mode)) throw Error('BROWSER_LOGIN_ACTIVE')
  await engine.launch('background', site)
  const previous = engine.taskSite
  engine.taskSite = site
  const deadline = performance.now() + 31000
  try {
    try {
      return await queryStudentPage(engine,false)
    } catch (error) {
      if (error.message === 'BROWSER_ACCOUNT_CHALLENGE') throw Error('BROWSER_MANAGED_LOGIN')
      if (error.message !== 'BROWSER_MANAGED_LOGIN' || !learningAuthorized(engine) || engine.loginAttempts.has(site)) throw error
      // Opt-in belongs to this site alone. Never replay a login after a
      // dispatch, and verify the portal in a new tab after the IdP returns.
      const state = await learningIdentity(engine, Math.min(deadline - 7000, performance.now() + 18000))
      if (state !== 'continued') throw Error('BROWSER_MANAGED_LOGIN')
      return await queryStudentPage(engine,true)
    }
  } finally { engine.taskSite = previous }
}

async function queryStudentPage(engine, afterIdentity) {
  const page = await engine.newTaskPage()
  try {
    let blocked
    try {
      blocked = await openTaskEntry(engine, page, site, entry, 8000)
    } catch (error) {
      if (afterIdentity || learningAuthorized(engine) || error.message !== 'BROWSER_MANAGED_LOGIN' || !engine.logins?.includes(site)) throw error
      blocked = await openTaskEntry(engine, page, site, site + '/', 5000)
    }
    if (blocked) throw Error('BROWSER_MANAGED_LOGIN')
    await settlePage(page)
    const login = await authenticatePage(engine, page, site, !afterIdentity)
    if (login === 'managed_needs_user') throw Error('BROWSER_ACCOUNT_CHALLENGE')
    if (login && login !== 'continued') throw Error('BROWSER_MANAGED_LOGIN')
    // Successful form continuation frequently lands on a generic dashboard.
    // Reopen the student home once. Never submit a second login form.
    const url = new URL(page.url())
    if (url.origin !== site) throw Error('BROWSER_MANAGED_LOGIN')
    if (login === 'continued' || !url.pathname.startsWith('/f/wlxt/index/course/student')) {
      if (await openTaskEntry(engine, page, site, entry, 6000)) throw Error('BROWSER_MANAGED_LOGIN')
      await settlePage(page)
      if (new URL(page.url()).origin !== site || await page.locator('input[type=password]:visible').count()) {
        throw Error('BROWSER_MANAGED_LOGIN')
      }
    }
    await page.route('**/*', route => assignmentListRequest(route.request()) ? route.fallback() : route.abort('blockedbyclient'))
    const result = await page.evaluate(studentAssignments)
    if (result?.error === 'login') throw Error('BROWSER_MANAGED_LOGIN')
    if (!result || result.error) throw Error('BROWSER_PAGE_PENDING')
    return result
  } finally {
    await page.close().catch(() => {})
  }
}

// Isolated Playwright evaluation. Cookies, CSRF, profiles, grades, attachments
// and list response bodies stay inside the page. Only typed records leave it.
// Student list protocol reference https://github.com/Harry-Chen/thu-learn-lib
export async function studentAssignments() {
  const site = 'https://learn.tsinghua.edu.cn'
  if (location.origin !== site) return { error: 'login' }
  const check = value => { if (!value) throw Error('invalid') }
  const identifier = value => {
    check((typeof value === 'string' || Number.isSafeInteger(value)) && /^[A-Za-z0-9_-]{1,96}$/.test(value))
    return String(value)
  }
  const label = (value, max) => {
    check(typeof value === 'string' && value.length < 2000)
    const text = value.replace(/&(?:amp|lt|gt|quot|#39|nbsp);/g, entity => ({
      '&amp;':'&', '&lt;':'<', '&gt;':'>', '&quot;':'"', '&#39;':"'", '&nbsp;':' ',
    })[entity]).replace(/\s+/g, ' ').trim()
    check(text.length && text.length <= max)
    return text
  }
  const deadline = value => {
    // Unzoned timestamps on this site use Beijing time, irrespective of the host timezone.
    if (typeof value === 'string' && /^\d{4}-\d\d-\d\d(?:[ T]\d\d:\d\d(?::\d\d(?:\.\d+)?)?)?$/.test(value)) {
      const date = value.slice(0,10)
      const time = value.slice(11,16)
      const instant = new Date(date + 'T' + (time || '00:00') + ':00Z').toISOString()
      check(instant.startsWith(date + 'T' + (time || '00:00')))
      return time ? {date,time} : {date}
    }
    check(Number.isSafeInteger(value) && value > 1e12 ||
      typeof value === 'string' && /^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(value))
    const local = new Date(new Date(value).getTime() + 8 * 3600000).toISOString()
    return {date:local.slice(0,10), time:local.slice(11,16)}
  }
  try {
    const html = document.documentElement.innerHTML
    const token = /(?:\?|&(?:amp;)?)_csrf=([\w.%~-]+)/.exec(html)?.[1] || document.querySelector('meta[name="_csrf"]')?.content
    if (!token) return {error: 'login'}
    const until = Date.now() + 18000
    const read = async (path, courseId) => {
      const url = new URL(path, site)
      url.searchParams.set('_csrf', decodeURIComponent(token))
      const body = courseId ? new FormData() : undefined
      body?.append('aoData', JSON.stringify([{name:'wlkcid',value:courseId}]))
      check(Date.now() < until)
      const response = await fetch(url.href, {
        method: body ? 'POST' : 'GET', body, redirect:'error', mode:'same-origin', cache:'no-store',
        signal:AbortSignal.timeout(Math.max(1, Math.min(until - Date.now(), 6500))),
      })
      if ([401,403].includes(response.status)) throw Error('login')
      check(response.ok && !response.redirected)
      // Legacy list endpoints can serve JSON as text/html. Check the response
      // itself to avoid treating an HTML login screen as a list or vice versa.
      const text = await response.text()
      if (/^\s*<(?:!doctype|html|form)/i.test(text)) throw Error('login')
      return JSON.parse(text)
    }
    const term = await read('/b/kc/zhjw_v_code_xnxq/getCurrentAndNextSemester')
    check(term?.message === 'success')
    const termId = identifier(term.result?.id)
    const list = await read('/b/wlxt/kc/v_wlkc_xs_xkb_kcb_extend/student/loadCourseBySemesterId/' + termId + '/zh')
    const courses = list?.resultList
    check(list?.message === 'success' && Array.isArray(courses) && courses.length > 0 && courses.length <= 128)
    check(new Set(courses.map(c => identifier(c.wlkcid))).size === courses.length)
    // Short xh values can be row numbers. Only bind a student number if
    // consistent across the course roster, otherwise require profile evidence.
    const ids = new Set(courses.map(c => c.xsh || c.xh).filter(n => /^\d{8,16}$/.test(n)).map(identifier))
    check(ids.size <= 1)
    const identity = ids.size ? ['student', ...ids] : [
      'profile', label(document.querySelector('a.user-log')?.textContent, 100),
      label(document.querySelector('.fl.up-img-info p:nth-child(2) label')?.textContent, 200),
    ]
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([site,...identity])))
    const accountKey = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2,'0')).join('')
    const rows = []
    let failed = 0, next = 0, login = false
    async function worker() {
      while (next < courses.length && !login) {
        const course = courses[next++]
        try {
          const courseId = identifier(course.wlkcid)
          const subject = label(course.kcm || course.zywkcm || course.ywkcm, 100)
          const items = new Map()
          for (const group of ['Wj','Yjwg','Ypg']) {
            const data = await read('/b/wlxt/kczy/zy/student/zyList' + group, courseId)
            const page = data?.object
            check(data?.result === 'success' && Array.isArray(page?.aaData))
            check([page.iTotalRecords,page.iTotalDisplayRecords,page.recordsTotal].every(n =>
              n == null || Number(n) === page.aaData.length))
            for (const item of page.aaData) {
              // The assignment definition survives changes to a student's
              // submission record. The local key also includes account + course.
              const assignmentId = identifier(item.zyid || item.xszyid)
              check(!items.has(assignmentId) && (!item.wlkcid || identifier(item.wlkcid) === courseId))
              const title = label(item.bt, 200)
              const labels = [title,item.zyztmc,item.zyzt,item.tjztmc,item.tjzt,item.status]
                .filter(value => typeof value === 'string').join(' ').normalize('NFKC')
              const late = ['是','1',1,true].includes(item.sfbj) ||
                /补(?:交|做|提交|缴)|迟交|逾期提交|make[ -]?up\b|late submission/i.test(labels)
              const status = late ? 'ignored' : group === 'Wj' ? 'pending' : 'submitted'
              const due = status === 'pending' ? deadline(item.jzsj) : {date:''}
              items.set(assignmentId,{termId,courseId,assignmentId,subject,title,...due,status})
            }
          }
          rows.push(...items.values())
        } catch (error) {
          if (error.message === 'login') login = true
          failed++
        }
      }
    }
    await Promise.all(Array.from({length:3}, worker))
    if (login) return {error:'login'}
    check(failed < courses.length && rows.length <= 1500 && location.origin === site)
    return {accountKey, rows, courses:courses.length, failed}
  } catch (error) {
    return {error:error.message === 'login' ? 'login' : 'invalid'}
  }
}
