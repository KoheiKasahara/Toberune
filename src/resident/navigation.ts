import { api } from '../api'
import type { WindowKind } from '../api'
import { describeError } from './launch'

export const noticeEvent = 'toberune:resident-notice'
export interface ResidentNotice { text: string; error: boolean }

export function showNotice(text: string, error = false) {
  window.dispatchEvent(new CustomEvent<ResidentNotice>(noticeEvent, { detail: { text, error } }))
}

export async function showResidentWindow(kind: WindowKind | 'close' | 'minimize') {
  try {
    if (kind === 'close') await api.hideWindow('main')
    else if (kind === 'minimize') await api.minimizeMain()
    else await api.showWindow(kind)
  } catch (error) {
    showNotice(describeError(error), true)
  }
}

export async function closeResidentWindow(kind: 'quick' | 'float' | 'settings') {
  try {
    await api.hideWindow(kind)
  } catch (error) {
    showNotice(describeError(error), true)
  }
}
