// Preview only. The Windows app reads files, plans imports and writes backups
// in Rust (toberune-core and toberune-storage). This module mirrors the same
// format, limits and duplicate rules closely enough to try the screens, but
// its results are not evidence of product behavior.
import { cleanInput, cleanName } from './model'
import { kindLabels } from './types'
import type { DuplicatePolicy, Folder, ImportResult, Item, ItemInput } from './types'

export const exportFormat = 'toberune-export'
export const exportVersion = 1
export const importLimits = { bytes: 32 * 1024 * 1024, items: 100_000, folders: 10_000, depth: 32 } as const

export interface ExportFolder { id: string; parentId: string | null; name: string }
export type ExportItem = Required<ItemInput>
export interface ExportFile {
  format: string
  version: number
  exportedAt?: string
  folders: ExportFolder[]
  items: ExportItem[]
}
export interface ImportPlan {
  folders: { parent: number | null; name: string }[]
  items: { folder: number | null; input: Required<ItemInput> }[]
  skipped: number
}
interface Collection { folders: Folder[]; items: Item[] }

const tooMany = '取り込める件数の上限（フォルダー 10,000、リンク 100,000）を超えています。'
const tooDeep = 'フォルダーの階層が深すぎるか、親子関係が循環しています（上限 32 階層）。'

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
function onlyKeys(value: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key))
}
function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string')
}

export function exportCollection(state: Collection, ids: string[] | null): ExportFile {
  let items = [...state.items].sort((a, b) => a.position - b.position)
  let folders = [...state.folders].sort((a, b) => a.position - b.position)
  if (ids) {
    if (!ids.length) throw new Error('書き出す項目を選んでください。')
    if (new Set(ids).size !== ids.length) throw new Error('項目が重複しています。')
    const wanted = new Set(ids)
    items = items.filter((item) => wanted.has(item.id))
    if (items.length !== ids.length) throw new Error('項目が見つかりません。')
    const parents = new Map(state.folders.map((folder) => [folder.id, folder.parentId]))
    const needed = new Set<string>()
    for (const item of items) {
      for (let cursor = item.folderId; cursor !== null && !needed.has(cursor); cursor = parents.get(cursor) ?? null) {
        needed.add(cursor)
      }
    }
    folders = folders.filter((folder) => needed.has(folder.id))
  }
  return {
    format: exportFormat,
    version: exportVersion,
    folders: folders.map(({ id, parentId, name }) => ({ id, parentId, name })),
    items: items.map(({ name, target, kind, folderId, memo, tags, aliases, favorite, pinned, args }) =>
      ({ name, target, kind, folderId, memo, tags, aliases, favorite, pinned, args })),
  }
}

/** The same checks as ExportFile::into_plan: references, cycles, depth and every item. */
export function planFromExport(value: unknown): ImportPlan {
  if (!record(value) || value.format !== exportFormat) throw new Error('Toberune の書き出しファイルではありません。')
  if (value.version !== exportVersion) {
    throw new Error('このファイルの形式バージョンには対応していません。新しい Toberune で書き出されたファイルの可能性があります。')
  }
  const invalid = '書き出しファイルの項目に不明な値か不正な値があります。'
  if (!onlyKeys(value, ['format', 'version', 'exportedAt', 'folders', 'items']) ||
      !Array.isArray(value.folders) || !Array.isArray(value.items)) throw new Error(invalid)
  if (value.folders.length > importLimits.folders || value.items.length > importLimits.items) throw new Error(tooMany)
  const folders = value.folders.map((folder: unknown) => {
    if (!record(folder) || !onlyKeys(folder, ['id', 'parentId', 'name']) || typeof folder.id !== 'string' ||
        typeof folder.name !== 'string' || !(folder.parentId == null || typeof folder.parentId === 'string')) throw new Error(invalid)
    return { id: folder.id, parentId: (folder.parentId ?? null) as string | null, name: folder.name }
  })
  const index = new Map<string, number>()
  folders.forEach((folder, position) => {
    if (!folder.id || index.has(folder.id)) throw new Error('フォルダーの ID が空か重複しています。')
    index.set(folder.id, position)
  })
  const lookup = (id: string | null) => {
    if (id === null) return null
    const found = index.get(id)
    if (found === undefined) throw new Error('存在しないフォルダーを参照しています。')
    return found
  }
  const parents = folders.map((folder) => lookup(folder.parentId))
  const depth = parents.map((_, start) => {
    let levels = 0
    for (let cursor: number | null = start; cursor !== null; cursor = parents[cursor]) {
      if (++levels > importLimits.depth) throw new Error(tooDeep)
    }
    return levels
  })
  const order = folders.map((_, position) => position).sort((a, b) => depth[a] - depth[b])
  const placed = new Map(order.map((old, position) => [old, position]))
  const fields = ['name', 'target', 'kind', 'folderId', 'memo', 'tags', 'aliases', 'favorite', 'pinned', 'args']
  return {
    folders: order.map((old) => ({
      parent: parents[old] === null ? null : placed.get(parents[old]!)!,
      name: cleanName(folders[old].name),
    })),
    items: value.items.map((item: unknown) => {
      if (!record(item) || !onlyKeys(item, fields) || typeof item.name !== 'string' || typeof item.target !== 'string' ||
          typeof item.kind !== 'string' || !Object.prototype.hasOwnProperty.call(kindLabels, item.kind) ||
          !(item.folderId == null || typeof item.folderId === 'string') ||
          (item.memo !== undefined && typeof item.memo !== 'string') ||
          [item.tags, item.aliases, item.args].some((list) => list !== undefined && !strings(list)) ||
          [item.favorite, item.pinned].some((flag) => flag !== undefined && typeof flag !== 'boolean')) throw new Error(invalid)
      const old = lookup((item.folderId ?? null) as string | null)
      return { folder: old === null ? null : placed.get(old)!, input: cleanInput({ ...(item as unknown as ItemInput), folderId: null }) }
    }),
    skipped: 0,
  }
}

