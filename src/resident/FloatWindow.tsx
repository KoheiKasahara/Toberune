import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent, ReactNode } from 'react'
import { api } from '../api'
import type { LaunchGroup, Settings } from '../api'
import { ItemIcon } from '../components/ItemIcon'
import { useItemPage } from './items'
import { launchWithRetry, describeError, LaunchConfirmation, useLaunchItem } from './launch'
import { closeResidentWindow, showNotice, showResidentWindow } from './navigation'

const pageSize = 30
const maxVisiblePins = 8
type Panel = 'compact' | 'menu' | 'names'

export function FloatWindow({ mode, revision, notices }: { mode: Settings['floatMode']; revision: number; notices: ReactNode }) {
  const [open, setOpen] = useState(false)
  const [panel, setPanel] = useState<Panel>('compact')
  const [offset, setOffset] = useState(0)
  const [groups, setGroups] = useState<LaunchGroup[]>([])
  const [running, setRunning] = useState(false)
  useEffect(() => {
    if (panel !== 'menu') return
    let live = true
    void api.listLaunchGroups().then(rows => { if (live) setGroups(rows) })
      .catch(cause => { if (live) setLaunchError(describeError(cause)) })
    return () => { live = false }
  }, [panel, revision])
  const [launchError, setLaunchError] = useState('')
  const expanded = mode === 'dock' || open
  const { page, error, retry } = useItemPage('pinned', '', offset, pageSize, revision, expanded)
  const section = useRef<HTMLElement>(null)
  const logo = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLButtonElement>(null)
  const firstAction = useRef<HTMLButtonElement>(null)
  const nextFocus = useRef<'menu' | 'action' | 'pin' | null>(null)
  const resize = useRef(Promise.resolve())
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const launch = useLaunchItem(api, {
    onSuccess(item, result) {
      if (result === 'simulated') showNotice(`${item.name} を起動（ブラウザモック）`)
      if (mode !== 'dock') { setPanel('compact'); setOpen(false) }
    },
    onError(message) {
      setLaunchError(message)
      nextFocus.current = 'action'
      setPanel('menu')
    },
  })

  // The two fixed controls and the pins all use the approved 22px slot and 3px gap.
  const visiblePins = Math.max(1, Math.min(maxVisiblePins, page?.total ?? 1))
  const length = 10 + 22 * (visiblePins + 2) + 3 * (visiblePins + 1)
  const detailed = panel !== 'compact' || launch.pending !== null

  useEffect(() => {
    if (page && offset > 0 && offset >= page.total) {
      setOffset(Math.max(0, Math.floor((page.total - 1) / pageSize) * pageSize))
    }
  }, [page, offset])

  useEffect(() => {
    let current = true
    resize.current = resize.current.then(async () => {
      if (current) await api.setFloatExpanded(expanded, detailed, visiblePins)
    }).catch(error => { if (current) showNotice(describeError(error), true) })
    return () => { current = false }
  }, [expanded, detailed, visiblePins])
  useEffect(() => () => clearTimeout(timer.current), [])

  useLayoutEffect(() => { section.current?.focus({ preventScroll: true }) }, [])
  useLayoutEffect(() => {
    const target = nextFocus.current
    if (target === 'menu') menu.current?.focus()
    if (target === 'action') firstAction.current?.focus()
    if (target === 'pin') {
      const firstPin = section.current?.querySelector<HTMLButtonElement>('[data-pin]')
      const destination = firstPin ?? menu.current
      destination?.focus()
    }
    nextFocus.current = null
  }, [panel])

  function showPanel(next: Panel) {
    clearTimeout(timer.current)
    setOpen(true)
    nextFocus.current = next === 'menu' ? 'action' : next === 'names' ? 'pin' : 'menu'
    setPanel(next)
  }

  function scheduleCollapse() {
    clearTimeout(timer.current)
    if (mode !== 'edge' || detailed || launch.busy) return
    timer.current = setTimeout(() => {
      if (!section.current?.matches(':hover') && !section.current?.querySelector(':focus-visible') &&
          !section.current?.querySelector('dialog[open]')) setOpen(false)
    }, 180)
  }

  function handleKeys(event: KeyboardEvent<HTMLElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || launch.pending || launch.busy) return
    if (event.key === 'Escape') {
      event.preventDefault()
      if (panel !== 'compact') showPanel('compact')
      else if (mode !== 'dock' && expanded) { logo.current?.focus(); setOpen(false) }
      else void closeResidentWindow('float')
      return
    }
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      event.preventDefault()
      showPanel('menu')
      return
    }
    if (!expanded || panel === 'menu' || !['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft'].includes(event.key)) return
    const pins = Array.from(section.current?.querySelectorAll<HTMLButtonElement>('[data-pin]') ?? [])
    if (!pins.length) return
    event.preventDefault()
    const direction = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : -1
    const index = pins.indexOf(document.activeElement as HTMLButtonElement)
    const next = index < 0 ? (direction > 0 ? 0 : pins.length - 1) : Math.min(pins.length - 1, Math.max(0, index + direction))
    pins[next].focus()
  }

  const logoLabel = !expanded ? 'フロートを展開' : mode === 'dock' ? '通常画面を開く' : 'フロートを収納'
  const menuLabel = notices ? 'フロートのメニュー（通知あり）' : 'フロートのメニュー'
  return <section ref={section} tabIndex={-1} aria-label="フロート" className="resident-float"
    data-mode={mode} data-expanded={expanded} data-panel={panel} data-detailed={detailed}
    style={{ '--dock-length': `${length}px` } as CSSProperties}
    onPointerEnter={event => {
      clearTimeout(timer.current)
      if (mode === 'edge' && event.pointerType !== 'touch') setOpen(true)
    }}
    onPointerLeave={scheduleCollapse} onBlur={scheduleCollapse}
    onFocus={event => {
      clearTimeout(timer.current)
      if (mode === 'edge' && event.target !== section.current && event.target.matches(':focus-visible')) setOpen(true)
    }}
    onKeyDown={handleKeys}
    onContextMenu={event => { if (!launch.pending) { event.preventDefault(); showPanel('menu') } }}>
    {panel === 'menu' ? <nav className="resident-float-menu" aria-label="ウィンドウ">
      <header className="resident-float-heading">
        <strong>フロート</strong>
        <button aria-label="メニューを閉じる" onClick={() => showPanel('compact')}>×</button>
      </header>
      {notices}
      <button ref={firstAction} onClick={() => void showResidentWindow('main')}>通常画面を開く</button>
      <button onClick={() => void showResidentWindow('quick')}>高速検索</button>
      <button onClick={() => void showResidentWindow('settings')}>設定</button>
      <button onClick={() => showPanel('names')}>ピン留めを名前で表示</button>
      {api.mode === 'desktop' && <button className="resident-drag" title="ドラッグして移動"
        onPointerDown={event => {
          if (event.button === 0) void api.startFloatDrag().catch(error => setLaunchError(describeError(error)))
        }}>フロートを移動</button>}
      <button onClick={() => void closeResidentWindow('float')}>フロートを閉じる</button>
      {groups.map(group => <button key={group.id} disabled={running} onClick={async () => {
        setRunning(true)
        try {
          const report = await launchWithRetry(api, group.entries)
          showNotice(group.name + ' — 成功 ' + report.succeeded + ' 件、失敗 ' + report.failed.length + ' 件', !!report.failed.length)
        } catch (cause) {
          setLaunchError(describeError(cause))
        } finally {
          setRunning(false)
        }
      }}>▶ {group.name}</button>)}
      {launchError && <p className="resident-error" role="alert">{launchError}</p>}
    </nav> : <>
      <button ref={logo} type="button" className="resident-float-toggle" aria-label={logoLabel} title={logoLabel}
        aria-expanded={mode === 'dock' ? undefined : expanded} onClick={() => {
          if (mode === 'dock') void showResidentWindow('main')
          else { setPanel('compact'); setOpen(!expanded) }
        }}>
        <span aria-hidden="true">{mode === 'edge' && !expanded ? '‹' : 'T·'}</span>
      </button>
      {expanded && <>
        <div className="resident-dock-items" aria-label="ピン留めしたリンク" aria-busy={!page && !error}>
          {offset > 0 && <button title="前のピン" aria-label="前のピン" onClick={() => setOffset(offset - pageSize)}>‹</button>}
          {page?.items.map(item => <button key={item.id} type="button" data-pin title={`${item.name}\n${item.target}`}
            aria-label={item.name} disabled={launch.busy} onClick={() => launch.request(item)}
            onFocus={event => { if (event.currentTarget.matches(':focus-visible')) setPanel('names') }}>
            <ItemIcon item={item} /><span className="resident-item-name">{item.name}</span>
          </button>)}
          {page && offset + pageSize < page.total && <button title="次のピン" aria-label="次のピン"
            onClick={() => setOffset(offset + pageSize)}>›</button>}
          {page?.total === 0 && <button title="通常画面でリンクをピン留め" aria-label="通常画面でリンクをピン留め"
            onClick={() => void showResidentWindow('main')}>＋<span className="resident-item-name">リンクをピン留め</span></button>}
          {error && <button title={error} aria-label="ピン留めを再読み込み" onClick={retry}>↻</button>}
        </div>
        <button ref={menu} type="button" className="resident-float-menu-trigger" aria-label={menuLabel}
          data-has-notice={notices ? true : undefined} title={menuLabel} onClick={() => { setLaunchError(''); showPanel('menu') }}>⚙</button>
      </>}
    </>}
    <LaunchConfirmation launch={launch} />
  </section>
}
