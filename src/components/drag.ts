import { useEffect, useLayoutEffect, useRef } from 'react'
import type { DragEvent, MouseEvent, PointerEvent as ReactPointerEvent } from 'react'
import { api, inputFromTarget } from '../api'
import type { ItemInput } from '../api'

export type DragSource = { kind: 'items'; ids: string[] } | { kind: 'folder'; id: string }
export type DropTarget =
  | { kind: 'folder'; id: string | null }
  | { kind: 'row'; id: string; index: number; after: boolean; favorites: boolean }
  | { kind: 'end' }

interface Options {
  blocked: boolean
  selected: ReadonlySet<string>
  currentFolder: string | null
  internal(source: DragSource, target: DropTarget): Promise<void>
  register(inputs: ItemInput[], filenamesOnly: boolean): Promise<void>
  importFiles(paths: string[], folderId: string | null): Promise<void>
  onError(cause: unknown): void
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

function destination(target: EventTarget | null, y: number) {
  const el = element(target)
  const folder = el?.closest<HTMLElement>('[data-dest-folder]')
  if (folder) return { node: folder, side: 'inside', dest: { kind: 'folder', id: folder.dataset.destFolder || null } as DropTarget }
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
    function move(event: PointerEvent) {
      const start = pointer.current
      if (!start || event.pointerId !== start.id) return
      if (!dragging.current && Math.hypot(event.clientX - start.x, event.clientY - start.y) < 5) return
      dragging.current = start.source
      mark(destination(document.elementFromPoint(event.clientX, event.clientY), event.clientY))
      event.preventDefault()
    }
    function release(event: PointerEvent) {
      if (!pointer.current || event.pointerId !== pointer.current.id) return
      const source = dragging.current
      const hit = destination(document.elementFromPoint(event.clientX, event.clientY), event.clientY)
      if (source) {
        suppressClick.current = true
        if (hit && !latest.current.blocked)
          void latest.current.internal(source, hit.dest).catch(latest.current.onError)
      }
      end()
    }
    window.addEventListener('pointermove', move, { passive: false })
    window.addEventListener('pointerup', release)
    window.addEventListener('pointercancel', end)
    window.addEventListener('blur', end)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', release)
      window.removeEventListener('pointercancel', end)
      window.removeEventListener('blur', end)
      end()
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
    const hit = destination(event.target, event.clientY)
    event.dataTransfer.dropEffect = hit ? (dragging.current ? 'move' : 'copy') : 'none'
    mark(hit)
  }
  function onDrop(event: DragEvent) {
    event.preventDefault()
    const current = latest.current
    const source = dragging.current
    const hit = destination(event.target, event.clientY)
    end()
    if (current.blocked || !hit) return
    if (source) { void current.internal(source, hit.dest).catch(current.onError); return }
    const folder = hit.dest.kind === 'folder' ? hit.dest.id : current.currentFolder
    const data = event.dataTransfer
    if (data.files.length) {
      if (api.mode !== 'mock') return
      const inputs = Array.from(data.files, (file, i) =>
        inputFromTarget(file.name, folder, data.items[i]?.webkitGetAsEntry?.()?.isDirectory ?? false))
      void current.register(inputs, true).catch(current.onError)
      return
    }
    const urls = data.getData('text/uri-list')
    const lines = (urls || data.getData('text/plain')).split(/\r\n|\r|\n/u)
      .map(line => line.trim()).filter(line => line && (!urls || !line.startsWith('#')))
    if (lines.length) void current.register(lines.map(line => inputFromTarget(line, folder)), false).catch(current.onError)
  }
  return { onPointerDownCapture, onDragStart, onDragOver, onDrop, onDragEnd: end,
    onDragLeave: (event: DragEvent) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) mark(null) },
    onClickCapture: (event: MouseEvent) => {
      if (suppressClick.current) { event.preventDefault(); event.stopPropagation(); suppressClick.current = false }
    },
  }
}
