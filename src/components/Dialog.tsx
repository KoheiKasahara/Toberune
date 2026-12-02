import { useEffect, useId, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { describeError } from '../resident/launch'

interface Props {
  title: string
  children: ReactNode
  onClose(): void
  onSubmit(): Promise<void>
  action?: string
  extra?: ReactNode
}

export function Dialog({ title, children, onClose, onSubmit, action = '保存', extra }: Props) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const locked = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    const element = ref.current!
    element.showModal()
    return () => element.close()
  }, [])
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (locked.current) return
    locked.current = true
    setBusy(true)
    setError('')
    try {
      await onSubmit()
      onClose()
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      locked.current = false
      setBusy(false)
    }
  }
  return <dialog ref={ref} className="manager-dialog" aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); if (!busy) onClose() }}>
    <form onSubmit={submit}>
      <h2 id={titleId}>{title}</h2>
      <fieldset disabled={busy}>{children}</fieldset>
      {error && <p role="alert" className="form-error">{error}</p>}
      <div className="actions">
        {extra}<span className="spacer" />
        <button type="button" onClick={onClose} disabled={busy}>キャンセル</button>
        <button type="submit" className="primary" disabled={busy}>{action}</button>
      </div>
    </form>
  </dialog>
}
