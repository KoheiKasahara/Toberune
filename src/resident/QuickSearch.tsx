import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { api, expandTemplate, fold, hasPlaceholders, kindLabels, searchEngineLabels, webUrlFromInput } from '../api'
import type { Item, LaunchGroup, SearchEngine, Workspace } from '../api'
import { registerClipboard } from '../api/clipboard'
import { calculate, engineUrl, searchFilter } from './shortcuts'
import { copyToClipboard } from './launch'
import { ItemIcon } from '../components/ItemIcon'
import { useItemPage } from './items'
import { describeError, LaunchConfirmation, launchWithRetry, useLaunchItem } from './launch'
import { closeResidentWindow, showNotice, showResidentWindow } from './navigation'

const pageSize = 7
// The URL, web search, or template-expanded candidate sits above the registered links.
const SPECIAL = -1

interface QuickCommand {
  id: string
  label: string
  hint: string
  keywords: string
  run(): Promise<void>
}

export function QuickSearch({ revision, searchEngine }: { revision: number; searchEngine: SearchEngine }) {
  const [query, setQuery] = useState('')
  // Null follows the first candidate while the results for new input arrive.
  const [picked, setPicked] = useState<number | null>(null)
  const [opening, setOpening] = useState(false)
  const [groups, setGroups] = useState<LaunchGroup[]>([])
  const [workspaces, setWorkspaces] = useState<Workspace[]>([])
  const [templateCandidate, setTemplateCandidate] = useState<{ item: Item; args: string[]; expanded: string } | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const listId = useId()
  const text = query.trim()
  const groupMode = text.startsWith('!')
  const mathMode = text.startsWith('=')
  const commandMode = text.startsWith('>') || groupMode || mathMode
  const commandQuery = commandMode ? fold(text.slice(1).trim()) : ''
  const filter = searchFilter(text)
  const filtered = !!(filter.kind || filter.tag)
  const [resolvedText, setResolvedText] = useState('')
  const shortcut = resolvedText === text ? engineUrl(text) : null
  const waitingForAlias = resolvedText !== text && !!engineUrl(text)
  const url = commandMode ? null : shortcut ?? webUrlFromInput(text)
  const webEnabled = !commandMode && !filtered && searchEngine !== 'none' && text !== ''
  const matchingGroups = useMemo(() => {
    if (commandMode || filtered || !text) return []
    const q = fold(text)
    return groups.filter(group => fold(group.name).includes(q))
  }, [commandMode, filtered, groups, text])
  const offset = Math.floor(Math.max((picked ?? 0) - matchingGroups.length, 0) / pageSize) * pageSize
  const { page, error, retry } = useItemPage('all', filter.text, offset, pageSize, revision,
    !commandMode && !waitingForAlias, 'relevance', filter.kind, filter.tag)

  useEffect(() => {
    let live = true
    void Promise.all([api.listLaunchGroups(), api.listWorkspaces()]).then(([nextGroups, nextWs]) => {
      if (!live) return
      setGroups(nextGroups)
      setWorkspaces(nextWs)
    }).catch(() => undefined)
    return () => { live = false }
  }, [revision])

  // Detect dynamic template invocation: "<alias or name> <arg1> [arg2...]"
  useEffect(() => {
    if (commandMode || filtered || !/\s/u.test(text)) {
      setTemplateCandidate(null)
      return
    }
    const parts = text.split(/\s+/u)
    const head = parts[0]
    const args = parts.slice(1)
    if (!head || !args.length) {
      setTemplateCandidate(null)
      return
    }
    let live = true
    const headFold = fold(head)
    void api.list({ scope: 'all', text: head, sort: 'relevance', limit: 20 }).then((res) => {
      if (!live) return
      setResolvedText(text)
      const hit = res.items.find((item) =>
        hasPlaceholders(item.target) &&
        (fold(item.name) === headFold || item.aliases.some((alias) => fold(alias) === headFold)),
      )
      if (!hit) {
        setTemplateCandidate(null)
        return
      }
      const expanded = expandTemplate(hit.target, args, hit.kind === 'web' || hit.kind === 'uri')
      setTemplateCandidate({ item: hit, args, expanded })
    }).catch(() => {
      if (live) { setTemplateCandidate(null); setResolvedText(text) }
    })
    return () => { live = false }
  }, [commandMode, filtered, text, revision])

  const commands = useMemo<QuickCommand[]>(() => {
    const base: QuickCommand[] = [
      {
        id: 'backup',
        label: 'バックアップを今すぐ作成',
        hint: '> backup',
        keywords: 'backup バックアップ 保存',
        async run() {
          const entry = await api.createBackup()
          showNotice(`バックアップを作成しました（${entry.name}）。`)
          await closeResidentWindow('quick')
        },
      },
      {
        id: 'theme',
        label: '外観を切り替え（ライト / ダーク）',
        hint: '> theme',
        keywords: 'theme dark light テーマ 外観 ダーク ライト',
        async run() {
          const current = await api.getSettings()
          const nextTheme = current.theme === 'dark' ? 'light' : 'dark'
          await api.updateSettings({ theme: nextTheme })
          showNotice(nextTheme === 'dark' ? 'ダークテーマに切り替えました。' : 'ライトテーマに切り替えました。')
          await closeResidentWindow('quick')
        },
      },
      {
        id: 'add-clipboard',
        label: 'クリップボードからリンクを即登録',
        hint: '> add',
        keywords: 'add clipboard paste 追加 登録 クリップボード',
        async run() {
          if (typeof navigator === 'undefined' || !navigator.clipboard?.readText) {
            throw new Error('クリップボードを読み取れません。')
          }
          const clip = (await navigator.clipboard.readText()).trim()
          if (!clip) throw new Error('クリップボードが空です。')
          const { message } = await registerClipboard(api, clip, null, null)
          showNotice(message)
          await closeResidentWindow('quick')
        },
      },
      {
        id: 'main',
        label: '通常画面を開く',
        hint: '> main',
        keywords: 'main home 通常 一覧',
        async run() { await showResidentWindow('main') },
      },
      {
        id: 'settings',
        label: '設定・整理・分析を開く',
        hint: '> settings',
        keywords: 'settings organize stats 設定 整理 分析 統計 スナップショット',
        async run() { await showResidentWindow('settings') },
      },
      {
        id: 'float',
        label: 'フロートを開く',
        hint: '> float',
        keywords: 'float dock フロート ドック',
        async run() { await showResidentWindow('float') },
      },
    ]
    for (const group of groups) {
      base.push({
        id: 'group-' + group.id,
        label: `起動グループを実行: ${group.name}`,
        hint: `${group.entries.length} 件`,
        keywords: `group 起動グループ ${group.name}`,
        async run() {
          const report = await launchWithRetry(api, group.entries)
          const suffix = report.failed.length ? `（失敗 ${report.failed.length} 件）` : ''
          showNotice(`${group.name}: ${report.succeeded} 件を実行しました${suffix}`, report.failed.length > 0)
          await closeResidentWindow('quick')
        },
      })
    }
    if (workspaces.length > 1) {
      for (const ws of workspaces) {
        base.push({
          id: 'ws-' + ws.id,
          label: `ワークスペース: ${ws.name}`,
          hint: '> ws',
          keywords: `ws workspace ワークスペース ${ws.name}`,
          async run() {
            window.dispatchEvent(new CustomEvent('toberune:switch-workspace', { detail: ws.id }))
            showNotice(`ワークスペースを「${ws.name}」に切り替えました。`)
            await showResidentWindow('main')
          },
        })
      }
    }
    return base
  }, [groups, workspaces])

  const filteredCommands = useMemo(() => {
    if (!commandMode) return []
    if (mathMode) {
      const value = calculate(commandQuery)
      if (value === null) return []
      return [{ id: 'math', label: String(value), hint: 'Enter でコピー', keywords: '',
        async run() { await copyToClipboard(String(value)); await closeResidentWindow('quick') } }]
    }
    if (groupMode) return commands.filter(cmd => cmd.id.startsWith('group-') && fold(cmd.label).includes(commandQuery))
    if (!commandQuery) return commands
    const terms = commandQuery.split(/\s+/u).filter(Boolean)
    return commands.filter((cmd) => {
      const hay = fold(`${cmd.label} ${cmd.hint} ${cmd.keywords}`)
      return terms.every((term) => hay.includes(term))
    })
  }, [commandMode, commandQuery, commands, groupMode, mathMode])

  const special = commandMode
    ? null
    : templateCandidate
      ? 'template'
      : url
        ? 'url'
        : page?.total === 0 && matchingGroups.length === 0 && webEnabled
          ? 'web'
          : null

  const total = commandMode ? filteredCommands.length : (page?.total ?? 0) + matchingGroups.length
  const first = special ? SPECIAL : 0
  const last = Math.max(total - 1, first)
  const selected = Math.max(first, Math.min(last, picked ?? first))
  const current = !commandMode && selected >= matchingGroups.length ? page?.items[selected - matchingGroups.length - offset] : undefined

  const launch = useLaunchItem(api, {
    onSuccess(item, result, detail) {
      if (detail) showNotice(detail)
      else if (result === 'simulated') showNotice(`${item.name} を起動（ブラウザモック）`)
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
    if ((commandMode || page) && picked !== null && picked !== selected) setPicked(selected)
  }, [commandMode, page, picked, selected])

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

  async function runCommand(cmd: QuickCommand) {
    if (opening || launch.pending) return
    setOpening(true)
    try {
      await cmd.run()
    } catch (cause) {
      showNotice(describeError(cause), true)
    } finally {
      setOpening(false)
    }
  }

  async function runGroup(group: LaunchGroup) {
    if (opening || launch.pending) return
    setOpening(true)
    try {
      const report = await launchWithRetry(api, group.entries)
      const suffix = report.failed.length ? `（失敗 ${report.failed.length} 件）` : ''
      showNotice(`${group.name}: ${report.succeeded} 件を実行しました${suffix}`, report.failed.length > 0)
      await closeResidentWindow('quick')
    } catch (cause) {
      showNotice(describeError(cause), true)
    } finally {
      setOpening(false)
    }
  }

  function activate(index: number) {
    if (commandMode) {
      const cmd = filteredCommands[index]
      if (cmd) void runCommand(cmd)
      return
    }
    if (index === SPECIAL && special) {
      if (special === 'template' && templateCandidate) {
        launch.requestExpanded(templateCandidate.item, templateCandidate.args)
      } else if (special === 'url' || special === 'web') {
        void open(special)
      }
      return
    }
    if (index >= 0 && index < matchingGroups.length) {
      void runGroup(matchingGroups[index])
      return
    }
    const item = page?.items[index - matchingGroups.length - offset]
    if (item) launch.request(item)
  }

  function navigate(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || launch.pending || opening) return
    if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === 'v') {
      event.preventDefault()
      const add = commands.find(cmd => cmd.id === 'add-clipboard')
      if (add && !event.repeat) void runCommand(add)
      return
    }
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
          aria-activedescendant={current || (selected === SPECIAL && special) || commandMode ? `${listId}-${selected}` : undefined}
          placeholder="リンクを検索、または URL を入力..." value={query} autoComplete="off" spellCheck={false}
          onChange={event => { setQuery(event.target.value); setTemplateCandidate(null); setResolvedText(''); setPicked(null) }} onKeyDown={navigate} />
      </div>
      <div role="listbox" id={listId} aria-label="検索候補" className="resident-results" aria-busy={!commandMode && !page && !error}>
        {commandMode && filteredCommands.map((cmd, index) => (
          <div key={cmd.id} role="option" id={`${listId}-${index}`} aria-selected={selected === index}
            className="resident-special"
            onMouseDown={event => event.preventDefault()} onClick={() => { setPicked(index); activate(index) }}>
            <span className="typeicon" aria-hidden="true">⌘</span>
            <span className="resident-item-name">{cmd.label}</span>
            <span className="resident-kind">{cmd.hint}</span>
          </div>
        ))}
        {!commandMode && special && <div role="option" id={`${listId}-${SPECIAL}`} aria-selected={selected === SPECIAL}
          className="resident-special" title={special === 'template' ? templateCandidate?.expanded ?? '' : special === 'url' ? url ?? '' : `${text}\n${engine}`}
          onMouseDown={event => event.preventDefault()} onClick={() => { setPicked(SPECIAL); activate(SPECIAL) }}>
          <span className="typeicon" aria-hidden="true">{special === 'template' ? '⚡' : special === 'url' ? '↗' : '⌕'}</span>
          {special === 'template' && templateCandidate ? <>
            <span className="resident-item-name">{templateCandidate.item.name}</span>
            <span className="resident-item-target">{templateCandidate.expanded}</span>
            <span className="resident-kind">{templateCandidate.item.kind === 'snippet' ? 'コピー' : '展開'}</span>
          </> : special === 'url' ? <>
            <span className="resident-item-name">{shortcut ? 'サイト内検索' : 'URL を開く'}</span>
            <span className="resident-item-target">{url}</span>
          </> : <>
            <span className="resident-item-name">「{text}」を Web で検索</span>
            <span className="resident-kind">{engine}</span>
          </>}
        </div>}
        {!commandMode && matchingGroups.map((group, index) => (
          <div key={group.id} role="option" id={`${listId}-${index}`} aria-selected={selected === index}
            className="resident-special" title={`${group.name} (${group.entries.length} 件)`}
            onMouseDown={event => event.preventDefault()} onClick={() => { setPicked(index); activate(index) }}>
            <span className="typeicon" aria-hidden="true">▶</span>
            <span className="resident-item-name">{group.name}</span>
            <span className="resident-item-target">{group.entries.length} 件を一括起動</span>
            <span className="resident-kind">グループ</span>
          </div>
        ))}
        {!commandMode && page?.items.map((item, index) => {
          const position = matchingGroups.length + offset + index
          return <div key={item.id} role="option" id={`${listId}-${position}`} aria-selected={selected === position}
            aria-posinset={position + 1} aria-setsize={page.total + matchingGroups.length} title={`${item.name}\n${item.target}`}
            onMouseDown={event => event.preventDefault()} onClick={() => { setPicked(position); activate(position) }}>
            <ItemIcon item={item} />
            <span className="resident-item-name">{item.name}</span>
            <span className="resident-item-target">{item.target}</span>
            <span className="resident-kind">{kindLabels[item.kind]}</span>
          </div>
        })}
      </div>
      {commandMode && filteredCommands.length === 0 && <p className="resident-empty" role="status">一致するコマンドがありません。</p>}
      {!commandMode && page?.total === 0 && matchingGroups.length === 0 && <p className="resident-empty" role="status">
        {special ? '登録済みのリンクには一致しません。' : '該当するリンクがありません。'}
      </p>}
      {error && <div className="resident-error" role="alert">{error} <button onClick={retry}>再試行</button></div>}
      <footer className="resident-search-footer">
        <small>↑ ↓ 選択 · Enter 開く{searchEngine !== 'none' && ' · Ctrl+Enter Web検索'} · Esc 閉じる</small>
        {!commandMode && page && page.total > pageSize && <div className="resident-pages">
          <button aria-label="前の候補" disabled={offset === 0} onClick={() => {
            setPicked(matchingGroups.length + offset - pageSize); input.current?.focus()
          }}>‹</button>
          <small>{offset + 1}–{offset + page.items.length} / {page.total}</small>
          <button aria-label="次の候補" disabled={offset + pageSize >= page.total} onClick={() => {
            setPicked(matchingGroups.length + offset + pageSize); input.current?.focus()
          }}>›</button>
        </div>}
      </footer>
      <LaunchConfirmation launch={launch} />
    </section>
  )
}
