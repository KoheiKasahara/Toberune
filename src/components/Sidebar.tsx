import { useMemo, useState } from 'react'
import type { MouseEvent, Ref } from 'react'
import { api } from '../api'
import type { Folder, LaunchGroup, Scope, SmartFolder } from '../api'
import { folderEntries } from './folders'

export interface Location {
  scope: Scope
  folderId: string | null
  smartFolderId?: string | null
}

export const sections = { all: 'すべて', favorites: 'お気に入り', pinned: 'ピン留め' } as const
/** Views built from the launch history. */
export const historySections = { recent: '最近使った', frequent: 'よく使う' } as const
export const scopeNames: Record<Scope, string> = { ...sections, ...historySections, folder: 'フォルダ', trash: 'ゴミ箱' }
const symbols = { all: '▦', favorites: '★', pinned: '⌖' }

export function Sidebar({
  ref, drawer = false, hidden = false, onEscape, folders, location, navigate, create, menu, showWindow,
  workspaceName = '個人ワークスペース', onSwitchWorkspace, smartFolders = [], launchGroups = [], onRunGroup, trashCount = 0,
}: {
  ref?: Ref<HTMLElement>
  /** In a narrow window the tree opens over the list from the title bar. */
  drawer?: boolean
  hidden?: boolean
  onEscape?(): void
  folders: Folder[]
  location: Location
  navigate(next: Location): void
  create(parentId: string | null): void
  menu(folder: Folder, event: MouseEvent): void
  showWindow(window: 'settings' | 'quick' | 'float'): void
  workspaceName?: string
  onSwitchWorkspace?(): void
  smartFolders?: SmartFolder[]
  launchGroups?: LaunchGroup[]
  onRunGroup?(group: LaunchGroup): void
  trashCount?: number
}) {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set())
  const entries = useMemo(() => folderEntries(folders, collapsed), [folders, collapsed])
  function toggle(id: string) {
    setCollapsed(old => {
      const next = new Set(old)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  return <aside ref={ref} id="manager-sidebar" className={'sidebar' + (drawer ? ' drawer' : '')} aria-label="ナビゲーション"
    hidden={hidden} onKeyDown={event => {
      if (drawer && event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); onEscape?.() }
    }}>
    <div className="workspace-name" role={onSwitchWorkspace ? 'button' : undefined}
      tabIndex={onSwitchWorkspace ? 0 : undefined}
      title={onSwitchWorkspace ? 'ワークスペースを切り替え・管理' : undefined}
      onClick={() => onSwitchWorkspace?.()}
      onKeyDown={e => { if (onSwitchWorkspace && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onSwitchWorkspace() } }}>
      {workspaceName}
    </div>
    <nav aria-label="分類">
      {(Object.keys(sections) as (keyof typeof sections)[]).map(scope =>
        <button key={scope} className={'nav' + (location.scope === scope && !location.smartFolderId ? ' active' : '')}
          data-dest-folder={scope === 'all' ? '' : undefined}
          aria-current={location.scope === scope && !location.smartFolderId ? 'page' : undefined}
          onClick={() => navigate({ scope, folderId: null })}>
          <span className="nav-symbol" aria-hidden="true">{symbols[scope]}</span>{sections[scope]}
        </button>)}
      {(trashCount > 0 || location.scope === 'trash') && (
        <button className={'nav' + (location.scope === 'trash' ? ' active' : '')}
          aria-current={location.scope === 'trash' ? 'page' : undefined}
          onClick={() => navigate({ scope: 'trash', folderId: null })}>
          <span className="nav-symbol" aria-hidden="true">⌫</span>ゴミ箱 ({trashCount})
        </button>
      )}
    </nav>
    {smartFolders.length > 0 && <>
      <div className="section">スマートフォルダ</div>
      <nav aria-label="スマートフォルダ">
        {smartFolders.map(sf => {
          const active = location.smartFolderId === sf.id
          return <button key={sf.id} className={'nav' + (active ? ' active' : '')}
            aria-current={active ? 'page' : undefined}
            onClick={() => navigate({ scope: 'all', folderId: null, smartFolderId: sf.id })}>
            <span className="nav-symbol" aria-hidden="true">◈</span>{sf.name}
          </button>
        })}
      </nav>
    </>}
    {launchGroups.length > 0 && <>
      <div className="section">起動グループ</div>
      <nav aria-label="起動グループ">
        {launchGroups.map(group => (
          <button key={group.id} className="nav" title={`${group.name} (${group.entries.length} 件を一括起動)`}
            onClick={() => onRunGroup?.(group)}>
            <span className="nav-symbol" aria-hidden="true">▶</span>{group.name}
          </button>
        ))}
      </nav>
    </>}
    <div className="section folder-section"><span>フォルダ</span>
      <button className="mini-action" title="新しいフォルダ" aria-label="新しいフォルダ" onClick={() => create(null)}>＋</button>
    </div>
    <nav aria-label="フォルダ">
      {entries.map(({ folder, depth, path, hasChildren }) => {
        const active = location.scope === 'folder' && location.folderId === folder.id && !location.smartFolderId
        return <div key={folder.id} className={'folder-row' + (active ? ' active' : '')} data-dest-folder={folder.id}
          style={{ paddingInlineStart: Math.min(depth, 7) * 11 }}
          onContextMenu={event => { event.preventDefault(); menu(folder, event) }}>
          {hasChildren && <button className="disclosure" aria-expanded={!collapsed.has(folder.id)}
            aria-label={folder.name + (collapsed.has(folder.id) ? ' を展開' : ' を折りたたむ')}
            onClick={() => toggle(folder.id)}>{collapsed.has(folder.id) ? '▸' : '▾'}</button>}
          <button className="nav folder-link" title={path} aria-label={folder.name} aria-current={active ? 'page' : undefined}
            data-drag-folder={folder.id} draggable={api.mode === 'mock'}
            onClick={() => navigate({ scope: 'folder', folderId: folder.id })}>
            <span className="nav-symbol" aria-hidden="true">▰</span>{folder.name}
          </button>
          <button className="mini-action folder-more" title={folder.name + ' の操作'} aria-label={folder.name + ' の操作'}
            onClick={event => menu(folder, event)}>⋯</button>
        </div>
      })}
    </nav>
    <div className="section">管理</div>
    <button className="nav" onClick={() => showWindow('quick')}><span className="nav-symbol" aria-hidden="true">⌕</span>高速検索</button>
    <button className="nav" onClick={() => showWindow('float')}><span className="nav-symbol" aria-hidden="true">▥</span>フロート</button>
    <button className="nav" onClick={() => showWindow('settings')}><span className="nav-symbol" aria-hidden="true">⚙</span>設定</button>
  </aside>
}
