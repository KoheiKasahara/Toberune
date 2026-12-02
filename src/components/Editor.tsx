import { useState } from 'react'
import { classifyTarget, kindLabels } from '../api'
import type { Folder, Item, ItemInput, ItemKind } from '../api'
import { Dialog } from './Dialog'
import { folderEntries } from './folders'

type EditorProps = {
  item?: Item
  initialFolder: string | null
  folders: Folder[]
  onClose(): void
  onSave(input: ItemInput): Promise<void>
  onDelete?(item: Item): void
}

export function FolderOptions({ folders, exclude }: { folders: Folder[]; exclude?: string }) {
  return <>
    <option value="">最上位</option>
    {folderEntries(folders, undefined, exclude).map(({ folder, path }) =>
      <option key={folder.id} value={folder.id}>{path}</option>)}
  </>
}

function labels(value: string) {
  return value.split(/[,、]/u).map(text => text.trim()).filter(Boolean)
}

export function Editor({ item, initialFolder, folders, onClose, onSave, onDelete }: EditorProps) {
  const [name, setName] = useState(item?.name ?? '')
  const [target, setTarget] = useState(item?.target ?? '')
  const [kind, setKind] = useState<ItemKind | ''>(item?.kind ?? '')
  const [folder, setFolder] = useState(item ? item.folderId ?? '' : initialFolder ?? '')
  const [tags, setTags] = useState(item?.tags.join(', ') ?? '')
  const [aliases, setAliases] = useState(item?.aliases.join(', ') ?? '')
  const [memo, setMemo] = useState(item?.memo ?? '')
  const [args, setArgs] = useState(item?.args.join('\n') ?? '')
  const [favorite, setFavorite] = useState(item?.favorite ?? false)
  const [pinned, setPinned] = useState(item?.pinned ?? false)
  return <Dialog title={item ? 'リンクを編集' : 'リンクを登録'} onClose={onClose}
    onSubmit={() => onSave({
      name, target, kind: kind || classifyTarget(target), folderId: folder || null,
      tags: labels(tags), aliases: labels(aliases), memo,
      args: args === '' ? [] : args.replaceAll('\r\n', '\n').split('\n'), favorite, pinned,
    })}
    extra={item && onDelete && <button type="button" onClick={() => onDelete(item)}>削除</button>}>
    <label>表示名<input autoFocus required value={name} onChange={e => setName(e.target.value)} /></label>
    <label>URL / ファイルパス<input required value={target} onChange={e => setTarget(e.target.value)}
      spellCheck={false} autoComplete="off" /></label>
    <div className="field-pair"><label>種別<select value={kind} onChange={e => setKind(e.target.value as ItemKind | '')}>
      <option value="">自動判定</option>
      {Object.entries(kindLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
    </select></label>
    <label>フォルダ<select value={folder} onChange={e => setFolder(e.target.value)}>
      <FolderOptions folders={folders} />
    </select></label></div>
    <label>タグ<input value={tags} onChange={e => setTags(e.target.value)} placeholder="カンマ区切り" /></label>
    <label>別名・読み仮名<input value={aliases} onChange={e => setAliases(e.target.value)} placeholder="カンマ区切り" /></label>
    <label>メモ<textarea rows={2} value={memo} onChange={e => setMemo(e.target.value)} /></label>
    <details open={item?.args.length ? true : undefined}>
      <summary>起動引数</summary>
      <label>引数（1行に1個）<textarea rows={2} value={args} spellCheck={false}
        onChange={e => setArgs(e.target.value)} /></label>
    </details>
    <div className="check-fields">
      <label><input type="checkbox" checked={favorite} onChange={e => setFavorite(e.target.checked)} />お気に入り</label>
      <label><input type="checkbox" checked={pinned} onChange={e => setPinned(e.target.checked)} />フロートにピン留め</label>
    </div>
  </Dialog>
}

export type FolderTask = { type: 'create'; parentId: string | null } |
  { type: 'rename' | 'move' | 'delete'; folder: Folder }

export function FolderDialog({ task, folders, close, save }: {
  task: FolderTask
  folders: Folder[]
  close(): void
  save(name: string, parent: string | null): Promise<void>
}) {
  const [name, setName] = useState(task.type === 'create' ? '' : task.folder.name)
  const [parent, setParent] = useState((task.type === 'create' ? task.parentId : task.folder.parentId) ?? '')
  const titles = { create: '新しいフォルダ', rename: 'フォルダ名を変更', move: 'フォルダを移動', delete: 'フォルダを削除' }
  const actions = { create: '作成', rename: '保存', move: '移動', delete: '削除' }
  return <Dialog title={titles[task.type]} action={actions[task.type]} onClose={close}
    onSubmit={() => save(name, parent || null)}>
    {(task.type === 'create' || task.type === 'rename') && <label>フォルダ名
      <input autoFocus required value={name} onChange={e => setName(e.target.value)} />
    </label>}
    {(task.type === 'create' || task.type === 'move') && <label>親フォルダ
      <select value={parent} onChange={e => setParent(e.target.value)}>
        <FolderOptions folders={folders} exclude={task.type === 'move' ? task.folder.id : undefined} />
      </select>
    </label>}
    {task.type === 'delete' && <p>「{task.folder.name}」を削除します。中のリンクと子フォルダは親フォルダに移動します。</p>}
  </Dialog>
}

export function MoveItemsDialog({ count, folders, initial, close, save }: {
  count: number
  folders: Folder[]
  initial: string | null
  close(): void
  save(folderId: string | null): Promise<void>
}) {
  const [folder, setFolder] = useState(initial ?? '')
  return <Dialog title={count + ' 件のリンクを移動'} action="移動" onClose={close}
    onSubmit={() => save(folder || null)}>
    <label>移動先<select autoFocus value={folder} onChange={e => setFolder(e.target.value)}>
      <FolderOptions folders={folders} />
    </select></label>
  </Dialog>
}
