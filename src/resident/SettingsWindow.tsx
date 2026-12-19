import { useRef, useState } from 'react'
import type { FormEvent, KeyboardEvent } from 'react'
import { api, searchEngineLabels } from '../api'
import type { SearchEngine, Settings } from '../api'
import { DataSettings } from './DataSettings'
import { acceleratorFromEvent } from './hotkey'
import { describeError } from './launch'
import { showNotice } from './navigation'

type Options = Pick<Settings, 'closeAction' | 'autostart' | 'startupMode' | 'floatMode' | 'alwaysOnTop' | 'theme' | 'hotkey' |
  'searchEngine'>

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
              <option value="light">ライト</option><option value="dark">ダーク</option>
            </select>
          </label>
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
            <span>選択したリンクを編集</span><kbd>F2</kbd>
            <span>高速検索の候補を選択</span><kbd>↑ / ↓</kbd>
            <span>選択したリンク・URL を開く</span><kbd>Enter</kbd>
            <span>入力した語を Web で検索</span><kbd>Ctrl + Enter</kbd>
            <span>高速検索を閉じる</span><kbd>Esc / ホットキー</kbd>
          </div>
        </fieldset>
        <DataSettings disabled={busy} />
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
