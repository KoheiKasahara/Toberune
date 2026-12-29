/** Write plain text, falling back to a copy command where the Clipboard API is unavailable. */
export async function writeClipboard(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return
    } catch {
      // A WebView without clipboard permission still accepts the copy command.
    }
  }
  const origin = document.activeElement
  const area = document.createElement('textarea')
  area.value = text
  area.readOnly = true
  area.style.position = 'fixed'
  area.style.opacity = '0'
  document.body.append(area)
  area.select()
  const copied = document.execCommand('copy')
  area.remove()
  if (origin instanceof HTMLElement) origin.focus({ preventScroll: true })
  if (!copied) throw new Error('クリップボードにコピーできませんでした。')
}

/** Editable fields keep the browser's own paste, copy and undo. */
export function isEditable(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')
}
