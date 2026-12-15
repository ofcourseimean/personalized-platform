// A deterministic regression benchmark, not an estimate of live model accuracy.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const groups = {
  '新请求与模型判断': ['companion/agent/modelEntry','companion/agent/transferScope'],
  '持久化与业务查询': ['state/chapterWrites', 'companion/agent/planningQueries','companion/agent/intentPlan'],
  '记忆与复用': ['operation-memory/automaticLearning'],
  '任务执行': ['companion/tasks/AgentTaskRuntime', 'companion/agent/taskPlan','companion/agent/taskReplan','companion/tasks/resultDelivery'],
  '浏览器': ['browser-connection/managed/browserJourneyConversation','browser-connection/taskGoal','browser-connection/semanticSiteRouting','browser-connection/recovery'],
  '窗口操作': ['computer-takeover/runner','computer-takeover/useTakeover'],
  '同步与设备联动': ['device-sync/sync','companion/agent/deviceLinkTools'],
}
const folder = mkdtempSync(join(tmpdir(), 'yiyu-benchmark-'))
try {
  const report = join(folder,'vitest.json')
  const args = ['run','--pool=threads','--maxWorkers=2','--reporter=json','--outputFile='+report,...Object.values(groups).flat().map(file=>file+'.test.')]
  const run = spawnSync(process.execPath,[fileURLToPath(new URL('../apps/desktop/node_modules/vitest/vitest.mjs',import.meta.url)), ...args],{
    cwd:fileURLToPath(new URL('../apps/desktop/',import.meta.url)),stdio:'inherit',
  })
  if (run.error) throw run.error
  if (run.status!==0) process.exitCode=1
  const {testResults}=JSON.parse(readFileSync(report,'utf8'))
  for (const [label,files] of Object.entries(groups)) {
    const results=files.flatMap(file=>{
      const rows=testResults.filter(row=>row.name.replaceAll('\\','/').endsWith('/'+file+'.test.ts') || row.name.replaceAll('\\','/').endsWith('/'+file+'.test.tsx'))
      if (rows.length!==1 || !rows[0].assertionResults.length) throw new Error('缺失或重复的基准用例文件 '+file)
      return rows[0].assertionResults
    })
    const failed=results.filter(test=>test.status!=='passed')
    const ms=results.reduce((sum,test)=>sum+(test.duration??0),0)
    console.log(label, (results.length-failed.length)+'/'+results.length, Math.round(ms)+' ms')
    for (const test of failed) {
      process.exitCode=1
      console.error(test.status,test.fullName,...(test.failureMessages??[]))
    }
  }
} finally { rmSync(folder,{recursive:true,force:true}) }
