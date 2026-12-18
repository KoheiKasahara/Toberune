import { useEffect, useId, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { api, kindLabels, searchEngineLabels, webUrlFromInput } from '../api'
import type { SearchEngine } from '../api'
import { ItemIcon } from '../components/ItemIcon'
import { useItemPage } from './items'
import { describeError, LaunchConfirmation, useLaunchItem } from './launch'
import { closeResidentWindow, showNotice } from './navigation'

const pageSize = 7
// The URL and web search candidates sit above the registered links.
const SPECIAL = -1

export function QuickSearch({ revision, searchEngine }: { revision: number; searchEngine: SearchEngine }) {
  const [query, setQuery] = useState('')
  // Null follows the first candidate while the results for new input arrive.
  const [picked, setPicked] = useState<number | null>(null)
  const [opening, setOpening] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const listId = useId()
  const text = query.trim()
  const url = webUrlFromInput(text)
  const webEnabled = searchEngine !== 'none' && text !== ''
  const { page, error, retry } = useItemPage('all', query,
    Math.floor(Math.max(picked ?? 0, 0) / pageSize) * pageSize, pageSize, revision, true, 'relevance')
  const special = url ? 'url' : page?.total === 0 && webEnabled ? 'web' : null
  const total = page?.total ?? 0
  const first = special ? SPECIAL : 0
  const last = Math.max(total - 1, first)
  const selected = Math.max(first, Math.min(last, picked ?? first))
  const offset = Math.floor(Math.max(selected, 0) / pageSize) * pageSize
  const current = selected >= 0 ? page?.items[selected - offset] : undefined
  const launch = useLaunchItem(api, {
    onSuccess(item, result) {
      if (result === 'simulated') showNotice(`${item.name} を起動（ブラウザモック）`)
      void closeResidentWindow('quick')
    },
    onError(message) { showNotice(message, true) },
  })

  useEffect(() => { input.current?.focus() }, [])
  useEffect(() => {
    document.getElementById(`${listId}-${selected}`)?.scrollIntoView({ block: 'nearest' })
  }, [current, listId, selected])
  // A data change can shorten the results below the chosen candidate.
  useEffect(() => {
    if (page && picked !== null && picked !== selected) setPicked(selected)
  }, [page, picked, selected])

  async function open(action: 'url' | 'web') {
    if (opening || launch.pending) return
    setOpening(true)
    try {
      const result = action === 'url' && url ? await api.openUrl(url) : await api.webSearch(text)
      if (result === 'simulated') {
        showNotice(action === 'url' ? `${url} を開く（ブラウザモック）` : `「${text}」を Web で検索（ブラウザモック）`)
      }
      await closeResidentWindow('quick')
    } catch (cause) {
      showNotice(describeError(cause), true)
    } finally {
      setOpening(false)
    }
  }

  function activate(index: number) {
    if (index === SPECIAL && special) void open(special)
    else {
      const item = page?.items[index - offset]
      if (item) launch.request(item)
    }
  }

  function navigate(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || launch.pending || opening) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      setPicked(Math.max(first, Math.min(last, selected + (event.key === 'ArrowDown' ? 1 : -1))))
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      if (event.repeat) return
      if ((event.ctrlKey || event.metaKey) && !event.altKey) {
        if (webEnabled) void open('web')
        return
      }
      activate(selected)
    }
  }

  const engine = searchEngineLabels[searchEngine]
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
          aria-activedescendant={current || (selected === SPECIAL && special) ? `${listId}-${selected}` : undefined}
          placeholder="リンクを検索、または URL を入力..." value={query} autoComplete="off" spellCheck={false}
          onChange={event => { setQuery(event.target.value); setPicked(null) }} onKeyDown={navigate} />
      </div>
      <div role="listbox" id={listId} aria-label="検索候補" className="resident-results" aria-busy={!page && !error}>
        {special && <div role="option" id={`${listId}-${SPECIAL}`} aria-selected={selected === SPECIAL}
          className="resident-special" title={special === 'url' ? url ?? '' : `${text}\n${engine}`}
          onMouseDown={event => event.preventDefault()} onClick={() => { setPicked(SPECIAL); activate(SPECIAL) }}>
          <span className="typeicon" aria-hidden="true">{special === 'url' ? '↗' : '⌕'}</span>
          {special === 'url' ? <>
            <span className="resident-item-name">URL を開く</span>
            <span className="resident-item-target">{url}</span>
          </> : <>
            <span className="resident-item-name">「{text}」を Web で検索</span>
            <span className="resident-kind">{engine}</span>
          </>}
        </div>}
        {page?.items.map((item, index) => {
          const position = offset + index
          return <div key={item.id} role="option" id={`${listId}-${position}`} aria-selected={selected === position}
            aria-posinset={position + 1} aria-setsize={page.total} title={`${item.name}\n${item.target}`}
            onMouseDown={event => event.preventDefault()} onClick={() => { setPicked(position); activate(position) }}>
            <ItemIcon item={item} />
            <span className="resident-item-name">{item.name}</span>
            <span className="resident-item-target">{item.target}</span>
            <span className="resident-kind">{kindLabels[item.kind]}</span>
          </div>
        })}
      </div>
      {page?.total === 0 && <p className="resident-empty" role="status">
        {special ? '登録済みのリンクには一致しません。' : '該当するリンクがありません。'}
      </p>}
      {error && <div className="resident-error" role="alert">{error} <button onClick={retry}>再試行</button></div>}
      <footer className="resident-search-footer">
        <small>↑ ↓ 選択 · Enter 開く{searchEngine !== 'none' && ' · Ctrl+Enter Web検索'} · Esc 閉じる</small>
        {page && page.total > pageSize && <div className="resident-pages">
          <button aria-label="前の候補" disabled={offset === 0} onClick={() => {
            setPicked(offset - pageSize); input.current?.focus()
          }}>‹</button>
          <small>{offset + 1}–{offset + page.items.length} / {page.total}</small>
          <button aria-label="次の候補" disabled={offset + pageSize >= page.total} onClick={() => {
            setPicked(offset + pageSize); input.current?.focus()
          }}>›</button>
        </div>}
      </footer>
      <LaunchConfirmation launch={launch} />
    </section>
  )
}
