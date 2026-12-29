import { useEffect, useId, useRef, useState } from 'react'
import { hasPlaceholders, expandTemplate, extractPlaceholders } from '../api/model'
import type { Item, LauncherApi, LaunchResult, LaunchGroupEntry } from '../api/types'

export function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export async function copyToClipboard(text: string): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return
    } catch {
      // Fallback below when clipboard permission is unavailable.
    }
  }
  if (typeof document !== 'undefined') {
    const area = document.createElement('textarea')
    area.value = text
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    document.execCommand('copy')
    area.remove()
  }
}

interface LaunchCallbacks {
  onSuccess(item: Item, result: Exclude<LaunchResult, 'confirmationRequired'>, detail?: string): void
  onError(message: string): void
}

/** The adapter checks the stored item and decides whether confirmation is needed. */
export function useLaunchItem(api: LauncherApi, { onSuccess, onError }: LaunchCallbacks) {
  const locked = useRef(false)
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState<Item | null>(null)
  const [templatePending, setTemplatePending] = useState<{ item: Item; placeholders: string[] } | null>(null)

  async function executeExpanded(item: Item, values: string[]) {
    if (locked.current) return
    locked.current = true
    setBusy(true)
    try {
      const expanded = expandTemplate(item.target, values, item.kind === 'web' || item.kind === 'uri')
      if (item.kind === 'snippet') {
        await copyToClipboard(expanded)
        await api.recordItemUsage(item.id).catch(() => undefined)
        setTemplatePending(null)
        onSuccess(item, 'opened', `${item.name} をクリップボードにコピーしました。`)
        return
      }
      const result = await api.launchExpanded(item.id, expanded, item.kind, item.args)
      setTemplatePending(null)
      if (result !== 'confirmationRequired') {
        onSuccess({ ...item, target: expanded }, result)
      }
    } catch (error) {
      setTemplatePending(null)
      onError(describeError(error))
    } finally {
      locked.current = false
      setBusy(false)
    }
  }

  async function execute(item: Item, confirmed: boolean) {
    if (locked.current) return
    const placeholders = extractPlaceholders(item.target)
    if (!confirmed && placeholders.length > 0) {
      setTemplatePending({ item, placeholders })
      return
    }
    if (item.kind === 'snippet') {
      locked.current = true
      setBusy(true)
      try {
        await copyToClipboard(item.target)
        await api.recordItemUsage(item.id).catch(() => undefined)
        onSuccess(item, 'opened', `${item.name} をクリップボードにコピーしました。`)
      } catch (error) {
        onError(describeError(error))
      } finally {
        locked.current = false
        setBusy(false)
      }
      return
    }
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
    templatePending,
    request(item: Item) {
      if (!pending && !templatePending) void execute(item, false)
    },
    requestExpanded(item: Item, values: string[]) {
      if (!pending && !templatePending) void executeExpanded(item, values)
    },
    submitTemplate(values: string[]) {
      if (templatePending) void executeExpanded(templatePending.item, values)
    },
    confirm() {
      if (pending) void execute(pending, true)
    },
    cancel() {
      if (!locked.current) {
        setPending(null)
        setTemplatePending(null)
      }
    },
  }
}

export function LaunchConfirmation({ launch }: { launch: ReturnType<typeof useLaunchItem> }) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const { pending, templatePending, busy, cancel, confirm, submitTemplate } = launch
  const [values, setValues] = useState<string[]>([])

  useEffect(() => {
    if (templatePending) {
      setValues(templatePending.placeholders.map(() => ''))
    }
  }, [templatePending])

  useEffect(() => {
    const dialog = dialogRef.current
    if ((!pending && !templatePending) || !dialog) return
    dialog.showModal()
    return () => { dialog.close() }
  }, [pending, templatePending])

  if (templatePending) {
    const { item, placeholders } = templatePending
    const preview = expandTemplate(item.target, values, item.kind === 'web' || item.kind === 'uri')
    return (
      <dialog ref={dialogRef} className="resident-confirm" aria-labelledby={titleId}
        onKeyDown={event => event.stopPropagation()}
        onCancel={(event) => { event.preventDefault(); cancel() }}>
        <form onSubmit={event => { event.preventDefault(); submitTemplate(values) }}>
          <h2 id={titleId}>{item.name}</h2>
          <p>テンプレートの引数を入力してください。</p>
          {placeholders.map((placeholder, idx) => (
            <label key={placeholder} className="template-param-field">
              <span>{placeholder}</span>
              <input autoFocus={idx === 0} value={values[idx] ?? ''}
                onChange={e => {
                  const next = e.target.value
                  setValues(old => old.map((v, i) => i === idx ? next : v))
                }} />
            </label>
          ))}
          <code>{preview}</code>
          <div className="resident-actions">
            <button type="button" disabled={busy} onClick={cancel}>キャンセル</button>
            <button type="submit" disabled={busy}>{item.kind === 'snippet' ? 'コピーする' : '起動する'}</button>
          </div>
        </form>
      </dialog>
    )
  }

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

