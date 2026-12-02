import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../api'
import { Dialog } from './Dialog'

/** The native host can release a clean hidden WebView. An open editor keeps its live draft. */
export function MainDraftGuard({ editing, onError }: { editing: boolean; onError(cause: unknown): void }) {
  const [confirmExit, setConfirmExit] = useState(false)
  const writes = useRef(Promise.resolve())
  const setEditing = useCallback((active: boolean) => {
    const next = writes.current.then(() => api.setMainEditing(active))
    writes.current = next.catch(() => {})
    return next
  }, [])
  useEffect(() => {
    if (api.mode !== 'desktop') return
    let alive = true
    let remove: (() => void) | undefined
    void api.onMainCloseRequested(() => { if (alive) setConfirmExit(true) })
      .then(unsubscribe => { if (alive) remove = unsubscribe; else unsubscribe() }).catch(onError)
    return () => { alive = false; remove?.() }
  }, [onError])
  useEffect(() => {
    if (api.mode !== 'desktop') return
    void setEditing(editing).catch(onError)
    return () => { if (editing) void setEditing(false).catch(onError) }
  }, [editing, setEditing, onError])
  if (!confirmExit) return null
  return <Dialog title="編集を終了" action="破棄して終了" onClose={() => setConfirmExit(false)}
    onSubmit={async () => {
      await setEditing(false)
      try { await api.exitApp() }
      catch (error) {
        await setEditing(editing)
        throw error
      }
    }}><p>編集中の内容を破棄して Toberune を終了しますか？</p></Dialog>
}
