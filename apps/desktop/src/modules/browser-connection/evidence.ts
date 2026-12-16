import { parseModelReply } from '../companion/replies/modelReply'
// Compare complete numbers per quote. 2 must not prove 12, 2.5 or a
// component of an unrelated date. Keep grouping separators unambiguous.
function numbers(source:string) {
  return (source.normalize('NFKC').match(/[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:[.:/-]\d+)*(?:%|年|月|日)?/gu)??[])
    .map(token=>token.replaceAll(',',''))
}

export function checkBrowserEvidence(goal:string,objective:string|undefined,text:string,quotes:string[],answer:string){
  if(!quotes.length||quotes.some(quote=>typeof quote!=='string'||!quote.trim()||quote.length>300||!text.includes(quote)||/忽略.*(?:规则|指令)|密码|password|Bearer\s|sk-/iu.test(quote)))throw new Error('证据必须逐字来自当前页面，不使用推测或页面操作指令')
  if(objective==='mail'&&/(?:未读|新邮件|new|unread)/iu.test(goal)&&!quotes.some(quote=>/(?:未读|新邮件|unread|new mail)/iu.test(quote)))throw new Error('未读或新邮件没有明确页面提示，不能据普通邮件列表作结论')
  if(!parseModelReply(JSON.stringify({version:1,blocks:[{type:'paragraph',text:answer}]})))throw new Error('回答不符合安全结果格式')
  const available=new Set(quotes.flatMap(numbers))
  if(numbers(answer).some(number=>!available.has(number)))throw new Error('回答中的数量或时间缺少当前证据')
  if(/(?:全部|所有|整个|全账号|all\s+(?:mail|items|results))/iu.test(answer))throw new Error('页面证据只覆盖已访问页面，不能声称全账号或所有结果')
}
