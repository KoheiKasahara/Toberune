import type { Folder, Item, ItemKind } from './types'

// The approved prototype starts in the personal workspace with these 58 rows.
const folderNames = ['開発', 'AI・ツール', '個人サイト', '生活']
type SeedRow = [name: string, target: string, kind: ItemKind, folder: number, favorite: boolean]
const firstRows: SeedRow[] = [
  ['GitHub', 'https://github.com', 'web', 0, true],
  ['ChatGPT', 'https://chatgpt.com', 'web', 1, true],
  ['VS Code', 'C:\\Program Files\\Microsoft VS Code\\Code.exe', 'app', 0, true],
  ['開発フォルダ', 'C:\\GitHub', 'folder', 0, true],
  ['Cloudflare', 'https://dash.cloudflare.com', 'web', 0, true],
  ['Blender', 'C:\\Program Files\\Blender', 'folder', 1, false],
  ['kids-playground', 'https://kids.kasapg.com', 'web', 2, true],
  ['Looment', 'C:\\GitHub\\Looment', 'folder', 0, false],
  ['新潟MIT', 'https://www.niigata-mit.com', 'web', 2, false],
  ['Google Drive', 'https://drive.google.com', 'web', 3, false],
]
const sampleNames = [
  'Toberune 要件定義書・画面仕様レビュー', 'Looment リリース用ビルドバッチ',
  'kids-playground 本番サイト管理画面', '新潟MIT 年度別試合記録・集計資料',
  'FreedomKickers 開発プロジェクトフォルダ', 'LEYVEIN キャラクター素材管理',
  'Cloudflare Workers ダッシュボード', '個人開発プロジェクト 設計資料一覧',
]
function sample(index: number): SeedRow {
  const suffix = String(Math.floor(index / sampleNames.length) + 1).padStart(2, '0')
  const name = sampleNames[index % sampleNames.length] + ' ' + suffix
  const folder = [0, 2, 1][index % 3]
  switch (index % 4) {
    case 0: return [name, 'https://example.com/project/' + index, 'web', folder, false]
    case 1: return [name, 'C:/GitHub/project' + index + '/build.bat', 'script', folder, false]
    case 2: return [name, 'C:/Documents/project' + index + '/requirements.pdf', 'file', folder, false]
    default: return [name, 'C:/GitHub/project' + index, 'folder', folder, false]
  }
}
export function prototypeCollection(): { folders: Folder[]; items: Item[] } {
  const folders = folderNames.map((name, position) => ({ id: 'fixture-folder-' + (position + 1), parentId: null, name, position }))
  const rows = firstRows.concat(Array.from({ length: 48 }, (_, index) => sample(index)))
  const items = rows.map(([name, target, kind, folder, favorite], position) => ({
    id: 'fixture-item-' + (position < firstRows.length ? position + 1 : position + 90),
    name, target, kind, folderId: folders[folder].id, favorite, pinned: favorite,
    memo: '', tags: [], aliases: [], args: [], position,
  }))
  return { folders, items }
}
