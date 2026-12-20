import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { MouseEvent } from 'react'
import { api, kindLabels, targetsFromText, UNDO_DELETE_LIMIT, validateDropTargets } from './api'
import type { Folder, Item, ItemKind, ListQuery, Settings, SortKey } from './api'
import { setMainIdle } from './api/desktop'
import { showResidentWindow } from './resident/navigation'
import { describeError, LaunchConfirmation, useLaunchItem } from './resident/launch'
import { Sidebar, scopeNames } from './components/Sidebar'
import type { Location } from './components/Sidebar'
import { useManagerDrag } from './components/drag'
import { ItemCollection } from './components/ItemCollection'
import type { CollectionHandle, SelectionAction } from './components/ItemCollection'
import { Dialog } from './components/Dialog'
import { MainDraftGuard } from './components/MainDraftGuard'
import { Editor, FolderDialog, MoveItemsDialog } from './components/Editor'
import type { FolderTask } from './components/Editor'
import { ContextMenu } from './components/ContextMenu'
import type { MenuAction } from './components/ContextMenu'
import { visibleItem, visibleSelection } from './components/selection'
import { isEditable, writeClipboard } from './components/clipboard'

type Panel = { type: 'edit'; item?: Item } | { type: 'folder'; task: FolderTask } |
  { type: 'delete' | 'move'; ids: string[]; query: ListQuery }
type Menu = ({ type: 'items'; item: Item; ids: string[] } | { type: 'folder'; folder: Folder }) & { x: number; y: number }
type Notice = { text: string; error: boolean; action?: { label: string; run(): void } }
const home: Location = { scope: 'all', folderId: null }
// Below this width the folder tree becomes a drawer opened from the title bar.
const narrowQuery = '(max-width: 899px)'

function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(() => typeof matchMedia === 'function' && matchMedia(query).matches)
  useEffect(() => {
    if (typeof matchMedia !== 'function') return
    const list = matchMedia(query)
    const update = () => setMatches(list.matches)
    update()
    list.addEventListener('change', update)
    return () => list.removeEventListener('change', update)
  }, [query])
  return matches
}

function useMainMaximized() {
  const [maximized, setMaximized] = useState(false)
  useEffect(() => {
    if (api.mode !== 'desktop') return
    let live = true
    let stop: (() => void) | undefined
    void api.onMainMaximized(value => { if (live) setMaximized(value) }).then(unlisten => {
      if (live) stop = unlisten
      else unlisten()
    }).catch(() => {})
    void api.isMainMaximized().then(value => { if (live) setMaximized(value) }).catch(() => {})
    return () => { live = false; stop?.() }
  }, [])
  return maximized
}
const sorts: Record<SortKey, string> = {
  manual: '手動順', name: '名前順', kind: '種別順', target: 'リンク先順', tags: 'タグ順', recent: '最近使用順', frequent: '使用頻度順',
}
// Launch history orders are always newest or most used first.
const oneWay = new Set<SortKey>(['manual', 'recent', 'frequent'])

interface ManagerProps {
  settings: Settings
  revision: number
  onSettings(settings: Settings): void
}

export default function App(props: ManagerProps) {
  if (api.mode === 'unavailable') return <main className="unavailable">
    <h1>Toberune</h1><p>この画面はデスクトップアプリで開いてください。</p>
  </main>
  return <Manager {...props} />
}