/** An HTTP(S) address with a host, as the Rust reader accepts it. */
export function webUrl(text: string): string | null {
  const url = text.trim()
  // eslint-disable-next-line no-control-regex
  if (!url || url.length > 32767 || /[\s\u0000-\u001f\u007f-\u009f\\]/u.test(url)) return null
  const match = /^(https?):\/\/([^/?#]*)/iu.exec(url)
  if (!match) return null
  const host = match[2].split('@').pop() ?? ''
  return (host.startsWith('[') ? host : host.split(':')[0]) ? url : null
}

function label(text: string | null | undefined): string {
  const words = (text ?? '').split(/[\s\p{Cc}]+/u).filter(Boolean).join(' ')
  return Array.from(words).slice(0, 1024).join('').trimEnd()
}

/** The browser's HTML parser stands in for the Rust tokenizer in the preview. */
export function planFromBookmarks(html: string): ImportPlan {
  if (!/^\s*<!doctype netscape-bookmark-file-1>/iu.test(html.replace(/^\ufeff/u, ''))) {
    throw new Error('ブラウザーのブックマーク HTML（Netscape 形式）ではありません。')
  }
  if (html.includes('\0')) throw new Error('ファイルに NUL 文字が含まれています。')
  const document = new DOMParser().parseFromString(html, 'text/html')
  const plan: ImportPlan = { folders: [], items: [], skipped: 0 }
  function walk(list: Element, parent: number | null, depth: number) {
    for (const child of Array.from(list.children)) {
      if (child.tagName === 'P' || child.tagName === 'DL') { walk(child, parent, depth); continue }
      if (child.tagName !== 'DT') continue
      const heading = child.querySelector(':scope > h3')
      const link = child.querySelector(':scope > a')
      const description = child.nextElementSibling?.tagName === 'DD' ? child.nextElementSibling : null
      if (heading) {
        if (plan.folders.length >= importLimits.folders) throw new Error('フォルダーが多すぎます（上限 10,000）。')
        if (depth >= importLimits.depth) throw new Error('フォルダーの階層が深すぎます（上限 32 階層）。')
        plan.folders.push({ parent, name: label(heading.textContent) || '名前のないフォルダー' })
        const nested = child.querySelector(':scope > dl') ?? description?.querySelector(':scope > dl')
        if (nested) walk(nested, plan.folders.length - 1, depth + 1)
      } else if (link) {
        const target = webUrl(link.getAttribute('href') ?? '')
        if (!target) { plan.skipped += 1; continue }
        if (plan.items.length >= importLimits.items) throw new Error('リンクが多すぎます（上限 100,000）。')
        const keyword = label(link.getAttribute('shortcuturl'))
        const memo = description ? Array.from(description.childNodes).filter((node) => node.nodeType === Node.TEXT_NODE)
          .map((node) => node.textContent ?? '').join('').split('\n').map((line) => line.trim()).join('\n').trim() : ''
        try {
          plan.items.push({
            folder: parent,
            input: cleanInput({
              name: label(link.textContent) || target.slice(0, 1024), target, kind: 'web', memo,
              tags: (link.getAttribute('tags') ?? '').split(',').map(label).filter(Boolean),
              aliases: keyword ? [keyword] : [],
            }),
          })
        } catch {
          plan.skipped += 1
        }
      }
    }
  }
  const root = document.querySelector('dl')
  if (root) walk(root, null, 0)
  return plan
}

/**
 * Adds the plan after the existing rows, mutating a draft that the caller
 * commits only if this returns. Duplicate and folder rules match import_plan.
 */
export function applyPlan(state: Collection, plan: ImportPlan, policy: DuplicatePolicy, container: string | null,
  newId: () => string): Omit<ImportResult, 'file'> {
  const count = plan.folders.length
  if (plan.folders.some((folder, index) => folder.parent !== null && folder.parent >= index) ||
      plan.items.some((item) => item.folder !== null && item.folder >= count)) {
    throw new Error('取り込むフォルダーの順序が正しくありません。')
  }
  const seen = new Set(state.items.map((item) => item.target))
  const kept: ImportPlan['items'] = []
  for (const item of plan.items) {
    if (policy === 'skip') {
      if (seen.has(item.input.target)) continue
      seen.add(item.input.target)
    }
    kept.push(item)
  }
  const create = plan.folders.map(() => policy === 'add')
  if (policy === 'skip') {
    const source = new Array<number>(count).fill(0)
    const added = new Array<number>(count).fill(0)
    for (const item of plan.items) if (item.folder !== null) source[item.folder] += 1
    for (const item of kept) if (item.folder !== null) added[item.folder] += 1
    for (let index = count - 1; index >= 0; index--) {
      const parent = plan.folders[index].parent
      if (parent !== null) { source[parent] += source[index]; added[parent] += added[index] }
    }
    for (let index = count - 1; index >= 0; index--) {
      create[index] ||= added[index] > 0 || source[index] === 0
      const parent = plan.folders[index].parent
      if (create[index] && parent !== null) create[parent] = true
    }
  }
  let position = state.folders.reduce((max, row) => Math.max(max, row.position), -1) + 1
  let folders = 0
  const addFolder = (name: string, parentId: string | null) => {
    const folder = { id: newId(), parentId, name: cleanName(name), position: position++ }
    state.folders.push(folder)
    folders += 1
    return folder.id
  }
  const root = container !== null && (kept.length > 0 || create.includes(true)) ? addFolder(container, null) : null
  const ids: (string | null)[] = plan.folders.map(() => null)
  plan.folders.forEach((folder, index) => {
    if (create[index]) ids[index] = addFolder(folder.name, folder.parent === null ? root : ids[folder.parent])
  })
  const first = state.items.reduce((max, row) => Math.max(max, row.position), -1) + 1
  kept.forEach((item, offset) => {
    state.items.push({
      ...cleanInput(item.input), id: newId(), position: first + offset,
      folderId: item.folder === null ? root : ids[item.folder],
    })
  })
  return { folders, added: kept.length, duplicates: plan.items.length - kept.length, skipped: plan.skipped }
}

/** Preview stand-in for the native open dialog. Resolves null when cancelled. */
export function pickTextFile(accept: string): Promise<{ name: string; text: string } | null> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = accept
    input.addEventListener('change', () => {
      const file = input.files?.[0]
      if (!file) { resolve(null); return }
      if (file.size > importLimits.bytes) { reject(new Error('ファイルが大きすぎます（上限 32 MiB）。')); return }
      file.text().then((text) => resolve({ name: file.name, text }), () => reject(new Error('ファイルを読み取れません。')))
    }, { once: true })
    input.addEventListener('cancel', () => resolve(null), { once: true })
    input.click()
  })
}

/** Preview stand-in for the native save dialog: the browser downloads the file. */
export function downloadText(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

/** The Rust backup names: UTC time and a same-second sequence. */
export function backupName(kind: 'backup' | 'beforeRestore', time: number, taken: Set<string>): string {
  const stamp = new Date(Math.floor(time / 1000) * 1000).toISOString().replace(/[-:]/gu, '').replace('T', '-').slice(0, 15)
  const prefix = kind === 'backup' ? 'toberune-' : 'before-restore-'
  for (let sequence = 0; sequence < 100; sequence++) {
    const name = prefix + stamp + (sequence ? '-' + sequence : '') + '.sqlite3'
    if (!taken.has(name)) return name
  }
  throw new Error('同じ時刻のバックアップが多すぎます。')
}
