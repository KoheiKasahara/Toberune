import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { api, defaultSettings } from '../api'
import type { Settings, Unsubscribe, WindowKind } from '../api'
import { matchesAccelerator } from './hotkey'
import { describeError } from './launch'
import { closeResidentWindow, noticeEvent, showNotice, showResidentWindow } from './navigation'
import type { ResidentNotice } from './navigation'
import './resident.css'

const loadApp = () => import('../App')
const App = lazy(loadApp)
const QuickSearch = lazy(() => import('./QuickSearch').then(module => ({ default: module.QuickSearch })))
const SettingsWindow = lazy(() => import('./SettingsWindow').then(module => ({ default: module.SettingsWindow })))
const FloatWindow = lazy(() => import('./FloatWindow').then(module => ({ default: module.FloatWindow })))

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
if (typeof window !== 'undefined' && currentRoute() === 'main') {
  void loadApp()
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

export function ResidentRoot() {
  const [route, setRoute] = useState(currentRoute)
  const [mainVisited, setMainVisited] = useState(route === 'main')
  const [settingsOpen, setSettingsOpen] = useState(route === 'settings')
  const [settings, setSettings] = useState<Settings | null>(null)
  const [settingsError, setSettingsError] = useState('')
  const [retry, setRetry] = useState(0)
  const [revision, setRevision] = useState(0)
  const [subscribed, setSubscribed] = useState(false)
  const [showEpoch, setShowEpoch] = useState(0)
  const [notice, setNotice] = useState<ResidentNotice | null>(null)
  const savedFocus = useRef<Partial<Record<'main' | 'settings', HTMLElement>>>({})
  const settingsRequest = useRef(0)
  const previousRoute = useRef(route)
  const activeSettings = settings ?? defaultSettings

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
    void attach(api.onChange(() => { if (live) setRevision(value => value + 1) })).then(() => {
      if (!live) return
      setSubscribed(true)
      // A retry may have missed a data change while replacing its listener.
      if (retry) setRevision(value => value + 1)
    })
    void attach(api.onWindowShown(kind => {
      if (live && kind === currentRoute()) {
        if (kind !== 'settings') setShowEpoch(value => value + 1)
        void refreshSettings()
      }
    }))
    void attach(api.onHotkeyError(message => { if (live) showNotice(message, true) }))
    void api.getStartupNotice().then(message => {
      if (live && message) showNotice(message, true)
    }, error => { if (live) showNotice(describeError(error), true) })
    return () => { live = false; for (const stop of unlisten) stop() }
  }, [retry])

  useLayoutEffect(() => {
    const root = document.documentElement
    if (activeSettings.theme !== 'system' || typeof matchMedia !== 'function') {
      root.dataset.theme = activeSettings.theme === 'system' ? 'light' : activeSettings.theme
      return
    }
    // Follows the Windows app mode while the windows stay open.
    const dark = matchMedia('(prefers-color-scheme: dark)')
    const apply = () => { root.dataset.theme = dark.matches ? 'dark' : 'light' }
    apply()
    dark.addEventListener('change', apply)
    return () => dark.removeEventListener('change', apply)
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
        // As on Windows, pressing the hotkey again closes quick search.
        if (currentRoute() === 'quick') void closeResidentWindow('quick')
        else void showResidentWindow('quick')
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
  function acceptSettings(next: Settings) {
    settingsRequest.current++
    setSettings(next)
  }
  const managerReady = api.mode === 'unavailable' || subscribed && (settings || settingsError)
  return <>
    {showManager && <div className="resident-manager-host" hidden={route !== 'main'}>
      <Suspense fallback={null}>
        {managerReady && <App settings={activeSettings} revision={revision} onSettings={acceptSettings} />}
      </Suspense>
    </div>}
    <Suspense fallback={null}>
      {showSettings && <div hidden={route !== 'settings'}>
        <div className="resident-host" data-window="settings" data-runtime={api.mode}>
          {settings ? <SettingsWindow settings={settings} onClose={dismissSettings} onSaved={acceptSettings} /> : <div role="status">設定を読み込み中…</div>}
        </div>
      </div>}
      {route !== 'main' && route !== 'settings' && <div className="resident-host" data-window={route} data-runtime={api.mode}>
        {route === 'quick' && <QuickSearch key={showEpoch} revision={revision} searchEngine={activeSettings.searchEngine} />}
        {route === 'float' && (settings || settingsError) && <FloatWindow key={`${activeSettings.floatMode}-${showEpoch}`}
          mode={activeSettings.floatMode} revision={revision} notices={notices} />}
        {(route === 'tray' || route === 'exit') && <BrowserTray exited={route === 'exit'} settings={activeSettings} />}
      </div>}
    </Suspense>
    {route !== 'float' && notices}
  </>
}
