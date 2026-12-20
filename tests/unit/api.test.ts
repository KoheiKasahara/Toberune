import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDesktopApi } from '../../src/api/desktop'
import { createMockApi } from '../../src/api/mock'
import { mockWindowRoute } from '../../src/api/mock-windows'
import { classifyTarget, fold, inputFromTarget, queryItems, supportsLaunchArgs, targetsFromText, usageFrom, validateDropTargets, webUrlFromInput } from '../../src/api/model'
import type { Item, ItemInput, ListQuery } from '../../src/api/types'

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
    await api.updateSettings({ theme: 'system' })
    await expect(api.updateSettings({ theme: 'auto' as never })).rejects.toThrow()
    expect((await createMockApi(storage).getSettings()).theme).toBe('system')
  })

  it('直前の削除を ID・順序・属性ごと一度だけ元に戻し、消えたフォルダの項目は最上位に戻す', async () => {
    const api = createMockApi(memoryStorage())
    const folder = await api.createFolder('一時')
    const [first, second] = await api.createItems([
      { ...note, name: '先', folderId: folder.id, tags: ['月次'], args: [], favorite: true },
      { ...note, name: '後', pinned: true },
    ])
    const before = (await api.list({ limit: 1000 })).items.map((item) => item.id)
    await expect(api.undoDelete()).rejects.toThrow('元に戻せる削除')
    expect(await api.deleteItems([first.id, second.id])).toBe(true)
    await api.deleteFolder(folder.id)
    expect(await api.undoDelete()).toBe(2)
    expect((await api.list({ limit: 1000 })).items.map((item) => item.id)).toEqual(before)
    expect(await api.getItem(first.id)).toEqual({ ...first, folderId: null })
    expect(await api.getItem(second.id)).toEqual(second)
    await expect(api.undoDelete()).rejects.toThrow()
  })

  it('1,000 件を超える削除は元に戻す対象として保持しない', async () => {
    const api = createMockApi(memoryStorage())
    const rows = await api.createItems(Array.from({ length: 1001 }, (_, index) => ({ ...note, name: 'n' + index })))
    expect(await api.deleteItems(rows.map((row) => row.id))).toBe(false)
    await expect(api.undoDelete()).rejects.toThrow()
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


describe('外部からの取り込みとプレビューの復帰', () => {
  it('Node 24 の Navigator に Web Locks があっても、ブラウザ外の保存処理はロックを待たない', async () => {
    const request = vi.fn(() => { throw new Error('ブラウザ外でのロック取得') })
    vi.stubGlobal('navigator', { locks: { request } })
    const api = createMockApi(memoryStorage())
    const row = await api.createItem(note)
    expect(await api.getItem(row.id)).toEqual(row)
    expect(request).not.toHaveBeenCalled()
  })

  it('ドロップ全体を先に検証し、不正な URI や相対パスが混在する場合も全件を取り消す', async () => {
    const api = createMockApi(memoryStorage())
    const valid = ['C:\\資料\\日報.pdf', '\\\\server\\share\\図面', '\\\\?\\D:\\長い名前\\app.exe', 'https://例え.jp/資料', 'https://example.test/設計 資料']
    expect((await api.importPaths(valid, null)).map((item) => item.target)).toEqual(valid)
    for (const target of ['relative.exe', 'C:file.txt', '\\\\server', '\\\\.\\device', '\\\\?\\GLOBALROOT\\Device',
      '//server/share/図面', 'C:\\bad*name', 'C:\\docs\\file:stream', '\\\\server\\share\\bad|name', '\\\\?\\D:\\a?.txt',
      '\\\\?\\UNC\\server\\share\\bad<name', 'ms-settings:display', 'about:blank', 'https:///example.test', 'https://', 'https://site:99999', 'http://x/\u0000']) {
      await expect(api.importPaths([valid[0], target], null)).rejects.toThrow()
    }
    expect((await api.list({ limit: 0 })).total).toBe(63)
    expect(() => validateDropTargets([])).toThrow('256')
    expect(() => validateDropTargets(Array<string>(257).fill(valid[0]))).toThrow('256')
    expect(() => validateDropTargets(['C:\\' + '文'.repeat(32765)])).toThrow('上限')
    // Each supplementary character occupies two UTF-16 units.
    expect(() => validateDropTargets(Array<string>(33).fill('C:\\' + '😀'.repeat(16000)))).toThrow('上限')
  })

  it('引数は絶対パスの .exe だけに許可し、デスクトップは実ファイルの種別を問い合わせる', async () => {
    expect(supportsLaunchArgs('C:\\資料\\app.EXE')).toBe(true)
    expect(supportsLaunchArgs('\\\\?\\UNC\\server\\share\\app.exe')).toBe(true)
    for (const target of ['app.exe', 'C:app.exe', 'C:\\work\\app.com', 'C:\\work\\app.cmd', 'https://site/app.exe']) {
      expect(supportsLaunchArgs(target)).toBe(false)
    }
    const mock = createMockApi(memoryStorage())
    expect(await mock.detectKind('ms-settings:display')).toBe('uri')
    const com = await mock.createItem({ name: '旧式', kind: 'app', target: 'C:\\Tools\\old.com', args: ['test'] })
    await expect(mock.launchItem(com.id)).rejects.toThrow('.exe')
    const invoke = vi.fn().mockResolvedValue('folder')
    vi.stubGlobal('window', { __TAURI__: { core: { invoke } } })
    expect(await createDesktopApi().detectKind('C:\\拡張子なし')).toBe('folder')
    expect(invoke).toHaveBeenCalledWith('detect_kind', { target: 'C:\\拡張子なし' })
  })

  it.each(['https://preview.test/manager?test=1', 'file:///C:/Preview/Toberune.html'])(
    '設定から開いた高速検索を閉じると、設定・呼び出し元の順に戻る (%s)', async (href) => {
      const events = new EventTarget()
      const location = { href }
      const entries: { url: string; state: unknown }[] = [{ url: href, state: null }]
      let index = 0
      const history = {
        get length() { return entries.length },
        get state() { return entries[index].state },
        pushState(state: unknown, _unused: string, url: string) {
          entries.splice(++index, entries.length, { state, url })
          location.href = url
        },
        back() {
          if (index > 0) {
            location.href = entries[--index].url
            events.dispatchEvent(new Event('popstate'))
          }
        },
      }
      vi.stubGlobal('window', Object.assign(events, { location, history }))
      const api = createMockApi(memoryStorage())
      await api.showWindow('settings')
      await api.showWindow('quick')
      expect(mockWindowRoute()).toBe('quick')
      await api.hideWindow('quick')
      expect(mockWindowRoute()).toBe('settings')
      await api.hideWindow('settings')
      expect(mockWindowRoute()).toBe('main')
      const onClose = vi.fn()
      const unlisten = await api.onMainCloseRequested(onClose)
      await api.setMainEditing(true)
      await api.showWindow('tray')
      await api.exitApp()
      expect(mockWindowRoute()).toBe('main')
      expect(onClose).toHaveBeenCalledWith('exit')
      unlisten()
      await api.setMainEditing(false)
      await api.exitApp()
      expect(mockWindowRoute()).toBe('exit')
    },
  )
})

describe('フォルダの手動順', () => {
  it('同じ親での順序指定、他の親の兄弟の前への移動、失敗時の巻き戻しを保持する', async () => {
    const storage = memoryStorage()
    const api = createMockApi(storage)
    const parent = await api.createFolder('資料')
    const otherParent = await api.createFolder('共有')
    const first = await api.createFolder('A', parent.id)
    const second = await api.createFolder('B', parent.id)
    const third = await api.createFolder('C', parent.id)
    const anchor = await api.createFolder('基準', otherParent.id)
    const child = await api.createFolder('入れ子', third.id)
    const row = await api.createItem({ ...note, folderId: third.id })
    const names = async (parentId: string) => (await api.folders()).filter((entry) => entry.parentId === parentId).map((entry) => entry.name)

    await api.moveFolder(third.id, parent.id, first.id)
    expect(await names(parent.id)).toEqual(['C', 'A', 'B'])
    const beforeRetry = await api.folders()
    await api.moveFolder(third.id, parent.id, first.id)
    await api.moveFolder(third.id, parent.id)
    expect(await api.folders()).toEqual(beforeRetry)
    await api.moveFolder(third.id, parent.id, null)
    expect(await names(parent.id)).toEqual(['A', 'B', 'C'])
    const afterAppend = await api.folders()
    await api.moveFolder(third.id, parent.id, null)
    expect(await api.folders()).toEqual(afterAppend)
    await api.moveFolder(third.id, otherParent.id, anchor.id)
    expect(await names(otherParent.id)).toEqual(['C', '基準'])
    expect(await names(parent.id)).toEqual(['A', 'B'])

    const stable = await api.folders()
    await expect(api.moveFolder(third.id, otherParent.id, second.id)).rejects.toThrow()
    await expect(api.moveFolder(third.id, otherParent.id, third.id)).rejects.toThrow()
    await expect(api.moveFolder(third.id, parent.id, 'deleted-anchor')).rejects.toThrow()
    await expect(api.moveFolder(third.id, child.id, null)).rejects.toThrow()
    expect(await createMockApi(storage).folders()).toEqual(stable)
    expect((await api.folders()).find((entry) => entry.id === child.id)?.parentId).toBe(third.id)
    expect((await api.getItem(row.id)).folderId).toBe(third.id)
  })

  it('従来の親変更と、明示された末尾・直前への配置を IPC で区別する', async () => {
    const invoke = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('window', { __TAURI__: { core: { invoke } } })
    const api = createDesktopApi()
    await api.moveFolder('folder', 'parent')
    await api.moveFolder('folder', 'parent', null)
    await api.moveFolder('folder', 'parent', 'sibling')
    expect(invoke.mock.calls).toEqual([
      ['move_folder', { id: 'folder', parentId: 'parent' }],
      ['move_folder', { id: 'folder', parentId: 'parent', beforeId: null, append: true }],
      ['move_folder', { id: 'folder', parentId: 'parent', beforeId: 'sibling' }],
    ])
  })
})

describe('高速検索の順位と入力', () => {
  function item(id: string, name: string, extra: Partial<Item> = {}): Item {
    return {
      id, name, target: 'https://example.com/' + id, kind: 'web', folderId: null, memo: '', tags: [], aliases: [],
      favorite: false, pinned: false, args: [], position: Number(id), ...extra,
    }
  }
  const items = [
    item('1', 'メモ帳 とコード', { memo: 'code' }),
    item('2', 'Visual Studio Code'),
    item('3', '設計', { aliases: ['Codex 設計'] }),
    item('4', 'code'),
    item('5', 'Codeberg'),
    item('6', 'Code review', { favorite: true }),
    item('7', '資料', { tags: ['code'] }),
  ]

  it('名前の完全一致・前方一致・別名・部分一致・その他の順に並べ、同順位はお気に入りを先にする', () => {
    const page = queryItems(items, { text: 'CODE', sort: 'relevance' })
    expect(page.items.map(entry => entry.id)).toEqual(['4', '6', '3', '5', '2', '1', '7'])
    expect(queryItems(items, { text: 'code 設計', sort: 'relevance' }).items.map(entry => entry.id)).toEqual(['3'])
    expect(queryItems(items, { sort: 'relevance', limit: 3 }).items.map(entry => entry.id)).toEqual(['6', '1', '2'])
  })

  it('ひらがなとカタカナ、全角と半角を区別しない', () => {
    expect(fold('ぎじろく')).toBe(fold('ギジロク'))
    expect(fold('ｷﾞｼﾞﾛｸ')).toBe('ギジロク')
    expect(queryItems([item('1', '議事録', { aliases: ['ギジロク'] })], { text: 'ぎじ' }).total).toBe(1)
  })

  it('貼り付けた文字列を 1 行ずつ対象にし、パスの引用符を外して www. を補う', () => {
    expect(targetsFromText(' "C:\\資料\\設計 v2.pdf" \r\n\r\nwww.example.com\n\\\\server\\share\rhttps://a.test/x ')).toEqual([
      'C:\\資料\\設計 v2.pdf', 'https://www.example.com', '\\\\server\\share', 'https://a.test/x',
    ])
    expect(targetsFromText(' \n ')).toEqual([])
    expect(() => validateDropTargets(targetsFromText('メモ書き'))).toThrow()
  })

  it('HTTP(S) の URL と www. で始まる入力だけを直接開く候補にする', () => {
    expect(webUrlFromInput(' https://example.com/a?b=1 ')).toBe('https://example.com/a?b=1')
    expect(webUrlFromInput('www.example.co.jp/path')).toBe('https://www.example.co.jp/path')
    for (const text of ['example.com', 'github', 'ftp://example.com', 'javascript:alert(1)', 'https://', 'https://a b', 'C:\\資料']) {
      expect(webUrlFromInput(text)).toBeNull()
    }
  })

  it('モックで URL と Web 検索を模擬し、検索エンジンの設定を検証する', async () => {
    const api = createMockApi(memoryStorage())
    await expect(api.openUrl('https://example.com')).resolves.toBe('simulated')
    await expect(api.openUrl('file:///C:/a')).rejects.toThrow()
    await expect(api.webSearch('議事録')).resolves.toBe('simulated')
    await expect(api.updateSettings({ searchEngine: 'example' as never })).rejects.toThrow()
    await api.updateSettings({ searchEngine: 'none' })
    await expect(api.webSearch('議事録')).rejects.toThrow()
    await expect(api.updateSettings({ sort: 'relevance' as never })).rejects.toThrow()
  })
})

describe('起動履歴', () => {
  type Api = ReturnType<typeof createMockApi>
  const names = async (api: Api, query: ListQuery) => (await api.list(query)).items.map((row) => row.name)
  async function launch(api: Api, row: Item) {
    const result = await api.launchItem(row.id)
    return result === 'confirmationRequired' ? api.launchItem(row.id, true, row) : result
  }

  it('起動できた時だけ記録し、最近使った順・よく使う順に並べる', async () => {
    const api = createMockApi(memoryStorage())
    const web = await api.createItem({ name: '社内ポータル', target: 'https://portal.example.test', kind: 'web' })
    const app = await api.createItem({ name: 'エディタ', target: 'C:\\Tools\\app.exe', kind: 'app' })
    const blocked = await api.createItem({ name: '無効な URI', kind: 'uri', target: 'about:blank' })
    expect(await api.launchItem(web.id)).toBe('simulated')
    // Waiting for confirmation, a refused confirmation and a failure are not launches.
    expect(await api.launchItem(app.id)).toBe('confirmationRequired')
    await expect(api.launchItem(app.id, true)).rejects.toThrow()
    await expect(api.launchItem(blocked.id)).rejects.toThrow()
    expect(await api.historySize()).toBe(1)
    expect(await api.launchItem(app.id, true, app)).toBe('simulated')
    expect(await api.launchItem('fixture-item-1')).toBe('simulated')
    expect(await api.launchItem(web.id)).toBe('simulated')
    expect(await api.historySize()).toBe(4)

    expect(await names(api, { scope: 'recent' })).toEqual(['社内ポータル', 'GitHub', 'エディタ'])
    expect(await names(api, { scope: 'frequent' })).toEqual(['社内ポータル', 'GitHub', 'エディタ'])
    // The views keep their order whatever list order is saved.
    expect(await names(api, { scope: 'recent', sort: 'name', descending: true })).toEqual(['社内ポータル', 'GitHub', 'エディタ'])
    expect(await names(api, { scope: 'frequent', text: 'えでぃた' })).toEqual(['エディタ'])
    // As list orders, items never launched follow in manual order.
    const all = await api.list({ sort: 'recent' })
    expect(all.total).toBe(61)
    expect(all.items.slice(0, 4).map((row) => row.name)).toEqual(['社内ポータル', 'GitHub', 'エディタ', 'ChatGPT'])
    expect(await names(api, { sort: 'frequent', limit: 3 })).toEqual(['社内ポータル', 'GitHub', 'エディタ'])
    // Quick search: favorites first, then the launch count and the latest launch.
    expect(await names(api, { sort: 'relevance', limit: 3 })).toEqual(['GitHub', 'ChatGPT', 'VS Code'])
    expect(await names(api, { sort: 'relevance', text: 'ポータル エディタ 無効' })).toEqual([])
  })

  it('削除・記録停止・保持件数・消去を反映し、履歴のない保存データも読み込む', async () => {
    const storage = memoryStorage()
    const api = createMockApi(storage)
    // GitHub, ChatGPT and VS Code. The application asks for confirmation first.
    const [first, second, third] = (await api.list({ limit: 3 })).items
    for (const row of [first, second, second, third]) expect(await launch(api, row)).toBe('simulated')
    expect(await names(createMockApi(storage), { scope: 'frequent' })).toEqual([second.name, third.name, first.name])
    await api.deleteItems([second.id])
    expect(await api.historySize()).toBe(2)
    expect(await names(api, { scope: 'recent' })).toEqual([third.name, first.name])

    await api.updateSettings({ recordHistory: false })
    expect(await launch(api, first)).toBe('simulated')
    expect(await api.historySize()).toBe(2)
    await expect(api.updateSettings({ historyLimit: 5 })).rejects.toThrow()
    await expect(api.updateSettings({ historyLimit: 100.5 })).rejects.toThrow()

    await api.updateSettings({ recordHistory: true, historyLimit: 10 })
    for (let i = 0; i < 12; i++) await launch(api, third)
    expect(await api.historySize()).toBe(10)
    expect(await names(api, { scope: 'recent' })).toEqual([third.name])

    const listener = vi.fn()
    const unsubscribe = await api.onChange(listener)
    await api.clearHistory()
    unsubscribe()
    expect(listener).toHaveBeenCalled()
    expect(await api.historySize()).toBe(0)
    expect((await api.list({ scope: 'frequent' })).total).toBe(0)

    const saved = JSON.parse(storage.getItem('toberune.mock.v1')!)
    delete saved.history
    storage.setItem('toberune.mock.v1', JSON.stringify(saved))
    expect(await createMockApi(storage).historySize()).toBe(0)
    storage.setItem('toberune.mock.v1', JSON.stringify({ ...saved, history: [{ itemId: first.id }] }))
    await expect(createMockApi(storage).list()).rejects.toThrow('読み込めません')
  })

  it('保持件数を下げると古い履歴から削除し、デスクトップは同じ操作を IPC に渡す', async () => {
    const api = createMockApi(memoryStorage())
    for (let i = 0; i < 11; i++) await api.launchItem('fixture-item-1')
    await api.launchItem('fixture-item-2')
    await api.updateSettings({ historyLimit: 10 })
    expect(await api.historySize()).toBe(10)
    expect(await names(api, { scope: 'recent' })).toEqual(['ChatGPT', 'GitHub'])
    expect(await names(api, { scope: 'frequent' })).toEqual(['GitHub', 'ChatGPT'])
    expect(usageFrom([{ itemId: 'a', at: 1 }, { itemId: 'b', at: 2 }, { itemId: 'a', at: 3 }]))
      .toEqual(new Map([['a', { count: 2, last: 2 }], ['b', { count: 1, last: 1 }]]))

    const invoke = vi.fn().mockResolvedValue(7)
    vi.stubGlobal('window', { __TAURI__: { core: { invoke } } })
    const native = createDesktopApi()
    expect(await native.historySize()).toBe(7)
    await native.clearHistory()
    expect(invoke.mock.calls).toEqual([['history_size', undefined], ['clear_history', undefined]])
  })
})
