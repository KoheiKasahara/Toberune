import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { api } from '../api'
import type { BackupEntry, DuplicatePolicy } from '../api'
import { bookmarkFolderName, exportFileName, exportMessage, importMessage } from '../components/transfer'
import { describeError } from './launch'

const timeFormat = new Intl.DateTimeFormat('ja-JP', { dateStyle: 'medium', timeStyle: 'medium' })

function fileSize(bytes: number): string {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/**
 * Import, export and generations. Each action runs at once and does not wait
 * for the settings form's Save button. Files are chosen in the Windows dialog
 * (the browser preview uses a file input and a download instead).
 */
export function DataSettings({ disabled }: { disabled: boolean }) {
  const [duplicates, setDuplicates] = useState<DuplicatePolicy>('skip')
  const [backups, setBackups] = useState<BackupEntry[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<{ text: string; error: boolean } | null>(null)
  const [confirming, setConfirming] = useState<BackupEntry | null>(null)
  const running = useRef(false)

  useEffect(() => {
    let live = true
    api.listBackups().then(list => { if (live) setBackups(list) },
      error => { if (live) setStatus({ text: describeError(error), error: true }) })
    return () => { live = false }
  }, [])

  // The task starts synchronously inside the click, so the preview's file input may open.
  async function run(task: () => Promise<string | null>, refresh = false) {
    if (running.current) return
    running.current = true
    setBusy(true)
    setStatus(null)
    try {
      const text = await task()
      if (text) setStatus({ text, error: false })
    } catch (error) {
      setStatus({ text: describeError(error), error: true })
    } finally {
      if (refresh) {
        try { setBackups(await api.listBackups()) } catch { /* The status already reports the result. */ }
      }
      running.current = false
      setBusy(false)
    }
  }

  const importBookmarks = () => run(async () => {
    const result = await api.importBookmarks(duplicates, bookmarkFolderName())
    return result && importMessage(result)
  })
  const importData = () => run(async () => {
    const result = await api.importData(duplicates)
    return result && importMessage(result)
  })
  const exportAll = () => run(async () => {
    const result = await api.exportData(null, exportFileName())
    return result && exportMessage(result)
  })
  const backup = () => run(async () => {
    const entry = await api.createBackup()
    return `バックアップを作成しました（${timeFormat.format(entry.createdAt)}）。`
  }, true)
  const restore = (entry: BackupEntry) => run(async () => {
    setConfirming(null)
    await api.restoreBackup(entry.name)
    return `${timeFormat.format(entry.createdAt)} の状態に戻しました。置き換える前のデータは「復元前の退避」に保存しました。`
  }, true)

  function cancelOnEscape(event: KeyboardEvent) {
    if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
      event.preventDefault()
      setConfirming(null)
    }
  }

  return <fieldset className="resident-data" disabled={disabled || busy} aria-busy={busy}>
    <legend>データ</legend>
    <label className="resident-setting"><span>取り込み時に同じ URL があれば</span>
      <select value={duplicates} onChange={e => setDuplicates(e.target.value as DuplicatePolicy)}>
        <option value="skip">スキップ</option><option value="add">追加する</option>
      </select>
    </label>
    <div className="resident-setting"><span>ブラウザーのブックマーク（HTML）</span>
      <button type="button" aria-label="ブックマーク HTML を取り込む" onClick={() => void importBookmarks()}>取り込む…</button>
    </div>
    <div className="resident-setting"><span>Toberune 形式（JSON）</span>
      <div className="resident-inline-actions">
        <button type="button" aria-label="JSON を取り込む" onClick={() => void importData()}>取り込む…</button>
        <button type="button" aria-label="すべて JSON に書き出す" onClick={() => void exportAll()}>すべて書き出す…</button>
      </div>
    </div>
    <div className="resident-setting"><span>バックアップ（10 世代まで保存）</span>
      <button type="button" onClick={() => void backup()}>今すぐ作成</button>
    </div>
    {backups && backups.length > 0 && <ul className="resident-backups" aria-label="バックアップの世代">
      {backups.map(entry => {
        const time = timeFormat.format(entry.createdAt)
        return <li key={entry.name} onKeyDown={confirming?.name === entry.name ? cancelOnEscape : undefined}>
          <span>{time}{entry.kind === 'beforeRestore' && <small> 復元前の退避</small>}</span>
          <small>{fileSize(entry.size)}</small>
          {confirming?.name === entry.name ? <>
            <button type="button" className="primary" onClick={() => void restore(entry)}>復元する</button>
            <button type="button" autoFocus onClick={() => setConfirming(null)}>やめる</button>
          </> : <button type="button" aria-label={`${time} の状態に復元`} onClick={() => {
            setStatus(null)
            setConfirming(entry)
          }}>復元…</button>}
        </li>
      })}
    </ul>}
    {backups?.length === 0 && <p className="resident-data-note">バックアップはまだありません。</p>}
    {confirming && <p className="resident-data-status" role="status">
      {timeFormat.format(confirming.createdAt)} の状態に戻します。今のデータは「復元前の退避」として保存されます。設定は変わりません。
    </p>}
    {status && <p className={status.error ? 'resident-error' : 'resident-data-status'} role={status.error ? 'alert' : 'status'}>{status.text}</p>}
    <p className="resident-data-note">
      ここでの操作はすぐに実行されます（「保存」は不要です）。選んだリンクだけを書き出すには、通常画面で右クリックします。
      {api.mode === 'mock' && ' ブラウザモックはファイルの選択とダウンロードで代用し、バックアップをこのブラウザに保存します。'}
    </p>
  </fieldset>
}
