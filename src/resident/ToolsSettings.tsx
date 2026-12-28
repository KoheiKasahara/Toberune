import { useEffect, useState } from 'react'
import { api, kindLabels } from '../api'
import type {
  AnalyticsSummary, ItemKind, LaunchGroup, MaintenanceReport, PathReplacePreview,
  SmartCriteria, SmartFolder, SnapshotEntry,
} from '../api'
import { describeError, launchWithRetry } from './launch'
import { showNotice } from './navigation'

export function ToolsSettings({ disabled }: { disabled?: boolean }) {
  const [smartFolders, setSmartFolders] = useState<SmartFolder[]>([])
  const [groups, setGroups] = useState<LaunchGroup[]>([])
  const [editing, setEditing] = useState<string | null>(null)
  const [pinned, setPinned] = useState(false)
  const [minimum, setMinimum] = useState('')
  const [sfName, setSfName] = useState('')
  const [sfText, setSfText] = useState('')
  const [sfTag, setSfTag] = useState('')
  const [sfKind, setSfKind] = useState<ItemKind | ''>('')
  const [sfFavorite, setSfFavorite] = useState(false)
  const [sfUnlaunched, setSfUnlaunched] = useState(false)

  const [report, setReport] = useState<MaintenanceReport | null>(null)
  const [fromPrefix, setFromPrefix] = useState('')
  const [toPrefix, setToPrefix] = useState('')
  const [replacePreview, setReplacePreview] = useState<PathReplacePreview[] | null>(null)

  const [snapshot, setSnapshot] = useState<SnapshotEntry[] | null>(null)
  const [snapshotSelected, setSnapshotSelected] = useState<Set<number>>(new Set())
  const [snapshotName, setSnapshotName] = useState('作業スナップショット')

  const [analytics, setAnalytics] = useState<AnalyticsSummary | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  function loadFolder(folder?: SmartFolder) {
    const c = folder?.criteria
    setEditing(folder?.id ?? null)
    setSfName(folder?.name ?? '')
    setSfText(c?.text ?? '')
    setSfKind(c?.kind ?? '')
    setSfTag(c?.tag ?? '')
    setSfFavorite(!!c?.favoriteOnly)
    setSfUnlaunched(!!c?.unlaunchedOnly)
    setPinned(!!c?.pinnedOnly)
    setMinimum(c?.minLaunches?.toString() ?? '')
  }

  async function refreshLists() {
    const [sfs, lgs] = await Promise.all([api.listSmartFolders(), api.listLaunchGroups()])
    setSmartFolders(sfs)
    setGroups(lgs)
  }

  useEffect(() => {
    void refreshLists().catch(() => undefined)
  }, [])

  async function runTask(work: () => Promise<void>) {
    setBusy(true)
    setError('')
    try {
      await work()
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      setBusy(false)
    }
  }

  const locked = Boolean(disabled || busy)
  const maxHour = analytics ? Math.max(1, ...analytics.byHour) : 1

  return <>
    <fieldset disabled={locked}>
      <legend>スマートフォルダ ＆ 起動グループ</legend>
      <div className="tools-subgrid">
        <input placeholder="スマートフォルダ名（例: 未起動リンク）" value={sfName} onChange={e => setSfName(e.target.value)} />
        <input placeholder="キーワード（任意）" value={sfText} onChange={e => setSfText(e.target.value)} />
        <input placeholder="タグ（任意）" value={sfTag} onChange={e => setSfTag(e.target.value)} />
        <select aria-label="スマートフォルダの種別" value={sfKind} onChange={e => setSfKind(e.target.value as ItemKind | '')}>
          <option value="">すべての種別</option>
          {Object.entries(kindLabels).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
        </select>
      </div>
      <div className="tools-checks">
        <label><input type="checkbox" checked={sfFavorite} onChange={e => setSfFavorite(e.target.checked)} />お気に入りのみ</label>
        <label><input type="checkbox" checked={sfUnlaunched} onChange={e => setSfUnlaunched(e.target.checked)} />未起動のみ</label>
        <label><input type="checkbox" checked={pinned} onChange={e => setPinned(e.target.checked)} />ピン留めのみ</label>
        <label>最低起動回数 <input type="number" min={0} max={1000000} disabled={sfUnlaunched}
          value={sfUnlaunched ? '' : minimum} onChange={e => setMinimum(e.target.value)} /></label>
        <button type="button" disabled={!sfName.trim() || (!sfUnlaunched && (!Number.isInteger(+minimum) || +minimum < 0 || +minimum > 1000000))} onClick={() => void runTask(async () => {
          const criteria: SmartCriteria = {
            text: sfText.trim() || undefined,
            tag: sfTag.trim() || null,
            kind: sfKind || null,
            pinnedOnly: pinned,
            minLaunches: sfUnlaunched || !minimum ? null : Number(minimum),
            favoriteOnly: sfFavorite,
            unlaunchedOnly: sfUnlaunched,
          }
          const created = await api.saveSmartFolder(editing, sfName, criteria)
          loadFolder()
          await refreshLists()
          showNotice(`スマートフォルダ「${created.name}」を保存しました。`)
        })}>{editing ? '条件を更新' : 'スマートフォルダを追加'}</button>
        {editing && <button type="button" onClick={() => loadFolder()}>編集を中止</button>}
      </div>
      {smartFolders.length > 0 && (
        <ul className="tools-list">
          {smartFolders.map(sf => (
            <li key={sf.id}>
              <span>◈ {sf.name}</span>
              <button type="button" onClick={() => loadFolder(sf)}>条件を編集</button>
              <button type="button" onClick={() => void runTask(async () => {
                await api.deleteSmartFolder(sf.id)
                if (editing === sf.id) loadFolder()
                await refreshLists()
                showNotice(`「${sf.name}」を削除しました。`)
              })}>削除</button>
            </li>
          ))}
        </ul>
      )}
      {groups.length > 0 && (
        <ul className="tools-list">
          {groups.map(group => (
            <li key={group.id}>
              <span>▶ {group.name}（{group.entries.length} 件）</span>
              <div className="resident-inline-actions">
                <button type="button" onClick={() => void runTask(async () => {
                  const res = await launchWithRetry(api, group.entries)
                  showNotice(`${group.name}: ${res.succeeded} 件を実行${res.failed.length ? `（失敗 ${res.failed.length} 件）` : ''}`, res.failed.length > 0)
                })}>実行</button>
                <button type="button" onClick={() => void runTask(async () => {
                  await api.deleteLaunchGroup(group.id)
                  await refreshLists()
                  showNotice(`起動グループ「${group.name}」を削除しました。`)
                })}>削除</button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <p className="resident-note">起動グループは通常画面で複数リンクを選び、右クリックの「起動グループを作成」からも作れます。</p>
    </fieldset>

    <fieldset disabled={locked}>
      <legend>リンク整理（リンク切れ・重複・パス一括置換）</legend>
      <div className="resident-setting">
        <span>登録済みリンクの整合性を確認</span>
        <button type="button" onClick={() => void runTask(async () => {
          setReport(await api.maintenanceReport())
        })}>リンク切れ・重複をチェック</button>
      </div>
      {report && (
        <div className="tools-box">
          <p>ローカル項目 {report.checkedLocalCount} 件を確認: 消失候補 {report.missingItems.length} 件 / 重複ターゲット {report.duplicateGroups.length} 組</p>
          {api.mode === 'mock' && <p className="resident-note">ブラウザモックではファイル存在確認を模擬判定します（実機確認は Windows 版で行います）。</p>}
          {report.missingItems.length > 0 && (
            <ul className="tools-list">
              {report.missingItems.map(item => (
                <li key={item.id}>
                  <span title={item.target}>{item.name}（{item.target}）</span>
                  <button type="button" onClick={() => void runTask(async () => {
                    await api.trashItems([item.id])
                    setReport(await api.maintenanceReport())
                    showNotice(`「${item.name}」をゴミ箱へ移動しました。`)
                  })}>ゴミ箱へ</button>
                </li>
              ))}
            </ul>
          )}
          {report.duplicateGroups.length > 0 && (
            <ul className="tools-list">
              {report.duplicateGroups.map(group => (
                <li key={group.target}>
                  <span title={group.target}>重複 ({group.items.length} 件): {group.target}</span>
                  <button type="button" onClick={() => void runTask(async () => {
                    const extras = group.items.slice(1).map(i => i.id)
                    await api.trashItems(extras)
                    setReport(await api.maintenanceReport())
                    showNotice(`重複 ${extras.length} 件をゴミ箱へ移動しました。`)
                  })}>1件を残して整理</button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <div className="tools-subgrid">
        <input placeholder="置換元プレフィックス（例: D:\work\）" value={fromPrefix} onChange={e => setFromPrefix(e.target.value)} />
        <input placeholder="置換後プレフィックス（例: E:\work\）" value={toPrefix} onChange={e => setToPrefix(e.target.value)} />
      </div>
      <div className="resident-inline-actions">
        <button type="button" disabled={!fromPrefix} onClick={() => void runTask(async () => {
          setReplacePreview(await api.replacePathPrefix(fromPrefix, toPrefix, true))
        })}>置換をプレビュー</button>
        <button type="button" disabled={!fromPrefix || !replacePreview?.length} onClick={() => void runTask(async () => {
          const applied = await api.replacePathPrefix(fromPrefix, toPrefix, false)
          setReplacePreview(null)
          showNotice(`${applied.length} 件のパスを一括置換しました。`)
        })}>一括置換を実行</button>
      </div>
      {replacePreview && (
        <div className="tools-box">
          <p>置換対象: {replacePreview.length} 件</p>
          {replacePreview.slice(0, 5).map(entry => (
            <div key={entry.itemId} className="tools-diff">
              <strong>{entry.name}</strong>: <code>{entry.before}</code> → <code>{entry.after}</code>
            </div>
          ))}
        </div>
      )}
    </fieldset>

    <fieldset disabled={locked}>
      <legend>作業環境スナップショット</legend>
      <div className="resident-setting">
        <span>開いているフォルダ・アプリを取り込む</span>
        <button type="button" onClick={() => void runTask(async () => {
          const entries = await api.captureWorkspaceSnapshot()
          setSnapshot(entries)
          setSnapshotSelected(new Set(entries.map((_, i) => i)))
        })}>現在のウィンドウを取得</button>
      </div>
      {snapshot && (
        <div className="tools-box">
          {snapshot.length === 0 ? <p>取得できるウィンドウが見つかりませんでした。</p> : <>
            <input value={snapshotName} onChange={e => setSnapshotName(e.target.value)} placeholder="保存するフォルダ／グループ名" />
            <ul className="tools-list">
              {snapshot.map((entry, idx) => (
                <li key={entry.target}>
                  <label>
                    <input type="checkbox" checked={snapshotSelected.has(idx)} onChange={e => {
                      const next = new Set(snapshotSelected)
                      if (e.target.checked) next.add(idx)
                      else next.delete(idx)
                      setSnapshotSelected(next)
                    }} />
                    <span>{entry.name}（{kindLabels[entry.kind]}）</span>
                  </label>
                </li>
              ))}
            </ul>
            <div className="resident-inline-actions">
              <button type="button" disabled={!snapshotSelected.size || !snapshotName.trim()} onClick={() => void runTask(async () => {
                const chosen = snapshot.filter((_, idx) => snapshotSelected.has(idx))
                const folder = await api.createFolder(snapshotName.trim(), null)
                const created = await api.createItems(chosen.map(c => ({ ...c, folderId: folder.id })))
                await api.saveLaunchGroup(null, snapshotName.trim(), created.map((item, i) => ({ itemId: item.id, delayMs: i === 0 ? 0 : 300 })))
                setSnapshot(null)
                await refreshLists()
                showNotice(`「${folder.name}」に ${created.length} 件と起動グループを保存しました。`)
              })}>フォルダ＋起動グループとして保存</button>
            </div>
          </>}
        </div>
      )}
    </fieldset>

    <fieldset disabled={locked}>
      <legend>利用統計・起動履歴の分析</legend>
      <div className="resident-setting">
        <span>登録内訳・よく使うリンク・時間帯別傾向</span>
        <button type="button" onClick={() => void runTask(async () => {
          setAnalytics(await api.analyticsSummary())
        })}>統計を更新</button>
      </div>
      {analytics && (
        <div className="tools-box">
          <div className="tools-metrics">
            <span>登録数: <strong>{analytics.totalItems}</strong></span>
            <span>総起動: <strong>{analytics.totalLaunches}</strong> 回</span>
            <span>未起動: <strong>{analytics.unlaunchedCount}</strong> 件</span>
          </div>
          {analytics.byKind.length > 0 && (
            <div className="tools-tags">
              {analytics.byKind.map(entry => (
                <span key={entry.kind} className="tools-pill">{kindLabels[entry.kind]}: {entry.count}</span>
              ))}
            </div>
          )}
          {analytics.topItems.length > 0 && (
            <ol className="tools-top">
              {analytics.topItems.slice(0, 5).map(item => (
                <li key={item.id}><span>{item.name}</span><small>{item.count} 回</small></li>
              ))}
            </ol>
          )}
          <div className="tools-hours" aria-label="時間帯別の起動回数">
            {analytics.byHour.map((count, hour) => (
              <div key={hour} className="tools-hour" title={`${hour}時: ${count} 回`}>
                <div className="tools-bar" style={{ height: `${Math.max(2, Math.round((count / maxHour) * 32))}px` }} />
                {hour % 6 === 0 && <small>{hour}</small>}
              </div>
            ))}
          </div>
        </div>
      )}
    </fieldset>

    {error && <p role="alert" className="resident-error">{error}</p>}
  </>
}
