// Only collect commits initiated synchronously by this dispatch. Concurrent
// async turns must never borrow another tool's receipt.
let collecting: Array<Promise<boolean>> | undefined
export function trackLibraryWrite(receipt: Promise<boolean>) {
  collecting?.push(receipt)
  return receipt
}
export async function withWriteReceipts<T>(execute: () => T | Promise<T>): Promise<T> {
  const parent = collecting
  const receipts: Array<Promise<boolean>> = []
  collecting = receipts
  let result: T | Promise<T>
  try { result = execute() } finally { collecting = parent }
  const value = await result
  if (receipts.length && !(await Promise.all(receipts)).every(Boolean)) {
    throw new Error('资料库没有确认保存成功。请先核对当前内容，避免重复写入。')
  }
  return value
}
