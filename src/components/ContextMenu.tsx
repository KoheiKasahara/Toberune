import { useEffect, useLayoutEffect, useRef, useState } from 'react'

export interface MenuAction { label: string; run(): void; disabled?: boolean; /** Shown beside the label, as in aria-keyshortcuts. */ shortcut?: string }

export function ContextMenu({ x, y, actions, close }: { x: number; y: number; actions: MenuAction[]; close(): void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState({ left: x, top: y })
  useLayoutEffect(() => {
    const node = ref.current!
    const bounds = node.getBoundingClientRect()
    setPosition({ left: Math.max(2, Math.min(x, window.innerWidth - bounds.width - 2)),
      top: Math.max(2, Math.min(y, window.innerHeight - bounds.height - 2)) })
    const origin = document.activeElement
    node.querySelector<HTMLButtonElement>('button:enabled')?.focus()
    return () => { if (node.contains(document.activeElement) && origin instanceof HTMLElement) origin.focus() }
  }, [x, y])
  useEffect(() => {
    function outside(event: PointerEvent) {
      if (!ref.current?.contains(event.target as Node)) close()
    }
    window.addEventListener('pointerdown', outside, true)
    window.addEventListener('resize', close)
    return () => { window.removeEventListener('pointerdown', outside, true); window.removeEventListener('resize', close) }
  }, [close])
  return <div role="menu" className="context-menu" ref={ref} style={position}
    onKeyDown={event => {
      if (event.key === 'Escape' || event.key === 'Tab') { close(); return }
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
      event.preventDefault()
      const buttons = Array.from(ref.current!.querySelectorAll<HTMLButtonElement>('button:enabled'))
      const next = buttons.indexOf(document.activeElement as HTMLButtonElement) + (event.key === 'ArrowDown' ? 1 : -1)
      buttons[(next + buttons.length) % buttons.length]?.focus()
    }}>
    {actions.map(action => <button key={action.label} role="menuitem" disabled={action.disabled}
      aria-keyshortcuts={action.shortcut?.replace('Ctrl+', 'Control+')} onClick={() => { close(); action.run() }}>
      <span>{action.label}</span>
      {action.shortcut && <kbd className="menu-shortcut" aria-hidden="true">{action.shortcut}</kbd>}
    </button>)}
  </div>
}
