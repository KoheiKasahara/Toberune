import { expect, test } from '@playwright/test'
import { dataRows } from './manager'

test('テンプレート起動・スニペット・コマンドパレット・ゴミ箱とUndo・設定ツールが動作する', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/')
  await expect(page.locator(dataRows).first()).toBeVisible()

  // 1. Register a template URL item with alias "gh"
  await page.getByRole('button', { name: '追加' }).click()
  const dialog = page.locator('dialog[open]')
  await dialog.getByLabel('表示名').fill('GitHub Issue')
  await dialog.getByLabel('URL / ファイルパス').fill('https://github.com/org/repo/issues/{id}')
  await dialog.getByLabel('別名・読み仮名').fill('gh')
  await dialog.getByRole('button', { name: '保存' }).click()
  await expect(dialog).toHaveCount(0)

  // 2. Register a Snippet item
  await page.getByRole('button', { name: '追加' }).click()
  await dialog.getByLabel('表示名').fill('ビルドコマンド')
  await dialog.getByLabel('種別').selectOption('snippet')
  await dialog.getByLabel(/コピーするテキスト/).fill('npm run build')
  await dialog.getByRole('button', { name: '保存' }).click()
  await expect(dialog).toHaveCount(0)

  // 3. Open Quick Search, test dynamic template expansion "gh 42" and ">" command mode
  await page.getByRole('button', { name: '高速検索' }).click()
  const quickInput = page.getByRole('combobox', { name: 'リンクを検索' })
  await quickInput.fill('gh 42')
  await expect(page.getByRole('option').first()).toContainText('https://github.com/org/repo/issues/42')

  await quickInput.fill('> backup')
  await expect(page.getByRole('option').first()).toContainText('バックアップを今すぐ作成')
  await page.keyboard.press('Enter')
  await expect(page.getByText(/バックアップを作成しました/)).toBeVisible()

  // 4. Delete an item to Trash and Undo with Ctrl+Z
  await page.locator('#search').fill('ビルドコマンド')
  await expect(page.locator(dataRows)).toHaveCount(1)
  await page.locator(dataRows).first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: '削除' }).click()
  await page.locator('dialog[open]').getByRole('button', { name: '削除' }).click()
  await expect(page.locator(dataRows)).toHaveCount(0)
  await expect(page.getByRole('button', { name: /ゴミ箱 \(1\)/ })).toBeVisible()

  await page.locator('#search').blur()
  await page.keyboard.press('Control+z')
  await expect(page.locator(dataRows)).toHaveCount(1)

  // 5. Workspace switcher
  await page.getByText('個人ワークスペース').click()
  const wsDialog = page.locator('dialog[open]')
  await wsDialog.getByPlaceholder(/新しいワークスペース名/).fill('仕事')
  await wsDialog.getByRole('button', { name: '作成' }).click()
  await expect(page.getByRole('button', { name: '仕事' })).toBeVisible()
  await page.getByRole('button', { name: '仕事' }).click()
  await page.locator('dialog[open]').getByRole('button', { name: /個人ワークスペース/ }).click()

  // 6. Settings tools: smart folder, maintenance, snapshot, analytics
  await page.getByRole('button', { name: '設定', exact: true }).click()
  await page.getByPlaceholder(/スマートフォルダ名/).fill('未起動リスト')
  await page.getByLabel('未起動のみ').check()
  await page.getByRole('button', { name: 'スマートフォルダを追加' }).click()
  await expect(page.getByText('◈ 未起動リスト')).toBeVisible()

  await page.getByRole('button', { name: 'リンク切れ・重複をチェック' }).click()
  await expect(page.getByText(/ローカル項目 \d+ 件を確認/)).toBeVisible()

  await page.getByRole('button', { name: '現在のウィンドウを取得' }).click()
  await expect(page.getByRole('button', { name: 'フォルダ＋起動グループとして保存' })).toBeVisible()

  await page.getByRole('button', { name: '統計を更新' }).click()
  await expect(page.getByText(/登録数:/)).toBeVisible()
})
