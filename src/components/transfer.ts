import { api } from '../api'
import type { ExportResult, ImportResult } from '../api'

function localDate(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}
function previewSuffix(text: string): string {
  return api.mode === 'mock' ? text + '（ブラウザモック）' : text
}
/** Suggested in the save dialog; the user can change it there. */
export function exportFileName(date = new Date()): string {
  return `toberune-${localDate(date)}.json`
}
/** The top-level folder a bookmark import is placed in. */
export function bookmarkFolderName(date = new Date()): string {
  return `ブックマーク (${localDate(date)})`
}
export function exportMessage(result: ExportResult): string {
  return previewSuffix(`${result.items} 件のリンクと ${result.folders} 個のフォルダーを ${result.file} に書き出しました。`)
}
export function importMessage(result: ImportResult): string {
  let text = `${result.file} から ${result.added} 件のリンクと ${result.folders} 個のフォルダーを追加しました。`
  if (result.duplicates) text += `同じ URL の ${result.duplicates} 件はスキップしました。`
  if (result.skipped) text += `対象外の ${result.skipped} 件（javascript: や file: など）は登録していません。`
  return previewSuffix(text)
}
