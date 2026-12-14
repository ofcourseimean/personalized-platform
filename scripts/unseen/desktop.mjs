import { execFileSync } from 'node:child_process'

const args=process.argv.slice(2).filter(v=>v!=='--')
const seed=args.length?Number(args[0]):3293585080
if(args.length>1||!Number.isSafeInteger(seed)||seed<0||seed>=2**32)throw Error('Expected one uint32 seed')
console.log('Desktop agent / isolated Chromium / simulated models and approvals / seed',seed)
const cli=['--filter','@yiyu/desktop','exec','vitest','run','tests/unseen-agent.test.mjs','--pool=threads','--maxWorkers=1']
const windows=process.platform==='win32'
execFileSync(windows?process.env.ComSpec??'cmd.exe':'pnpm',windows?['/d','/s','/c','pnpm.cmd',...cli]:cli,{
  stdio:'inherit',env:{...process.env,YIYU_AGENT_FIXTURE:'yes',YIYU_AGENT_SEED:String(seed)},
})
