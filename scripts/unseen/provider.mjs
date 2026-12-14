// Only synthetic pages can reach this standalone benchmark. Do not access
// application configuration, Windows credentials, browser profiles or cookies.
const cloud={
  deepseek:{url:'https://api.deepseek.com/chat/completions',key:'YIYU_EVAL_DEEPSEEK_KEY'},
  openai:{url:'https://api.openai.com/v1/chat/completions',key:'YIYU_EVAL_OPENAI_KEY'},
}
export function benchmarkProvider(rules,env=process.env,send=fetch) {
  const service=env.YIYU_EVAL_SERVICE??'local'
  const remote=Object.hasOwn(cloud,service)?cloud[service]:undefined
  const model=env.YIYU_EVAL_MODEL
  if(!model||!/^[\w/.:-]{1,120}$/.test(model))throw Error('Set YIYU_EVAL_MODEL first')
  if(!remote&&service!=='local')throw Error('Unknown evaluation service')
  const endpoint=remote?.url??env.YIYU_EVAL_URL??'http://127.0.0.1:1234/v1/chat/completions'
  if(!remote&&!/^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):\d{1,5}\/v1\/chat\/completions$/.test(endpoint))throw Error('Expected a loopback endpoint')
  if(remote&&(!env[remote.key]||env.YIYU_EVAL_ALLOW_PAID!=='yes'))throw Error('Paid evaluation requires explicit opt-in and a provider-specific test key')
  const headers={'Content-Type':'application/json'}
  if(remote)headers.Authorization='Bearer '+env[remote.key]
  const params=service==='openai'?{max_completion_tokens:1200}:{max_tokens:640,...(service==='deepseek'?{thinking:{type:'disabled'}}:{})}
  let stopped=false
  return async({image,...state},_dir,metrics)=>{
    if(stopped)throw Error('MODEL_STOPPED')
    const content=[{type:'text',text:JSON.stringify(state)}]
    if(image)content.push({type:'image_url',image_url:{url:'data:image/png;base64,'+image.base64}})
    metrics.modelCalls++
    try {
      const result=await send(endpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(45000),headers,
        body:JSON.stringify({model,...params,messages:[{role:'system',content:rules},{role:'user',content}]})})
      if(!result.ok)throw Error('MODEL_HTTP_ERROR')
      const data=await result.json()
      return {decision:JSON.parse(data.choices[0].message.content),usage:data.usage}
    }catch{
      stopped=true
      throw Error('MODEL_PROTOCOL_ERROR')
    }
  }
}
