import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent, MouseEvent, ReactNode, Ref } from 'react'
import { api, kindLabels } from '../api'
import { queryItems } from '../api/model'
import type { Item, ItemPage, ListQuery, Settings, SortKey } from '../api'
import { Columns, COMPACT_WIDTH, gridColumns } from './Columns'
import type { Column, Widths } from './Columns'
import { ItemIcon } from './ItemIcon'

const ROW = 24
const HEADER = 27
const CARD = 71
const GAP = 12
const SECTION = 54
const PAGE = 64
const OVERSCAN = 4
type Group = 'results' | 'favorites'
type Cursor = { index: number; group: Group; id?: string }
export type SelectionAction = 'delete' | 'duplicate' | 'move' | 'copy'
export interface CollectionHandle {
  first(launch?: boolean): void
}

interface Props {
  ref: Ref<CollectionHandle>
  query: ListQuery
  smartFolderId?: string | null
  revision: number
  settings: Settings
  selection: ReadonlySet<string>
  select(ids: Set<string>): void
  onCount(count: number): void
  onSort(key: SortKey): void
  onResize(key: Column, width: number): Promise<void>
  onLaunch(item: Item): void
  onFavorite(item: Item): void
  onEdit(item: Item): void
  onMenu(item: Item, ids: string[], x: number, y: number): void
  onAction(action: SelectionAction, ids: string[]): void
  onError(cause: unknown): void
  empty?: ReactNode
}

/** Page in viewport-sized blocks. Normal scrolling never fetches the entire result set. */
function usePage(
  query: ListQuery | null,
  smartFolderId: string | null | undefined,
  revision: number,
  first: number,
  visible: number,
  onError: Props['onError'],
) {
  const offset = Math.floor(first / PAGE) * PAGE
  const limit = Math.max(PAGE, Math.ceil((first + visible - offset) / PAGE) * PAGE)
  const [page, setPage] = useState<(ItemPage & { offset: number }) | null>(null)
  useEffect(() => {
    if (!query && !smartFolderId) return
    let current = true
    const req = smartFolderId
      ? api.listSmartFolderItems(smartFolderId, offset, limit)
      : api.list({ ...query!, offset, limit })
    void req.then(data => {
      if (current) setPage({ ...data, offset })
    }).catch(error => { if (current) onError(error) })
    return () => { current = false }
  }, [query, smartFolderId, offset, limit, revision, onError])
  return page
}

function itemAt(page: ReturnType<typeof usePage>, index: number) {
  return page?.items[index - page.offset]
}

function firstVisible(scroll: number, start: number, height: number, columns: number) {
  return Math.max(0, Math.floor((scroll - start) / height) - OVERSCAN) * columns
}

// The memo is visible only in the editor, so the name tooltip carries its start.
function nameTitle(item: Item, compact: boolean) {
  const memo = item.memo.trim()
  return [item.name, compact ? kindLabels[item.kind] : '', memo.length > 300 ? memo.slice(0, 300) + '…' : memo]
    .filter(Boolean).join('\n')
}

function groupHeight(count: number, columns: number) {
  return count ? Math.ceil(count / columns) * (CARD + GAP) - GAP : 0
}

