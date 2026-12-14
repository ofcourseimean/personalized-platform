const reasons = new Map(Object.entries({
  library_entry:'分馆入口未能加载，尚未进入统一认证。',
  library_missing:'分馆页没有出现可操作的登录入口。',
  library_multiple:'分馆页上有多个可见的登录入口，未代选。',
  library_conflict:'分馆页同时显示登录和退出，无法确认当前账号。',
  library_unknown:'重新查看分馆页后仍无法确认账号状态。',
  library_destination:'登录入口与已授权的认证服务不一致，未继续。',
  library_obscured:'分馆的登录入口仍被遮挡或不可用，没有点击。',
  library_navigation:'已尝试打开统一认证页，等待跳转超时，没有再次点击。',
  library_provider:'统一认证页未能稳定加载。',
  library_service:'未能确认统一认证页对应图书馆座位预约系统。',
  library_no_form:'统一认证页已打开，但没有出现可用的密码表单。',
  library_challenge:'统一认证页出现额外验证控件，请本人处理。',
  library_form:'登录表单或账号选择需要本人确认。',
  library_control:'未找到唯一可用的登录按钮。',
  library_button_obscured:'统一认证的登录按钮被遮挡或不在可操作区域。',
  library_policy:'无法核实登录表单的提交方式或目标，未提交。',
  library_changed:'登录前页面或控件发生变化，未提交。',
  library_budget:'登录页响应较慢，剩余时间不足以核对提交结果，没有提交。',
  library_required:'返回分馆后仍显示登录入口，未再次发起认证。',
}))

export function libraryLoginReply(reason?:string) {
  const message=reasons.get(reason??'')
  if(message)return message+' 请在座位系统的网站设置中点“登录”，回到分馆后点“结束登录”继续。未提交预约。'
}
