import { expect, test, type Page } from '@playwright/test'
import { dataRows, itemRow, openManager } from './manager'

function folder(page: Page, name: string) {
  return page.locator('aside').getByRole('button', { name, exact: true })
}

test('@smoke フォルダへドラッグで移動・手動並べ替え・URL のドロップ登録', async ({ page }) => {
  await openManager(page)
  await folder(page, '開発').click()
  const code = itemRow(page, 'VS Code')
  await code.click()
  await expect(code).toHaveAttribute('aria-selected', 'true')
  await code.dragTo(itemRow(page, 'GitHub'), { targetPosition: { x: 50, y: 4 } })
  await expect(page.locator(dataRows).first()).toContainText('VS Code')
  await page.getByRole('grid', { name: 'リンク一覧' }).focus()
  await page.keyboard.press('F2')
  const editor = page.getByRole('dialog', { name: 'リンクを編集' })
  await expect(editor.getByLabel('表示名', { exact: true })).toHaveValue('VS Code')
  await editor.getByRole('button', { name: 'キャンセル' }).click()
  await expect(editor).toBeHidden()
  await code.dragTo(folder(page, '生活'))
  await expect(code).toHaveCount(0)
  await folder(page, '生活').click()
  await expect(code).toBeVisible()
  await expect(itemRow(page, 'Google Drive')).toBeVisible()

  const url = 'https://example.invalid/drop-reference'
  const payload = await page.evaluateHandle((target) => {
    const data = new DataTransfer()
    data.setData('text/uri-list', target)
    return data
  }, url)
  await page.locator('.listwrap').dispatchEvent('drop', { dataTransfer: payload })
  await payload.dispose()
  await expect(itemRow(page, url)).toBeVisible()

  const filename = '持ち帰り資料.pdf'
  const fileDrop = await page.evaluateHandle((name) => {
    const data = new DataTransfer()
    data.items.add(new File(['ブラウザ確認用'], name, { type: 'application/pdf' }))
    return data
  }, filename)
  await page.locator('.listwrap').dispatchEvent('drop', { dataTransfer: fileDrop })
  await fileDrop.dispose()
  const file = itemRow(page, filename)
  await expect(file).toBeVisible()
  await expect(file.locator('.targetcell')).toHaveAttribute('title', 'C:\\Toberune-Mock\\' + filename)
  await expect(page.getByText(/ブラウザモックの仮パス/)).toBeVisible()
  await page.reload()
  await folder(page, '生活').click()
  await expect(itemRow(page, url)).toBeVisible()
  await expect(code).toBeVisible()
  await expect(file).toBeVisible()
})

test('子フォルダを作成し、別の親に移してもリンクを開ける', async ({ page }) => {
  await openManager(page)
  await page.getByRole('button', { name: '新しいフォルダ', exact: true }).click()
  const create = page.getByRole('dialog', { name: '新しいフォルダ' })
  await create.getByLabel('フォルダ名').fill('月次資料')
  await create.getByLabel('親フォルダ').selectOption({ label: '開発' })
  await create.getByRole('button', { name: '作成' }).click()
  await expect(folder(page, '月次資料')).toHaveAttribute('title', '開発 / 月次資料')
  await folder(page, '開発').click()
  await itemRow(page, 'GitHub').dragTo(folder(page, '月次資料'))
  await folder(page, '月次資料').click()
  await expect(itemRow(page, 'GitHub')).toBeVisible()
  await folder(page, '月次資料').dragTo(folder(page, '生活'))
  await expect(folder(page, '月次資料')).toHaveAttribute('title', '生活 / 月次資料')
  await page.reload()
  await folder(page, '月次資料').click()
  await expect(itemRow(page, 'GitHub')).toBeVisible()
  await expect(folder(page, '月次資料')).toHaveAttribute('title', '生活 / 月次資料')
})

test('同じ親のフォルダをドラッグとメニューで並べ替え、再読込後も順序を保持する', async ({ page }) => {
  await openManager(page)
  const navigation = page.getByRole('navigation', { name: 'フォルダ', exact: true })
  const order = () => navigation.locator('.folder-link').evaluateAll(links => links.map(link => link.getAttribute('aria-label')))
  const initial = ['開発', 'AI・ツール', '個人サイト', '生活']
  const moved = ['AI・ツール', '開発', '個人サイト', '生活']
  await expect.poll(order).toEqual(initial)

  const source = folder(page, '開発')
  const nextRow = navigation.locator('.folder-row').filter({ has: page.getByRole('button', { name: 'AI・ツール', exact: true }) })
  const bounds = await nextRow.boundingBox()
  if (!bounds) throw new Error('並べ替え先のフォルダ行が表示されていません。')
  await source.dragTo(nextRow, { targetPosition: { x: 40, y: Math.floor(bounds.height) - 2 } })
  await expect.poll(order).toEqual(moved)
  await expect(source).toHaveAttribute('title', '開発')
  await page.reload()
  await expect.poll(order).toEqual(moved)
  await expect(source).toHaveAttribute('title', '開発')

  await source.focus()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: '開発 の操作', exact: true })).toBeFocused()
  await page.keyboard.press('Enter')
  await page.getByRole('menuitem', { name: '上へ移動', exact: true }).focus()
  await page.keyboard.press('Enter')
  await expect.poll(order).toEqual(initial)
  await page.reload()
  await expect.poll(order).toEqual(initial)
})
