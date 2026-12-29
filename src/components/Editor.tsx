import { useState } from 'react'
import { api, inputFromTarget, kindLabels, supportsLaunchArgs } from '../api'
import type { Folder, Item, ItemInput, ItemKind } from '../api'
import { Dialog } from './Dialog'
import { folderEntries } from './folders'

type EditorProps = {
  item?: Item
  initialDraft?: Partial<ItemInput>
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

function formatLabels(values: string[] = []) {
  return values.map(value => /[,、"]/u.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value).join(', ')
}

function labels(value: string) {
  const result: string[] = []
  let field = ''
  let quoted = false
  for (let i = 0; i < value.length; i++) {
    const char = value[i]
    if (char === '"' && quoted && value[i + 1] === '"') { field += '"'; i++; continue }
    if (char === '"' && (quoted || field.trim() === '')) { quoted = !quoted; continue }
    if (!quoted && (char === ',' || char === '、')) { result.push(field.trim()); field = ''; continue }
    field += char
  }
  if (quoted) throw new Error('タグまたは別名の引用符を閉じてください。')
  result.push(field.trim())
  return result.filter(Boolean)
}

export function Editor({ item, initialDraft, initialFolder, folders, onClose, onSave, onDelete }: EditorProps) {
  const [name, setName] = useState(item?.name ?? initialDraft?.name ?? '')
  const [target, setTarget] = useState(item?.target ?? initialDraft?.target ?? '')
  const [kind, setKind] = useState<ItemKind | ''>(item?.kind ?? initialDraft?.kind ?? '')
  const [folder, setFolder] = useState(item ? item.folderId ?? '' : initialFolder ?? '')
  const [tags, setTags] = useState(formatLabels(item?.tags ?? initialDraft?.tags))
  const [aliases, setAliases] = useState(formatLabels(item?.aliases ?? initialDraft?.aliases))
  const [memo, setMemo] = useState(item?.memo ?? initialDraft?.memo ?? '')
  const [args, setArgs] = useState<string[]>(item?.args ?? initialDraft?.args ?? [])
  const [favorite, setFavorite] = useState(item?.favorite ?? initialDraft?.favorite ?? false)
  const [pinned, setPinned] = useState(item?.pinned ?? initialDraft?.pinned ?? false)

  async function fillFromClipboard() {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.readText) return
    try {
      const clip = (await navigator.clipboard.readText()).trim()
      if (!clip) return
      const draft = inputFromTarget(clip, folder || null)
      setTarget(draft.target)
      if (!name.trim()) setName(draft.name)
      if (!kind) setKind(draft.kind)
    } catch {
      // Clipboard read may be denied by the browser.
    }
  }

  return <Dialog title={item ? 'リンクを編集' : 'リンクを登録'} onClose={onClose}
    onSubmit={async () => {
      const resolvedKind = kind || await api.detectKind(target)
      if (args.length && (!supportsLaunchArgs(target) || (!kind && resolvedKind === 'folder'))) {
        throw new Error('起動引数は絶対パスで指定した実行ファイル（.exe）に設定できます。')
      }
      await onSave({ name, target, kind: resolvedKind, folderId: folder || null,
        tags: labels(tags), aliases: labels(aliases), memo, args, favorite, pinned })
    }}
    extra={item && onDelete
      ? <button type="button" onClick={() => onDelete(item)}>削除</button>
      : !item
        ? <button type="button" onClick={() => void fillFromClipboard()}>クリップボードから入力</button>
        : undefined}>
    <label>表示名<input autoFocus required value={name} onChange={e => setName(e.target.value)} /></label>
    {kind === 'snippet' ? (
      <div className="text-field"><label htmlFor="editor-snippet">コピーするテキスト（{'{1}'} 等で引数可）</label>
        <textarea id="editor-snippet" required rows={3} value={target} onChange={e => setTarget(e.target.value)} spellCheck={false} />
      </div>
    ) : (
      <label>URL / ファイルパス<input required value={target} onChange={e => setTarget(e.target.value)}
        spellCheck={false} autoComplete="off" /></label>
    )}
    <div className="field-pair"><label>種別<select value={kind} onChange={e => setKind(e.target.value as ItemKind | '')}>
      <option value="">自動判定</option>
      {Object.entries(kindLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
    </select></label>
    <label>フォルダ<select value={folder} onChange={e => setFolder(e.target.value)}>
      <FolderOptions folders={folders} />
    </select></label></div>
    <label>タグ<input value={tags} onChange={e => setTags(e.target.value)} placeholder="カンマ区切り" /></label>
    <label>別名・読み仮名<input value={aliases} onChange={e => setAliases(e.target.value)} placeholder="カンマ区切り" /></label>
    <div className="text-field"><label htmlFor="editor-memo">メモ</label>
      <textarea id="editor-memo" rows={2} value={memo} onChange={e => setMemo(e.target.value)} />
    </div>
    <details open={item?.args.length ? true : undefined}>
      <summary>起動引数（.exe）</summary>
      {args.map((arg, index) => <div className="argument-field" key={index}>
        <div className="text-field"><label htmlFor={'editor-arg-' + index}>引数 {index + 1}</label>
          <textarea id={'editor-arg-' + index} rows={1} value={arg} spellCheck={false}
            onChange={e => { const value = e.target.value; setArgs(old => old.map((entry, i) => i === index ? value : entry)) }} />
        </div>
        <button type="button" aria-label={'引数 ' + (index + 1) + ' を削除'}
          onClick={() => setArgs(old => old.filter((_, i) => i !== index))}>削除</button>
      </div>)}
      <button type="button" onClick={() => setArgs(old => [...old, ''])}>引数を追加</button>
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