function Manager({ settings, revision, onSettings }: ManagerProps) {
  useEffect(() => {
    if (api.mode !== 'desktop') return
    let idle = false
    let timer: ReturnType<typeof setTimeout>
    function hint(next: boolean) {
      if (idle === next) return
      idle = next
      void setMainIdle(next).catch(() => {})
    }
    function activity() {
      clearTimeout(timer)
      if (document.hidden || !document.hasFocus()) { hint(true); return }
      hint(false)
      timer = setTimeout(() => hint(true), 15000)
    }
    const events = ['pointerdown', 'pointermove', 'wheel', 'keydown', 'input', 'focus', 'blur', 'visibilitychange']
    for (const event of events) window.addEventListener(event, activity, true)
    activity()
    return () => {
      clearTimeout(timer)
      for (const event of events) window.removeEventListener(event, activity, true)
    }
  }, [])
  const [folders, setFolders] = useState<Folder[]>([])
  const [location, setLocation] = useState<Location>(home)
  const [search, setSearch] = useState('')
  const [kind, setKind] = useState<ItemKind | ''>('')
  const [total, setTotal] = useState(0)
  const [count, setCount] = useState(0)
  const [selection, select] = useState(new Set<string>())
  const [panel, setPanel] = useState<Panel | null>(null)
  const [menu, setMenu] = useState<Menu | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  // Ctrl+Z and the notice restore the latest deletion while the adapter keeps it.
  const [undoable, setUndoable] = useState(false)
  const narrow = useMediaQuery(narrowQuery)
  const [drawer, setDrawer] = useState(false)
  const drawerOpen = narrow && drawer
  const maximized = useMainMaximized()
  const drawerToggle = useRef<HTMLButtonElement>(null)
  const sidebar = useRef<HTMLElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const searchField = useRef<HTMLInputElement>(null)
  const collection = useRef<CollectionHandle>(null)
  const writes = useRef(Promise.resolve())
  const query = useMemo<ListQuery>(() => ({
    scope: location.scope, folderId: location.folderId, text: search.trim(), kind: kind || null,
    sort: settings.sort, descending: settings.descending,
  }), [location, search, kind, settings.sort, settings.descending])
  const latestSelection = useRef(selection)
  const latestQuery = useRef(query)
  useLayoutEffect(() => {
    latestSelection.current = selection
    latestQuery.current = query
  }, [selection, query])
  const currentFolder = location.scope === 'folder' ? location.folderId : null
  const currentName = location.scope === 'folder' ? folders.find(f => f.id === location.folderId)?.name ?? 'フォルダ' : scopeNames[location.scope]
  const notify = useCallback((text: string, error = false, action?: Notice['action']) => {
    clearTimeout(timer.current)
    setNotice({ text, error, action })
    if (!error) timer.current = setTimeout(() => setNotice(null), action ? 8000 : 3600)
  }, [])
  const onError = useCallback((cause: unknown) => notify(describeError(cause), true), [notify])
  const undoDelete = useCallback(async () => {
    setUndoable(false)
    const count = await api.undoDelete()
    notify(count + ' 件のリンクを元に戻しました。')
  }, [notify])
  useEffect(() => () => clearTimeout(timer.current), [])
  const closeMenu = useCallback(() => setMenu(null), [])
  const closePanel = useCallback(() => setPanel(null), [])
  useEffect(() => { setMenu(null) }, [revision])
  useEffect(() => {
    const snapshot = latestSelection.current
    if (!snapshot.size) return
    let cancelled = false
    void visibleSelection([...snapshot], query, () => cancelled).then(ids => {
      if (!cancelled && ids.length !== snapshot.size)
        select(current => current === snapshot ? new Set(ids) : current)
    }).catch(error => { if (!cancelled) onError(error) })
    return () => { cancelled = true }
  }, [query, revision, onError])

  // The unfiltered page already includes the total shown in the footer.
  const unfiltered = query.scope === 'all' && !query.text && !query.kind
  const updateCount = useCallback((value: number) => {
    setCount(value)
    if (unfiltered) setTotal(value)
  }, [unfiltered])
  useEffect(() => {
    if (unfiltered) return
    let current = true
    void api.list({ limit: 0 }).then(page => {
      if (current) setTotal(page.total)
    }).catch(cause => { if (current) onError(cause) })
    return () => { current = false }
  }, [unfiltered, revision, onError])
  useEffect(() => {
    let current = true
    void api.folders().then(tree => {
      if (!current) return
      setFolders(tree)
      if (currentFolder && !tree.some(folder => folder.id === currentFolder)) {
        setLocation(home)
        select(new Set())
      }
    }).catch(cause => { if (current) onError(cause) })
    return () => { current = false }
  }, [revision, currentFolder, onError])

  function saveSettings(patch: Partial<Settings>) {
    const update = writes.current.then(async () => { onSettings(await api.updateSettings(patch)) })
    writes.current = update.catch(() => {})
    return update
  }
  function applySort(sort: SortKey) {
    const descending = sort === settings.sort && sort !== 'manual' && !settings.descending
    select(new Set())
    void saveSettings({ sort, descending }).catch(onError)
  }
  useEffect(() => { if (!narrow) setDrawer(false) }, [narrow])
  useEffect(() => {
    if (drawerOpen) sidebar.current?.querySelector<HTMLElement>('.nav')?.focus()
  }, [drawerOpen])
  function closeDrawer(restoreFocus = true) {
    if (!drawerOpen) return
    setDrawer(false)
    if (restoreFocus) drawerToggle.current?.focus()
  }
  function navigate(next: Location) {
    closeDrawer()
    setLocation(next)
    setSearch('')
    setKind('')
    select(new Set())
    closeMenu()
  }
  const launch = useLaunchItem(api, {
    onError,
    onSuccess: (item, result) => notify(item.name + (result === 'simulated' ? ' を起動（ブラウザモック）' : ' を開きました。')),
  })
  const blocked = !!(panel || launch.pending)
  useEffect(() => {
    function shortcut(event: globalThis.KeyboardEvent) {
      if (blocked || document.querySelector('dialog[open],.resident-manager-host[hidden]') || event.isComposing ||
        event.keyCode === 229 || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return
      if (event.key.toLowerCase() === 'f') {
        event.preventDefault()
        searchField.current?.focus()
        searchField.current?.select()
      }
      if (event.key.toLowerCase() === 'n') {
        event.preventDefault()
        setMenu(null)
        setPanel({ type: 'edit' })
      }
      // Text fields keep their own undo.
      if (event.key.toLowerCase() === 'z' && undoable && !event.repeat && !isEditable(event.target)) {
        event.preventDefault()
        setMenu(null)
        void undoDelete().catch(onError)
      }
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [blocked, undoable, undoDelete, onError])
  // Ctrl+V outside a text field registers copied URLs and paths in the open folder.
  useEffect(() => {
    function paste(event: ClipboardEvent) {
      if (blocked || isEditable(event.target) || document.querySelector('dialog[open],.resident-manager-host[hidden]')) return
      const data = event.clipboardData
      if (!data) return
      const text = data.getData('text/plain')
      if (!text.trim()) {
        if (data.files.length) {
          event.preventDefault()
          notify('コピーしたファイルは貼り付けで登録できません。エクスプローラーの「パスのコピー」を使うか、ファイルをドロップしてください。', true)
        }
        return
      }
      event.preventDefault()
      setMenu(null)
      let targets: string[]
      try { targets = validateDropTargets(targetsFromText(text)) }
      catch {
        notify('貼り付けた内容を登録できません。1 行に 1 つずつ HTTP(S) の URL か Windows の絶対パスを指定してください。', true)
        return
      }
      void api.importPaths(targets, currentFolder).then(added => {
        select(new Set(added.map(item => item.id)))
        notify(added.length + ' 件のリンクを貼り付けて登録しました。')
      }).catch(onError)
    }
    window.addEventListener('paste', paste)
    return () => window.removeEventListener('paste', paste)
  }, [blocked, currentFolder, notify, onError])

  function removeFromSelection(ids: string[]) {
    select(previous => {
      const next = new Set(previous)
      for (const id of ids) next.delete(id)
      return next.size === previous.size ? previous : next
    })
  }
  async function toggleFavorite(item: Item) {
    await api.setFavorite(item.id, !item.favorite)
    if (item.favorite && query.scope === 'favorites') removeFromSelection([item.id])
  }
  async function checked(ids: string[], scope: ListQuery) {
    const selected = await visibleSelection(ids, scope)
    if (latestQuery.current !== scope) return []
    if (selected.length !== ids.length) {
      const valid = new Set(selected)
      removeFromSelection(ids.filter(id => !valid.has(id)))
      return []
    }
    return selected
  }
  async function copyTargets(ids: string[]) {
    if (ids.length > 1000) throw new Error('リンク先は一度に 1,000 件までコピーできます。')
    const items = await Promise.all(ids.map(id => api.getItem(id)))
    await writeClipboard(items.map(item => item.target).join('\n'))
    notify(ids.length === 1 ? 'リンク先をコピーしました。' : ids.length + ' 件のリンク先をコピーしました。')
  }
  async function perform(action: SelectionAction, requested: string[]) {
    const ids = await checked(requested, query)
    if (!ids.length) return
    if (action === 'copy') { await copyTargets(ids); return }
    if (action !== 'duplicate') { setPanel({ type: action, ids, query }); return }
    const items = await api.duplicateItems(ids)
    select(new Set(items.map(item => item.id)))
    notify(items.length + ' 件のリンクを複製しました。')
  }
  function act(action: SelectionAction, ids: string[]) {
    void perform(action, ids).catch(onError)
  }
  const drag = useManagerDrag({
    currentFolder, selected: selection, blocked, onError,
    async internal(source, dest) {
      if (source.kind === 'folder') {
        if (dest.kind !== 'folder' || dest.id === source.id) return
        if (!dest.edge) {
          await api.moveFolder(source.id, dest.id)
          return
        }
        const target = folders.find(folder => folder.id === dest.id)
        if (!target) throw new Error('移動先のフォルダが見つかりません。')
        const siblings = folders.filter(folder => folder.parentId === target.parentId && folder.id !== source.id)
        const index = siblings.findIndex(folder => folder.id === target.id)
        const beforeId = dest.edge === 'before' ? target.id : siblings[index + 1]?.id ?? null
        await api.moveFolder(source.id, target.parentId, beforeId)
        return
      }
      const ids = await checked(source.ids, query)
      if (!ids.length) return
      if (dest.kind === 'folder') {
        await api.moveItems(ids, dest.id)
        if (query.scope === 'folder' && query.folderId !== dest.id) removeFromSelection(ids)
        notify(ids.length + ' 件のリンクを移動しました。')
        return
      }
      if (settings.sort !== 'manual' || settings.descending) {
        notify('手動順を選ぶと並べ替えできます。')
        return
      }
      if (dest.kind === 'row' && ids.includes(dest.id)) return
      let before = dest.kind === 'row' ? dest.id : null
      if (dest.kind === 'row' && dest.after) {
        const moving = new Set(ids)
        let offset = dest.index + 1
        before = null
        while (latestQuery.current === query) {
          const page = await api.list({ ...query, scope: dest.favorites ? 'favorites' : query.scope, offset, limit: 256 })
          before = page.items.find(item => !moving.has(item.id))?.id ?? null
          offset += page.items.length
          if (before || !page.items.length || offset >= page.total) break
        }
        if (latestQuery.current !== query) return
      }
      await api.reorderItems(ids, before)
    },
    async importFiles(paths, folderId, mockFileDrop) {
      const added = await api.importPaths(paths, folderId)
      notify(added.length + (mockFileDrop
        ? ' 件をブラウザモックの仮パス（C:\\Toberune-Mock）で登録しました。'
        : ' 件のリンクを登録しました。'))
    },
  })
  function folderMenu(folder: Folder, event: MouseEvent) {
    const bounds = event.currentTarget.getBoundingClientRect()
    setMenu({ type: 'folder', folder, x: event.clientX || bounds.left, y: event.clientY || bounds.bottom })
  }
  function actions(menu: Menu): MenuAction[] {
    if (menu.type === 'folder') {
      const folder = menu.folder
      const siblings = folders.filter(entry => entry.parentId === folder.parentId)
      const index = siblings.findIndex(entry => entry.id === folder.id)
      function reorder(beforeId: string | null) {
        void api.moveFolder(folder.id, folder.parentId, beforeId).catch(onError)
      }
      return [
        { label: '子フォルダを作成', run: () => setPanel({ type: 'folder', task: { type: 'create', parentId: folder.id } }) },
        { label: '名前を変更', run: () => setPanel({ type: 'folder', task: { type: 'rename', folder } }) },
        { label: '上へ移動', disabled: index <= 0, run: () => reorder(siblings[index - 1].id) },
        { label: '下へ移動', disabled: index < 0 || index >= siblings.length - 1, run: () => reorder(siblings[index + 2]?.id ?? null) },
        { label: 'フォルダを移動', run: () => setPanel({ type: 'folder', task: { type: 'move', folder } }) },
        { label: '削除', run: () => setPanel({ type: 'folder', task: { type: 'delete', folder } }) },
      ]
    }
    const { ids, item } = menu
    function single(action: (current: Item) => void | Promise<unknown>) {
      return () => {
        void visibleItem(item.id, query).then(current => {
          if (latestQuery.current !== query) return
          if (!current) { removeFromSelection([item.id]); return }
          return action(current)
        }).catch(onError)
      }
    }
    return [
      ...(ids.length === 1 ? [
        { label: '起動', shortcut: 'Enter', run: single(current => launch.request(current)) },
        { label: '編集', shortcut: 'F2', run: single(current => setPanel({ type: 'edit', item: current })) },
        { label: item.favorite ? 'お気に入りを解除' : 'お気に入りに追加', run: single(toggleFavorite) },
        { label: item.pinned ? 'ピン留めを解除' : 'フロートにピン留め', run: single(async current => {
          await api.setPinned(current.id, !current.pinned)
          if (current.pinned && query.scope === 'pinned') removeFromSelection([current.id])
        }) },
      ] : []),
      { label: 'リンク先をコピー', shortcut: 'Ctrl+C', run: () => act('copy', ids) },
      { label: '複製', shortcut: 'Ctrl+D', run: () => act('duplicate', ids) },
      { label: 'フォルダへ移動', run: () => act('move', ids) },
      { label: '削除', shortcut: 'Delete', run: () => act('delete', ids) },
    ]
  }
  function openResident(mode: Parameters<typeof showResidentWindow>[0]) {
    if (mode !== 'minimize' && mode !== 'close') closeDrawer(false)
    void showResidentWindow(mode).catch(onError)
  }
  const firstFolder = folders.find(folder => folder.parentId === null)
  // Guidance for an empty view. Filters first, since they hide existing links.
  function emptyState() {
    if (query.text || query.kind) return <div className="empty empty-guide">
      <p>該当するリンクがありません。</p>
      <button onClick={() => { setSearch(''); setKind(''); select(new Set()); searchField.current?.focus() }}>検索条件をクリア</button>
    </div>
    const add = <button className="primary" onClick={() => setPanel({ type: 'edit' })}>
      {location.scope === 'folder' ? 'このフォルダに追加' : 'リンクを追加'}</button>
    switch (location.scope) {
      case 'folder': return <div className="empty empty-guide">
        <p><b>このフォルダにはリンクがありません。</b></p>
        <p>「＋ 追加」（Ctrl+N）、ファイルや URL のドロップ、コピーした URL・パスの貼り付け（Ctrl+V）で登録できます。一覧のリンクはサイドバーのフォルダへドラッグして移せます。</p>
        {add}
      </div>
      case 'favorites': return <div className="empty empty-guide">
        <p><b>お気に入りはまだありません。</b></p>
        <p>一覧の ☆ を押すと、ここに表示します。</p>
      </div>
      case 'pinned': return <div className="empty empty-guide">
        <p><b>ピン留めしたリンクはありません。</b></p>
        <p>右クリックメニューの「フロートにピン留め」で、フロートに表示するリンクを選べます。</p>
      </div>
      default: return <div className="empty empty-guide">
        <p><b>まだリンクがありません。</b></p>
        <p>「＋ 追加」（Ctrl+N）で Web ページ、ファイル、フォルダー、アプリを登録できます。ファイルや URL をこの画面にドロップするか、コピーした URL・パスを Ctrl+V で貼り付けても登録できます。</p>
        {add}
      </div>
    }
  }
  return <div id="app" className="manager app" {...drag}>
    <header className="titlebar" data-tauri-drag-region="">
      {narrow && <button ref={drawerToggle} className="drawer-toggle" title="ナビゲーション"
        aria-label={drawerOpen ? 'ナビゲーションを閉じる' : 'ナビゲーションを開く'} aria-expanded={drawerOpen}
        aria-controls="manager-sidebar" onClick={() => drawerOpen ? closeDrawer() : setDrawer(true)}>☰</button>}
      <span className="logo" data-tauri-drag-region="">T·</span>
      <strong data-tauri-drag-region="">Toberune</strong>
      <small data-tauri-drag-region="">LOCAL WORKSPACE</small><div className="spacer" data-tauri-drag-region="" />
      <button title="設定" aria-label="設定を開く" onClick={() => openResident('settings')}>⚙</button>
      <button title="最小化" aria-label="最小化" onClick={() => openResident('minimize')}>−</button>
      {api.mode === 'desktop' && <button title={maximized ? '元に戻す' : '最大化'} aria-label={maximized ? '元に戻す' : '最大化'}
        onClick={() => { void api.toggleMaximizeMain().catch(onError) }}>{maximized ? '❐' : '□'}</button>}
      <button title="閉じる" aria-label="閉じる" onClick={() => openResident('close')}>×</button>
    </header>
    <div className="layout">
      {drawerOpen && <div className="drawer-backdrop" onClick={() => closeDrawer()} />}
      <Sidebar ref={sidebar} drawer={narrow} hidden={narrow && !drawerOpen} onEscape={() => closeDrawer()}
        location={location} folders={folders} navigate={navigate} menu={folderMenu} showWindow={openResident}
        create={parentId => { closeDrawer(false); setPanel({ type: 'folder', task: { type: 'create', parentId } }) }} />
      <main className="main">
        <nav className="tabs" aria-label="クイックアクセス">
          <button className={location.scope === 'all' ? 'active' : ''} onClick={() => navigate(home)}>ホーム</button>
          {firstFolder && <button className={currentFolder === firstFolder.id ? 'active' : ''}
            onClick={() => navigate({ scope: 'folder', folderId: firstFolder.id })}>{firstFolder.name}</button>}
          <button className={location.scope === 'favorites' ? 'active' : ''} onClick={() => navigate({ scope: 'favorites', folderId: null })}>お気に入り</button>
        </nav>
        <div className="toolbar">
          <input id="search" ref={searchField} type="search" aria-label="リンクを検索" placeholder="⌕ リンクを検索..." value={search}
            onChange={e => { setSearch(e.target.value); select(new Set()) }}
            onKeyDown={e => {
              if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229 || e.repeat) return
              if (e.key === 'ArrowDown' || e.key === 'Enter') { e.preventDefault(); collection.current?.first(e.key === 'Enter') }
            }} />
          {(['cards', 'list'] as const).map(view => {
            const title = view === 'list' ? '一覧' : 'カード'
            return <button key={view} id={view} title={title} aria-label={title} aria-pressed={view === settings.view}
              className={view === settings.view ? 'active' : ''}
              onClick={() => { void saveSettings({ view }).catch(onError) }}>{view === 'list' ? '☰' : '▦'}</button>
          })}
          <button className="primary" aria-label="追加" onClick={() => setPanel({ type: 'edit' })}>＋ 追加</button>
        </div>
        <div className="heading">
          <h1 id="heading" title={currentName}>{currentName}</h1><small id="count">{count} 件</small>
          <div className="spacer" />
          {selection.size > 0 && <div className="selection-tools">
            <small>{selection.size} 件選択</small>
            <button title="複製" onClick={() => act('duplicate', [...selection])}>複製</button>
            <button title="フォルダへ移動" onClick={() => act('move', [...selection])}>移動</button>
            <button title="削除" onClick={() => act('delete', [...selection])}>削除</button>
          </div>}
          <select aria-label="種別で絞り込み" value={kind}
            onChange={e => { setKind(e.target.value as ItemKind | ''); select(new Set()) }}>
            <option value="">すべての種別</option>
            {Object.entries(kindLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
          <select id="sort" aria-label="並び順" value={settings.sort + (settings.descending ? '-desc' : '')}
            onChange={e => {
              const [sort, direction] = e.target.value.split('-')
              select(new Set())
              void saveSettings({ sort: sort as SortKey, descending: direction === 'desc' }).catch(onError)
            }}>
            {Object.entries(sorts).flatMap(([value, label]) => [
              <option key={value} value={value}>{label}</option>,
              ...(oneWay.has(value as SortKey) ? [] : [<option key={value + '-desc'} value={value + '-desc'}>{label}（降順）</option>]),
            ])}
          </select>
        </div>
        <ItemCollection key={JSON.stringify([query, settings.view])} ref={collection}
          query={query} revision={revision} selection={selection} select={select} settings={settings} onCount={updateCount}
          onSort={applySort} onResize={(key, width) => saveSettings({ columnWidths: { [key]: width } })}
          onLaunch={launch.request} onFavorite={item => { void toggleFavorite(item).catch(onError) }}
          onEdit={item => setPanel({ type: 'edit', item })}
          onMenu={(item, ids, x, y) => setMenu({ type: 'items', item, ids, x, y })}
          onAction={act} onError={onError} empty={emptyState()} />
      </main>
    </div>
    <footer className="status"><span>{api.mode === 'desktop' ? '● ローカルモード' : '● ブラウザモック'}</span>
      <span>{total} 件登録済み</span></footer>
    {menu && <ContextMenu x={menu.x} y={menu.y} actions={actions(menu)} close={closeMenu} />}
    {panel?.type === 'edit' && <Editor item={panel.item} initialFolder={currentFolder} folders={folders} onClose={closePanel}
      onDelete={item => act('delete', [item.id])}
      onSave={async input => {
        if (panel.item) await api.updateItem(panel.item.id, input)
        else await api.createItem(input)
        notify('リンクを保存しました。')
      }} />}
    {panel?.type === 'delete' && <Dialog title="リンクを削除" action="削除" onClose={closePanel} onSubmit={async () => {
      const ids = await checked(panel.ids, panel.query)
      if (ids.length !== panel.ids.length) { notify('一覧の内容が変わりました。選択を確認してください。'); return }
      const restorable = await api.deleteItems(ids)
      select(new Set())
      setUndoable(restorable)
      notify(ids.length + ' 件のリンクを削除しました。', false, restorable
        ? { label: '元に戻す', run: () => { void undoDelete().catch(onError) } } : undefined)
    }}><p>選択した {panel.ids.length} 件のリンクを削除します。
      <small className="dialog-note">{panel.ids.length > UNDO_DELETE_LIMIT
        ? UNDO_DELETE_LIMIT.toLocaleString() + ' 件を超える削除は元に戻せません。'
        : '削除の直後は通知の「元に戻す」か Ctrl+Z で復元できます。'}</small></p></Dialog>}
    {panel?.type === 'move' && <MoveItemsDialog count={panel.ids.length} folders={folders} initial={currentFolder}
      close={closePanel} save={async folderId => {
        const ids = await checked(panel.ids, panel.query)
        if (ids.length !== panel.ids.length) { notify('一覧の内容が変わりました。選択を確認してください。'); return }
        await api.moveItems(ids, folderId); select(new Set()); notify(ids.length + ' 件のリンクを移動しました。')
      }} />}
    {panel?.type === 'folder' && <FolderDialog task={panel.task} folders={folders} close={closePanel}
      save={async (name, parent) => {
        const task = panel.task
        switch (task.type) {
          case 'create': await api.createFolder(name, parent); break
          case 'rename': await api.renameFolder(task.folder.id, name); break
          case 'move': await api.moveFolder(task.folder.id, parent); break
          case 'delete': await api.deleteFolder(task.folder.id); break
        }
      }} />}
    <MainDraftGuard editing={!!panel && (panel.type === 'edit' || panel.type === 'move' ||
      (panel.type === 'folder' && panel.task.type !== 'delete'))} onError={onError} />
    <LaunchConfirmation launch={launch} />
    {notice && <div className={'manager-toast' + (notice.error ? ' error' : '')} role={notice.error ? 'alert' : 'status'}>
      <span>{notice.text}</span>
      {notice.action && <button className="toast-action" onClick={() => { const { run } = notice.action!; setNotice(null); run() }}>
        {notice.action.label}</button>}
      <button aria-label="通知を閉じる" onClick={() => setNotice(null)}>×</button>
    </div>}
  </div>
}
