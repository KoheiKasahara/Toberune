import { expect, test } from '@playwright/test'
import { createItem, dataRows, itemRow, longName, openManager, resizeName, reviewImage } from './manager'

test('@smoke 登録・属性検索・長い表示名・編集・削除', async ({ page }) => {
  await openManager(page)
  await createItem(page, longName, 'https://example.invalid/handover-2026', {
    'タグ': '年度更新',
    'メモ': '旧版の作業手順',
    '別名・読み仮名': 'ひきつぎ',
  })
  const search = page.locator('#search')
  for (const token of ['handover-2026', '年度更新', '旧版の作業手順', 'ひきつぎ']) {
    await search.fill(token)
    await expect(page.locator(dataRows)).toHaveCount(1)
    await expect(itemRow(page, longName)).toBeVisible()
  }
  const row = itemRow(page, longName)
  const label = row.getByText(longName, { exact: true })
  await expect(label).toHaveCSS('text-overflow', 'ellipsis')
  expect(await label.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true)
  await row.getByRole('button', { name: '編集', exact: true }).click()
  const edit = page.getByRole('dialog')
  await expect(edit.getByLabel('表示名', { exact: true })).toHaveValue(longName)
  await expect(edit.getByRole('textbox', { name: 'メモ', exact: true })).toHaveValue('旧版の作業手順')
  await reviewImage(page, 'edit-1280x800')
  await edit.getByLabel('表示名', { exact: true }).fill('改訂版 引継ぎ一覧')
  await edit.getByRole('textbox', { name: 'メモ', exact: true }).fill('新版の作業手順')
  await edit.getByRole('button', { name: '保存', exact: true }).click()
  await search.fill('旧版の作業手順')
  await expect(page.locator(dataRows)).toHaveCount(0)
  await search.fill('新版の作業手順')
  const revised = itemRow(page, '改訂版 引継ぎ一覧')
  await expect(revised).toBeVisible()
  await revised.click({ button: 'right' })
  await page.getByRole('menuitem', { name: '削除', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: '削除', exact: true }).click()
  await expect(page.locator(dataRows)).toHaveCount(0)
  await page.reload()
  await search.fill('handover-2026')
  await expect(page.locator(dataRows)).toHaveCount(0)
})

test('@smoke 列境界での幅変更・一覧とカードの切替・表示設定の復元', async ({ page }) => {
  await openManager(page)
  const width = await resizeName(page, -82)
  const cards = page.getByRole('button', { name: 'カード', exact: true })
  const list = page.getByRole('button', { name: '一覧', exact: true })
  await cards.click()
  await expect(page.locator(dataRows)).toHaveCount(0)
  await expect(page.getByText('GitHub', { exact: true }).first()).toBeVisible()
  await reviewImage(page, 'cards-1280x800')
  await page.reload()
  await expect(cards).toHaveAttribute('aria-pressed', 'true')
  await list.click()
  await expect(itemRow(page, 'GitHub')).toBeVisible()
  const column = page.locator('.listhead').getByRole('columnheader').first()
  expect(await column.evaluate(el => el.getBoundingClientRect().width)).toBeCloseTo(width, 0)
})

test('登録では外部通信せず、起動確認のキャンセル後も一覧を操作できる', async ({ page, context }) => {
  const outside: string[] = []
  await context.route(/^https?:\/\//, route => {
    if (new URL(route.request().url()).hostname === '127.0.0.1') return route.continue()
    outside.push(route.request().url())
    return route.abort()
  })
  await openManager(page)
  const script = itemRow(page, 'Looment リリース用ビルドバッチ 01')
  await script.dblclick()
  const confirm = page.getByRole('dialog', { name: '起動の確認' })
  await expect(confirm).toContainText('C:/GitHub/project1/build.bat')
  await confirm.getByRole('button', { name: 'キャンセル' }).click()
  await expect(confirm).toBeHidden()
  await createItem(page, '外部リンクの登録確認', 'https://example.invalid/no-network')
  await page.locator('#search').fill('no-network')
  const web = itemRow(page, '外部リンクの登録確認')
  await web.click()
  await page.keyboard.press('Enter')
  await expect(page.getByText(/外部リンクの登録確認.*ブラウザモック/)).toBeVisible()
  expect(outside).toEqual([])
  expect(context.pages()).toHaveLength(1)
})

test('仮想一覧は末尾までスクロールでき、結果を絞ると先頭に戻る', async ({ page }) => {
  await openManager(page)
  await page.evaluate(async () => {
    const modulePath = '/src/api/index.ts'
    const { api } = await import(modulePath) as typeof import('../../src/api')
    const inputs = Array.from({ length: 512 }, (_, index) => ({
      name: '検証資料 ' + String(index + 1).padStart(3, '0'),
      target: 'https://example.invalid/doc/' + index,
      kind: 'web' as const,
    }))
    await api.createItems(inputs)
  })
  await page.reload()
  const scroll = page.locator('.listwrap')
  await expect(itemRow(page, 'GitHub')).toBeVisible()
  expect(await page.locator(dataRows).count()).toBeLessThan(100)
  await scroll.hover()
  await page.mouse.wheel(0, 30_000)
  await expect(itemRow(page, '検証資料 512')).toBeInViewport({ ratio: 0.99 })
  expect(await page.locator(dataRows).count()).toBeLessThan(100)
  await page.locator('#search').fill('GitHub https://github.com')
  await expect(itemRow(page, 'GitHub')).toBeInViewport({ ratio: 0.99 })
  await expect(page.locator(dataRows)).toHaveCount(1)
})

test('メモだけを編集しても空引数と改行を含む引数がそのまま残る', async ({ page }) => {
  await openManager(page)
  const name = '起動引数の保持を確認'
  await page.evaluate(async (name) => {
    const modulePath = '/src/api/index.ts'
    const { api } = await import(modulePath) as typeof import('../../src/api')
    await api.createItem({ name, kind: 'app', target: 'C:\\Tools\\example.exe', args: ['', 'line\nnext'] })
  }, name)
  await page.reload()
  await page.locator('#search').fill(name)
  const row = itemRow(page, name)
  await row.getByRole('button', { name: '編集' }).click()
  const editor = page.getByRole('dialog')
  await expect(editor.getByRole('textbox', { name: '引数 1', exact: true })).toHaveValue('')
  await expect(editor.getByRole('textbox', { name: '引数 2', exact: true })).toHaveValue('line\nnext')
  await editor.getByRole('textbox', { name: 'メモ', exact: true }).fill('保存の確認')
  await editor.getByRole('button', { name: '保存' }).click()
  await expect(editor).toBeHidden()
  await page.reload()
  await page.locator('#search').fill(name)
  await row.getByRole('button', { name: '編集' }).click()
  await expect(editor.getByRole('textbox', { name: 'メモ', exact: true })).toHaveValue('保存の確認')
  await expect(editor.getByRole('textbox', { name: '引数 1', exact: true })).toHaveValue('')
  await expect(editor.getByRole('textbox', { name: '引数 2', exact: true })).toHaveValue('line\nnext')
})
