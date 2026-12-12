// Runs in a Chromium isolated world. Do not return hidden values, field values,
// DOM content, or elements in the preview returned to the application.
export function inspectForm() {
  const blocked = /密码|口令|账号|账户|验证|认证|授权|隐私同意|登录|登入|注册|退出|注销|删除|移除|清空|支付|付款|收款|下单|购买|转账|银行卡|信用卡|身份证|敏感|公开发布|发送邮件|发送短信|支付方式|(?:^|[^a-z])(?:password|passwd|credential|user[_-]?name|account|captcha|otp|sso|login|logon|logout|sign[-_ ]?(?:in|out|up)|verify|oauth2?|auth|authorize|consent|delete|purge|remove|destroy|unsubscribe|pay(?:ment)?|billing|checkout|purchase|transfer|credit|card|bank|refund)(?:$|[^a-z])/i
  const secret = /token|secret|api[-_ ]?key|key[-_ ]?id|bearer|session|recovery|验证码/i
  const safeSubmit = /^(?:(?:确认)?提交|发送|保存|上传|申请|submit|send|save|upload|apply)(?:\s*(?:表单|资料|申请|文档|文件|反馈|form|request|document|file|feedback))?$/i
  const csrf = /^(?:_csrf|csrf|csrf_token|csrftoken|_token|csrfmiddlewaretoken|authenticity_token|__requestverificationtoken)$/i
  const clean = value => String(value ?? '').trim().replace(/\s+/g, ' ')
  const visible = node => node.isConnected && node.getClientRects().length > 0 && getComputedStyle(node).visibility === 'visible'
    && !node.closest('[hidden],[inert],[aria-hidden="true"]')
  const caption = node => {
    if (!node) return ''
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
    const parts = []
    for (let index = 0, part; index < 80 && (part = walker.nextNode()); index++) {
      if (!part.parentElement?.closest('select,textarea,input,button,[contenteditable],[hidden],[aria-hidden="true"]')) parts.push(part.data)
    }
    return parts.join(' ')
  }
  const label = node => {
    const refs = clean(node.getAttribute('aria-labelledby')).split(' ').filter(Boolean).slice(0, 5)
    const named = refs.map(id => caption(document.getElementById(id))).join(' ')
    return clean(node.getAttribute('aria-label') || named || Array.from(node.labels ?? [], caption).join(' ') || node.placeholder)
  }
  const submitter = node => (node instanceof HTMLButtonElement && node.type === 'submit')
    || (node instanceof HTMLInputElement && ['submit', 'image'].includes(node.type))
  if (document.forms.length > 20 || blocked.test(document.title) || document.querySelector('input[type="password"],input[autocomplete="one-time-code"],input[autocomplete="current-password"],input[autocomplete="new-password"],[id*="captcha" i],iframe[src*="captcha" i]')) return null
  const forms = Array.from(document.forms).filter(form => form.method === 'post' && Array.from(form.elements).some(node => submitter(node) && visible(node)))
  if (forms.length !== 1) return null
  const form = forms[0]
  const active = Array.from(form.elements)
  const submits = active.filter(submitter)
  if (active.length > 24 || submits.length !== 1 || form.getAttribute('method')?.toLowerCase() !== 'post'
    || !['', '_self'].includes(form.target) || form.noValidate || form.hasAttribute('onsubmit') || form.hasAttribute('onformdata')) return null
  const submit = submits[0]
  if (!visible(submit) || submit.matches(':disabled') || submit.type === 'image'
    || ['formaction', 'formmethod', 'formenctype', 'formtarget', 'formnovalidate', 'onclick'].some(attr => submit.hasAttribute(attr))) return null
  const submitLabel = label(submit) || clean(submit instanceof HTMLButtonElement ? submit.innerText : submit.value)
  if (!safeSubmit.test(submitLabel) || (submit.name && (!/^submit$/i.test(submit.name) || !safeSubmit.test(submit.value)))) return null
  let destination
  try {
    destination = new URL(form.action)
    if (destination.origin !== location.origin || destination.protocol !== 'https:' || destination.username || destination.password
      || destination.search || destination.hash || destination.href.length > 2048
      || blocked.test(decodeURIComponent(destination.pathname)) || blocked.test(decodeURIComponent(location.pathname))
      || secret.test(decodeURIComponent(destination.pathname))) return null
  } catch { return null }
  const encoding = form.enctype
  if (!['application/x-www-form-urlencoded', 'multipart/form-data'].includes(encoding) || form.getAttribute('accept-charset') && !/^utf-8$/i.test(form.getAttribute('accept-charset'))) return null
  const heading = clean(form.querySelector('h1,h2,h3,legend')?.textContent ?? document.querySelector('h1')?.textContent)
  if (blocked.test(`${label(form)} ${heading}`)) return null
  const fields = [], hidden = [], names = new Set(submit.name ? [submit.name] : [])
  for (const node of active) {
    if (node === submit) continue
    if (node instanceof HTMLFieldSetElement) continue
    if (!(node instanceof HTMLInputElement || node instanceof HTMLSelectElement || node instanceof HTMLTextAreaElement) || node.form !== form) return null
    if (node.matches(':disabled')) continue
    const name = node.name
    if (!/^[\p{L}\p{N}_][\p{L}\p{N}_.[\]-]{0,79}$/u.test(name) || names.has(name) || node.readOnly) return null
    names.add(name)
    if (node instanceof HTMLInputElement && node.type === 'hidden') {
      if (!csrf.test(name) || hidden.length >= 3) return null
      hidden.push({ node, name })
      continue
    }
    if (!visible(node) || fields.length >= 12) return null
    const kind = node instanceof HTMLSelectElement ? 'select' : node instanceof HTMLTextAreaElement ? 'textarea' : node.type
    if (!['text', 'textarea', 'date', 'number', 'select', 'file', 'email', 'time'].includes(kind) || node.multiple || node.hasAttribute('dirname')) return null
    const fieldLabel = label(node)
    const autocomplete = clean(node.autocomplete).toLowerCase()
    if (!fieldLabel || fieldLabel.length > 100 || blocked.test(`${name} ${fieldLabel} ${autocomplete}`)
      || secret.test(`${name} ${fieldLabel} ${autocomplete}`) || /^(?:cc-|transaction-|webauthn)/.test(autocomplete)) return null
    if (kind === 'file' && (encoding !== 'multipart/form-data' || fields.some(field => field.kind === 'file') || node.hasAttribute('webkitdirectory'))) return null
    const options = kind === 'select' ? Array.from(node.options).filter(option => option.value && !option.matches(':disabled') && !option.hidden).map(option => ({ label: clean(option.label), value: option.value })) : null
    if (options && (!options.length || options.length > 20 || new Set(options.map(option => option.label)).size !== options.length
      || options.some(option => !option.label || option.label.length > 100 || option.value.length > 500 || blocked.test(`${option.label} ${option.value}`) || secret.test(`${option.label} ${option.value}`)))) return null
    const constraints = ['min', 'max', 'step', 'minlength', 'maxlength', 'pattern', 'accept'].map(attr => node.getAttribute(attr))
    const id = `field-${fields.length + 1}`
    fields.push({ node, id, name, label: fieldLabel, kind, required: node.required, options, constraints })
  }
  if (!fields.length) return null
  const view = { destination: destination.href, submitLabel, fields: fields.map(({ id, label, kind, required, options }) => ({ id, label, kind, required, ...(options ? { options: options.map(option => option.label) } : {}) })) }
  const signature = JSON.stringify([view, encoding, submit.name, submit.value, fields.map(({ name, options, constraints }) => [name, options, constraints]), hidden.map(item => item.name)])
  return { document: document.documentElement, href: location.href, form, submit, fields, hidden, encoding, signature, view }
}

