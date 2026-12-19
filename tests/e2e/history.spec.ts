import { expect, test, type Page } from '@playwright/test'
import { dataRows, itemRow, openManager } from './manager'

async function launch(page: Page, name: string) {
  await itemRow(page, name).dblclick()
  await expect(page.getByText(name + ' を起動（ブラウザモック）')).toBeVisible()
  await page.locator('#app').getByRole('button', { name: '通知を閉じる' }).click()
}

test('起動した項目を最近使用順・使用頻度順の先頭に並べ、設定で記録の停止と消去ができる', async ({ page }) => {
  await openManager(page)
  const names = page.locator(dataRows).locator('.namecell > :last-child')
  const sort = page.getByRole('combobox', { name: '並び順' })
  await launch(page, 'Google Drive')
  await launch(page, '新潟MIT')
  await launch(page, 'Google Drive')
  // A launch that waits for confirmation and is cancelled is not recorded.
  await itemRow(page, 'Looment リリース用ビルドバッチ 01').dblclick()
  const confirm = page.getByRole('dialog', { name: '起動の確認' })
  await confirm.getByRole('button', { name: 'キャンセル' }).click()
  await expect(confirm).toBeHidden()

  await sort.selectOption({ label: '最近使用順' })
  await expect(names.nth(0)).toHaveText('Google Drive')
  await expect(names.nth(1)).toHaveText('新潟MIT')
  // Items never launched follow in the manual order.
  await expect(names.nth(2)).toHaveText('GitHub')
  await expect(sort.locator('option', { hasText: '最近使用順（降順）' })).toHaveCount(0)
  await launch(page, '新潟MIT')
  await expect(names.nth(0)).toHaveText('新潟MIT')
  await sort.selectOption({ label: '使用頻度順' })
  await launch(page, 'Google Drive')
  await expect(names.first()).toHaveText('Google Drive')
  await expect(names.nth(1)).toHaveText('新潟MIT')

  // Stopping the record keeps the existing history and order.
  await page.getByRole('button', { name: '設定', exact: true }).first().click()
  let settings = page.getByRole('dialog', { name: '設定' })
  await expect(settings.getByText('記録済み 5 回')).toBeVisible()
  await settings.getByLabel('起動履歴を記録').uncheck()
  await settings.getByRole('combobox', { name: '保持する起動回数' }).selectOption('100')
  await settings.getByRole('button', { name: '保存' }).click()
  await expect(settings).toBeHidden()
  await launch(page, 'GitHub')
  await expect(names.first()).toHaveText('Google Drive')

  await page.getByRole('button', { name: '設定', exact: true }).first().click()
  settings = page.getByRole('dialog', { name: '設定' })
  await expect(settings.getByLabel('起動履歴を記録')).not.toBeChecked()
  await expect(settings.getByRole('combobox', { name: '保持する起動回数' })).toHaveValue('100')
  await settings.getByRole('button', { name: '履歴を消去…' }).click()
  await settings.getByRole('group', { name: '起動履歴の消去' }).getByRole('button', { name: 'キャンセル' }).click()
  await expect(settings.getByText('記録済み 5 回')).toBeVisible()
  await settings.getByRole('button', { name: '履歴を消去…' }).click()
  await settings.getByRole('button', { name: '消去する' }).click()
  await expect(settings.getByText('記録済み 0 回')).toBeVisible()
  await expect(settings.getByRole('button', { name: '履歴を消去…' })).toBeDisabled()
  await settings.getByRole('button', { name: '設定を閉じる' }).click()
  await expect(names.first()).toHaveText('GitHub')
  await expect(names.nth(1)).toHaveText('ChatGPT')
})
