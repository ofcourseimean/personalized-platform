// Coremail uses a form POST even for the unread list. Match the whole
// read contract, never a substring of a URL or a caller-provided method.
const mailbox = 'https://mails.tsinghua.edu.cn'
const fields = {
  start: /^\d{1,5}$/,
  limit: /^(?:[1-9]\d?|100)$/,
  summaryWindowSize: /^$/,
  fid: /^\d{1,5}(?:,\d{1,5}){0,9}$/,
  expandFrom: /^false$/,
  read: /^false$/,
}
export function unreadListGrant(page, site, observation, interaction) {
  if (site !== mailbox || interaction?.operation !== 'invoke' || !observation || observation.observationId !== interaction.observationId) return
  const control = observation.value.controls?.find(c => c.id === interaction.elementId && c.operation === 'invoke')
  if (!control || !/^\d+封未读邮件$/u.test(control.name.replace(/\s/gu,''))) return
  let used = false
  return request => {
    if (used || request.method() !== 'POST' || request.resourceType() !== 'xhr' || request.redirectedFrom()) return false
    try {
      const frame = request.frame(), url = new URL(request.url()), query = url.searchParams
      if (frame !== page.mainFrame() || new URL(frame.url()).origin !== mailbox || url.origin !== mailbox ||
        url.pathname !== '/coremail/XT/jsp/mail.jsp' || query.size !== 2 || !query.get('sid') ||
        query.get('func') !== 'searchMessages' ||
        !/^application\/x-www-form-urlencoded(?:;\s*charset=utf-8)?$/i.test(request.headers()['content-type'])) return false
      const body = request.postData()
      if (!body || body.length > 512 || /;|%(?!2c)/i.test(body)) return false
      const values = new URLSearchParams(body)
      if (values.size !== Object.keys(fields).length ||
        !Object.entries(fields).every(([key, pattern]) => values.has(key) && pattern.test(values.get(key)))) return false
      used = true
      return true
    } catch { return false }
  }
}