export function submitForm(inspect, { values, file, marker, header }) {
  return (async () => {
    const fresh = inspect()
    if (!fresh || this.document !== fresh.document || this.href !== fresh.href || this.form !== fresh.form
      || this.submit !== fresh.submit || this.signature !== fresh.signature
      || this.fields.some((item, index) => item.node !== fresh.fields[index].node)
      || this.hidden.some((item, index) => item.node !== fresh.hidden[index].node)) return { error: 'BROWSER_STALE' }
    const payload = fresh.encoding === 'multipart/form-data' ? new FormData() : new URLSearchParams()
    for (const field of fresh.fields) {
      if (field.kind === 'file') {
        if (!file) continue
        const extensions = field.node.accept.split(',').map(value => value.trim().toLowerCase()).filter(Boolean)
        const extension = '.' + file.name.split('.').at(-1).toLowerCase()
        if (extensions.length && !extensions.includes(extension) && !extensions.includes(file.mime)
          && !extensions.includes(`${file.mime.split('/')[0]}/*`) && !extensions.includes('*/*')) return { error: 'BROWSER_ARGUMENT' }
        payload.append(field.name, new Blob([Uint8Array.from(atob(file.base64), value => value.charCodeAt(0))], { type: file.mime }), file.name)
        continue
      }
      if (!Object.hasOwn(values, field.id)) continue
      const value = values[field.id]
      if (field.kind === 'select') {
        if (!value && !field.required) continue
        const option = field.options.find(item => item.label === value)
        if (!option) return { error: 'BROWSER_ARGUMENT' }
        payload.append(field.name, option.value)
        continue
      }
      const probe = field.node.cloneNode(false)
      probe.value = value
      const length = value.length
      if (probe.value !== value || !probe.validity.valid || (probe.maxLength >= 0 && length > probe.maxLength)
        || (length && probe.minLength >= 0 && length < probe.minLength)) return { error: 'BROWSER_ARGUMENT' }
      payload.append(field.name, value)
    }
    for (const { node, name } of fresh.hidden) {
      if (node.value.length > 1024 || /[\r\n\0]/.test(node.value)) return { error: 'BROWSER_FORM_UNAVAILABLE' }
      payload.append(name, node.value)
    }
    if (fresh.submit.name) payload.append(fresh.submit.name, fresh.submit.value)
    try {
      const response = await fetch(fresh.view.destination, {
        method: 'POST', credentials: 'same-origin', mode: 'same-origin', redirect: 'manual', cache: 'no-store',
        headers: { [header]: marker }, body: payload, signal: AbortSignal.timeout(12000),
      })
      // Badge only explicit structured acknowledgements from the direct response.
      if (response.ok && /^application\/(?:json|[\w.+-]+\+json)(?:;|$)/i.test(response.headers.get('content-type') ?? '') && response.body) {
        const stream = response.body.getReader(), chunks = []
        let length = 0
        try {
          for (;;) {
            const { done, value } = await stream.read()
            if (done) break
            length += value.length
            if (length > 16384) return { status: response.status, acknowledgement: false }
            chunks.push(value)
          }
          const decoder = new TextDecoder()
          const json = JSON.parse(chunks.map(chunk => decoder.decode(chunk, { stream: true })).join('') + decoder.decode())
          const reference = json?.receiptId ?? json?.submissionId ?? json?.referenceNumber
          const acknowledgement = json?.success === true && (typeof reference === 'string' && /^[\w.-]{3,100}$/.test(reference)
            || Number.isSafeInteger(reference) && reference > 0)
          return { status: response.status, acknowledgement }
        } catch { return { status: response.status, acknowledgement: false } }
        finally { await stream.cancel().catch(() => {}) }
      }
      return { status: response.status, acknowledgement: false }
    } catch { return { status: 0, acknowledgement: false } }
  })()
}
