import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDesktopApi } from '../../src/api/desktop'
import { createMockApi } from '../../src/api/mock'
import { classifyTarget, inputFromTarget } from '../../src/api/model'
import type { ItemInput } from '../../src/api/types'

function memoryStorage() {
  const values = new Map<string, string>()
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) },
  }
}
const note: ItemInput = { name: '設計ノート', target: 'C:\\資料\\設計.pdf', kind: 'file' }
afterEach(() => vi.unstubAllGlobals())

describe('ブラウザのコレクション', () => {
  it('承認版の固定データをページ単位で返す', async () => {
    const api = createMockApi(memoryStorage())
    const page = await api.list({ offset: 8, limit: 4 })
    expect(page.total).toBe(58)
    expect(page.items.map((item) => item.name)).toEqual([
      '新潟MIT', 'Google Drive', 'Toberune 要件定義書・画面仕様レビュー 01', 'Looment リリース用ビルドバッチ 01',
    ])
    expect((await api.folders()).map((folder) => folder.name)).toEqual(['開発', 'AI・ツール', '個人サイト', '生活'])
    expect(await api.list({ offset: 1000 })).toEqual({ total: 58, items: [] })
    expect(await api.list({ scope: 'favorites', limit: 0 })).toEqual({ total: 6, items: [] })
  })

  it('タグ・メモ・別名・対象を正規化してAND検索し、再読込後にも保持する', async () => {
    const storage = memoryStorage()
    const api = createMockApi(storage)
    const added = await api.createItem({ ...note, tags: ['  Ｗｅｂ  ', 'web'], aliases: ['ﾄﾍﾞﾙﾈ'], memo: '設計会議' })
    expect(added.tags).toEqual(['Ｗｅｂ'])
    const restored = createMockApi(storage)
    const filter = { text: 'WEB トベルネ 会議 pdf', kind: 'file' as const, scope: 'folder' as const, folderId: null }
    expect(await restored.list(filter)).toEqual({ total: 1, items: [added] })
    const changed = await restored.updateItem(added.id, { ...added, name: '見直し' })
    const [copy] = await restored.duplicateItems([changed.id])
    expect(copy).toMatchObject({ name: '見直し のコピー', target: changed.target, tags: added.tags })
    expect(copy.id).not.toBe(changed.id)
    await restored.deleteItems([changed.id])
    expect((await api.list(filter)).items.map((row) => row.id)).toEqual([copy.id])
  })

  it('複数操作とストレージ書込みの失敗時は元のデータを維持する', async () => {
    const storage = memoryStorage()
    const api = createMockApi(storage)
    const added = await api.createItem(note)
    await expect(api.createItems([note, { ...note, folderId: 'missing' }])).rejects.toThrow()
    await expect(api.deleteItems([added.id, 'missing'])).rejects.toThrow()
    expect((await api.list()).total).toBe(59)
    const persist = vi.spyOn(storage, 'setItem').mockImplementation(() => { throw new Error('quota') })
    await expect(api.updateItem(added.id, { ...added, name: '保存失敗' })).rejects.toThrow('保存')
    expect(await api.getItem(added.id)).toEqual(added)
    persist.mockRestore()
    storage.setItem('toberune.mock.v1', '{broken')
    await expect(api.createItem(note)).rejects.toThrow('読み込めません')
    expect(storage.getItem('toberune.mock.v1')).toBe('{broken')
  })

  it('階層の循環を防ぎ、削除した親の直下の内容を保持する', async () => {
    const api = createMockApi(memoryStorage())
    const parent = await api.createFolder('プロジェクト')
    const group = await api.createFolder('資料', parent.id)
    const child = await api.createFolder('図面', group.id)
    const row = await api.createItem({ ...note, folderId: group.id })
    await expect(api.moveFolder(parent.id, child.id)).rejects.toThrow()
    await expect(api.moveFolder(group.id, group.id)).rejects.toThrow()
    await api.renameFolder(child.id, '資料図面')
    await api.deleteFolder(group.id)
    expect((await api.folders()).find((f) => f.id === child.id)).toMatchObject({ name: '資料図面', parentId: parent.id })
    expect((await api.list({ scope: 'folder', folderId: parent.id })).items.map((item) => item.id)).toEqual([row.id])
  })

  it('全体表示での並べ替えは混在フォルダを維持し、移動操作は保存先を変更する', async () => {
    const api = createMockApi(memoryStorage())
    const [first, second, third] = (await api.list({ limit: 3 })).items
    await api.reorderItems([second.id, third.id], first.id)
    const page = (await api.list({ limit: 3 })).items
    expect(page.map((row) => [row.id, row.folderId])).toEqual([second, third, first].map((row) => [row.id, row.folderId]))
    await expect(api.moveItems([first.id], second.folderId, third.id)).rejects.toThrow()
    await api.moveItems([first.id], second.folderId, second.id)
    expect((await api.list({ scope: 'folder', folderId: second.folderId, limit: 2 })).items.map((row) => row.id))
      .toEqual([first.id, second.id])
  })

  it('お気に入りとピンを別々に変更し、保存後に変更通知を配信する', async () => {
    const api = createMockApi(memoryStorage())
    const first = (await api.list({ limit: 1 })).items[0]
    const listener = vi.fn()
    const unsubscribe = await api.onChange(listener)
    await api.setFavorite(first.id, false)
    expect((await api.list({ scope: 'pinned' })).items.map((row) => row.id)).toContain(first.id)
    expect((await api.list({ scope: 'favorites' })).total).toBe(5)
    await api.setPinned(first.id, false)
    unsubscribe()
    await api.setPinned(first.id, true)
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('独立した表示設定をマージし、無効な値による保存を防ぐ', async () => {
    const storage = memoryStorage()
    const api = createMockApi(storage)
    const second = createMockApi(storage)
    await api.updateSettings({ theme: 'dark', columnWidths: { name: 370 } })
    await second.updateSettings({ view: 'cards', columnWidths: { target: 220 } })
    await expect(api.updateSettings({ hotkey: 'Ctrl+' })).rejects.toThrow()
    await expect(api.updateSettings({ columnWidths: { tags: 0 } })).rejects.toThrow()
    expect(await createMockApi(storage).getSettings()).toMatchObject({
      theme: 'dark', view: 'cards', hotkey: 'Ctrl+Alt+Space', columnWidths: { name: 370, target: 220 },
    })
  })
})

describe('対象と起動の境界', () => {
  it('WindowsパスとURIをホストのOSに依存せず識別する', () => {
    expect(inputFromTarget(' C:\\資料\\設計.pdf ')).toEqual({ name: '設計.pdf', target: note.target, kind: 'file', folderId: null })
    expect(classifyTarget('\\\\?\\D:\\日本語\\app.EXE')).toBe('app')
    expect(classifyTarget('\\\\server\\資料')).toBe('unc')
    expect(classifyTarget('a.URL')).toBe('shortcut')
    expect(classifyTarget('run.CMD')).toBe('script')
    expect(classifyTarget('ms-settings:display')).toBe('uri')
    expect(classifyTarget('D:\\docs.2026', true)).toBe('folder')
    expect(classifyTarget('HTTP://example.test/file.ps1')).toBe('web')
  })

  it('模擬起動で未確認・古い対象への承認を受け付けない', async () => {
    const api = createMockApi(memoryStorage())
    const app = await api.createItem({ name: 'エディタ', target: 'C:\\Tools\\app.exe', kind: 'file', args: ['日本語 1'] })
    expect(await api.launchItem(app.id)).toBe('confirmationRequired')
    await expect(api.launchItem(app.id, true)).rejects.toThrow()
    const updated = await api.updateItem(app.id, { ...app, args: ['日本語 2'] })
    await expect(api.launchItem(app.id, true, app)).rejects.toThrow('変更')
    expect(await api.launchItem(app.id, true, updated)).toBe('simulated')
    expect(await api.launchItem('fixture-item-1')).toBe('simulated')
    const blocked = await api.createItem({ name: '無効な URI', kind: 'uri', target: 'about:blank' })
    await expect(api.launchItem(blocked.id)).rejects.toThrow()
  })

  it('デスクトップ通信に失敗した場合もモックに切り替えない', async () => {
    const offline = createDesktopApi()
    expect(offline.mode).toBe('unavailable')
    await expect(offline.list()).rejects.toThrow('デスクトップ')
    const invoke = vi.fn().mockRejectedValue('Windows で起動に失敗しました。')
    vi.stubGlobal('window', { __TAURI__: { core: { invoke } } })
    const native = createDesktopApi()
    const expected = { target: 'C:\\Tools\\app.exe', kind: 'app' as const, args: ['a b'] }
    await expect(native.launchItem('entry', true, expected)).rejects.toThrow('Windows')
    expect(invoke).toHaveBeenCalledWith('launch_item', { id: 'entry', confirmed: true, expected })
  })
})

