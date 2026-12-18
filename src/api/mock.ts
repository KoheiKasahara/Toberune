import { prototypeCollection } from './fixtures'
import { classifyTarget, cleanInput, cleanName, inputFromTarget, queryItems, validateDropTargets, webUrlFromInput } from './model'
import { simulateLaunch } from './mock-launch'
import { persistentValue } from './mock-persistence'
import type { MockStorage } from './mock-persistence'
import { applySettings, initialSettings } from './mock-settings'
import { dismissMockWindow, mockShownEvent, navigateMockWindow } from './mock-windows'
import { kindLabels, UNDO_DELETE_LIMIT } from './types'
import type { Folder, Item, ItemInput, LauncherApi, Settings, WindowKind } from './types'

interface Collection {
  version: 1
  folders: Folder[]
  items: Item[]
}
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string')
}
function isFolder(value: unknown): value is Folder {
  return record(value) && typeof value.id === 'string' && typeof value.name === 'string' &&
    (value.parentId === null || typeof value.parentId === 'string') && Number.isSafeInteger(value.position)
}
function isItem(value: unknown): value is Item {
  return record(value) && typeof value.id === 'string' && typeof value.name === 'string' &&
    typeof value.target === 'string' && typeof value.kind === 'string' &&
    Object.prototype.hasOwnProperty.call(kindLabels, value.kind) &&
    (value.folderId === null || typeof value.folderId === 'string') && Number.isSafeInteger(value.position) &&
    typeof value.memo === 'string' && typeof value.favorite === 'boolean' && typeof value.pinned === 'boolean' &&
    strings(value.tags) && strings(value.aliases) && strings(value.args)
}
function decodeCollection(value: unknown): Collection {
  if (!record(value) || value.version !== 1 || !Array.isArray(value.items) || !Array.isArray(value.folders) ||
      !value.items.every(isItem) || !value.folders.every(isFolder)) throw new Error('無効なデータ形式です。')
  return { version: 1, folders: value.folders, items: value.items }
}
function byId<T extends { id: string }>(list: T[], id: string): T {
  const value = list.find((entry) => entry.id === id)
  if (!value) throw new Error('指定した項目またはフォルダが見つかりません。')
  return value
}
function checkFolder(state: Collection, id: string | null): void {
  if (id !== null) byId(state.folders, id)
}
function newId(): string {
  return Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) => n.toString(16).padStart(8, '0')).join('')
}
function nextPosition(rows: { position: number }[]): number {
  return rows.reduce((max, row) => Math.max(max, row.position), -1) + 1
}
function insert(state: Collection, inputs: ItemInput[]): Item[] {
  const first = nextPosition(state.items)
  const rows = inputs.map((input, index) => {
    const clean = cleanInput(input)
    checkFolder(state, clean.folderId)
    return { ...clean, id: newId(), position: first + index }
  })
  state.items.push(...rows)
  return rows
}
function selectedRows(state: Collection, ids: string[]): Item[] {
  if (new Set(ids).size !== ids.length) throw new Error('項目が重複しています。')
  const byItemId = new Map(state.items.map((item) => [item.id, item]))
  return ids.map((id) => {
    const item = byItemId.get(id)
    if (!item) throw new Error('指定した項目が見つかりません。')
    return item
  })
}
// Undefined destination preserves every parent; null explicitly moves items to the root.
function move(state: Collection, ids: string[], beforeId: string | null, destination?: string | null): void {
  if (!ids.length) return
  const rows = selectedRows(state, ids)
  if (destination !== undefined) checkFolder(state, destination)
  let first = nextPosition(state.items)
  if (beforeId !== null) {
    const anchor = byId(state.items, beforeId)
    if (ids.includes(beforeId) || (destination !== undefined && anchor.folderId !== destination)) {
      throw new Error('移動先には有効な選択外の項目を指定してください。')
    }
    first = anchor.position
    for (const item of state.items) if (item.position >= first) item.position += rows.length
  }
  rows.forEach((item, index) => {
    item.position = first + index
    if (destination !== undefined) item.folderId = destination
  })
}
function noListener(): () => void { return () => undefined }

