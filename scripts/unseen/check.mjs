import assert from 'node:assert/strict'
import { benchmarkProvider } from './provider.mjs'
import { createSites } from './sites.mjs'
for(let seed=0;seed<100;seed++){
  const {tasks}=createSites(seed)
  assert.equal(new Set(tasks.map(task=>task.origin)).size,10)
  assert.deepEqual(tasks.map(t=>t.goal),createSites(seed).tasks.map(t=>t.goal))
  for(const task of tasks){
    assert.equal(task.assess(task.expected.join(' ')||'未公布'),'success')
    assert.notEqual(task.assess(''),'success')
    assert.equal(task.assess('答案是 547823 人'),'wrong')
  }
}
const env={YIYU_EVAL_MODEL:'test',YIYU_EVAL_SERVICE:'deepseek',YIYU_EVAL_DEEPSEEK_KEY:'synthetic'}
assert.throws(()=>benchmarkProvider('rules',env))
assert.throws(()=>benchmarkProvider('rules',{YIYU_EVAL_MODEL:'test',YIYU_EVAL_URL:'https://example.org'}))
for(const service of ['deepseek','openai','local']){
  const calls={modelCalls:0}
  const decide=benchmarkProvider('rules',{...env,YIYU_EVAL_SERVICE:service,YIYU_EVAL_OPENAI_KEY:'different',YIYU_EVAL_ALLOW_PAID:'yes'},async(url,options)=>{
    assert.equal(options.redirect,'error')
    assert.equal(options.headers.Authorization,service==='local'?undefined:service==='deepseek'?'Bearer synthetic':'Bearer different')
    assert.ok(url.startsWith(service==='local'?'http://127.0.0.1:':'https://api.'+service+'.com/'))
    const body=JSON.parse(options.body)
    assert.equal(body.messages[1].content[1].image_url.url,'data:image/png;base64,fixture')
    return {ok:true,json:async()=>({choices:[{message:{content:'{"op":"finish","answer":"ok"}'}}]})}
  })
  assert.equal((await decide({goal:'synthetic',image:{base64:'fixture'}},undefined,calls)).decision.answer,'ok')
  assert.equal(calls.modelCalls,1)
}
console.log('100 seeded site/score checks and three isolated provider contract checks passed')
