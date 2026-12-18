import { useRef } from 'react'
import type { KeyboardEvent, PointerEvent } from 'react'
import type { SortKey } from '../api'

export type Column = 'name' | 'kind' | 'target'
export type Widths = Partial<Record<Column | 'tags', number>>
const titles = { name: '表示名', kind: '種別', target: 'リンク先 / パス' }
const minimums = { name: 150, kind: 48, target: 100 }
const columns = Object.keys(titles) as Column[]

/** Below this list width the kind column is hidden and the columns flex. */
export const COMPACT_WIDTH = 620

export function gridColumns(widths: Widths, compact = false) {
  // Saved widths stay stored and apply again once the list is wide enough.
  if (compact) return { template: 'minmax(150px,2fr) minmax(90px,1.4fr) 26px 26px', minWidth: 300 }
  const name = widths.name ? widths.name + 'px' : 'minmax(240px,2fr)'
  const kind = (widths.kind ?? 76) + 'px'
  const target = widths.target ? widths.target + 'px' : 'minmax(140px,1.5fr)'
  return { template: [name, kind, target, '26px', '26px'].join(' '),
    minWidth: Math.max(580, (widths.name ?? 240) + (widths.kind ?? 76) + (widths.target ?? 140) + 54) }
}

export function Columns({ widths, compact = false, sort, descending, onSort, preview, persist }: {
  widths: Widths; compact?: boolean; sort: SortKey; descending: boolean
  onSort(key: SortKey): void
  preview(width: Widths | null): void
  persist(column: Column, width: number): void
}) {
  const drag = useRef<{ key: Column; x: number; base: number; width: number } | null>(null)
  function clamp(key: Column, value: number) {
    const min = key === 'name' ? Math.max(minimums.name, widths.kind ?? 76) : minimums[key]
    const max = key === 'kind' ? Math.min(widths.name ?? 240, 4096) : 4096
    return Math.round(Math.max(min, Math.min(max, value)))
  }
  function start(event: PointerEvent<HTMLSpanElement>, key: Column) {
    if (event.button !== 0) return
    event.preventDefault()
    const base = event.currentTarget.parentElement!.getBoundingClientRect().width
    drag.current = { key, x: event.clientX, base, width: base }
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  function move(event: PointerEvent) {
    const current = drag.current
    if (!current) return
    current.width = clamp(current.key, current.base + event.clientX - current.x)
    preview({ [current.key]: current.width })
  }
  function finish() {
    const current = drag.current
    if (!current) return
    drag.current = null
    persist(current.key, current.width)
  }
  function keyResize(event: KeyboardEvent<HTMLSpanElement>, key: Column) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    event.stopPropagation()
    const base = event.currentTarget.parentElement!.getBoundingClientRect().width
    persist(key, clamp(key, base + (event.key === 'ArrowRight' ? 12 : -12)))
  }
  return <div role="row" className="listhead">
    {columns.filter(column => !compact || column !== 'kind').map(column => <div key={column} role="columnheader" className="head-cell"
      aria-sort={sort === column ? (descending ? 'descending' : 'ascending') : 'none'}>
      <button onClick={() => onSort(column)}>{titles[column]}{sort === column && (descending ? ' ▾' : ' ▴')}</button>
      {!compact && <span className="resize-handle" role="separator" tabIndex={0} aria-orientation="vertical"
        aria-label={titles[column] + 'の列幅'} aria-valuemin={minimums[column]} aria-valuemax={4096}
        aria-valuenow={widths[column] ?? Math.round(drag.current?.base ?? (column === 'name' ? 240 : column === 'kind' ? 76 : 140))}
        title="ドラッグで列幅変更" onPointerDown={e => start(e, column)} onPointerMove={move}
        onPointerUp={finish} onPointerCancel={() => { drag.current = null; preview(null) }}
        onKeyDown={e => keyResize(e, column)} />}
    </div>)}
    <span role="columnheader" aria-label="お気に入り">★</span><span role="columnheader" aria-label="操作" />
  </div>
}