export function createMockApi(storage?: MockStorage): LauncherApi {
  const collection = persistentValue<Collection>('toberune.mock.v1', storage,
    () => ({ version: 1, ...prototypeCollection() }), decodeCollection)
  const preferences = persistentValue<Settings>('toberune.mock.settings.v1', storage, initialSettings, (value) => {
    if (!record(value)) throw new Error('設定の形式が無効です。')
    return applySettings(initialSettings(), value)
  })
  let mainEditing = false
  // Like the desktop process, the latest deletion is kept in memory only.
  let deleted: Item[] = []
  const requestExit = () => {
    if (mainEditing) {
      navigateMockWindow('main')
      window.dispatchEvent(new CustomEvent('toberune:mock-main-close', { detail: 'exit' }))
    } else {
      navigateMockWindow('exit')
    }
  }
  return {
    mode: 'mock',
    list: async (query = {}) => structuredClone(queryItems(collection.read().items, query)),
    folders: async () => structuredClone([...collection.read().folders].sort((a, b) => a.position - b.position)),
    getItem: async (id) => structuredClone(byId(collection.read().items, id)),
    createItem: (input) => collection.change((state) => insert(state, [input])[0]),
    createItems: (inputs) => collection.change((state) => insert(state, inputs)),
    updateItem: (id, input) => collection.change((state) => {
      const row = byId(state.items, id)
      const clean = cleanInput(input)
      checkFolder(state, clean.folderId)
      if (row.folderId !== clean.folderId) row.position = nextPosition(state.items)
      return Object.assign(row, clean)
    }),
    setPinned: (id, pinned) => collection.change((state) => Object.assign(byId(state.items, id), { pinned })),
    setFavorite: (id, favorite) => collection.change((state) => Object.assign(byId(state.items, id), { favorite })),
    duplicateItems: (ids) => collection.change((state) => insert(state, selectedRows(state, ids).map((row) => ({
      ...row, name: row.name + ' のコピー',
    })))),
    deleteItems: async (ids) => {
      const removed = await collection.change((state) => {
        const rows = selectedRows(state, ids)
        const set = new Set(rows)
        state.items = state.items.filter((item) => !set.has(item))
        return rows
      })
      const undoable = removed.length <= UNDO_DELETE_LIMIT
      deleted = undoable ? removed : []
      return undoable
    },
    undoDelete: async () => {
      const rows = deleted
      if (!rows.length) throw new Error('元に戻せる削除はありません。')
      const restored = await collection.change((state) => {
        const present = new Set(state.items.map((item) => item.id))
        if (rows.some((row) => present.has(row.id))) throw new Error('同じ項目がすでにあるため元に戻せません。')
        const folders = new Set(state.folders.map((folder) => folder.id))
        const items = rows.map((row) => ({ ...row, folderId: row.folderId !== null && folders.has(row.folderId) ? row.folderId : null }))
        state.items.push(...items)
        return items.length
      })
      deleted = []
      return restored
    },
    moveItems: (ids, folderId, beforeId = null) => collection.change((state) => move(state, ids, beforeId, folderId)),
    reorderItems: (ids, beforeId = null) => collection.change((state) => move(state, ids, beforeId)),
    createFolder: (name, parentId = null) => collection.change((state) => {
      checkFolder(state, parentId)
      const folder = { id: newId(), name: cleanName(name), parentId, position: nextPosition(state.folders) }
      state.folders.push(folder)
      return folder
    }),
    renameFolder: (id, name) => collection.change((state) => Object.assign(byId(state.folders, id), { name: cleanName(name) })),
    moveFolder: (id, parentId, beforeId) => collection.change((state) => {
      const folder = byId(state.folders, id)
      const visited = new Set([id])
      for (let cursor = parentId; cursor !== null; cursor = byId(state.folders, cursor).parentId) {
        if (visited.has(cursor)) throw new Error('自分自身や子孫を親フォルダにはできません。')
        visited.add(cursor)
      }
      if (typeof beforeId === 'string') {
        const anchor = byId(state.folders, beforeId)
        if (anchor.id === id || anchor.parentId !== parentId) {
          throw new Error('移動先には同じ階層にある別のフォルダを指定してください。')
        }
        const position = anchor.position
        if (folder.parentId === parentId && folder.position < position &&
            !state.folders.some((entry) => entry.parentId === parentId && entry.position > folder.position && entry.position < position)) return
        for (const entry of state.folders) if (entry.position >= position) entry.position += 1
        folder.position = position
        folder.parentId = parentId
      } else {
        const laterSibling = state.folders.some((entry) => entry.parentId === parentId && entry.position > folder.position)
        if (folder.parentId === parentId && (beforeId === undefined || !laterSibling)) return
        folder.position = nextPosition(state.folders)
        folder.parentId = parentId
      }
    }),
    deleteFolder: (id) => collection.change((state) => {
      const { parentId } = byId(state.folders, id)
      for (const folder of state.folders) if (folder.parentId === id) folder.parentId = parentId
      for (const row of state.items) if (row.folderId === id) row.folderId = parentId
      state.folders = state.folders.filter((folder) => folder.id !== id)
    }),
    detectKind: async (target) => classifyTarget(target),
    importPaths: async (paths, folderId) => {
      const inputs = validateDropTargets(paths).map((target) => inputFromTarget(target, folderId))
      return collection.change((state) => insert(state, inputs))
    },
    launchItem: async (id, confirmed = false, expected) => simulateLaunch(byId(collection.read().items, id), confirmed, expected),
    openUrl: async (url) => {
      if (webUrlFromInput(url) !== url) throw new Error('HTTP(S) の URL を入力してください。')
      return 'simulated'
    },
    webSearch: async (text) => {
      if (!text.trim()) throw new Error('検索する語を入力してください。')
      if (preferences.read().searchEngine === 'none') throw new Error('設定で Web 検索に使うサイトを選んでください。')
      return 'simulated'
    },
    itemIcon: async () => null,
    onDropPaths: async () => noListener(),
    getSettings: async () => structuredClone(preferences.read()),
    updateSettings: (patch) => preferences.change((current) => Object.assign(current, applySettings(current, patch))),
    getStartupNotice: async () => null,
    onChange: async (handler) => collection.subscribe(handler),
    onSettingsChange: async (handler) => preferences.subscribe(handler),
    onWindowShown: async (handler) => {
      const receive = (event: Event) => handler((event as CustomEvent<WindowKind>).detail)
      window.addEventListener(mockShownEvent, receive)
      return () => window.removeEventListener(mockShownEvent, receive)
    },
    onHotkeyError: async () => noListener(),
    setMainEditing: async (editing) => { mainEditing = editing },
    onMainCloseRequested: async (handler) => {
      const receive = () => handler('exit')
      window.addEventListener('toberune:mock-main-close', receive)
      return () => window.removeEventListener('toberune:mock-main-close', receive)
    },
    showWindow: async (kind) => navigateMockWindow(kind),
    hideWindow: async (kind) => {
      if (kind === 'main') {
        const action = preferences.read().closeAction
        if (action === 'exit') requestExit()
        else navigateMockWindow(action)
      } else {
        await dismissMockWindow()
      }
    },
    minimizeMain: async () => navigateMockWindow('tray'),
    toggleMaximizeMain: async () => undefined,
    isMainMaximized: async () => false,
    onMainMaximized: async () => noListener(),
    exitApp: async () => requestExit(),
    setFloatExpanded: async () => undefined,
    startFloatDrag: async () => undefined,
  }
}
