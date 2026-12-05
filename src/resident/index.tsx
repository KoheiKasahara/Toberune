import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { api, defaultSettings } from '../api'
import type { Settings, Unsubscribe, WindowKind } from '../api'
import { matchesAccelerator } from './hotkey'
import { describeError } from './launch'
import { closeResidentWindow, noticeEvent, showNotice, showResidentWindow } from './navigation'
import type { ResidentNotice } from './navigation'
import './resident.css'

export { showResidentWindow } from './navigation'

const FloatWindow = lazy(() => import('./FloatWindow').then(module => ({ default: module.FloatWindow })))
const QuickSearch = lazy(() => import('./QuickSearch').then(module => ({ default: module.QuickSearch })))
const SettingsWindow = lazy(() => import('./SettingsWindow').then(module => ({ default: module.SettingsWindow })))

type Route = WindowKind | 'exit'

function currentRoute(): Route {
  if (api.mode === 'unavailable') return 'main'
  const hash = api.mode === 'mock' && location.protocol === 'file:'
    ? new URLSearchParams(location.hash.slice(1)).get('window') : null
  const kind = hash ?? new URLSearchParams(location.search).get('window')
  if (kind === 'quick' || kind === 'settings' || kind === 'float') return kind
  if (api.mode === 'mock' && (kind === 'tray' || kind === 'exit')) return kind
  return 'main'
}

function BrowserTray({ exited, settings }: { exited: boolean; settings: Settings }) {
  return <section className="resident-panel resident-tray">
    <header className="resident-heading"><h1>{exited ? '終了しました' : 'トレイ収納中'}</h1><small>ブラウザモック</small></header>
    <div className="resident-tray-actions">
      {exited ? <button autoFocus onClick={() => void showResidentWindow(settings.startupMode)}>再起動</button> : <>
        <button autoFocus onClick={() => void showResidentWindow('main')}>通常画面を開く</button>
        <button onClick={() => void showResidentWindow('quick')}>高速検索</button>
        <button onClick={() => void showResidentWindow('float')}>フロート</button>
        <button onClick={() => void showResidentWindow('settings')}>設定</button>
        <button onClick={() => void api.exitApp().catch(error => showNotice(describeError(error), true))}>完全終了</button>
      </>}
    </div>
  </section>
}

