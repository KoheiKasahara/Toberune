import { inputFromTarget, validateDropTargets } from './model'
import type { ItemInput, LauncherApi } from './types'

export function clipboardLines(text: string) {
  return text.split(/[\r\n]+/u).map(line => line.trim().replace(/^"(.+)"$/u, '$1')).filter(Boolean).map(line => /^www\./iu.test(line) ? 'https://' + line : line)
}

export async function registerClipboard(api: LauncherApi, text: string, folderId: string | null, workspaceId: string | null) {
  const lines = validateDropTargets(clipboardLines(text))
  const inputs: ItemInput[] = []
  for (const target of new Set(lines)) {
    if ((await api.list({ workspaceId: workspaceId ?? 'default', exactTarget: target, limit: 0 })).total) continue
    const input = inputFromTarget(target, folderId)
    if (input.kind === 'file') input.kind = await api.detectKind(target)
    inputs.push(input)
  }
  const created = inputs.length ? await api.createItems(inputs, workspaceId) : []
  return { ids: created.map(item => item.id), message: created.length + ' 件を登録、重複 ' + (lines.length - created.length) + ' 件をスキップしました。' }
}
