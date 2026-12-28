import { calculate, searchFilter, engineUrl } from '../../src/resident/shortcuts'
import { registerClipboard } from '../../src/api/clipboard'
import { launchWithRetry } from '../../src/resident/launch'
import { describe, expect, it, vi } from 'vitest'
import { createMockApi } from '../../src/api/mock'
import { expandTemplate, extractPlaceholders } from '../../src/api/model'
import type { MockStorage } from '../../src/api/mock-persistence'

function memoryStorage(): MockStorage {
  const map = new Map<string, string>()
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => { map.set(key, value) },
  }
}

describe('templates and snippets', () => {
  it('extracts placeholders and expands URL and snippet templates', () => {
    expect(extractPlaceholders('https://github.com/org/repo/issues/{id}')).toEqual(['id'])
    expect(expandTemplate('https://github.com/org/repo/issues/{id}', ['42'], true))
      .toBe('https://github.com/org/repo/issues/42')
    expect(expandTemplate('https://translate.google.com/?text={q}', ['こんにちは', '世界'], true))
      .toBe('https://translate.google.com/?text=%E3%81%93%E3%82%93%E3%81%AB%E3%81%A1%E3%81%AF%20%E4%B8%96%E7%95%8C')
    expect(expandTemplate('git commit -m "[{1}] {msg}" {{keep}}', ['FIX', 'typo'], false))
      .toBe('git commit -m "[FIX] typo" {keep}')
  })

  it('stores multiline snippets and records usage', async () => {
    const api = createMockApi(memoryStorage())
    const snippet = await api.createItem({
      name: '定型コマンド',
      target: 'npm run build\nnpm test',
      kind: 'snippet',
      tags: ['開発'],
    })
    expect(snippet.kind).toBe('snippet')
    expect(snippet.target).toContain('\n')
    await api.recordItemUsage(snippet.id)
    const stats = await api.analyticsSummary()
    expect(stats.totalLaunches).toBe(1)
    expect(stats.topItems[0]?.id).toBe(snippet.id)
  })
})

describe('trash, workspaces, smart folders, launch groups, maintenance, and snapshot', () => {
  it('moves items to trash, restores them, and empties trash', async () => {
    const api = createMockApi(memoryStorage())
    const before = (await api.list()).total
    const created = await api.createItem({ name: '一時リンク', target: 'https://temp.example/', kind: 'web' })
    await api.trashItems([created.id])
    expect((await api.list()).total).toBe(before)
    expect(await api.trashCount()).toBe(1)

    await api.restoreItems([created.id])
    expect((await api.list()).total).toBe(before + 1)
    expect(await api.trashCount()).toBe(0)

    await api.trashItems([created.id])
    expect(await api.emptyTrash()).toBe(1)
    expect(await api.trashCount()).toBe(0)
  })

  it('isolates workspaces and evaluates smart folders and launch groups', async () => {
    const api = createMockApi(memoryStorage())
    const work = await api.createWorkspace('仕事')
    const item = await api.createItem({
      name: 'チケット {id}',
      target: 'https://tracker.example/issues/{id}',
      kind: 'web',
      tags: ['開発'],
      aliases: ['tk'],
    }, work.id)

    expect((await api.list({ workspaceId: work.id })).total).toBe(1)
    const sf = await api.saveSmartFolder(null, '開発のみ', { tag: '開発', unlaunchedOnly: true }, work.id)
    expect((await api.listSmartFolderItems(sf.id)).total).toBe(1)

    const group = await api.saveLaunchGroup(null, '朝イチ', [{ itemId: item.id, delayMs: 0 }], work.id)
    expect((await api.listLaunchGroups(work.id)).map((g) => g.id)).toEqual([group.id])

    await api.deleteWorkspace(work.id)
    expect((await api.listWorkspaces()).length).toBe(1)
  })

  it('detects missing files, duplicates, replaces path prefixes, and captures snapshot', async () => {
    const api = createMockApi(memoryStorage())
    await api.createItem({ name: '古い資料1', target: 'D:\\work\\missing-doc.txt', kind: 'file' })
    await api.createItem({ name: '古い資料2', target: 'D:\\work\\missing-doc.txt', kind: 'file' })

    const report = await api.maintenanceReport()
    expect(report.missingItems.length).toBeGreaterThanOrEqual(2)
    expect(report.duplicateGroups.some((g) => g.target === 'D:\\work\\missing-doc.txt')).toBe(true)

    const preview = await api.replacePathPrefix('D:\\work\\', 'E:\\projects\\', true)
    expect(preview.length).toBe(2)
    const applied = await api.replacePathPrefix('D:\\work\\', 'E:\\projects\\', false)
    expect(applied.length).toBe(2)
    expect((await api.list({ text: 'E:\\projects\\missing-doc.txt' })).total).toBe(2)

    const snapshot = await api.captureWorkspaceSnapshot()
    expect(snapshot.length).toBeGreaterThan(0)
  })
})

