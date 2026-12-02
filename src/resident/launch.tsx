import { useEffect, useId, useRef, useState } from 'react'
import type { Item, LauncherApi, LaunchResult } from '../api/types'

export function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

interface LaunchCallbacks {
  onSuccess(item: Item, result: Exclude<LaunchResult, 'confirmationRequired'>): void
  onError(message: string): void
}

/** The adapter checks the stored item and decides whether confirmation is needed. */
export function useLaunchItem(api: LauncherApi, { onSuccess, onError }: LaunchCallbacks) {
  const locked = useRef(false)
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState<Item | null>(null)

  async function execute(item: Item, confirmed: boolean) {
    if (locked.current) return
    locked.current = true
    setBusy(true)
    try {
      if (confirmed) {
        const stored = await api.getItem(item.id)
        if (stored.target !== item.target || stored.kind !== item.kind ||
            JSON.stringify(stored.args) !== JSON.stringify(item.args)) {
          setPending(stored)
          return
        }
      }
      const result = confirmed
        ? await api.launchItem(item.id, true, { target: item.target, kind: item.kind, args: [...item.args] })
        : await api.launchItem(item.id)
      if (result === 'confirmationRequired') {
        setPending(await api.getItem(item.id))
      } else {
        setPending(null)
        onSuccess(item, result)
      }
    } catch (error) {
      setPending(null)
      onError(describeError(error))
    } finally {
      locked.current = false
      setBusy(false)
    }
  }

  return {
    busy,
    pending,
    request(item: Item) {
      if (!pending) void execute(item, false)
    },
    confirm() {
      if (pending) void execute(pending, true)
    },
    cancel() {
      if (!locked.current) setPending(null)
    },
  }
}

export function LaunchConfirmation({ launch }: { launch: ReturnType<typeof useLaunchItem> }) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const { pending, busy, cancel, confirm } = launch

  useEffect(() => {
    const dialog = dialogRef.current
    if (!pending || !dialog) return
    dialog.showModal()
    return () => { dialog.close() }
  }, [pending])

  if (!pending) return null

  return (
    <dialog ref={dialogRef} className="resident-confirm" aria-labelledby={titleId}
      onKeyDown={event => event.stopPropagation()}
      onCancel={(event) => { event.preventDefault(); cancel() }}>
      <h2 id={titleId}>起動の確認</h2>
      <p>対象を確認してから起動してください。</p>
      <strong>{pending.name}</strong>
      <code>{pending.target}</code>
      {pending.args.length > 0 && <dl><dt>引数</dt><dd><code>{JSON.stringify(pending.args)}</code></dd></dl>}
      <div className="resident-actions">
        <button type="button" autoFocus disabled={busy} onClick={cancel}>キャンセル</button>
        <button type="button" disabled={busy} onClick={confirm}>起動する</button>
      </div>
    </dialog>
  )
}
