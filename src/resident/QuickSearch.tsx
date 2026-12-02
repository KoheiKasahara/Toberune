import { useEffect, useId, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { api, kindLabels } from '../api'
import { ItemIcon } from '../components/ItemIcon'
import { useItemPage } from './items'
import { LaunchConfirmation, useLaunchItem } from './launch'
import { closeResidentWindow, showNotice } from './navigation'

const pageSize = 7

export function QuickSearch({ revision }: { revision: number }) {
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const listId = useId()
  const offset = Math.floor(selected / pageSize) * pageSize
  const { page, error, retry } = useItemPage('all', query, offset, pageSize, revision)
  const current = page?.items[selected - offset]
  const launch = useLaunchItem(api, {
    onSuccess(item, result) {
      if (result === 'simulated') showNotice(`${item.name} を起動（ブラウザモック）`)
      void closeResidentWindow('quick')
    },
    onError(message) { showNotice(message, true) },
  })

  useEffect(() => { input.current?.focus() }, [])
  useEffect(() => {
    if (current) document.getElementById(`${listId}-${selected}`)?.scrollIntoView({ block: 'nearest' })
  }, [current, listId, selected])
  useEffect(() => {
    if (page && selected >= page.total && selected > 0) setSelected(Math.max(0, page.total - 1))
  }, [page, selected])

  function navigate(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || launch.pending) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!page || !page.total) return
      setSelected(Math.max(0, Math.min(page.total - 1, selected + (event.key === 'ArrowDown' ? 1 : -1))))
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      if (!event.repeat && current) launch.request(current)
    }
  }

  return (
    <section className="resident-panel resident-search" role="dialog" aria-labelledby="quick-title"
      onKeyDown={event => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing && event.keyCode !== 229 && !launch.pending) {
          event.preventDefault()
          void closeResidentWindow('quick')
        }
      }}>
      <header className="resident-heading">
        <h1 id="quick-title">高速検索</h1>
        {api.mode === 'mock' && <small>ブラウザモック</small>}
        <button className="resident-close" aria-label="高速検索を閉じる" onClick={() => void closeResidentWindow('quick')}>×</button>
      </header>
      <div className="resident-search-field">
        <input ref={input} type="text" role="combobox" aria-label="リンクを検索" aria-autocomplete="list"
          aria-controls={listId} aria-expanded={true}
          aria-activedescendant={current ? `${listId}-${selected}` : undefined}
          placeholder="リンクを検索..." value={query} autoComplete="off" spellCheck={false}
          onChange={event => { setQuery(event.target.value); setSelected(0) }} onKeyDown={navigate} />
      </div>
      <div role="listbox" id={listId} aria-label="検索候補" className="resident-results" aria-busy={!page && !error}>
        {page?.items.map((item, index) => {
          const position = offset + index
          return <div key={item.id} role="option" id={`${listId}-${position}`} aria-selected={selected === position}
            aria-posinset={position + 1} aria-setsize={page.total} title={`${item.name}\n${item.target}`}
            onMouseDown={event => event.preventDefault()} onClick={() => { setSelected(position); launch.request(item) }}>
            <ItemIcon item={item} />
            <span className="resident-item-name">{item.name}</span>
            <span className="resident-kind">{kindLabels[item.kind]}</span>
          </div>
        })}
      </div>
      {page?.total === 0 && <p className="resident-empty" role="status">該当するリンクがありません。</p>}
      {error && <div className="resident-error" role="alert">{error} <button onClick={retry}>再試行</button></div>}
      <footer className="resident-search-footer">
        <small>↑ ↓ 選択 · Enter 起動 · Esc 閉じる</small>
        {page && page.total > pageSize && <div className="resident-pages">
          <button aria-label="前の候補" disabled={offset === 0} onClick={() => {
            setSelected(offset - pageSize); input.current?.focus()
          }}>‹</button>
          <small>{offset + 1}–{offset + page.items.length} / {page.total}</small>
          <button aria-label="次の候補" disabled={offset + pageSize >= page.total} onClick={() => {
            setSelected(offset + pageSize); input.current?.focus()
          }}>›</button>
        </div>}
      </footer>
      <LaunchConfirmation launch={launch} />
    </section>
  )
}
