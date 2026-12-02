const modifierNames: Record<string, string> = {
  alt: 'Alt', option: 'Alt', ctrl: 'Ctrl', control: 'Ctrl',
  commandorcontrol: 'Ctrl', cmdorctrl: 'Ctrl', shift: 'Shift',
  win: 'Super', windows: 'Super', meta: 'Super', super: 'Super',
}

const keyNames: Record<string, string> = {
  ' ': 'Space', space: 'Space', spacebar: 'Space',
  esc: 'Escape', return: 'Enter', del: 'Delete', ins: 'Insert',
  up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight',
  '-': 'Minus', '=': 'Equal', ',': 'Comma', '.': 'Period', '/': 'Slash',
  '[': 'BracketLeft', ']': 'BracketRight', '\\': 'Backslash',
  ';': 'Semicolon', "'": 'Quote', '`': 'Backquote',
}

function normalizedKey(key: string): string {
  const name = key.toLowerCase()
  return (keyNames[name] ?? key).replace(/^(?:Key(?=[a-z]$)|Digit(?=\d$))/iu, '').toLowerCase()
}

type KeyStroke = Pick<KeyboardEvent, 'altKey' | 'ctrlKey' | 'shiftKey' | 'metaKey' | 'code' | 'key'>

/** The saved accelerator uses physical keys, as does the desktop shortcut service. */
export function acceleratorFromEvent(event: KeyStroke): string | null {
  if (/^(?:Control|Shift|Alt|Meta|OS)(?:Left|Right)?$/u.test(event.code) ||
      ['Control', 'Shift', 'Alt', 'AltGraph', 'Meta', 'Process', 'Dead', 'Unidentified'].includes(event.key)) {
    return null
  }
  const key = (event.code || keyNames[event.key.toLowerCase()] || event.key)
    .replace(/^(?:Key(?=[A-Z]$)|Digit(?=\d$))/u, '')
  return [event.ctrlKey && 'Ctrl', event.altKey && 'Alt', event.shiftKey && 'Shift', event.metaKey && 'Super', key]
    .filter(Boolean).join('+')
}

export function matchesAccelerator(event: KeyStroke, accelerator: string): boolean {
  const keys = accelerator.split('+').map((part) => part.trim())
  const key = keys.pop()
  if (!key || !keys.every((modifier) => modifierNames[modifier.toLowerCase()])) return false
  const modifiers = new Set(keys.map((part) => modifierNames[part.toLowerCase()]))
  return event.altKey === modifiers.has('Alt') && event.ctrlKey === modifiers.has('Ctrl') &&
    event.shiftKey === modifiers.has('Shift') && event.metaKey === modifiers.has('Super') &&
    normalizedKey(event.code || event.key) === normalizedKey(key)
}
