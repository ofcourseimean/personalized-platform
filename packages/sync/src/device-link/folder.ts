import { FILE_LIMIT, validFileName } from './protocol'

const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let crc = index
  for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0)
  return crc
})
async function checksum(file: File) {
  let crc = 0xffffffff
  const reader = file.stream().getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return (crc ^ 0xffffffff) >>> 0
      for (const byte of value) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255]
    }
  } finally { reader.releaseLock() }
}

function zipHeader(length: number, signature: number) {
  const buffer = new ArrayBuffer(length)
  const view = new DataView(buffer)
  view.setUint32(0, signature, true)
  return { buffer, view }
}

export async function linkFolderArchive(files: readonly File[]): Promise<File> {
  if (!files.length || files.length > 1000) throw Error('文件夹最多可包含 1000 个文件。')
  const entries = new Set<string>()
  const first = files[0].webkitRelativePath.split('/')[0]
  const name = `${first}.zip`
  if (!validFileName(name)) throw Error('请为文件夹使用系统兼容的名称。')
  const encoder = new TextEncoder()
  const indexed = files.map(file => {
    const path = file.webkitRelativePath.split('/')
    const safePath = path.join('/')
    const bytes = encoder.encode(safePath)
    if (path.length < 2 || path[0] !== first || !path.every(validFileName) || bytes.length > 1024 || entries.has(safePath.toLowerCase())) throw Error('文件夹内包含重复或无法安全打包的路径。')
    entries.add(safePath.toLowerCase())
    return { file, bytes }
  })
  const size = indexed.reduce((sum, entry) => sum + entry.file.size + entry.bytes.length * 2 + 76, 22)
  if (size > FILE_LIMIT) throw Error('文件夹打包后不能超过 64 MiB。')
  const locals: BlobPart[] = [], central: BlobPart[] = []
  let offset = 0
  for (const { file, bytes } of indexed) {
    const crc = await checksum(file)
    const local = zipHeader(30, 0x04034b50)
    local.view.setUint16(4, 20, true)
    local.view.setUint16(6, 0x800, true)
    local.view.setUint16(12, 33, true)
    local.view.setUint32(14, crc, true)
    local.view.setUint32(18, file.size, true)
    local.view.setUint32(22, file.size, true)
    local.view.setUint16(26, bytes.length, true)
    locals.push(local.buffer, bytes, file)
    const directory = zipHeader(46, 0x02014b50)
    directory.view.setUint16(4, 20, true)
    directory.view.setUint16(6, 20, true)
    directory.view.setUint16(8, 0x800, true)
    directory.view.setUint16(14, 33, true)
    directory.view.setUint32(16, crc, true)
    directory.view.setUint32(20, file.size, true)
    directory.view.setUint32(24, file.size, true)
    directory.view.setUint16(28, bytes.length, true)
    directory.view.setUint32(42, offset, true)
    central.push(directory.buffer, bytes)
    offset += 30 + bytes.length + file.size
  }
  const end = zipHeader(22, 0x06054b50)
  end.view.setUint16(8, indexed.length, true)
  end.view.setUint16(10, indexed.length, true)
  end.view.setUint32(12, size - offset - 22, true)
  end.view.setUint32(16, offset, true)
  return new File([...locals, ...central, end.buffer], name, { type: 'application/zip' })
}
