export interface LinkVault {
  get<T>(key: string): Promise<T | undefined>
  set(key: string, value: unknown): Promise<void>
  setAll(values: Record<string, unknown>): Promise<void>
  change<T>(key: string, update: (old: T | undefined) => T | undefined): Promise<T | undefined>
  entries<T>(prefix: string): Promise<T[]>
  entriesWithKeys?<T>(prefix: string): Promise<[string, T][]>
}

export async function openLinkVault(scope: string): Promise<LinkVault> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('yiyu-device-link-v1', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('data')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  const path = (key: string) => `${scope}/${key}`
  function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore, done: (value: T) => void) => void) {
    return new Promise<T>((resolve, reject) => {
      const transaction = db.transaction('data', mode)
      let value: T
      transaction.oncomplete = () => resolve(value)
      transaction.onabort = () => reject(transaction.error ?? Error('本机联动存储写入中断。'))
      try { work(transaction.objectStore('data'), result => { value = result }) }
      catch (error) { transaction.abort(); reject(error) }
    })
  }
  return {
    get: <T>(key: string) => run<T | undefined>('readonly', (store, done) => {
      const request = store.get(path(key))
      request.onsuccess = () => done(request.result)
    }),
    set: (key, value) => run<void>('readwrite', store => {
      if (value === undefined) store.delete(path(key))
      else store.put(value, path(key))
    }),
    setAll: values => run<void>('readwrite', store => {
      for (const [key, value] of Object.entries(values)) {
        if (value === undefined) store.delete(path(key))
        else store.put(value, path(key))
      }
    }),
    change: <T>(key: string, update: (old: T | undefined) => T | undefined) => run<T | undefined>('readwrite', (store, done) => {
      const request = store.get(path(key))
      request.onsuccess = () => {
        const old = request.result as T | undefined
        const next = update(old)
        if (next === undefined) store.delete(path(key))
        else if (next !== old) store.put(next, path(key))
        done(next)
      }
    }),
    entries: <T>(prefix: string) => run<T[]>('readonly', (store, done) => {
      const start = path(prefix)
      const request = store.getAll(IDBKeyRange.bound(start, `${start}\uffff`))
      request.onsuccess = () => done(request.result)
    }),
    entriesWithKeys: <T>(prefix: string) => run<[string, T][]>('readonly', (store, done) => {
      const start = path(prefix), entries: [string, T][] = []
      const request = store.openCursor(IDBKeyRange.bound(start, `${start}\uffff`))
      request.onsuccess = () => {
        const cursor = request.result
        if (!cursor) { done(entries); return }
        entries.push([String(cursor.key).slice(scope.length + 1), cursor.value])
        cursor.continue()
      }
    }),
  }
}
