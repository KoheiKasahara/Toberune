import type { Folder } from '../api'

export interface FolderEntry {
  folder: Folder
  depth: number
  path: string
  hasChildren: boolean
}

export function folderEntries(folders: Folder[], collapsed?: ReadonlySet<string>, excluded?: string): FolderEntry[] {
  const children = new Map<string | null, Folder[]>()
  for (const folder of folders) {
    const siblings = children.get(folder.parentId)
    if (siblings) siblings.push(folder)
    else children.set(folder.parentId, [folder])
  }
  const roots = children.get(null) ?? []
  const stack = roots.map(folder => ({ folder, depth: 0, path: folder.name })).reverse()
  const rows: FolderEntry[] = []
  while (stack.length) {
    const entry = stack.pop()!
    if (entry.folder.id === excluded) continue
    const branch = children.get(entry.folder.id) ?? []
    rows.push({ ...entry, hasChildren: branch.length > 0 })
    if (collapsed?.has(entry.folder.id)) continue
    for (let i = branch.length - 1; i >= 0; i--) {
      const folder = branch[i]
      stack.push({ folder, depth: entry.depth + 1, path: entry.path + ' / ' + folder.name })
    }
  }
  return rows
}
