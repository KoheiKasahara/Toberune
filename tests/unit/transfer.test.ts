import { describe, expect, it } from 'vitest'
import { createMockApi } from '../../src/api/mock'
import { applyPlan, backupName, exportCollection, planFromExport, webUrl } from '../../src/api/mock-transfer'
import type { ImportPlan } from '../../src/api/mock-transfer'
import { prototypeCollection } from '../../src/api/fixtures'
import { bookmarkFolderName, exportFileName, importMessage } from '../../src/components/transfer'

function memoryStorage() {
  const values = new Map<string, string>()
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) },
  }
}
let counter = 0
const newId = () => 'id-' + ++counter

describe('ブラウザモックの書き出しと取り込み', () => {
  it('書き出したファイルを取り込むとフォルダー構成と項目を再現し、同じ URL は既定でスキップする', () => {
    const source = prototypeCollection()
    source.items[0] = { ...source.items[0], tags: ['開発'], aliases: ['ギット'], memo: 'メモ', pinned: true }
    const file = JSON.parse(JSON.stringify(exportCollection(source, null)))
    expect(file).toMatchObject({ format: 'toberune-export', version: 1 })
    expect(file.items).toHaveLength(58)
    const plan = planFromExport(file)
    const empty: ReturnType<typeof prototypeCollection> = { folders: [], items: [] }
    expect(applyPlan(empty, plan, 'skip', null, newId)).toEqual({ folders: 4, added: 58, duplicates: 0, skipped: 0 })
    expect(empty.folders.map(folder => folder.name)).toEqual(['開発', 'AI・ツール', '個人サイト', '生活'])
    const github = empty.items.find(item => item.name === 'GitHub')!
    expect(github).toMatchObject({ tags: ['開発'], aliases: ['ギット'], memo: 'メモ', pinned: true, favorite: true })
    expect(empty.folders.find(folder => folder.id === github.folderId)?.name).toBe('開発')
    // A second import with skip adds nothing and leaves no empty folders behind.
    expect(applyPlan(empty, plan, 'skip', null, newId)).toEqual({ folders: 0, added: 0, duplicates: 58, skipped: 0 })
    expect(applyPlan(empty, plan, 'add', null, newId)).toMatchObject({ folders: 4, added: 58, duplicates: 0 })
  })

  it('選択した項目と、その上のフォルダーだけを書き出す', () => {
    const source = prototypeCollection()
    source.folders.push({ id: 'child', parentId: 'fixture-folder-2', name: '子', position: 9 })
    source.items[1] = { ...source.items[1], folderId: 'child' }
    const file = exportCollection(source, [source.items[1].id])
    expect(file.folders.map(folder => folder.name)).toEqual(['AI・ツール', '子'])
    expect(file.items.map(item => item.name)).toEqual(['ChatGPT'])
    expect(() => exportCollection(source, [])).toThrow('選んで')
    expect(() => exportCollection(source, ['missing'])).toThrow('見つかりません')
  })

  it('形式・版・参照・循環・未知の項目を取り込み前に拒否する', () => {
    const base = { format: 'toberune-export', version: 1, folders: [], items: [] }
    expect(() => planFromExport({ ...base, version: 2 })).toThrow('バージョン')
    expect(() => planFromExport({ ...base, format: 'other' })).toThrow('Toberune')
    expect(() => planFromExport({ ...base, extra: true })).toThrow('不明')
    expect(() => planFromExport({ ...base, items: [{ name: 'a', target: 'https://a.test', kind: 'exe' }] })).toThrow('不明')
    expect(() => planFromExport({ ...base, items: [{ name: 'a', target: 'https://a.test', kind: 'web', folderId: 'x' }] })).toThrow('存在しない')
    expect(() => planFromExport({ ...base, folders: [{ id: 'a', parentId: 'b', name: 'A' }, { id: 'b', parentId: 'a', name: 'B' }] })).toThrow('循環')
    expect(() => planFromExport({ ...base, items: [{ name: 'a', target: 'bad\ntarget', kind: 'web' }] })).toThrow('対象')
    const chain = (length: number) => Array.from({ length }, (_, i) => ({ id: String(i), parentId: i ? String(i - 1) : null, name: 'f' + i }))
    expect(planFromExport({ ...base, folders: chain(32) }).folders).toHaveLength(32)
    expect(() => planFromExport({ ...base, folders: chain(33) })).toThrow('32')
  })

  it('順序や参照が正しくない計画は、何も追加する前に拒否する', () => {
    const input = { name: 'a', target: 'https://a.test', kind: 'web' as const, folderId: null, memo: '', tags: [], aliases: [], favorite: false, pinned: false, args: [] }
    const state = prototypeCollection()
    const before = structuredClone(state)
    const outside: ImportPlan = { folders: [], items: [{ folder: 0, input }], skipped: 0 }
    const disordered: ImportPlan = { folders: [{ parent: 0, name: '自己参照' }], items: [], skipped: 0 }
    expect(() => applyPlan(state, outside, 'add', '取り込み', newId)).toThrow('順序')
    expect(() => applyPlan(state, disordered, 'add', null, newId)).toThrow('順序')
    expect(state).toEqual(before)
  })

  it('HTTP(S) でホストのある URL だけを Web 項目にする', () => {
    for (const good of ['https://example.com', 'http://user@host:8080/p', 'https://[::1]/', 'HTTPS://例え.jp/']) expect(webUrl(good)).toBe(good)
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'file:///C:/a', 'ftp://a.test/', 'https:///p', 'https://:80/', 'https://a b/', 'https://a/\\b']) {
      expect(webUrl(bad)).toBeNull()
    }
  })
})

