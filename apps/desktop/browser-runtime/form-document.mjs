export const maxDocumentSize = 4 * 1024 * 1024
export const maxDocumentBase64 = Math.ceil(maxDocumentSize / 3) * 4

export function hasControlCharacters(value) {
  for (const character of value) {
    if (character < ' ' && character !== '\t' && character !== '\n' && character !== '\r') return true
    if (character >= '\u007f' && character <= '\u009f') return true
  }
  return false
}

const documents = {
  pdf: ['application/pdf'],
  txt: ['text/plain'],
  docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'word/document.xml'],
  xlsx: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xl/workbook.xml'],
  pptx: ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'ppt/presentation.xml'],
}

function officeDocument(bytes, required) {
  if (bytes.length < 22 || bytes.readUInt32LE(0) !== 0x04034b50) return false
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  if (end < 0 || end + 22 > bytes.length || end + 22 + bytes.readUInt16LE(end + 20) !== bytes.length) return false
  if (bytes.readUInt32LE(end + 4) !== 0) return false
  const count = bytes.readUInt16LE(end + 10), size = bytes.readUInt32LE(end + 12), offset = bytes.readUInt32LE(end + 16)
  if (!count || count > 4096 || offset + size !== end) return false
  let cursor = offset, expanded = 0
  const entries = new Set()
  for (let index = 0; index < count; index++) {
    if (cursor + 46 > end || bytes.readUInt32LE(cursor) !== 0x02014b50 || bytes.readUInt16LE(cursor + 8) & 1) return false
    const nameSize = bytes.readUInt16LE(cursor + 28), next = cursor + 46 + nameSize + bytes.readUInt16LE(cursor + 30) + bytes.readUInt16LE(cursor + 32)
    const name = bytes.toString('utf8', cursor + 46, cursor + 46 + nameSize)
    expanded += bytes.readUInt32LE(cursor + 24)
    if (next > end || expanded > 32 * 1024 * 1024 || entries.has(name) || !name
      || /(?:^[/\\]|(?:^|\/)\.\.(?:\/|$)|\\|:|(?:^|\/)(?:embeddings|activex|vbaproject[^/]*)(?:\/|$))/i.test(name)) return false
    entries.add(name)
    cursor = next
  }
  return cursor === end && ['[Content_Types].xml', '_rels/.rels', required].every(name => entries.has(name))
}

export function prepareDocument(file) {
  const fail = () => { throw new Error('BROWSER_ARGUMENT') }
  if (typeof file?.name !== 'string' || !/^[\p{L}\p{N}][\p{L}\p{N} ._()-]{0,95}$/u.test(file.name)
    || typeof file.base64 !== 'string' || file.base64.length > maxDocumentBase64 || !file.base64) return fail()
  const extension = file.name.split('.').at(-1).toLowerCase()
  if (!Object.hasOwn(documents, extension) || !file.name.includes('.')) return fail()
  const bytes = Buffer.from(file.base64, 'base64')
  if (!bytes.length || bytes.length > maxDocumentSize || bytes.toString('base64') !== file.base64) return fail()
  const [mime, required] = documents[extension]
  if (extension === 'pdf' && (!bytes.subarray(0, 5).equals(Buffer.from('%PDF-')) || !bytes.subarray(-2048).includes(Buffer.from('%%EOF')))) return fail()
  if (extension === 'txt') {
    let value
    try { value = new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { return fail() }
    if (hasControlCharacters(value)) return fail()
  }
  if (required && !officeDocument(bytes, required)) return fail()
  return { name: file.name, base64: file.base64, mime }
}
