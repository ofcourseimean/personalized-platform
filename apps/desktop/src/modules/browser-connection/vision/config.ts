// Local preferences only. The native credential store binds keys to an exact endpoint.
export const endpoints = {
  DeepSeek:'https://api.deepseek.com/chat/completions',
  local:'http://127.0.0.1:1234/v1/chat/completions',
  OpenAI:'https://api.openai.com/v1/chat/completions',
  DashScope:'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
  OpenRouter:'https://openrouter.ai/api/v1/chat/completions',
}
export function visionChatService(endpoint: string) {
  return endpoint === endpoints.DeepSeek ? 'deepseek' : endpoint === endpoints.OpenAI ? 'openai' : undefined
}
export type VisionMode = 'off'|'local'|'model'
export type VisionConfig = {mode:VisionMode; endpoint:string; model:string; learn:boolean;reuseCompanionKey?:boolean}
export const defaultConfig:VisionConfig={mode:'off',endpoint:endpoints.DeepSeek,model:'deepseek-flash',learn:false,reuseCompanionKey:false}
const key='yiyu.browser.visual.v1'
export function isLocal(endpoint:string) {
  const port=/^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):([1-9]\d{0,4})\/v1\/chat\/completions$/.exec(endpoint)?.[1]
  return !!port && Number(port)<=65535
}
export function validEndpoint(endpoint:string) {
  return isLocal(endpoint)||Object.values(endpoints).includes(endpoint)
}
export function validConfig(config:VisionConfig) {
  return (!config.reuseCompanionKey||config.reuseCompanionKey===true&&!!visionChatService(config.endpoint))
    && validEndpoint(config.endpoint) && ['off','local','model'].includes(config.mode)
    && typeof config.learn==='boolean' && typeof config.model==='string'
    && (config.model==='' && config.mode!=='model'||/^[\w/.:-]{1,120}$/.test(config.model))
}
export function loadVision():VisionConfig {
  try {
    const stored=JSON.parse(localStorage.getItem(key)??'null')
    if(stored && validConfig(stored))return stored
  } catch { /* inaccessible storage keeps optional features off */ }
  return {...defaultConfig}
}
export function saveVision(config:VisionConfig) {
  if(!validConfig(config))throw Error('检查模型 ID 和完整接口地址')
  localStorage.setItem(key,JSON.stringify(config))
}
