import { createDesktopApi, hasDesktopHost } from './desktop'
import { createMockApi } from './mock'

export * from './types'
export { classifyTarget, expandTemplate, extractPlaceholders, fold, hasPlaceholders, inputFromTarget, supportsLaunchArgs, webUrlFromInput } from './model'
export { mockWindowRoute } from './mock-windows'

const mockAllowed = import.meta.env.DEV || import.meta.env.VITE_TOBERUNE_MOCK === '1'
export const api = !hasDesktopHost() && mockAllowed ? createMockApi() : createDesktopApi()