describe('ブラウザモックのバックアップ', () => {
  it('世代を保存して復元し、置き換える前のデータも世代として残す', async () => {
    const storage = memoryStorage()
    const api = createMockApi(storage)
    expect(await api.listBackups()).toEqual([])
    const saved = await api.createBackup()
    expect(saved).toMatchObject({ kind: 'backup' })
    expect(saved.name).toMatch(/^toberune-\d{8}-\d{6}(-\d+)?\.sqlite3$/u)
    const page = await api.list()
    await api.deleteItems(page.items.slice(0, 3).map(item => item.id))
    expect((await api.list()).total).toBe(55)
    const safety = await api.restoreBackup(saved.name)
    expect(safety.kind).toBe('beforeRestore')
    expect((await api.list()).total).toBe(58)
    expect((await api.listBackups()).map(entry => entry.kind)).toEqual(['beforeRestore', 'backup'])
    await api.restoreBackup(safety.name)
    expect((await api.list()).total).toBe(55)
    await expect(api.restoreBackup('missing.sqlite3')).rejects.toThrow('見つかりません')
  })

  it('世代は起動履歴も含み、復元後は現在の保持件数に合わせる', async () => {
    const api = createMockApi(memoryStorage())
    for (let index = 0; index < 12; index++) await api.launchItem('fixture-item-1')
    expect(await api.historySize()).toBe(12)
    const saved = await api.createBackup()
    await api.clearHistory()
    await api.updateSettings({ historyLimit: 10 })
    await api.restoreBackup(saved.name)
    expect(await api.historySize()).toBe(10)
    expect((await api.list({ sort: 'recent' })).items[0].id).toBe('fixture-item-1')
  })

  it('通常の世代は 10、復元前の退避は 3 まで保持する', async () => {
    const api = createMockApi(memoryStorage())
    for (let index = 0; index < 12; index++) await api.createBackup()
    const [newest] = await api.listBackups()
    for (let index = 0; index < 5; index++) await api.restoreBackup(newest.name)
    const kinds = (await api.listBackups()).map(entry => entry.kind)
    expect(kinds.filter(kind => kind === 'backup')).toHaveLength(10)
    expect(kinds.filter(kind => kind === 'beforeRestore')).toHaveLength(3)
    expect(new Set((await api.listBackups()).map(entry => entry.name)).size).toBe(13)
  })

  it('名前は Windows 版と同じ UTC 時刻と同一秒の連番で付ける', () => {
    const time = Date.UTC(2026, 11, 19, 3, 4, 5, 678)
    expect(backupName('backup', time, new Set())).toBe('toberune-20261219-030405.sqlite3')
    expect(backupName('beforeRestore', time, new Set(['before-restore-20261219-030405.sqlite3'])))
      .toBe('before-restore-20261219-030405-1.sqlite3')
  })
})

describe('書き出しと取り込みの表示', () => {
  it('ローカル日付のファイル名・フォルダー名と結果の文を作る', () => {
    const date = new Date(2026, 0, 2, 23, 59)
    expect(exportFileName(date)).toBe('toberune-2026-01-02.json')
    expect(bookmarkFolderName(date)).toBe('ブックマーク (2026-01-02)')
    expect(importMessage({ file: 'b.html', added: 2, folders: 1, duplicates: 3, skipped: 1 }))
      .toBe('b.html から 2 件のリンクと 1 個のフォルダーを追加しました。同じ URL の 3 件はスキップしました。対象外の 1 件（javascript: や file: など）は登録していません。（ブラウザモック）')
  })
})
