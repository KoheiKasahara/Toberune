import { validateDropTargets } from './model'
import type { DropPosition, LauncherApi, Unsubscribe } from './types'

type TauriDrop = { type: 'drop'; paths: string[]; position: DropPosition } | { type: 'enter' | 'over' | 'leave' }
interface TauriBridge {
  core: { invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> }
  event: { listen<T>(event: string, handler: (event: { payload: T }) => void): Promise<Unsubscribe> }
  webview: {
    getCurrentWebview(): {
      onDragDropEvent(handler: (event: { payload: TauriDrop }) => void): Promise<Unsubscribe>
    }
  }
}
declare global {
  interface Window {
    __TAURI__?: TauriBridge
    __TAURI_INTERNALS__?: unknown
    isTauri?: boolean
  }
}
export function hasDesktopHost(): boolean {
  return typeof window !== 'undefined' && Boolean(window.__TAURI__ || window.__TAURI_INTERNALS__ || window.isTauri)
}
function bridge(): TauriBridge {
  if (typeof window === 'undefined' || !window.__TAURI__?.core?.invoke) {
    throw new Error('デスクトップ機能に接続できません。Toberune の Windows アプリで開いてください。')
  }
  return window.__TAURI__
}
function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(typeof error === 'string' ? error : 'デスクトップでの操作に失敗しました。')
}
async function command<T>(name: string, args?: Record<string, unknown>): Promise<T> {
  try { return await bridge().core.invoke<T>(name, args) }
  catch (error) { throw asError(error) }
}
async function listen<T>(name: string, handler: (payload: T) => void): Promise<Unsubscribe> {
  try { return await bridge().event.listen<T>(name, ({ payload }) => handler(payload)) }
  catch (error) { throw asError(error) }
}
/** An optional runtime hint. Unsupported runtimes retain their normal memory policy. */
export function setMainIdle(idle: boolean) {
  return command<void>('set_main_idle', { idle })
}
export function setQuickRunning(running: boolean) {
  return command<void>('set_quick_running', { running })
}

