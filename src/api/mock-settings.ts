import { defaultSettings, searchEngineLabels } from './types'
import type { Settings } from './types'

function validHotkey(value: string): boolean {
  if (value.length > 80) return false
  const parts = value.trim().toLowerCase().split('+').map((part) => part.trim())
  const key = parts.pop() ?? ''
  const aliases: Record<string, string> = {
    ctrl: 'ctrl', control: 'ctrl', cmdorctrl: 'ctrl', commandorcontrol: 'ctrl',
    alt: 'alt', option: 'alt', shift: 'shift', win: 'super', super: 'super', meta: 'super', command: 'super', cmd: 'super',
  }
  const modifiers = parts.map((part) => Object.prototype.hasOwnProperty.call(aliases, part) ? aliases[part] : undefined)
  if (modifiers.some((part) => !part) || new Set(modifiers).size !== modifiers.length) return false
  return /^(?:[a-z\d]|key[a-z]|digit\d|f(?:[1-9]|1\d|2[0-4])|space|tab|enter|backspace|esc(?:ape)?|delete|insert|home|end|pageup|pagedown|(?:arrow)?(?:left|right|up|down)|numpad(?:\d|add|subtract|multiply|divide|decimal|enter)|minus|equal|comma|period|slash|backslash|bracketleft|bracketright|backquote|semicolon|quote|printscreen|capslock|pause|scrolllock|numlock|audio(?:volumeup|volumedown|volumemute)|media(?:playpause|stop|tracknext|trackprevious))$/u.test(key)
}
export function applySettings(current: Settings, patch: Partial<Settings>): Settings {
  const settings = { ...current, ...patch, columnWidths: { ...current.columnWidths, ...patch.columnWidths } }
  if (!['light', 'dark', 'system'].includes(settings.theme) || !['list', 'cards'].includes(settings.view) ||
      !['manual', 'name', 'kind', 'target', 'tags', 'recent', 'frequent'].includes(settings.sort) ||
      !['tray', 'float', 'exit'].includes(settings.closeAction) || !['main', 'tray', 'float'].includes(settings.startupMode) ||
      !['dock', 'button', 'edge'].includes(settings.floatMode) || typeof settings.alwaysOnTop !== 'boolean' ||
      typeof settings.autostart !== 'boolean' || typeof settings.descending !== 'boolean' ||
      typeof settings.recordHistory !== 'boolean' || typeof settings.confirmLaunch !== 'boolean' || !Number.isInteger(settings.historyLimit) ||
      settings.historyLimit < 10 || settings.historyLimit > 10000 ||
      !Object.prototype.hasOwnProperty.call(searchEngineLabels, settings.searchEngine)) {
    throw new Error('設定値が無効です。')
  }
  for (const [column, width] of Object.entries(settings.columnWidths)) {
    if (!['name', 'kind', 'target', 'tags'].includes(column) || typeof width !== 'number' || !Number.isInteger(width) || width < 40 || width > 4096) {
      throw new Error('列幅は 40 ～ 4096 px で指定してください。')
    }
  }
  if (typeof settings.hotkey !== 'string' || !validHotkey(settings.hotkey)) {
    throw new Error('ホットキーを Alt+K などの形式で指定してください。')
  }
  return settings
}
export function initialSettings(): Settings { return structuredClone(defaultSettings) }
