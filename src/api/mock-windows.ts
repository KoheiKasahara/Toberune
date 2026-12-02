import type { WindowKind } from './types'

export type MockRoute = WindowKind | 'exit'
const routes: MockRoute[] = ['main', 'quick', 'float', 'settings', 'tray', 'exit']
export const mockShownEvent = 'toberune:mock-window-shown'
export function mockWindowRoute(): MockRoute {
  if (typeof window === 'undefined') return 'main'
  const url = new URL(window.location.href)
  const fileView = url.protocol === 'file:' ? new URLSearchParams(url.hash.slice(1)).get('window') : null
  const route = fileView ?? url.searchParams.get('window')
  return routes.find((value) => value === route) ?? 'main'
}
export function navigateMockWindow(kind: MockRoute): void {
  const previous = mockWindowRoute()
  if (previous !== kind) {
    const url = new URL(window.location.href)
    if (url.protocol === 'file:') {
      const fragment = new URLSearchParams(url.hash.slice(1))
      fragment.set('window', kind)
      url.hash = fragment.toString()
    } else if (kind === 'main') {
      url.searchParams.delete('window')
    } else {
      url.searchParams.set('window', kind)
    }
    window.history.pushState({ toberunePrevious: previous }, '', url.href)
    window.dispatchEvent(new Event('popstate'))
  }
  if (kind !== 'exit') window.dispatchEvent(new CustomEvent(mockShownEvent, { detail: kind }))
}
export async function dismissMockWindow(): Promise<void> {
  const previous: unknown = window.history.state?.toberunePrevious
  // A real back navigation also restores the previous entry's own return path.
  // Only traverse entries created by navigateMockWindow in this document.
  if (window.history.length > 1 && routes.some((kind) => kind === previous && kind !== 'exit')) {
    await new Promise<void>((resolve) => {
      window.addEventListener('popstate', () => {
        const kind = mockWindowRoute()
        if (kind !== 'exit') window.dispatchEvent(new CustomEvent(mockShownEvent, { detail: kind }))
        resolve()
      }, { once: true })
      window.history.back()
    })
  } else {
    navigateMockWindow('main')
  }
}
