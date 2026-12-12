const action = /填写|填好|填表|填完|提交|上传|交(?:一下|上|给|到)|递交|报(?:一下)?名|\b(?:submit|upload|fill\s+in)\b/iu
const prohibited = /密码|验证码|支付|付款|删除|注销|身份证|银行卡|授权(?:书|协议|申请|表单)|\b(?:password|passcode|payment|delete)\b/iu
const observeOnly = /(?:只(?:看|查|读|核对)|查看|看看|查询|检查|查一下|核对|读一下|想知道|告诉我)[^，,。！？!?；;\n]{0,35}(?:表单|提交|上传|报名|材料|附件)|(?:提交|上传|报名)(?:的)?(?:时间|截止|日期|规则|条件|要求|方式|入口|记录|状态|说明|历史|结果|进度|选项|类别)|(?:已|未|曾经|刚刚)(?:经)?(?:提交|上传|报名)|(?:提交|上传|报名)(?:过|了(?:吗|没|没有|没有呢))|\b(?:status|when|where|how)\b/iu
const disavow = /(?:不(?:再|想|要|会|能|该|必|用|需(?:要)?)?|先别|先不|无需|暂不|取消|阻止|禁止|能不能不|未要求|别\s*(?:再|帮我)?)(?:[^，,。！？!?；;\n]{0,12})?(?:填写|填表|提交|上传|报名|递交)|\b(?:don't|do not|never)\s+(?:submit|upload|fill)\b/iu
const discussion = /^(?:(?:请|麻烦|帮我|替我|给我)\s*)*(?:如果|假如|如何|怎样|怎么|哪里|什么时候|为何|为什么|是否|什么|哪种|哪些|能否查看|能不能查看)/u
const askAction = /(?:帮我|麻烦|请|替我|给我|我想|能否|能不能|可不可以|可以帮|去|到|打开|把|将)|\b(?:please|can you|could you)\b/iu
const directAction = /^(?:填(?:写|表|好|完)|提交|上传|递交|报名(?:一下|参加)|submit\b|upload\b|fill\s+in\b)/iu

export type FormIntent = 'review' | 'possible' | 'read' | 'none'

export function classifyFormIntent(message: string): FormIntent {
  const text = message.normalize('NFKC').trim()
  // Field/value clauses can include words like “类别” or “查询”. They are
  // content for review, rather than command modifiers.
  const command = text.split(/[，,；;\n](?=\s*[\p{L}\p{N} _-]{1,25}\s*[:：](?!\/))/u, 1)[0]
  if (!action.test(command)) return 'none'
  if (prohibited.test(command) || disavow.test(command)) return 'read'
  const clauses = command.split(/[，,。！？!?；;\n]/u).map(value => value.trim()).filter(Boolean)
  const steps = clauses.filter(clause => action.test(clause))
  const actionable = steps.filter(clause => !observeOnly.test(clause) && !discussion.test(clause))
  if (!actionable.length) return 'read'
  if (actionable.some(clause => directAction.test(clause) || askAction.test(clause))) return 'review'
  return 'possible'
}

export function requestsForm(message: string) { return classifyFormIntent(message) === 'review' }
