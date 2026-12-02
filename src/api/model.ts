import { kindLabels } from './types'
import type { Item, ItemInput, ItemKind, ItemPage, ListQuery, SortKey } from './types'

export function classifyTarget(value: string, isDirectory = false): ItemKind {
  const target = value.trim().toLowerCase()
  if (/^https?:\/\//u.test(target)) return 'web'
  if (target.startsWith('\\\\?\\unc\\') || (target.startsWith('\\\\') && !target.startsWith('\\\\?\\'))) return 'unc'
  if (/^[a-z][a-z\d+.-]+:/u.test(target)) return 'uri'
  if (isDirectory || /[/\\]$/u.test(target)) return 'folder'
  if (/\.(exe|com)$/u.test(target)) return 'app'
  if (/\.(lnk|url)$/u.test(target)) return 'shortcut'
  if (/\.(bat|cmd|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|py|sh)$/u.test(target)) return 'script'
  return 'file'
}
// Shell registration accepts drive roots and fully qualified network shares.
// Device namespaces such as \\.\ and \\?\GLOBALROOT are outside this model.
export function isWindowsPath(value: string): boolean {
  const verbatim = value.startsWith('\\\\?\\')
  const plain = verbatim ? value.slice(4) : value
  const reserved = /[<>"|?*:]/u
  if (/^[a-z]:[\\/]/iu.test(plain)) return !reserved.test(plain.slice(3))

  let tail: string
  if (verbatim && /^unc\\/iu.test(plain)) tail = plain.slice(4)
  else if (!verbatim && plain.startsWith('\\\\')) tail = plain.slice(2)
  else return false
  const [server, share] = tail.split(/[\\/]/u)
  return Boolean(server && share && server !== '.' && server !== '..' && share !== '.' && share !== '..' && !reserved.test(tail))
}
export function supportsLaunchArgs(target: string): boolean {
  const trimmed = target.trim()
  return isWindowsPath(trimmed) && !/\p{Cc}/u.test(trimmed) && /\.exe$/iu.test(trimmed)
}

export function validateDropTargets(targets: string[]): string[] {
  if (targets.length === 0 || targets.length > 256) throw new Error('一度に取り込める対象は 1～256 件です。')
  let units = 0
  return targets.map((value) => {
    units += value.length
    if (value.length > 32767 || units > 1048576) throw new Error('取り込み対象の文字数が上限を超えています。')
    const target = value.trim()
    if (target && !/\p{Cc}/u.test(value)) {
      if (isWindowsPath(target)) return target
      if (/^https?:\/\/[^/?#\\]/iu.test(target) && !target.includes('\\')) {
        try {
          if (new URL(target).hostname) return target
        } catch {
          // Report the same input error for an invalid hostname, port, or scheme.
        }
      }
    }
    throw new Error('取り込みには有効な HTTP(S) URL または Windows の絶対パスを指定してください。')
  })
}
export function inputFromTarget(value: string, folderId: string | null = null, isDirectory = false): ItemInput {
  const target = value.trim()
  const kind = classifyTarget(target, isDirectory)
  const leaf = target.replace(/[/\\]+$/u, '').split(/[/\\]/u).pop()
  const name = kind === 'web' || kind === 'uri' ? target : leaf || target
  return { name, target, kind, folderId }
}
function fold(value: string): string {
  return Array.from(value.normalize('NFKC'), (letter) => letter.toLowerCase()).join('')
}
export function cleanName(value: string): string {
  const name = value.trim()
  if (!name || /\p{Cc}/u.test(name)) throw new Error('名前を入力してください。制御文字は使用できません。')
  return name
}
function cleanLabels(labels: string[] = []): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const label of labels) {
    const trimmed = label.trim()
    if (/\p{Cc}/u.test(trimmed)) throw new Error('タグと別名に制御文字は使用できません。')
    const key = fold(trimmed)
    if (trimmed && !seen.has(key)) {
      seen.add(key)
      result.push(trimmed)
    }
  }
  return result
}
export function cleanInput(input: ItemInput): Required<ItemInput> {
  const target = input.target.trim()
  if (!target || /\p{Cc}/u.test(target)) throw new Error('対象を入力してください。制御文字は使用できません。')
  const memo = input.memo ?? ''
  if (memo.includes('\0')) throw new Error('メモに NUL 文字は使用できません。')
  const args = input.args ?? []
  if (args.some((arg) => arg.includes('\0'))) throw new Error('引数に NUL 文字は使用できません。')
  if (!Object.prototype.hasOwnProperty.call(kindLabels, input.kind)) throw new Error('種類が無効です。')
  return {
    name: cleanName(input.name), target, kind: input.kind, folderId: input.folderId ?? null, memo,
    tags: cleanLabels(input.tags), aliases: cleanLabels(input.aliases), favorite: input.favorite ?? false,
    pinned: input.pinned ?? false, args: [...args],
  }
}
function sortValue(item: Item, key: SortKey): string | number {
  switch (key) {
    case 'manual': return item.position
    case 'tags': return fold(item.tags.join('\u001f'))
    case 'kind': return item.kind
    default: return fold(item[key])
  }
}
// SQLite's UTF-8 binary collation follows Unicode scalar order.
function compareText(left: string, right: string): number {
  if (left === right) return 0
  let i = 0
  while (i < left.length && i < right.length) {
    const a = left.codePointAt(i)!
    const b = right.codePointAt(i)!
    if (a !== b) return a - b
    i += a > 0xffff ? 2 : 1
  }
  return left.length - right.length
}
export function queryItems(items: Item[], query: ListQuery = {}): ItemPage {
  const { offset = 0, limit = 100, sort = 'manual' } = query
  if (![offset, limit].every((n) => Number.isInteger(n) && n >= 0 && n <= 0xffff_ffff)) {
    throw new Error('表示範囲が無効です。')
  }
  const terms = fold(query.text ?? '').split(/\s+/u).filter(Boolean)
  const matches = items.filter((item) => {
    if (query.scope === 'folder' && item.folderId !== (query.folderId ?? null)) return false
    if (query.scope === 'favorites' && !item.favorite) return false
    if (query.scope === 'pinned' && !item.pinned) return false
    if (query.kind && item.kind !== query.kind) return false
    if (!terms.length) return true
    const searchable = fold([item.name, item.target, item.memo, ...item.tags, ...item.aliases].join('\u001f'))
    return terms.every((term) => searchable.includes(term))
  })
  const direction = query.descending ? -1 : 1
  const ranked = matches.map((item) => ({ item, key: sortValue(item, sort) }))
  ranked.sort((a, b) => {
    const order = typeof a.key === 'number' && typeof b.key === 'number'
      ? a.key - b.key : compareText(String(a.key), String(b.key))
    return direction * (order || compareText(a.item.id, b.item.id))
  })
  return { items: ranked.slice(offset, offset + limit).map(({ item }) => item), total: matches.length }
}
