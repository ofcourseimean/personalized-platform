import { DatabaseSync, backup } from 'node:sqlite'
import {
  openSync,
  closeSync,
  existsSync,
  mkdirSync,
  chmodSync,
  unlinkSync,
} from 'node:fs'
import { resolve, join, dirname } from 'node:path'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import { hubCapacity } from './store.mjs'

export function inspectHub(file) {
  const db = new DatabaseSync(resolve(file), { readOnly: true })
  try {
    if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok')
      throw Error('数据库完整性检查失败。')
    const meta = Object.fromEntries(db.prepare("SELECT key,value FROM meta WHERE key IN ('space','owner')").all().map(row => [row.key, row.value]))
    if (!/^[a-f0-9-]{36}$/.test(meta.space) || !/^[a-f0-9]{64}$/.test(meta.owner)) throw Error('不是已初始化的一隅中枢。')
    const { operations, first, last } = db.prepare('SELECT count(*) AS operations, min(seq) AS first, coalesce(max(seq),0) AS last FROM operations').get()
    if (operations !== last || (operations && first !== 1) || db.prepare('SELECT 1 FROM operations LEFT JOIN devices ON operations.device=devices.id WHERE devices.id IS NULL LIMIT 1').get()) {
      throw Error('同步历史不连续或缺少设备身份；无法确认备份可恢复。')
    }
    return {
      devices: db.prepare('SELECT count(*) AS n FROM devices WHERE revoked=0').get().n,
      operations,
      capacity: hubCapacity(db, operations),
      pendingTransfers: db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='link_files'").get()
        ? db.prepare(`SELECT count(*) AS n FROM link_files f
          JOIN devices sender ON sender.id=f.sender JOIN devices recipient ON recipient.id=f.recipient
          WHERE f.closed=0 AND f.expiry>? AND sender.revoked=0 AND recipient.revoked=0`).get(Date.now()).n
        : 0,
    }
  } finally {
    db.close()
  }
}
export async function backupHub(data, destination) {
  const source = join(resolve(data), 'hub.sqlite'),
    target = resolve(destination)
  inspectHub(source)
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
  // Reserve exactly this new file; never overwrite an older backup or live DB.
  closeSync(openSync(target, 'wx', 0o600))
  const db = new DatabaseSync(source, { readOnly: true })
  try {
    await backup(db, target)
    return inspectHub(target)
  } catch (error) {
    unlinkSync(target)
    throw error
  } finally {
    db.close()
  }
}
export function restoreHub(source, destination) {
  inspectHub(source)
  const directory = resolve(destination)
  if (existsSync(directory)) throw Error('恢复只允许新目录；不会覆盖已有中枢。')
  mkdirSync(directory, { mode: 0o700 })
  const target = join(directory, 'hub.sqlite')
  const db = new DatabaseSync(resolve(source), { readOnly: true })
  try {
    // Include committed WAL pages if the input is itself an active database.
    db.prepare('VACUUM INTO ?').run(target)
  } finally { db.close() }
  chmodSync(target, 0o600)
  return inspectHub(target)
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      data: { type: 'string' },
      file: { type: 'string' },
      to: { type: 'string' },
    },
  })
  try {
    let result
    if (positionals[0] === 'backup' && values.data && values.to)
      result = await backupHub(values.data, values.to)
    else if (positionals[0] === 'restore' && values.file && values.to)
      result = restoreHub(values.file, values.to)
    else if (positionals[0] === 'inspect' && values.file) result = inspectHub(values.file)
    else
      throw Error(
        '用法：maintenance.mjs backup --data 原目录 --to 新备份文件；restore --file 备份 --to 新目录；inspect --file 文件',
      )
    console.log(`检查通过。${result.devices} 台有效设备，${result.operations}/${result.capacity.operationLimit} 条密文操作，数据库 ${result.capacity.bytes}/${result.capacity.byteLimit} 字节。`)
    if (result.capacity.full) console.log('中枢达到同步容量上限。')
    console.log(`记录中的在途文件：${result.pendingTransfers} 笔。SQLite 备份不含临时分片。请在迁移前收完，恢复后由原设备重发仍需接收的文件。`)
  } catch (error) {
    console.error(error instanceof Error ? error.message : '维护未完成。')
    process.exitCode = 1
  }
}
