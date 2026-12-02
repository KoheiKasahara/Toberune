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
export function dismissMockWindow(): void {
  const previous: unknown = window.history.state?.toberunePrevious
  navigateMockWindow(previous === 'float' || previous === 'tray' ? previous : 'main')
}
