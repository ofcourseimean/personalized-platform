// A model answer alone cannot close a pending operation. Select the evidence
// contract for this turn before deciding whether another model round is useful.
export function requireEvidence(state:{
  form:boolean; publicSearch:boolean; mail:boolean; needsProof:boolean; uncertain:boolean; attachment:boolean
}):{retry?:string;reason:string;clarify?:boolean;concise:boolean}|undefined {
  if (state.form) return {
    retry:state.uncertain ? undefined : '尚未核对表单。请继续定位或调用 browser.review_form。',
    reason:'还没有找到可核对的表单，没有提交。请提供表单所在页面或入口名称。',concise:true,
  }
  if (state.publicSearch) return {
    retry:'还未核对公开页面，请先用 web.read_page 读取候选链接，再形成结论。',
    reason:'找到了搜索线索，但暂时无法从该站点核对答案。',concise:true,
  }
  if (!state.needsProof && !state.mail) return
  if (state.uncertain) return {
    retry:'上一步可能已经派发，只允许观察和核验，禁止重发。',
    reason:'上一步可能已执行，但当前页面无法确认结果。我已停止操作，避免重复执行。',concise:true,
  }
  if (state.mail) return {
    retry:'尚无单封邮件证据。请查找列表、刷新页面或请求补充入口。',
    reason:'没有核实指定邮件的标题或发件人。请确认邮箱中显示的是邮件列表。',concise:true,
  }
  if (state.attachment) return {
    retry:'附件尚未下载。可以继续本轮授权内的操作，或只询问缺少的目标信息。不能用网页文字代替文件回执。',
    reason:'还没有下载到能确认符合要求的附件。请告诉我课程或资料名称，或提供网站里的资料页链接。',clarify:true,concise:true,
  }
  return {
    retry:'已读取页面但任务尚无核验证据。请根据当前fields调用browser.extract核对字段，或用browser.verify核对明确证据，或在授权内继续观察、导航或请求补充信息，证据不足不能假装查完。',
    reason:'已读取目标页面，但没有取得符合本次目标的核验证据，暂不能确认查询结论。没有保存私人正文或继续操作其他网站。',concise:false,
  }
}