export interface GroupLaunchReport {
  succeeded: number
  skipped: number
  failed: { itemId: string; delayMs: number; name: string; reason: string }[]
}

/** Run every entry in a launch group sequentially, waiting delayMs before each step. */
export async function runLaunchGroup(
  api: LauncherApi,
  entries: { itemId: string; delayMs: number }[],
): Promise<GroupLaunchReport> {
  let succeeded = 0
  let skipped = 0
  const openedApps = new Set<string>()
  const failed: GroupLaunchReport['failed'] = []
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]
    if (i > 0 && entry.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, Math.min(entry.delayMs, 10000)))
    }
    let name = entry.itemId
    try {
      const item = await api.getItem(entry.itemId)
      name = item.name
      if (item.deletedAt != null) throw new Error('ゴミ箱にあります')
      if (hasPlaceholders(item.target)) throw new Error('引数を入力して個別に起動してください')
      if (item.kind === 'snippet') {
        await copyToClipboard(item.target)
        await api.recordItemUsage(item.id).catch(() => undefined)
        succeeded++
      } else {
        const appPath = item.kind === 'app' && !item.args.length ? item.target.replaceAll('/', '\\').toLowerCase() : ''
        if (appPath && (openedApps.has(appPath) || await api.appRunning(item.id))) {
          skipped++
          continue
        }
        const expected = { target: item.target, kind: item.kind, args: [...item.args] }
        const result = await api.launchItem(item.id, false, expected)
        if (result === 'confirmationRequired') {
          const details = [name, item.target, ...item.args].join('\n')
          if (!window.confirm('次の対象を起動しますか？\n' + details)) throw new Error('キャンセル')
          if (await api.launchItem(item.id, true, expected) === 'confirmationRequired')
            throw new Error('対象が変わりました。再確認してください')
        }
        if (appPath) openedApps.add(appPath)
        succeeded++
      }
    } catch (error) {
      failed.push({ ...entry, name, reason: describeError(error) })
    }
  }
  return { succeeded, skipped, failed }
}

export function groupMessage(name: string, report: GroupLaunchReport) {
  const skipped = report.skipped ? '（起動済み ' + report.skipped + ' 件）' : ''
  const failures = report.failed.length ? '（失敗 ' + report.failed.length + ' 件）' : ''
  return name + ' — ' + report.succeeded + ' 件を実行しました' + skipped + failures
}

// A retry never repeats successful launches. Cancellations stay cancelled.
export async function launchWithRetry(api: LauncherApi, entries: LaunchGroupEntry[]) {
  const report = await runLaunchGroup(api, entries)
  const retryable = report.failed.filter(failure => failure.reason !== 'キャンセル')
  if (!retryable.length) return report
  const details = retryable.map(failure => failure.name + ' — ' + failure.reason).join('\n')
  if (!window.confirm(details + '\n\n失敗した ' + retryable.length + ' 件だけ再実行しますか？')) return report
  const retry = await runLaunchGroup(api, retryable)
  return {
    succeeded: report.succeeded + retry.succeeded,
    skipped: report.skipped + retry.skipped,
    failed: [...report.failed.filter(failure => failure.reason === 'キャンセル'), ...retry.failed],
  }
}