export function createDesktopApi(): LauncherApi {
  return {
    mode: hasDesktopHost() ? 'desktop' : 'unavailable',
    list: (query = {}) => command('list_items', { query }),
    folders: (workspaceId = null) => command('list_folders', { workspaceId }),
    getItem: (id) => command('get_item', { id }),
    createItem: (input, workspaceId = null) => command('create_item', { input, workspaceId }),
    createItems: (inputs, workspaceId = null) => command('create_items', { inputs, workspaceId }),
    updateItem: (id, input) => command('update_item', { id, input }),
    setFavorite: (id, favorite) => command('set_favorite', { id, favorite }),
    setPinned: (id, pinned) => command('set_pinned', { id, pinned }),
    duplicateItems: (ids) => command('duplicate_items', { ids }),
    deleteItems: (ids) => command('delete_items', { ids }),
    trashItems: (ids) => command('trash_items', { ids }),
    restoreItems: (ids) => command('restore_items', { ids }),
    emptyTrash: (workspaceId = null) => command('empty_trash', { workspaceId }),
    trashCount: (workspaceId = null) => command('trash_count', { workspaceId }),
    moveItems: (ids, folderId, beforeId = null) => command('move_items', { ids, folderId, beforeId }),
    reorderItems: (ids, beforeId = null) => command('reorder_items', { ids, beforeId }),
    createFolder: (name, parentId = null, workspaceId = null) => command('create_folder', { name, parentId, workspaceId }),
    renameFolder: (id, name) => command('rename_folder', { id, name }),
    moveFolder: (id, parentId, beforeId) => {
      if (beforeId === undefined) return command('move_folder', { id, parentId })
      if (beforeId === null) return command('move_folder', { id, parentId, beforeId, append: true })
      return command('move_folder', { id, parentId, beforeId })
    },
    deleteFolder: (id) => command('delete_folder', { id }),
    listWorkspaces: () => command('list_workspaces'),
    createWorkspace: (name) => command('create_workspace', { name }),
    renameWorkspace: (id, name) => command('rename_workspace', { id, name }),
    deleteWorkspace: (id) => command('delete_workspace', { id }),
    listSmartFolders: (workspaceId = null) => command('list_smart_folders', { workspaceId }),
    saveSmartFolder: (id, name, criteria, workspaceId = null) => command('save_smart_folder', { id, name, criteria, workspaceId }),
    deleteSmartFolder: (id) => command('delete_smart_folder', { id }),
    listSmartFolderItems: (id, offset = 0, limit = 100) => command('list_smart_folder_items', { id, offset, limit }),
    listLaunchGroups: (workspaceId = null) => command('list_launch_groups', { workspaceId }),
    saveLaunchGroup: (id, name, entries, workspaceId = null) => command('save_launch_group', { id, name, entries, workspaceId }),
    deleteLaunchGroup: (id) => command('delete_launch_group', { id }),
    appRunning: id => command('app_running', { id }),
    checkWebLink: (id, expected) => command('check_web_link', { id, expected }),
    maintenanceReport: (workspaceId = null) => command('maintenance_report', { workspaceId }),
    replacePathPrefix: (fromPrefix, toPrefix, dryRun, workspaceId = null) =>
      command('replace_path_prefix', { workspaceId, fromPrefix, toPrefix, dryRun }),
    analyticsSummary: (workspaceId = null) => command('analytics_summary', { workspaceId }),
    captureWorkspaceSnapshot: () => command('capture_workspace_snapshot'),
    launchItem: (id, confirmed = false, expected) => command('launch_item', { id, confirmed, expected: expected ?? null }),
    launchExpanded: (id, target, kind, args = []) => command('launch_expanded', { id, target, kind, args }),
    recordItemUsage: (id) => command('record_item_usage', { id }),
    openUrl: (url) => command('open_url', { url }),
    webSearch: (text) => command('web_search', { text }),
    clearHistory: () => command('clear_history'),
    historySize: () => command('history_size'),
    detectKind: (target) => command('detect_kind', { target }),
    itemIcon: (id) => command('item_icon', { id }),
    importPaths: async (paths, folderId) => command('import_paths', { paths: validateDropTargets(paths), folderId }),
    async onDropPaths(handler) {
      try {
        return await bridge().webview.getCurrentWebview().onDragDropEvent(({ payload }) => {
          if (payload.type === 'drop') {
            const scale = window.devicePixelRatio || 1
            handler(payload.paths, { x: payload.position.x / scale, y: payload.position.y / scale })
          }
        })
      } catch (error) { throw asError(error) }
    },
    importBookmarks: (duplicates, folderName) => command('import_bookmarks', { duplicates, folderName }),
    importData: (duplicates) => command('import_data', { duplicates }),
    exportData: (ids, fileName) => command('export_data', { ids, fileName }),
    listBackups: () => command('list_backups'),
    createBackup: () => command('create_backup'),
    restoreBackup: (name) => command('restore_backup', { name }),
    getSettings: () => command('get_settings'),
    updateSettings: (patch) => command('update_settings', { patch }),
    getStartupNotice: () => command('get_startup_notice'),
    onChange: (handler) => listen('data-changed', handler),
    onSettingsChange: (handler) => listen('settings-changed', handler),
    onWindowShown: (handler) => listen('window-shown', handler),
    onHotkeyError: (handler) => listen('hotkey-error', handler),
    setMainEditing: (editing) => command('set_main_editing', { editing }),
    onMainCloseRequested: (handler) => listen('main-close-requested', handler),
    showWindow: (kind) => command('show_window', { kind }),
    hideWindow: (kind) => command('hide_window', { kind }),
    startFloatDrag: () => command('start_float_drag'),
    setFloatExpanded: (expanded, detailed = false, pinCount) => command('set_float_expanded', { expanded, detailed, pinCount: pinCount ?? null }),
    minimizeMain: () => command('minimize_main'),
    toggleMaximizeMain: () => command('toggle_maximize_main'),
    isMainMaximized: () => command('is_main_maximized'),
    onMainMaximized: (handler) => listen('main-maximized', handler),
    exitApp: () => command('exit_app'),
  }
}
