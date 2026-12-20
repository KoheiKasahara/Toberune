import { prototypeCollection } from './fixtures'
import { classifyTarget, cleanInput, cleanName, inputFromTarget, queryItems, usageFrom, validateDropTargets, webUrlFromInput } from './model'
import type { Launch } from './model'
import { simulateLaunch } from './mock-launch'
import { persistentValue } from './mock-persistence'
import type { MockStorage } from './mock-persistence'
import { applySettings, initialSettings } from './mock-settings'
import { applyPlan, backupName, downloadText, exportCollection, pickTextFile, planFromBookmarks, planFromExport } from './mock-transfer'
import { dismissMockWindow, mockShownEvent, navigateMockWindow } from './mock-windows'
import { kindLabels } from './types'
import type { BackupEntry, BackupKind, Folder, Item, ItemInput, LauncherApi, Settings, WindowKind } from './types'

interface Collection {
  version: 1
  folders: Folder[]
  items: Item[]
  /** Retained launches, oldest first. Saved data from before the history has none. */
  history: Launch[]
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
function isLaunch(value: unknown): value is Launch {
  return record(value) && typeof value.itemId === 'string' && Number.isSafeInteger(value.at)
}
function decodeCollection(value: unknown): Collection {
  const history = record(value) && value.history !== undefined ? value.history : []
  if (!record(value) || value.version !== 1 || !Array.isArray(value.items) || !Array.isArray(value.folders) ||
      !value.items.every(isItem) || !value.folders.every(isFolder) || !Array.isArray(history) ||
      !history.every(isLaunch)) throw new Error('無効なデータ形式です。')
  return { version: 1, folders: value.folders, items: value.items, history }
}
interface MockBackup extends BackupEntry { data: Omit<Collection, 'version'> }
interface Backups { version: 1; entries: MockBackup[] }
// The browser keeps the same number of generations as the Windows app.
const generations: Record<BackupKind, number> = { backup: 10, beforeRestore: 3 }
function decodeBackups(value: unknown): Backups {
  if (!record(value) || value.version !== 1 || !Array.isArray(value.entries)) throw new Error('無効なバックアップ形式です。')
  return {
    version: 1,
    entries: value.entries.map((entry: unknown) => {
      if (!record(entry) || typeof entry.name !== 'string' || (entry.kind !== 'backup' && entry.kind !== 'beforeRestore') ||
          !Number.isSafeInteger(entry.createdAt) || !Number.isSafeInteger(entry.size)) throw new Error('無効なバックアップ形式です。')
      const { folders, items, history } = decodeCollection({ version: 1, ...(record(entry.data) ? entry.data : {}) })
      return { name: entry.name, kind: entry.kind, createdAt: entry.createdAt as number, size: entry.size as number, data: { folders, items, history } }
    }),
  }
}
function shownBackup({ name, kind, createdAt, size }: MockBackup): BackupEntry {
  return { name, kind, createdAt, size }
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
    () => ({ version: 1, ...prototypeCollection(), history: [] }), decodeCollection)
  const preferences = persistentValue<Settings>('toberune.mock.settings.v1', storage, initialSettings, (value) => {
    if (!record(value)) throw new Error('設定の形式が無効です。')
    return applySettings(initialSettings(), value)
  })
  const backups = persistentValue<Backups>('toberune.mock.backups.v1', storage, () => ({ version: 1, entries: [] }), decodeBackups)
  // Entries stay in creation order; the oldest of a kind beyond its limit is removed.
  const saveBackup = (kind: BackupKind) => backups.change((state) => {
    // Like the Windows backup, a generation holds the launch history with the items.
    const { folders, items, history } = collection.read()
    const now = Date.now()
    const data = structuredClone({ folders, items, history })
    const entry = {
      name: backupName(kind, now, new Set(state.entries.map((existing) => existing.name))),
      kind, createdAt: Math.floor(now / 1000) * 1000, size: JSON.stringify(data).length, data,
    }
    state.entries.push(entry)
    const excess = state.entries.filter((existing) => existing.kind === kind).length - generations[kind]
    if (excess > 0) {
      const removed = new Set(state.entries.filter((existing) => existing.kind === kind).slice(0, excess))
      state.entries = state.entries.filter((existing) => !removed.has(existing))
    }
    return shownBackup(entry)
  })
  let mainEditing = false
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
    list: async (query = {}) => {
      const { items, history } = collection.read()
      return structuredClone(queryItems(items, query, usageFrom(history)))
    },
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
    deleteItems: (ids) => collection.change((state) => {
      const rows = new Set(selectedRows(state, ids))
      state.items = state.items.filter((item) => !rows.has(item))
      state.history = state.history.filter((entry) => !ids.includes(entry.itemId))
    }),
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
    launchItem: async (id, confirmed = false, expected) => {
      const { recordHistory, historyLimit, confirmLaunch } = preferences.read()
      const result = simulateLaunch(byId(collection.read().items, id), confirmed, expected, confirmLaunch)
      // Like the desktop, only a launch that went ahead is recorded, and a
      // failed record does not fail the launch.
      if (result === 'simulated' && recordHistory) {
        await collection.change((state) => {
          if (state.items.some((item) => item.id === id)) {
            state.history = [...state.history, { itemId: id, at: Date.now() }].slice(-historyLimit)
          }
        }).catch(() => undefined)
      }
      return result
    },
    clearHistory: () => collection.change((state) => { state.history = [] }),
    historySize: async () => collection.read().history.length,
    openUrl: async (url) => {
      if (webUrlFromInput(url) !== url) throw new Error('HTTP(S) の URL を入力してください。')
      return 'simulated'
    },
    webSearch: async (text) => {
      if (!text.trim()) throw new Error('検索する語を入力してください。')
      if (preferences.read().searchEngine === 'none') throw new Error('設定で Web 検索に使うサイトを選んでください。')
      return 'simulated'
    },
    importBookmarks: async (duplicates, folderName) => {
      const file = await pickTextFile('.html,.htm,text/html')
      if (!file) return null
      const plan = planFromBookmarks(file.text)
      const container = cleanName(folderName)
      return { ...await collection.change((state) => applyPlan(state, plan, duplicates, container, newId)), file: file.name }
    },
    importData: async (duplicates) => {
      const file = await pickTextFile('.json,application/json')
      if (!file) return null
      let value: unknown
      try { value = JSON.parse(file.text.replace(/^\ufeff/u, '')) }
      catch { throw new Error('JSON として読み取れないか、Toberune の書き出しファイルではありません。') }
      const plan = planFromExport(value)
      return { ...await collection.change((state) => applyPlan(state, plan, duplicates, null, newId)), file: file.name }
    },
    exportData: async (ids, fileName) => {
      const data = exportCollection(collection.read(), ids)
      data.exportedAt = new Date().toISOString().replace(/\.\d{3}Z$/u, 'Z')
      downloadText(fileName, JSON.stringify(data, null, 2) + '\n')
      return { folders: data.folders.length, items: data.items.length, file: fileName }
    },
    listBackups: async () => backups.read().entries.map(shownBackup).reverse(),
    createBackup: () => saveBackup('backup'),
    restoreBackup: async (name) => {
      const chosen = backups.read().entries.find((entry) => entry.name === name)
      if (!chosen) throw new Error('バックアップが見つかりません。')
      const safety = await saveBackup('beforeRestore')
      await collection.change((state) => {
        state.folders = structuredClone(chosen.data.folders)
        state.items = structuredClone(chosen.data.items)
        // The current settings stay, so the restored history follows the current limit.
        state.history = structuredClone(chosen.data.history).slice(-preferences.read().historyLimit)
      })
      return safety
    },
    itemIcon: async () => null,
    onDropPaths: async () => noListener(),
    getSettings: async () => structuredClone(preferences.read()),
    updateSettings: async (patch) => {
      const settings = await preferences.change((current) => Object.assign(current, applySettings(current, patch)))
      // A lower limit applies now instead of at the next launch.
      if (collection.read().history.length > settings.historyLimit) {
        await collection.change((state) => { state.history = state.history.slice(-settings.historyLimit) })
      }
      return settings
    },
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
