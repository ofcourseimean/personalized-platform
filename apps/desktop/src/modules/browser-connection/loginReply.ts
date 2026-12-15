export function browserLoginReply(state?: string, enabled?: boolean): string | undefined {
  if(state==='account_verification')return '页面显示验证控件或登录表单无法安全识别，未继续操作。请在网站设置中完成登录并点“结束登录”，5分钟内可续查。'
  if(state==='account_conflict')return '页面同时出现登录和退出入口，无法确认当前账号状态。请在网站设置中核对登录后点“结束登录”，5分钟内可续查。'
  if (state === 'managed_login') {
    const detail = enabled === true ? '已开启“允许用已填凭据登录”，但页面仍提示需要登录。'
      : enabled === false ? '专用浏览器需要登录。该网站未开启“允许用已填凭据登录”。' : '专用浏览器需要登录。'
    return detail + '尚未查到账号内容。请在网站设置点“登录”，登录后点“结束登录”。5分钟内可续查。'
  }
  if(state==='managed_unfilled')return '专用浏览器尚未确认账号和密码均已填好，没有点击登录。保存过密码不代表后台页面一定会自动填入；请在设置中点该网站的“登录”完成一次，或处理网站要求的验证。完成后点“结束登录”，5分钟内自动续查当前问题。不读取密码。'
  if(state==='managed_needs_user')return '这个登录页面需要你接手，可能涉及验证码、多账号、跨域认证或不支持的表单。小鱼没有继续自动提交；请在设置中点该网站的“登录”处理。完成后点“结束登录”，5分钟内会自动续查当前问题；不读取密码。'
  if(state==='managed_pending')return '本次已尝试一次登录，但还未确认进入账号页面，没有重复提交。请在设置中点该网站的“登录”查看提示，完成后点“结束登录”，5分钟内会自动续查当前问题；当前不能判断查询结果。'
  // Older observation receipts share the same manual handoff.
  if (state === 'not_allowed') return browserLoginReply('managed_login')
  if (state === 'unfilled') return browserLoginReply('managed_unfilled')
  if (state === 'needs_user') return browserLoginReply('managed_needs_user')
  if (state === 'pending' || state === 'submit_rejected') return browserLoginReply('managed_pending')
}
