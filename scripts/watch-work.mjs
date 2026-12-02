import { execFile, spawn } from 'node:child_process'
import { createWriteStream, mkdtempSync, openSync } from 'node:fs'
import { constants, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const usage = '用法  node scripts/watch-work.mjs [--interval 秒] [--quiet 秒] [--log 新文件] -- 程序 参数…'
const windowsSample = String.raw`
Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,KernelModeTime,UserModeTime | ForEach-Object {
  '{0} {1} {2}' -f $_.ProcessId, $_.ParentProcessId, ([long]$_.KernelModeTime + [long]$_.UserModeTime)
}`

function options(args) {
  if (args[0] === '--' && ['--', '--interval', '--quiet', '--log'].includes(args[1])) args = args.slice(1)
  const split = args.indexOf('--')
  if (split < 0 || split === args.length - 1 || split % 2) throw new Error(usage)
  const settings = { interval: 30, quiet: 120 }
  for (let index = 0; index < split; index += 2) {
    const flag = args[index], value = args[index + 1]
    if (flag === '--log' && value) settings.log = resolve(value)
    else if (['--interval', '--quiet'].includes(flag) && /^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= 86_400) {
      settings[flag.slice(2)] = Number(value)
    } else throw new Error(`参数无效 ${flag}\n${usage}`)
  }
  return { ...settings, command: args[split + 1], args: args.slice(split + 2) }
}

function cpuTime(value) {
  const [clock, days] = value.includes('-') ? value.split('-').reverse() : [value, '0']
  return Number(days) * 86_400 + clock.split(':').reduce((sum, part) => sum * 60 + Number(part), 0)
}

async function processSample(root) {
  const windows = process.platform === 'win32'
  const output = windows
    ? await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', windowsSample], { timeout: 8_000, windowsHide: true })
    : await exec('ps', ['-e', '-o', 'pid=,ppid=,time='], { timeout: 4_000 })
  const byParent = new Map()
  const processes = new Map()
  for (const line of output.stdout.trim().split(/\r?\n/)) {
    const [pid, parent, time] = line.trim().split(/\s+/)
    if (!/^\d+$/.test(pid) || !time) continue
    const seconds = windows ? Number(time) / 10_000_000 : cpuTime(time)
    if (!Number.isFinite(seconds)) continue
    processes.set(Number(pid), seconds)
    const children = byParent.get(Number(parent)) ?? []
    children.push(Number(pid))
    byParent.set(Number(parent), children)
  }
  if (!processes.has(root)) return undefined
  const sample = new Map()
  const pending = [root]
  while (pending.length) {
    const pid = pending.pop()
    if (sample.has(pid)) continue
    sample.set(pid, processes.get(pid))
    pending.push(...(byParent.get(pid) ?? []))
  }
  return sample
}

function report(message) {
  process.stderr.write(`[进度 ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}] ${message}\n`)
}

async function monitor(settings) {
  const logPath = settings.log ?? join(mkdtempSync(join(tmpdir(), 'yiyu-work-')), 'output.log')
  const log = createWriteStream(logPath, { fd: openSync(logPath, 'wx', 0o600) })
  log.on('error', error => report(`日志写入失败 ${error.code ?? error.message}`))
  const child = spawn(settings.command, settings.args, { stdio: ['inherit', 'pipe', 'pipe'] })
  const start = performance.now()
  let lastOutput = start, lastProgress = start
  let sample, polling = false, closed = false, startFailed = false
  for (const [input, output] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) {
    input.on('data', () => { lastProgress = lastOutput = performance.now() })
    input.pipe(output, { end: false })
    input.pipe(log, { end: false })
  }
  const seconds = ms => Math.floor(ms / 1_000)
  report(`启动 PID ${child.pid ?? '待确认'}，日志位于 ${logPath}`)
  const tick = async (announce = true) => {
    if (polling || closed || !child.pid) return
    polling = true
    let current
    try { current = await processSample(child.pid) } catch { /* The log still provides a progress signal. */ }
    polling = false
    if (closed) return
    const now = performance.now()
    const cpu = current && sample && [...current].some(([pid, time]) => time > (sample.get(pid) ?? 0))
    if (cpu) lastProgress = now
    sample = current
    if (!announce) return
    const silence = seconds(now - lastOutput), idle = seconds(now - lastProgress)
    const condition = idle >= settings.quiet
      ? `长时间未观察到进展${current ? '，CPU 未增加' : '，CPU 状态不可见'}`
      : cpu ? '检测到子进程仍在工作' : '正在运行，等待下一次进展'
    report(`${condition}。累计 ${seconds(now - start)} 秒，日志静默 ${silence} 秒`)
  }
  void tick(false)
  const timer = setInterval(tick, settings.interval * 1_000)
  child.on('error', error => { startFailed = true; report(`命令启动失败 ${error.code ?? error.message}`) })
  child.on('close', (code, signal) => {
    closed = true
    clearInterval(timer)
    log.end()
    process.exitCode = startFailed ? 127 : code ?? (signal && constants.signals[signal] ? 128 + constants.signals[signal] : 1)
    report(`命令已退出，退出码 ${process.exitCode}。耗时 ${seconds(performance.now() - start)} 秒`)
  })
}

const args = process.argv.slice(2)
if (args.length === 1 && ['--help', '-h'].includes(args[0])) console.log(usage)
else {
  try { await monitor(options(args)) } catch (error) {
    report(error.message)
    process.exitCode = 2
  }
}