export function ItemCollection({ ref, query, smartFolderId, revision, settings, selection, select, onCount,
  onSort, onResize, onLaunch, onFavorite, onEdit, onMenu, onAction, onError, empty }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const cursor = useRef<Cursor | null>(null)
  const anchor = useRef<Cursor | null>(null)
  const serial = useRef(0)
  const scrollFrame = useRef<number | null>(null)
  const [active, setActive] = useState<string>()
  const [scroll, setScroll] = useState(0)
  const [size, setSize] = useState({ width: 800, height: 600 })
  const [draft, setDraft] = useState<Widths | null>(null)
  const cards = settings.view === 'cards'
  // A narrow window keeps the name and link target and drops the kind column.
  const compact = !cards && size.width < COMPACT_WIDTH
  const columns = cards ? Math.max(1, Math.floor((size.width + GAP) / (180 + GAP))) : 1
  const pitch = cards ? CARD + GAP : ROW
  const visible = (Math.ceil(size.height / pitch) + 2 * OVERSCAN + 1) * columns
  const favoritesQuery = useMemo<ListQuery | null>(() =>
    cards && !smartFolderId && query.scope === 'all' && !query.text && !query.kind ? { ...query, scope: 'favorites' } : null,
  [cards, smartFolderId, query])
  const favFirst = firstVisible(scroll, SECTION, pitch, columns)
  const favorites = usePage(favoritesQuery, null, revision, favFirst, visible, onError)
  const favoriteCount = favoritesQuery ? favorites?.total ?? 0 : 0
  const resultStart = cards ? (favoriteCount ? 2 * SECTION + groupHeight(favoriteCount, columns) : 0) : HEADER
  const first = firstVisible(scroll, resultStart, pitch, columns)
  const results = usePage(smartFolderId ? null : query, smartFolderId, revision, first, visible, onError)
  const count = results?.total ?? 0

  useLayoutEffect(() => {
    const node = host.current!
    function measure() {
      const width = node.clientWidth
      const height = node.clientHeight
      setSize(previous => previous.width === width && previous.height === height ? previous : { width, height })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    if (host.current) host.current.scrollTop = 0
    setScroll(0)
    serial.current++
    cursor.current = null
    anchor.current = null
    setActive(undefined)
  }, [query, smartFolderId, cards])
  const loaded = results !== null
  useLayoutEffect(() => { if (loaded) onCount(count) }, [loaded, count, onCount])
  useEffect(() => () => {
    serial.current++
    if (scrollFrame.current !== null) cancelAnimationFrame(scrollFrame.current)
  }, [])
  useLayoutEffect(() => {
    const focused = cursor.current?.id
    if (selection.size && (!focused || selection.has(focused))) return
    serial.current++
    cursor.current = null
    anchor.current = null
    setActive(undefined)
  }, [selection])

  function activeId(item: Item, group: Group) { return 'item-' + group + '-' + item.id }
  function lookup(group: Group) { return group === 'favorites' ? favorites : results }
  function groupQuery(group: Group) { return group === 'favorites' && favoritesQuery ? favoritesQuery : query }
  async function range(group: Group, start: number, length: number): Promise<Item[]> {
    const page = lookup(group)
    if (page && page.offset <= start && start + length <= page.offset + page.items.length) {
      return page.items.slice(start - page.offset, start + length - page.offset)
    }
    return (await api.list({ ...groupQuery(group), offset: start, limit: length })).items
  }
  async function rangeIds(group: Group, start: number, length: number, request: number) {
    const ids: string[] = []
    while (ids.length < length && request === serial.current) {
      const batch = await range(group, start + ids.length, Math.min(length - ids.length, 2048))
      if (!batch.length) break
      for (const item of batch) ids.push(item.id)
    }
    return ids
  }
  async function choose(point: Cursor, extend: boolean, toggle: boolean) {
    const request = ++serial.current
    const from = extend && anchor.current?.group === point.group ? anchor.current.index : point.index
    if (!extend || !anchor.current) anchor.current = point
    cursor.current = point
    const start = Math.min(from, point.index)
    const ids = await rangeIds(point.group, start, Math.abs(point.index - from) + 1, request)
    const id = ids[point.index - start]
    if (!id || request !== serial.current) return
    cursor.current = { ...point, id }
    setActive('item-' + point.group + '-' + id)
    const next = toggle ? new Set(selection) : new Set<string>()
    if (toggle && !extend && next.has(id)) next.delete(id)
    else for (const selected of ids) next.add(selected)
    select(next)
  }
  function reveal(point: Cursor) {
    const node = host.current!
    const start = point.group === 'favorites' ? SECTION : resultStart
    const top = start + Math.floor(point.index / columns) * pitch
    if (top < node.scrollTop + (cards ? 0 : HEADER)) node.scrollTop = top - (cards ? 0 : HEADER)
    else if (top + (cards ? CARD : ROW) > node.scrollTop + node.clientHeight)
      node.scrollTop = top + (cards ? CARD : ROW) - node.clientHeight
  }
  function firstResult(launch = false) {
    if (!count) return
    const point = { group: 'results' as const, index: 0 }
    if (launch) { void range('results', 0, 1).then(items => { if (items[0]) onLaunch(items[0]) }).catch(onError); return }
    host.current?.focus({ preventScroll: true })
    reveal(point)
    void choose(point, false, false).catch(onError)
  }
  useImperativeHandle(ref, () => ({ first: firstResult }))

  async function keyAction(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing || (event.target as Element).closest('button,[role=separator]')) return
    const mod = event.ctrlKey || event.metaKey
    const current: Cursor = cursor.current ?? { group: 'results', index: -1 }
    const page = lookup(current.group)
    const n = page?.total ?? 0
    const selectedId = current.id && (!selection.size || selection.has(current.id))
      ? current.id : selection.values().next().value
    const pageIndex = selectedId ? page?.items.findIndex(item => item.id === selectedId) ?? -1 : -1
    const currentIndex = page && pageIndex >= 0 ? page.offset + pageIndex : current.index
    if (!n) return
    const pageRows = Math.max(1, Math.floor((size.height - (cards ? 0 : HEADER)) / pitch)) * columns
    const step: Record<string, number> = {
      ArrowUp: -columns, ArrowDown: columns, PageUp: -pageRows, PageDown: pageRows,
      ...(cards ? { ArrowLeft: -1, ArrowRight: 1 } : {}),
    }
    if (Object.hasOwn(step, event.key) || event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      let index = Math.max(0, Math.min(n - 1, currentIndex < 0 ? 0 : currentIndex + (step[event.key] ?? 0)))
      if (event.key === 'Home') index = 0
      if (event.key === 'End') index = n - 1
      const point = { group: current.group, index }
      reveal(point)
      await choose(point, event.shiftKey, false)
      return
    }
    // Keep cursor navigation repeatable, while requiring one physical press for actions.
    if (event.repeat) { event.preventDefault(); return }
    if (mod && event.key.toLowerCase() === 'a') {
      event.preventDefault()
      const pending = ++serial.current
      const ids = await rangeIds('results', 0, count, pending)
      if (pending === serial.current) select(new Set(ids))
      return
    }
    if (event.key === 'Escape') { serial.current++; select(new Set()); anchor.current = null; return }
    if (event.key === 'Delete' || (mod && event.key.toLowerCase() === 'd')) {
      event.preventDefault()
      if (selection.size) onAction(event.key === 'Delete' ? 'delete' : 'duplicate', [...selection])
      return
    }
    if (mod && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'c') {
      if (!selection.size) return
      event.preventDefault()
      onAction('copy', [...selection])
      return
    }
    if (!(event.key === 'Enter' || event.key === 'F2' || event.key === 'ContextMenu' ||
      (event.shiftKey && event.key === 'F10'))) return
    event.preventDefault()
    if (!selection.size || !selectedId) return
    const request = serial.current
    let item: Item
    try { item = await api.getItem(selectedId) }
    catch (error) {
      if (request === serial.current) {
        const remaining = new Set(selection)
        remaining.delete(selectedId)
        select(remaining)
        cursor.current = null
        anchor.current = null
        setActive(undefined)
      }
      throw error
    }
    if (request !== serial.current) return
    // A reorder can change the index. A move or unfavorite can remove the
    // selected ID from this view while it still exists in the database.
    if (!queryItems([item], groupQuery(current.group)).total) {
      const remaining = new Set(selection)
      remaining.delete(item.id)
      select(remaining)
      cursor.current = null
      anchor.current = null
      setActive(undefined)
      return
    }
    if (event.key === 'Enter') onLaunch(item)
    else if (event.key === 'F2') onEdit(item)
    else {
      const row = document.getElementById(activeId(item, current.group)) ?? host.current!
      const rect = row.getBoundingClientRect()
      const ids = selection.has(item.id) ? [...selection] : [item.id]
      select(new Set(ids))
      onMenu(item, ids, rect.left + 16, rect.bottom)
    }
  }
  function showMenu(item: Item, point: Cursor, event: MouseEvent) {
    event.preventDefault()
    serial.current++
    cursor.current = { ...point, id: item.id }
    anchor.current = point
    const ids = selection.has(item.id) ? [...selection] : [item.id]
    if (!selection.has(item.id)) select(new Set(ids))
    setActive(activeId(item, point.group))
    host.current?.focus({ preventScroll: true })
    onMenu(item, ids, event.clientX, event.clientY)
  }
  function row(item: Item, index: number, group: Group, style?: CSSProperties) {
    const point = { group, index }
    const name = <span className="namecell" title={nameTitle(item, compact)}>
      <ItemIcon item={item} /><b>{item.name}</b></span>
    const favorite = <button type="button" tabIndex={-1} className={'star' + (item.favorite ? ' on' : '')}
      title="お気に入り" aria-label="お気に入り" aria-pressed={item.favorite}
      onDoubleClick={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); onFavorite(item) }}>
      {item.favorite ? '★' : '☆'}</button>
    const edit = <button type="button" className="star" title="編集" aria-label="編集" tabIndex={-1}
      onDoubleClick={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); onEdit(item) }}>⋯</button>
    return <div key={item.id} id={activeId(item, group)} role="row" aria-rowindex={index + (cards ? 1 : 2)}
      aria-selected={selection.has(item.id)} className={'tile' + (cards ? ' card' : '')}
      data-id={item.id} data-drag-item={item.id} data-index={index} data-group={group}
      tabIndex={-1} draggable={api.mode === 'mock'} style={style}
      onClick={e => {
        host.current?.focus({ preventScroll: true })
        void choose(point, e.shiftKey, e.ctrlKey || e.metaKey).catch(onError)
      }}
      onDoubleClick={() => onLaunch(item)}
      onContextMenu={e => showMenu(item, point, e)}>
      {cards ? <>
        <span role="gridcell" className={'card-icon kind-' + item.kind}><ItemIcon item={item} /></span>
        <div role="gridcell" className="info"><b title={nameTitle(item, false)}>{item.name}</b><small title={item.target}>{item.target}</small></div>
      </> : <>
        <div role="gridcell">{name}</div>
        {!compact && <span role="gridcell" className="kind" title={kindLabels[item.kind]}>{kindLabels[item.kind]}</span>}
        <span role="gridcell" className="targetcell" title={item.target}>
          <span>{item.target}</span>{item.tags.length > 0 && <small className="row-tags" title={item.tags.join(', ')}>{item.tags.join(' · ')}</small>}
        </span>
      </>}
      <span role="gridcell" className="actioncell">{favorite}</span>
      <span role="gridcell" className="actioncell">{edit}</span>
    </div>
  }
  function cardSection(group: Group, top: number, page: ReturnType<typeof usePage>, start: number) {
    const rows = []
    const total = page?.total ?? 0
    for (let i = start; i < Math.min(total, start + visible); i += columns) {
      const cells = []
      for (let j = i; j < Math.min(total, i + columns); j++) {
        const item = itemAt(page, j)
        if (item) cells.push(row(item, j, group, { gridColumn: j % columns + 1 }))
      }
      rows.push(<div className="card-line" key={i} style={{
        top: top + Math.floor(i / columns) * pitch, gridTemplateColumns: 'repeat(' + columns + ', minmax(0, 1fr))',
      }}>{cells}</div>)
    }
    return rows
  }
  const widths = { ...settings.columnWidths, ...draft }
  const { minWidth, template } = gridColumns(widths, compact)
  const visibleRows = []
  if (!cards) {
    for (let i = first; i < Math.min(count, first + visible); i++) {
      const item = itemAt(results, i)
      if (item) visibleRows.push(row(item, i, 'results', { top: i * ROW }))
    }
  }
  return <div ref={host} className={'listwrap' + (cards ? ' cardwrap' : '')} data-list-surface=""
    role="grid" aria-label={cards ? 'リンクのカード' : 'リンク一覧'} aria-rowcount={count + (cards ? 0 : 1)}
    aria-multiselectable="true" aria-activedescendant={active} tabIndex={0}
    onScroll={e => {
      const top = e.currentTarget.scrollTop
      if (scrollFrame.current !== null) return
      scrollFrame.current = requestAnimationFrame(() => {
        scrollFrame.current = null
        setScroll(host.current?.scrollTop ?? top)
      })
    }} onKeyDown={e => { void keyAction(e).catch(onError) }}>
    {cards ? <div className="card-surface" style={{ height: resultStart + groupHeight(count, columns) }}>
      {favoriteCount > 0 && <>
        <h2 className="card-heading">★ お気に入り</h2>
        {cardSection('favorites', SECTION, favorites, favFirst)}
        <h2 className="card-heading" style={{ top: resultStart - SECTION }}>すべてのリンク</h2>
      </>}
      {cardSection('results', resultStart, results, first)}
    </div> : <div className="tiles list" style={{ minWidth, '--columns': template } as CSSProperties}>
      <Columns widths={widths} compact={compact} sort={settings.sort} descending={settings.descending} onSort={onSort} preview={setDraft}
        persist={(key, width) => { void onResize(key, width).catch(onError).finally(() => setDraft(null)) }} />
      <div className="virtual-body" role="rowgroup" style={{ height: count * ROW }}>{visibleRows}</div>
    </div>}
    {results && count === 0 && (empty ?? <p className="empty">該当するリンクがありません。</p>)}
  </div>
}