it('parses quick commands without evaluating input', () => {
  expect(calculate('1280 * 720')).toBe(921600)
  expect(calculate('-(2 + 3) / 2')).toBe(-2.5)
  for (const expr of ['alert(1)', '1/0', '1 2', '(4', '2**2']) expect(calculate(expr)).toBeNull()
  expect(searchFilter('@app Code')).toEqual({ kind: 'app', text: 'Code' })
  expect(searchFilter('#資料 pdf')).toEqual({ tag: '資料', text: 'pdf' })
  expect(engineUrl('gh a&b')).toBe('https://github.com/search?q=a%26b')
})

it('validates before creating clipboard items and skips exact duplicates', async () => {
  const api = createMockApi(memoryStorage())
  const url = 'https://example.test/clip'
  await expect(registerClipboard(api, url + '\ninvalid', null, null)).rejects.toThrow()
  expect((await api.list({ exactTarget: url })).total).toBe(0)
  const result = await registerClipboard(api, [url, url, '"C:\\work\\a.txt"'].join('\r\n'), null, null)
  expect(result.ids).toHaveLength(2)
  expect((await registerClipboard(api, url, null, null)).ids).toHaveLength(0)
})

it('retries only failed launches, always starting unconfirmed', async () => {
  const api = createMockApi(memoryStorage())
  const entries = (await registerClipboard(api, 'https://example.test/one\nhttps://example.test/two', null, null))
    .ids.map(itemId => ({ itemId, delayMs: 0 }))
  const launch = vi.spyOn(api, 'launchItem').mockRejectedValueOnce(new Error('offline'))
  vi.stubGlobal('window', { confirm: () => true })
  try {
    expect((await launchWithRetry(api, entries)).succeeded).toBe(2)
    expect(launch.mock.calls.map(([id, confirmed]) => [id, confirmed])).toEqual([
      [entries[0].itemId, false], [entries[1].itemId, false], [entries[0].itemId, false],
    ])
  } finally { vi.unstubAllGlobals() }
})

it('skips an already visible application and respects explicit cancellations', async () => {
  const api = createMockApi(memoryStorage())
  const app = await api.createItem({ name: 'Example', kind: 'app', target: 'C:\\Test\\example.exe' })
  const entries = [{ itemId: app.id, delayMs: 0 }]
  vi.spyOn(api, 'appRunning').mockResolvedValueOnce(true)
  const launch = vi.spyOn(api, 'launchItem')
  expect((await launchWithRetry(api, entries)).skipped).toBe(1)
  expect(launch).not.toHaveBeenCalled()
  const confirm = vi.fn(() => false)
  vi.stubGlobal('window', { confirm })
  try {
    expect((await launchWithRetry(api, entries)).failed).toHaveLength(1)
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(launch).toHaveBeenCalledTimes(1)
  } finally { vi.unstubAllGlobals() }
})
