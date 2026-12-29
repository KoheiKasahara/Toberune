import { useEffect, useState } from 'react'
import { api } from '../api'
import type { LaunchGroupEntry, Workspace } from '../api'
import { Dialog } from './Dialog'

export function WorkspaceDialog({
  workspaces,
  currentId,
  onSelect,
  onClose,
  onNotify,
}: {
  workspaces: Workspace[]
  currentId: string
  onSelect(id: string): void
  onClose(): void
  onNotify(text: string): void
}) {
  const [newName, setNewName] = useState('')
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null)

  async function create() {
    const trimmed = newName.trim()
    if (!trimmed) return
    const ws = await api.createWorkspace(trimmed)
    setNewName('')
    onSelect(ws.id)
    onNotify(`ワークスペース「${ws.name}」を作成しました。`)
    onClose()
  }

  return (
    <Dialog title="ワークスペース" action="閉じる" onClose={onClose} onSubmit={async () => undefined}>
      <div className="feature-list">
        {workspaces.map((ws) => (
          <div key={ws.id} className={'feature-row' + (ws.id === currentId ? ' active' : '')}>
            {renaming?.id === ws.id ? (
              <>
                <input autoFocus value={renaming.name} onChange={(e) => setRenaming({ id: ws.id, name: e.target.value })} />
                <button type="button" onClick={async () => {
                  await api.renameWorkspace(ws.id, renaming.name)
                  setRenaming(null)
                  onNotify('ワークスペース名を変更しました。')
                }}>保存</button>
              </>
            ) : (
              <>
                <button type="button" className="feature-select" onClick={() => {
                  onSelect(ws.id)
                  onNotify(`ワークスペースを「${ws.name}」に切り替えました。`)
                  onClose()
                }}>
                  {ws.id === currentId ? '● ' : '○ '}{ws.name}
                </button>
                <button type="button" onClick={() => setRenaming({ id: ws.id, name: ws.name })}>名前変更</button>
                {ws.id !== 'default' && (
                  <button type="button" onClick={async () => {
                    await api.deleteWorkspace(ws.id)
                    if (currentId === ws.id) onSelect('default')
                    onNotify(`ワークスペース「${ws.name}」を削除しました。`)
                  }}>削除</button>
                )}
              </>
            )}
          </div>
        ))}
      </div>
      <div className="feature-inline-add">
        <input placeholder="新しいワークスペース名（例: 仕事）" value={newName} onChange={(e) => setNewName(e.target.value)} />
        <button type="button" disabled={!newName.trim()} onClick={() => void create()}>作成</button>
      </div>
    </Dialog>
  )
}

export function LaunchGroupDialog({
  itemIds,
  workspaceId,
  onClose,
  onSaved,
}: {
  itemIds: string[]
  workspaceId: string
  onClose(): void
  onSaved(name: string): void
}) {
  const [name, setName] = useState('')
  const [order, setOrder] = useState(itemIds)
  const [names, setNames] = useState(new Map<string, string>())
  useEffect(() => {
    let live = true
    void Promise.all(itemIds.map(async id => [id, (await api.getItem(id)).name] as const))
      .then(rows => { if (live) setNames(new Map(rows)) })
      .catch(() => { if (live) setNames(new Map()) })
    return () => { live = false }
  }, [itemIds])
  function move(index: number, delta: number) {
    const next = order.slice()
    next.splice(index + delta, 0, ...next.splice(index, 1))
    setOrder(next)
  }
  const [delayMs, setDelayMs] = useState(300)

  return (
    <Dialog title="起動グループを作成" action="保存" onClose={onClose} onSubmit={async () => {
      const entries: LaunchGroupEntry[] = order.map((itemId, index) => ({
        itemId,
        delayMs: index === 0 ? 0 : Math.max(0, Math.min(10000, delayMs)),
      }))
      const saved = await api.saveLaunchGroup(null, name, entries, workspaceId)
      onSaved(saved.name)
    }}>
      <p>選択した {itemIds.length} 件を順番に一括起動するグループを作成します。</p>
      <label>グループ名<input autoFocus required placeholder="例: 朝イチ作業セット" value={name} onChange={(e) => setName(e.target.value)} /></label>
      <ol style={{ maxHeight: '30vh', overflow: 'auto' }}>
        {order.map((id, i) => <li key={id}>
          <button type="button" disabled={!i} aria-label="上へ" onClick={() => move(i, -1)}>↑</button>
          <button type="button" disabled={i === order.length - 1} aria-label="下へ" onClick={() => move(i, 1)}>↓</button>
          {names.get(id) ?? id}
        </li>)}
      </ol>
      <label>各項目間の待機時間（ミリ秒）
        <input type="number" min={0} max={10000} step={100} value={delayMs} onChange={(e) => setDelayMs(Number(e.target.value) || 0)} />
      </label>
    </Dialog>
  )
}
