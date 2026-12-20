export const kindLabels = {
  web: 'Web', file: 'ファイル', folder: 'フォルダ', app: 'アプリ',
  shortcut: 'ショートカット', script: 'スクリプト', unc: '共有', uri: 'URI',
} as const

export type ItemKind = keyof typeof kindLabels
/** Recent and frequent list only launched items, each in its own order. */
export type Scope = 'all' | 'folder' | 'favorites' | 'pinned' | 'recent' | 'frequent'
/** Recent and frequent put launched items first and are always newest or most first. */
export type SortKey = 'manual' | 'name' | 'kind' | 'target' | 'tags' | 'recent' | 'frequent'
/** Relevance ranks name and alias matches for quick search. It is never a saved list order. */
export type ListSort = SortKey | 'relevance'
export const searchEngineLabels = { google: 'Google', bing: 'Bing', duckduckgo: 'DuckDuckGo', none: '使わない' } as const
export type SearchEngine = keyof typeof searchEngineLabels
export type Column = 'name' | 'kind' | 'target' | 'tags'
export type RuntimeMode = 'desktop' | 'mock' | 'unavailable'
export type WindowKind = 'main' | 'quick' | 'float' | 'settings' | 'tray'
export type LaunchResult = 'opened' | 'confirmationRequired' | 'simulated'
export type Unsubscribe = () => void

export interface Folder {
  id: string
  parentId: string | null
  name: string
  position: number
}
export interface ItemInput {
  name: string
  target: string
  kind: ItemKind
  folderId?: string | null
  memo?: string
  tags?: string[]
  aliases?: string[]
  favorite?: boolean
  pinned?: boolean
  args?: string[]
}
export interface Item extends Required<ItemInput> {
  id: string
  position: number
}
export type LaunchTarget = Pick<Item, 'target' | 'kind' | 'args'>
export interface ListQuery {
  scope?: Scope
  folderId?: string | null
  text?: string
  kind?: ItemKind | null
  sort?: ListSort
  descending?: boolean
  offset?: number
  limit?: number
}
export interface ItemPage { items: Item[]; total: number }
export interface DropPosition { x: number; y: number }
export interface Settings {
  theme: 'light' | 'dark'
  view: 'list' | 'cards'
  sort: SortKey
  descending: boolean
  columnWidths: Partial<Record<Column, number>>
  hotkey: string
  closeAction: 'tray' | 'float' | 'exit'
  autostart: boolean
  startupMode: 'main' | 'tray' | 'float'
  floatMode: 'dock' | 'button' | 'edge'
  alwaysOnTop: boolean
  searchEngine: SearchEngine
  /** Successful launches are added to the history only while this is on. */
  recordHistory: boolean
  /** The number of launches the history retains, 10 to 10,000. */
  historyLimit: number
  /** Applications, scripts, shortcuts, custom URIs and similar targets ask before launching only while this is on. */
  confirmLaunch: boolean
}
/** What an import does with a link whose target is already registered or repeated in the file. */
export type DuplicatePolicy = 'skip' | 'add'
export interface ImportResult {
  folders: number
  added: number
  duplicates: number
  /** Entries left out while reading, such as javascript: links. */
  skipped: number
  file: string
}
export interface ExportResult { folders: number; items: number; file: string }
export type BackupKind = 'backup' | 'beforeRestore'
export interface BackupEntry {
  name: string
  kind: BackupKind
  /** UTC milliseconds since the Unix epoch. */
  createdAt: number
  size: number
}
export const defaultSettings: Readonly<Settings> = {
  theme: 'light', view: 'list', sort: 'manual', descending: false, columnWidths: {},
  hotkey: 'Alt+K', closeAction: 'tray', autostart: false,
  startupMode: 'main', floatMode: 'dock', alwaysOnTop: true, searchEngine: 'google',
  recordHistory: true, historyLimit: 1000, confirmLaunch: true,
}
export interface LauncherApi {
  readonly mode: RuntimeMode
  list(query?: ListQuery): Promise<ItemPage>
  folders(): Promise<Folder[]>
  getItem(id: string): Promise<Item>
  createItem(input: ItemInput): Promise<Item>
  createItems(inputs: ItemInput[]): Promise<Item[]>
  updateItem(id: string, input: ItemInput): Promise<Item>
  setFavorite(id: string, favorite: boolean): Promise<Item>
  setPinned(id: string, pinned: boolean): Promise<Item>
  duplicateItems(ids: string[]): Promise<Item[]>
  deleteItems(ids: string[]): Promise<void>
  moveItems(ids: string[], folderId: string | null, beforeId?: string | null): Promise<void>
  reorderItems(ids: string[], beforeId?: string | null): Promise<void>
  createFolder(name: string, parentId?: string | null): Promise<Folder>
  renameFolder(id: string, name: string): Promise<Folder>
  moveFolder(id: string, parentId: string | null, beforeId?: string | null): Promise<void>
  deleteFolder(id: string): Promise<void>
  launchItem(id: string, confirmed?: boolean, expected?: LaunchTarget): Promise<LaunchResult>
  /** Opens an unregistered HTTP(S) URL typed into quick search. */
  openUrl(url: string): Promise<LaunchResult>
  /** Searches the text with the configured search engine in the default browser. */
  webSearch(text: string): Promise<LaunchResult>
  /** Removes every retained launch. */
  clearHistory(): Promise<void>
  /** The number of retained launches. */
  historySize(): Promise<number>
  detectKind(target: string): Promise<ItemKind>
  itemIcon(id: string): Promise<string | null>
  importPaths(paths: string[], folderId: string | null): Promise<Item[]>
  onDropPaths(handler: (paths: string[], position: DropPosition) => void): Promise<Unsubscribe>
  /** Asks the user for a Netscape bookmark file. Null when the choice is cancelled. */
  importBookmarks(duplicates: DuplicatePolicy, folderName: string): Promise<ImportResult | null>
  /** Asks the user for a Toberune export file. Null when the choice is cancelled. */
  importData(duplicates: DuplicatePolicy): Promise<ImportResult | null>
  /** Every item, or the listed items and the folders above them. Null when cancelled. */
  exportData(ids: string[] | null, fileName: string): Promise<ExportResult | null>
  listBackups(): Promise<BackupEntry[]>
  createBackup(): Promise<BackupEntry>
  /** Returns the generation that saved the replaced data. */
  restoreBackup(name: string): Promise<BackupEntry>
  getSettings(): Promise<Settings>
  updateSettings(patch: Partial<Settings>): Promise<Settings>
  getStartupNotice(): Promise<string | null>
  onChange(handler: () => void): Promise<Unsubscribe>
  onSettingsChange(handler: () => void): Promise<Unsubscribe>
  onWindowShown(handler: (kind: WindowKind) => void): Promise<Unsubscribe>
  onHotkeyError(handler: (message: string) => void): Promise<Unsubscribe>
  setMainEditing(editing: boolean): Promise<void>
  onMainCloseRequested(handler: (action: 'exit') => void): Promise<Unsubscribe>
  showWindow(kind: WindowKind): Promise<void>
  hideWindow(kind: WindowKind): Promise<void>
  setFloatExpanded(expanded: boolean, detailed?: boolean, pinCount?: number): Promise<void>
  startFloatDrag(): Promise<void>
  minimizeMain(): Promise<void>
  toggleMaximizeMain(): Promise<void>
  isMainMaximized(): Promise<boolean>
  onMainMaximized(handler: (maximized: boolean) => void): Promise<Unsubscribe>
  exitApp(): Promise<void>
}
