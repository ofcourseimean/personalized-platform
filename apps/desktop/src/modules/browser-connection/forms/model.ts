export type FormRef = { origin: string; tabId: number; observationId: string }
export type FormPreview = {
  origin: string; destination: string; submitLabel: string; previewId: string
  fields: { id: string; label: string; required: boolean; kind: 'text'|'textarea'|'email'|'number'|'date'|'time'|'file'|'select'; options?: string[] }[]
}
export type Approval = { values: Record<string,string>; file?: {fieldId:string; name:string; base64:string} }

export function requestsForm(message: string) {
  if (/只看|只查|先别|先不|而非|已提交|已上传|未提交|未上传|提交过|上传过|哪里|怎样|什么|哪些|如何|怎么|能否|是否|了吗|了没|状态|记录|查询|看看|不要|不必|不用|取消|别|暂不|不能|无需|假如|如果|密码|验证码|支付|付款|删除|授权|身份证|银行卡|[?？]/u.test(message)) return false
  return /(?:填(?:写|好)?[^。]{0,15}表单|提交|上传|帮我.{0,15}报名|报名(?:一下|参加)|\b(?:submit|upload)\b)/iu.test(message)
}

// Match literal label/value pairs only. The page and model never supply a default.
export function formDefaults(goal: string, fields: FormPreview['fields']) {
  const parts = goal.split(/[\n,，;；]/u).map(part => part.trim().split(/[:：]/u))
  const values: Record<string,string> = {}
  for (const field of fields) {
    if (field.kind === 'file') continue
    const pairs = parts.filter(([key,...rest]) => key.trim() === field.label && rest.length === 1)
    const value = ['text','textarea','select'].includes(field.kind) && pairs.length === 1 ? pairs[0][1].trim() : ''
    values[field.id] = value.length <= (field.kind === 'textarea' ? 2000 : 500)
      && (!field.options || field.options.includes(value)) ? value : ''
  }
  return values
}
