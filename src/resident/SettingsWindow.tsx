import { useEffect, useRef, useState } from 'react'
import type { FormEvent, KeyboardEvent } from 'react'
import { api, searchEngineLabels } from '../api'
import type { SearchEngine, Settings } from '../api'
import { DataSettings } from './DataSettings'
import { ToolsSettings } from './ToolsSettings'
import { acceleratorFromEvent } from './hotkey'
import { describeError } from './launch'
import { showNotice } from './navigation'

type Options = Pick<Settings, 'closeAction' | 'autostart' | 'startupMode' | 'floatMode' | 'alwaysOnTop' | 'theme' | 'hotkey' |
  'searchEngine' | 'recordHistory' | 'historyLimit' | 'confirmLaunch'>
const historyLimits = [100, 500, 1000, 5000, 10000]

interface Props {
  settings: Settings
  onSaved(next: Settings): void
  onClose(): Promise<void>
}

export function SettingsWindow({ settings, onSaved, onClose }: Props) {
  const [changes, setChanges] = useState<Partial<Options>>({})
  const [recording, setRecording] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const locked = useRef(false)
  const hotkeyInput = useRef<HTMLInputElement>(null)
  const form = { ...settings, ...changes }
  const history = useHistoryCount()
  const [clearing, setClearing] = useState<'idle' | 'confirm' | 'busy'>('idle')

  function edit<K extends keyof Options>(field: K, value: Options[K]) {
    setChanges(previous => {
      const next = { ...previous, [field]: value }
      if (value === settings[field]) delete next[field]
      return next
    })
    setError('')
  }

  async function save(event: FormEvent) {
    event.preventDefault()
    if (locked.current || recording) return
    locked.current = true
    setBusy(true)
    setError('')
    try {
      const patch = { ...changes }
      if (patch.hotkey !== undefined) patch.hotkey = patch.hotkey.trim()
      const result = await api.updateSettings(patch)
      onSaved(result)
      setChanges({})
      showNotice('設定を保存しました。')
      await onClose()
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      locked.current = false
      setBusy(false)
    }
  }

  async function clearHistory() {
    setClearing('busy')
    setError('')
    try {
      await api.clearHistory()
      history.refresh()
      showNotice('起動履歴を消去しました。')
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      setClearing('idle')
    }
  }

  function record(event: KeyboardEvent<HTMLInputElement>) {
    if (!recording || event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'Tab' && !event.ctrlKey && !event.altKey && !event.metaKey) {
      setRecording(false)
      return
    }
    event.preventDefault()
    event.stopPropagation()
    if (event.key === 'Escape' && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      setRecording(false)
      return
    }
    const value = acceleratorFromEvent(event.nativeEvent)
    if (value) {
      edit('hotkey', value)
      setRecording(false)
    }
  }

  return (
    <section className="resident-panel resident-settings" role="dialog" aria-labelledby="settings-title"
      onKeyDown={event => {
        if (event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing && event.keyCode !== 229 && !busy) {
          event.preventDefault()
          void onClose()
        }
      }}>
      <header className="resident-heading">
        <h1 id="settings-title">設定</h1>
        {api.mode === 'mock' && <small>ブラウザモック</small>}
        <button type="button" className="resident-close" aria-label="設定を閉じる" disabled={busy}
          onClick={() => void onClose()}>×</button>
      </header>
      <form className="resident-settings-form" onSubmit={save}>
        <fieldset disabled={busy}>
          <legend>ウィンドウと起動</legend>
          <label className="resident-setting"><span>×ボタンの動作</span>
            <select autoFocus value={form.closeAction} onChange={e => edit('closeAction', e.target.value as Options['closeAction'])}>
              <option value="tray">トレイに収納</option><option value="float">フロートに切り替え</option><option value="exit">完全終了</option>
            </select>
          </label>
          <label className="resident-setting"><span>Windowsログオン時に起動</span>
            <input type="checkbox" checked={form.autostart} onChange={e => edit('autostart', e.target.checked)} />
          </label>
          <label className="resident-setting"><span>起動時の表示</span>
            <select value={form.startupMode} onChange={e => edit('startupMode', e.target.value as Options['startupMode'])}>
              <option value="main">通常画面</option><option value="tray">トレイ</option><option value="float">フロート</option>
            </select>
          </label>
        </fieldset>
        <fieldset disabled={busy}>
          <legend>フロートと外観</legend>
          <label className="resident-setting"><span>フロート形式</span>
            <select value={form.floatMode} onChange={e => edit('floatMode', e.target.value as Options['floatMode'])}>
              <option value="dock">ドック型</option><option value="button">ボタン型</option><option value="edge">画面端自動収納型</option>
            </select>
          </label>
          <label className="resident-setting"><span>常に最前面</span>
            <input type="checkbox" checked={form.alwaysOnTop} onChange={e => edit('alwaysOnTop', e.target.checked)} />
          </label>
          <label className="resident-setting"><span>外観</span>
            <select value={form.theme} onChange={e => edit('theme', e.target.value as Options['theme'])}>
              <option value="light">ライト</option><option value="dark">ダーク</option><option value="system">システムに合わせる</option>
            </select>
          </label>
        </fieldset>
        <fieldset disabled={busy}>
          <legend>起動</legend>
          <label className="resident-setting"><span>起動前に確認する</span>
            <input type="checkbox" checked={form.confirmLaunch} onChange={e => edit('confirmLaunch', e.target.checked)} />
          </label>
          <p className="resident-note">アプリ、スクリプト、ショートカット、カスタム URI、ネットワーク上のファイルなどを起動する前に確認します。</p>
        </fieldset>
        <fieldset disabled={busy}>
          <legend>起動履歴</legend>
          <label className="resident-setting"><span>起動履歴を記録</span>
            <input type="checkbox" checked={form.recordHistory} onChange={e => edit('recordHistory', e.target.checked)} />
          </label>
          <label className="resident-setting"><span>保持する起動回数</span>
            <select value={form.historyLimit} onChange={e => edit('historyLimit', Number(e.target.value))}>
              {[...new Set([...historyLimits, form.historyLimit])].sort((a, b) => a - b).map(limit =>
                <option key={limit} value={limit}>{limit.toLocaleString('ja-JP')} 回</option>)}
            </select>
          </label>
          {clearing === 'idle' ? <div className="resident-setting">
            <span>{history.count === null ? '記録済みの履歴' : `記録済み ${history.count.toLocaleString('ja-JP')} 回`}</span>
            <button type="button" disabled={!history.count} onClick={() => setClearing('confirm')}>履歴を消去…</button>
          </div> : <div className="resident-setting" role="group" aria-label="起動履歴の消去"
            onKeyDown={event => {
              if (event.key === 'Escape' && clearing === 'confirm') { event.preventDefault(); setClearing('idle') }
            }}>
            <span>起動履歴をすべて消去しますか？</span>
            <div className="resident-inline-actions">
              <button type="button" autoFocus disabled={clearing === 'busy'} onClick={() => setClearing('idle')}>キャンセル</button>
              <button type="button" disabled={clearing === 'busy'} onClick={() => void clearHistory()}>消去する</button>
            </div>
          </div>}
          <p className="resident-note">最近使用順・使用頻度順の並びと高速検索の順位に使います。記録を止めても、記録済みの履歴は残ります。</p>
        </fieldset>
        <fieldset disabled={busy}>
          <legend>キーボード</legend>
          <div className="resident-setting resident-hotkey-setting">
            <label htmlFor="resident-hotkey">高速検索のホットキー</label>
            <div data-shortcut-editor>
              <input ref={hotkeyInput} id="resident-hotkey" value={form.hotkey} autoComplete="off"
                spellCheck={false} readOnly={recording} aria-describedby={recording ? 'record-help' : undefined}
                onKeyDown={record} onBlur={() => setRecording(false)} onChange={e => edit('hotkey', e.target.value)} />
              <button type="button" aria-pressed={recording} onClick={() => {
                setRecording(true); hotkeyInput.current?.focus()
              }}>キーを記録</button>
            </div>
          </div>
          {recording && <p id="record-help" role="status">使いたいキーを押してください。Esc で取り消します。</p>}
          <label className="resident-setting"><span>高速検索の Web 検索</span>
            <select value={form.searchEngine} onChange={e => edit('searchEngine', e.target.value as SearchEngine)}>
              {Object.entries(searchEngineLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <div className="resident-shortcuts">
            <span>通常画面で検索</span><kbd>Ctrl + F</kbd>
            <span>リンクを追加</span><kbd>Ctrl + N</kbd>
            <span>クリップボードから登録</span><kbd>Ctrl + Shift + V</kbd>
            <span>元に戻す / やり直す</span><kbd>Ctrl + Z / Y</kbd>
            <span>選択したリンクを編集</span><kbd>F2</kbd>
            <span>高速検索の候補を選択</span><kbd>↑ / ↓</kbd>
            <span>選択したリンク・URL を開く</span><kbd>Enter</kbd>
            <span>入力した語を Web で検索</span><kbd>Ctrl + Enter</kbd>
            <span>高速検索でコマンド実行</span><kbd>&gt; コマンド名</kbd>
            <span>高速検索を閉じる</span><kbd>Esc / ホットキー</kbd>
          </div>
        </fieldset>
        <DataSettings disabled={busy} />
        <ToolsSettings disabled={busy} />
        {api.mode === 'mock' && <p className="resident-mock-note">ホットキーはこのページ内で有効です。Windows の常駐操作はブラウザ上で再現します。</p>}
        {error && <p role="alert" className="resident-error">{error}</p>}
        <div className="resident-actions">
          <button type="button" disabled={busy} onClick={() => void onClose()}>キャンセル</button>
          <button type="submit" className="primary" disabled={busy || recording}>保存</button>
        </div>
      </form>
    </section>
  )
}

/** The retained launches, updated when another window changes the data. */
function useHistoryCount() {
  const [count, setCount] = useState<number | null>(null)
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    let live = true
    let stop: (() => void) | undefined
    void api.onChange(() => setRevision(value => value + 1)).then(unlisten => {
      if (live) stop = unlisten
      else unlisten()
    }, () => {})
    return () => { live = false; stop?.() }
  }, [])
  useEffect(() => {
    let live = true
    void api.historySize().then(value => { if (live) setCount(value) }, () => { if (live) setCount(null) })
    return () => { live = false }
  }, [revision])
  return { count, refresh: () => setRevision(value => value + 1) }
}