export function ResidentRoot({ children }: {
  children(settings: Settings, revision: number, onSettings: (next: Settings) => void): ReactNode
}) {
  const [route, setRoute] = useState(currentRoute)
  const [mainVisited, setMainVisited] = useState(route === 'main')
  const [settingsOpen, setSettingsOpen] = useState(route === 'settings')
  const [settings, setSettings] = useState<Settings | null>(null)
  const [settingsError, setSettingsError] = useState('')
  const [retry, setRetry] = useState(0)
  const [revision, setRevision] = useState(0)
  const [dataReady, setDataReady] = useState(api.mode === 'unavailable')
  const [showEpoch, setShowEpoch] = useState(0)
  const [notice, setNotice] = useState<ResidentNotice | null>(null)
  const savedFocus = useRef<Partial<Record<'main' | 'settings', HTMLElement>>>({})
  const settingsRequest = useRef(0)
  const previousRoute = useRef(route)
  const activeSettings = settings ?? defaultSettings
  const acceptSettings = useCallback((next: Settings) => {
    settingsRequest.current++
    setSettings(next)
    setSettingsError('')
  }, [])

  useEffect(() => {
    function navigate() {
      const next = currentRoute()
      const previous = previousRoute.current
      if (next !== previous && (previous === 'main' || previous === 'settings') &&
          document.activeElement instanceof HTMLElement) {
        savedFocus.current[previous] = document.activeElement
      }
      previousRoute.current = next
      if (next === 'main') setMainVisited(true)
      if (next === 'settings') setSettingsOpen(true)
      if (next === 'tray' || next === 'exit') setSettingsOpen(false)
      if (next === 'exit') setMainVisited(false)
      setRoute(next)
    }
    function receiveNotice(event: Event) {
      setNotice((event as CustomEvent<ResidentNotice>).detail)
    }
    window.addEventListener('popstate', navigate)
    window.addEventListener(noticeEvent, receiveNotice)
    return () => {
      window.removeEventListener('popstate', navigate)
      window.removeEventListener(noticeEvent, receiveNotice)
    }
  }, [])

  useEffect(() => {
    if (api.mode === 'unavailable') return
    let live = true
    const unlisten: Unsubscribe[] = []
    async function attach(subscription: Promise<Unsubscribe>) {
      try {
        const stop = await subscription
        if (live) unlisten.push(stop)
        else stop()
      } catch (error) {
        if (live) showNotice(describeError(error), true)
      }
    }
    async function refreshSettings() {
      const request = ++settingsRequest.current
      try {
        const result = await api.getSettings()
        if (live && settingsRequest.current === request) { setSettings(result); setSettingsError('') }
      } catch (error) {
        if (live && settingsRequest.current === request) setSettingsError(describeError(error))
      }
    }
    void attach(api.onSettingsChange(() => void refreshSettings())).then(() => { if (live) void refreshSettings() })
    void attach(api.onChange(() => { if (live) setRevision(value => value + 1) })).then(() => { if (live) setDataReady(true) })
    void attach(api.onWindowShown(kind => {
      if (live && kind === currentRoute()) {
        if (kind !== 'settings') setShowEpoch(value => value + 1)
      }
    }))
    void attach(api.onHotkeyError(message => { if (live) showNotice(message, true) }))
    void api.getStartupNotice().then(message => {
      if (live && message) showNotice(message, true)
    }, error => { if (live) showNotice(describeError(error), true) })
    return () => { live = false; for (const stop of unlisten) stop() }
  }, [retry])

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = activeSettings.theme
  }, [activeSettings.theme])
  useLayoutEffect(() => {
    if (route !== 'main' && route !== 'settings') return
    const element = savedFocus.current[route]
    if (element?.isConnected) element.focus()
    delete savedFocus.current[route]
  }, [route])
  useEffect(() => {
    if (!notice || notice.error) return
    const timer = setTimeout(() => setNotice(null), 4200)
    return () => clearTimeout(timer)
  }, [notice])
  useEffect(() => {
    if (api.mode !== 'mock' || route === 'exit') return
    function shortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229 ||
          (event.target instanceof Element && event.target.closest('[data-shortcut-editor]')) ||
          document.querySelector('dialog[open]')) return
      if (matchesAccelerator(event, activeSettings.hotkey)) {
        event.preventDefault()
        void showResidentWindow('quick')
      }
    }
    document.addEventListener('keydown', shortcut)
    return () => document.removeEventListener('keydown', shortcut)
  }, [route, activeSettings.hotkey])

  async function dismissSettings() {
    await closeResidentWindow('settings')
    if (api.mode === 'mock' && currentRoute() !== 'settings') setSettingsOpen(false)
  }

  // The browser previews independent native windows in the same tab.
  const showManager = route === 'main' || (api.mode === 'mock' && mainVisited)
  const showSettings = route === 'settings' || (api.mode === 'mock' && settingsOpen)
  const notices = (settingsError || notice) ? <>
    {settingsError && <div className="resident-notice" role="alert">
      <span>{settingsError}</span><button onClick={() => setRetry(value => value + 1)}>設定を再読込</button>
    </div>}
    {notice && <div className="resident-notice" role={notice.error ? 'alert' : 'status'}>
      <span>{notice.text}</span><button aria-label="通知を閉じる" onClick={() => setNotice(null)}>×</button>
    </div>}
  </> : null
  const loading = <div role="status">読み込み中…</div>
  return <>
    {showManager && <div className="resident-manager-host" hidden={route !== 'main'}>{dataReady && (api.mode === 'unavailable' || settings || settingsError) && children(activeSettings, revision, acceptSettings)}</div>}
    {showSettings && <div hidden={route !== 'settings'}>
      <div className="resident-host" data-window="settings" data-runtime={api.mode}>
        {settings ? <Suspense fallback={loading}>
          <SettingsWindow settings={settings} onClose={dismissSettings} onSaved={acceptSettings} />
        </Suspense> : <div role="status">設定を読み込み中…</div>}
      </div>
    </div>}
    {route !== 'main' && route !== 'settings' && <div className="resident-host" data-window={route} data-runtime={api.mode}>
      {route === 'quick' && <Suspense fallback={loading}><QuickSearch key={showEpoch} revision={revision} /></Suspense>}
      {route === 'float' && (settings || settingsError) && <Suspense fallback={loading}><FloatWindow key={`${activeSettings.floatMode}-${showEpoch}`}
        mode={activeSettings.floatMode} revision={revision} notices={notices} /></Suspense>}
      {(route === 'tray' || route === 'exit') && <BrowserTray exited={route === 'exit'} settings={activeSettings} />}
    </div>}
    {route !== 'float' && notices}
  </>
}
