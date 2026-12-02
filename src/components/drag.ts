import { useEffect, useLayoutEffect, useRef } from 'react'
import type { DragEvent, MouseEvent, PointerEvent as ReactPointerEvent } from 'react'
import { api } from '../api'

export type DragSource = { kind: 'items'; ids: string[] } | { kind: 'folder'; id: string }
export type DropTarget =
  | { kind: 'folder'; id: string | null; edge?: 'before' | 'after' }
  | { kind: 'row'; id: string; index: number; after: boolean; favorites: boolean }
  | { kind: 'end' }

interface Options {
  blocked: boolean
  selected: ReadonlySet<string>
  currentFolder: string | null
  internal(source: DragSource, target: DropTarget): Promise<void>
  importFiles(paths: string[], folderId: string | null, mockFileDrop?: boolean): Promise<void>
  onError(cause: unknown): void
}

function mockFilePaths(data: DataTransfer): string[] {
  if (data.files.length > 256) throw new Error('一度にドロップできるファイルは 256 件までです。')
  return Array.from(data.files, (file, index) => {
    const name = file.name
    const invalid = /[<>:"/\\|?*\p{Cc}]/u.test(name) || /[. ]$/u.test(name)
    const reserved = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(name)
    if (!name || name.length > 255 || invalid || reserved) throw new Error('Windows で使えるファイル名を指定してください。')
    const directory = data.items[index]?.webkitGetAsEntry?.()?.isDirectory
    return 'C:\\Toberune-Mock\\' + name + (directory ? '\\' : '')
  })
}

function element(target: EventTarget | null) {
  return target instanceof Element ? target : null
}

function sourceAt(target: EventTarget | null, selected: ReadonlySet<string>): DragSource | null {
  const el = element(target)
  const folder = el?.closest<HTMLElement>('[data-drag-folder]')
  if (folder?.dataset.dragFolder) return { kind: 'folder', id: folder.dataset.dragFolder }
  if (el?.closest('button,input,select,a')) return null
  const id = el?.closest<HTMLElement>('[data-drag-item]')?.dataset.dragItem
  return id ? { kind: 'items', ids: selected.has(id) ? [...selected] : [id] } : null
}

function destination(target: EventTarget | null, y: number, source: DragSource | null) {
  const el = element(target)
  const folder = el?.closest<HTMLElement>('[data-dest-folder]')
  if (folder) {
    const id = folder.dataset.destFolder || null
    let edge: 'before' | 'after' | undefined
    if (id && source?.kind === 'folder') {
      const rect = folder.getBoundingClientRect()
      const margin = Math.min(5, rect.height / 4)
      if (y < rect.top + margin) edge = 'before'
      else if (y > rect.bottom - margin) edge = 'after'
    }
    return { node: folder, side: edge ?? 'inside', dest: { kind: 'folder', id, edge } as DropTarget }
  }
  const row = el?.closest<HTMLElement>('[data-drag-item]')
  if (row) {
    const rect = row.getBoundingClientRect()
    const after = y > rect.top + rect.height / 2
    return { node: row, side: after ? 'after' : 'before',
      dest: { kind: 'row', id: row.dataset.dragItem!, index: Number(row.dataset.index),
        after, favorites: row.dataset.group === 'favorites' } as DropTarget }
  }
  const end = el?.closest<HTMLElement>('[data-list-surface]')
  return end ? { node: end, side: 'inside', dest: { kind: 'end' } as DropTarget } : null
}

/** WebView2 intercepts HTML5 DnD when native OS drops are enabled.
 * Internal desktop moves use pointer events; real file paths arrive through Tauri. */
export function useManagerDrag(options: Options) {
  const latest = useRef(options)
  useLayoutEffect(() => { latest.current = options })
  const dragging = useRef<DragSource | null>(null)
  const highlight = useRef<HTMLElement | null>(null)
  const pointer = useRef<{ x: number; y: number; id: number; source: DragSource } | null>(null)
  const suppressClick = useRef(false)
  function mark(hit: ReturnType<typeof destination>) {
    if (highlight.current !== hit?.node && highlight.current) delete highlight.current.dataset.dropSide
    if (hit) hit.node.dataset.dropSide = hit.side
    highlight.current = hit?.node ?? null
  }
  function end() {
    mark(null)
    pointer.current = null
    dragging.current = null
  }
  useEffect(() => {
    let disposed = false
    let unlisten: (() => void) | undefined
    void api.onDropPaths((paths, point) => {
      const current = latest.current
      if (current.blocked || !paths.length || document.querySelector('.resident-manager-host[hidden]')) return
      const hit = document.elementFromPoint(point.x, point.y)?.closest<HTMLElement>('[data-dest-folder]')
      const folder = hit ? hit.dataset.destFolder || null : current.currentFolder
      void current.importFiles(paths, folder).catch(current.onError)
    }).then(remove => { if (disposed) remove(); else unlisten = remove }).catch(options.onError)
    return () => { disposed = true; unlisten?.() }
  }, [options.onError])
  useEffect(() => {
    // A browser issues pointercancel as it hands an internal drag off to HTML5.
    // The ref remains live until drop or dragend for that path.
    if (api.mode !== 'desktop') return
    let frame = 0
    let clientX = 0
    let clientY = 0
    function scrollAtEdge() {
      frame = 0
      if (!dragging.current) return
      const under = document.elementFromPoint(clientX, clientY)
      const scroller = under?.closest<HTMLElement>('.listwrap,.sidebar')
      if (!scroller) return
      const bounds = scroller.getBoundingClientRect()
      const edge = Math.min(32, bounds.height / 4)
      const top = clientY - bounds.top
      const bottom = bounds.bottom - clientY
      const step = top < edge ? -Math.ceil((edge - top) / 3) : bottom < edge ? Math.ceil((edge - bottom) / 3) : 0
      const offset = scroller.scrollTop
      if (!step) return
      scroller.scrollTop += step
      if (offset === scroller.scrollTop) return
      mark(destination(document.elementFromPoint(clientX, clientY), clientY, dragging.current))
      frame = requestAnimationFrame(scrollAtEdge)
    }
    function stop() {
      cancelAnimationFrame(frame)
      frame = 0
      end()
    }
    function move(event: PointerEvent) {
      const start = pointer.current
      if (!start || event.pointerId !== start.id) return
      if (!dragging.current && Math.hypot(event.clientX - start.x, event.clientY - start.y) < 5) return
      dragging.current = start.source
      clientX = event.clientX
      clientY = event.clientY
      mark(destination(document.elementFromPoint(clientX, clientY), clientY, dragging.current))
      if (!frame) frame = requestAnimationFrame(scrollAtEdge)
      event.preventDefault()
    }
    function release(event: PointerEvent) {
      if (!pointer.current || event.pointerId !== pointer.current.id) return
      const source = dragging.current
      const hit = destination(document.elementFromPoint(event.clientX, event.clientY), event.clientY, source)
      if (source) {
        suppressClick.current = true
        if (hit && !latest.current.blocked)
          void latest.current.internal(source, hit.dest).catch(latest.current.onError)
      }
      stop()
    }
    window.addEventListener('pointermove', move, { passive: false })
    window.addEventListener('pointerup', release)
    window.addEventListener('pointercancel', stop)
    window.addEventListener('blur', stop)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', release)
      window.removeEventListener('pointercancel', stop)
      window.removeEventListener('blur', stop)
      stop()
    }
  }, [])

  function onPointerDownCapture(event: ReactPointerEvent) {
    suppressClick.current = false
    if (api.mode !== 'desktop' || event.button !== 0 || latest.current.blocked) return
    const source = sourceAt(event.target, latest.current.selected)
    if (source) pointer.current = { x: event.clientX, y: event.clientY, id: event.pointerId, source }
  }
  function onDragStart(event: DragEvent) {
    const source = sourceAt(event.target, latest.current.selected)
    if (!source || latest.current.blocked) return
    dragging.current = source
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('application/x-toberune-selection', '1')
  }
  function onDragOver(event: DragEvent) {
    event.preventDefault()
    if (latest.current.blocked) { event.dataTransfer.dropEffect = 'none'; return }
    const hit = destination(event.target, event.clientY, dragging.current)
    event.dataTransfer.dropEffect = hit ? (dragging.current ? 'move' : 'copy') : 'none'
    mark(hit)
  }
  function onDrop(event: DragEvent) {
    event.preventDefault()
    const current = latest.current
    const source = dragging.current
    const hit = destination(event.target, event.clientY, dragging.current)
    end()
    if (current.blocked || !hit) return
    if (source) { void current.internal(source, hit.dest).catch(current.onError); return }
    const folder = hit.dest.kind === 'folder' ? hit.dest.id : current.currentFolder
    const data = event.dataTransfer
    if (data.files.length) {
      if (api.mode !== 'mock') return
      try { void current.importFiles(mockFilePaths(data), folder, true).catch(current.onError) }
      catch (error) { current.onError(error) }
      return
    }
    const urls = data.getData('text/uri-list')
    const raw = urls || data.getData('text/plain')
    if (raw.length > 1_048_576 + 2 * 256) {
      current.onError('ドロップするリンク先の合計は 1,048,576 文字以内にしてください。')
      return
    }
    const paths: string[] = []
    for (const match of raw.matchAll(/[^\r\n]+/gu)) {
      const path = match[0].trim()
      if (!path || (urls && path.startsWith('#'))) continue
      if (paths.length >= 256) {
        current.onError('一度にドロップできるリンクは 256 件までです。')
        return
      }
      paths.push(path)
    }
    if (paths.length) void current.importFiles(paths, folder).catch(current.onError)
  }
  return { onPointerDownCapture, onDragStart, onDragOver, onDrop, onDragEnd: end,
    onDragLeave: (event: DragEvent) => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) mark(null) },
    onClickCapture: (event: MouseEvent) => {
      if (suppressClick.current) { event.preventDefault(); event.stopPropagation(); suppressClick.current = false }
    },
  }
}
