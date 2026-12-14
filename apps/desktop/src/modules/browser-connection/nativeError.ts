// Only code-owned diagnostics may cross the native error boundary. Never echo
// an arbitrary rejection body, which could contain account or secret data.
const messages: Record<string, string> = {
  BROWSER_VISION_ENDPOINT:'请核对视觉模型的服务地址。',
  BROWSER_VISION_KEY:'请在视觉辅助设置里为当前地址配置独立密钥。',
  BROWSER_VISION_MODEL:'视觉服务未返回可核对的目标，请检查模型是否支持图片输入。',
  BROWSER_VISION_OCR:'本机暂时无法识别图中文字，请检查系统识别语言或换用其他观察方式。',
  BROWSER_MANAGED_INSTALL:'专用浏览器运行组件未就绪或找不到已安装的Edge，请检查Edge安装并更新一隅。无需另装Node.js。',
  BROWSER_MANAGED_FAILED:'专用浏览器未完成这一步，可能是网页限制、会话过期或控件变化；没有确认查询结果。需要登录时请在设置中打开专用登录窗口。',
  BROWSER_MANAGED_LOGIN:'小鱼专用浏览器的账号尚未登录或已失效。请在浏览器设置中点对应网站“登录”，完成后点“结束登录”。日常Edge账号不会自动继承。',
  BROWSER_RUNTIME_INTEGRITY:'专用浏览器运行文件校验未通过，已停止执行。请更新或重新安装一隅，不会继续运行被改变的文件。',
  BROWSER_FORM_UNAVAILABLE:'当前页面没有可供核对的普通表单。',
  BROWSER_STALE:'页面或控件已经变化，旧操作引用已作废；需要重新观察后再操作。',
  BROWSER_ACTION_BLOCKED:'控件尚不能安全点击，没有派发操作；可重新观察当前页面。',
  BROWSER_ACTION_UNKNOWN:'已经尝试操作，但页面结果尚未确认。本轮只能观察核验，不能重新执行。',
  BROWSER_NO_PROGRESS:'这个操作刚才没有改变当前页面，本次未派发。请换用其他控件或核验现有证据。',
  BROWSER_UPDATE_REQUIRED:'请更新一隅后重新查询。',
  BROWSER_NOT_CONNECTED:'专用浏览器未开启。',
  BROWSER_OFFLINE:'专用浏览器暂不可用。',
  BROWSER_LOGIN:'网站未登录或登录已失效，请在浏览器设置中登录。',
  BROWSER_READ_FAILED: '目标网页或只读接口没有返回可用结果；本次查询结果未知，不代表没有邮件、更新或开播。',
  BROWSER_PAGE_PENDING: '目标页面尚未加载完成。已停止本次读取，没有重复打开或操作；页面加载后可再查询。',
  BROWSER_PAGE_OPEN: '未能准备好查询页面，本次尚未读取到结果。请稍后重试；这不代表没有邮件或更新。',
  BROWSER_PAGE_ACCESS: 'Edge未允许读取当前页面，可能是浏览器错误页或受限页面。请先检查该标签页；不能据此判断账号里的查询结果。',
  BROWSER_AUTH:'网站登录已失效。',
  BROWSER_PAIR:'请检查专用浏览器设置。',
  BROWSER_PORT: '本机浏览器连接端口被其他程序占用，无法建立连接。不会连接该程序；请关闭占用后重试。',
  BROWSER_CANCELLED: '本次浏览器读取已停止或授权发生变化。旧结果不会继续使用；请核对设置后重新发起查询。',
  BROWSER_SITE: '网站地址无效。只接受公共HTTPS网站的精确域名，不接受端口、私网地址或通配符。',
  BROWSER_ARGUMENT: '浏览器读取参数不符合要求。本次没有执行，请重新发起查询。',
  BROWSER_WINDOW: '浏览器连接仅可由一隅主窗口执行，请重启一隅后重试。',
  BROWSER_STATE: '本机浏览器连接状态暂不可用，请重启一隅后重试。',
  BROWSER_RUNTIME: '本机浏览器任务中断，请重启一隅后重试。',
  BROWSER_EXPORT:'请更新一隅。',

  BROWSER_DOWNLOAD_FAILED:'附件没有通过下载验证。请核对它是否为本站 PDF 或 Office 文档，且大小不超过 16 MiB。可以在网站上手动下载。',
  BROWSER_LOGIN_ACTIVE:'专用浏览器正在登录或示范，查询不会打断它。请先结束登录，或保存/丢弃示范；当前未取得查询结果。',
  BROWSER_BUSY:'专用浏览器正被另一项操作使用。请先结束当前登录、示范或查询；没有关闭或替换当前窗口。',
  BROWSER_SITE_PERMISSION:'本次网站尚未在专用浏览器授权，或页面操作未开启。请在浏览器连接设置核对精确网站与操作范围；不会改查其他账号。',
  BROWSER_DISABLED:'小鱼专用浏览器尚未开启，请在浏览器设置开启，并核对联网与外部AI处理权限。',
  BROWSER_TIMEOUT:'专用浏览器或网站响应超时，已停止本次操作；结果未知，不代表没有邮件或更新。',
  BROWSER_TAB_CHANGED:'后台页面发生跳转或已关闭，旧页面引用不可用；需要重新准备并观察，不必手动保持日常Edge标签页。',
  BROWSER_RESULT:'专用浏览器结果未通过页面身份或字段校验，不能确认查询结果；没有继续使用可疑结果。',
}
export function isBrowserNativeErrorCode(code: string): boolean {
  return Object.hasOwn(messages, code)
}

export function browserNativeError(reason: unknown,command=''): Error & {browserCode?:string;deliveryCode?:string} {
  const raw = typeof reason === 'string' ? reason : reason instanceof Error ? reason.message : ''
  if (command === 'managed_browser_deliver_attachment') {
    const deliveryCode = raw.trim().split(':', 1)[0]
    const known = ['FILE_DELIVERY_EXISTS', 'FILE_DELIVERY_RECEIPT_EXPIRED', 'FILE_SCOPE_DENIED', 'FILE_DELIVERY_PERMISSION_CHANGED']
    return Object.assign(new Error('无法把附件写入目标目录。'), known.includes(deliveryCode) ? { deliveryCode } : {})
  }
  const code = /^\s*(BROWSER_[A-Z_]+):/u.exec(raw)?.[1]
  const message=code&&Object.hasOwn(messages,code)?messages[code]:'本机浏览器连接调用失败，请在浏览器设置中检查连接状态，必要时重启一隅。查询结果未知。'
  return Object.assign(new Error(message),code&&Object.hasOwn(messages,code)?{browserCode:code}:{})
}

// Rebuild from a known code instead of echoing untrusted exception bodies.
export function localBrowserFailure(error:unknown) {
  const code=(error as {browserCode?:unknown}|undefined)?.browserCode
  if (typeof code==='string' && isBrowserNativeErrorCode(code)) return messages[code]+'（'+code+'）'
  if (code==='BROWSER_BUDGET') return '本轮浏览预算已用完，尚未核实结果。'
  if (error instanceof Error && /^(?:会话已变化|授权已变化|未授权|浏览器连接、联网权限或外部模型处理未开启；请在AI伙伴设置中核对|所选网站的授权已改变，本次查询已停止|浏览器范围、模型或隐私设置已改变，本次读取已停止)$/u.test(error.message)) return error.message
  return '本机浏览任务在核验前中断，无法确定失败原因。'
}
