import { expect, test, type Page } from '@playwright/test'
import { dataRows, itemRow, openManager } from './manager'

function folder(page: Page, name: string) {
  return page.locator('aside').getByRole('button', { name, exact: true })
}

test('@smoke フォルダへドラッグで移動・手動並べ替え・URL のドロップ登録', async ({ page }) => {
  await openManager(page)
  await folder(page, '開発').click()
  const code = itemRow(page, 'VS Code')
  await code.dragTo(itemRow(page, 'GitHub'), { targetPosition: { x: 50, y: 4 } })
  await expect(page.locator(dataRows).first()).toContainText('VS Code')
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
  await page.reload()
  await folder(page, '生活').click()
  await expect(itemRow(page, url)).toBeVisible()
  await expect(code).toBeVisible()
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
