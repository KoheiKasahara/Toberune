import type { Unsubscribe } from './types'

export type MockStorage = Pick<Storage, 'getItem' | 'setItem'>

export function persistentValue<T>(key: string, storage: MockStorage | undefined, initial: () => T, decode: (value: unknown) => T) {
  const events = typeof window === 'undefined' ? new EventTarget() : window
  let cachedRaw: string | null | undefined
  let cachedValue: T
  function read(): T {
    let raw: string | null
    try { raw = (storage ?? window.localStorage).getItem(key) }
    catch { throw new Error('ブラウザのローカルストレージを読み込めません。') }
    if (raw === cachedRaw) return cachedValue
    try { cachedValue = raw === null ? initial() : decode(JSON.parse(raw)) }
    catch { throw new Error('保存したブラウザモックのデータを読み込めません。') }
    cachedRaw = raw
    return cachedValue
  }
  async function change<R>(edit: (draft: T) => R): Promise<R> {
    const commit = () => {
      const draft = structuredClone(read())
      const result = edit(draft)
      const serialized = JSON.stringify(draft)
      try { (storage ?? window.localStorage).setItem(key, serialized) }
      catch { throw new Error('ブラウザモックの変更を保存できません。保存領域とブラウザの設定を確認してください。') }
      cachedRaw = serialized
      cachedValue = draft
      events.dispatchEvent(new Event(key))
      return structuredClone(result)
    }
    // Each same-origin tab reads the latest state inside the write lock.
    const locks = typeof window === 'undefined' ? undefined : window.navigator?.locks
    if (locks && !storage) return locks.request(key, commit)
    return commit()
  }
  function subscribe(handler: () => void): Unsubscribe {
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === key) handler()
    }
    events.addEventListener(key, handler)
    if (typeof window !== 'undefined') window.addEventListener('storage', onStorage)
    return () => {
      events.removeEventListener(key, handler)
      if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage)
    }
  }
  return { read, change, subscribe }
}
