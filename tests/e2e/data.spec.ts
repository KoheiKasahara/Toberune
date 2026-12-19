import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { itemRow, openManager } from './manager'

// Browser preview only: a file input and a download stand in for the Windows
// dialogs, and backups live in the page's storage. The Windows reader, export
// and SQLite backups are covered by the Rust tests and Windows checks.
const bookmarks = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks</H1>
<DL><p>
    <DT><H3 PERSONAL_TOOLBAR_FOLDER="true">ブックマーク バー</H3>
    <DL><p>
        <DT><A HREF="https://e2e-bookmark.invalid/docs?a=1&amp;b=2">取り込み確認用ドキュメント</A>
        <DT><A HREF="https://github.com">GitHub（登録済みと同じ URL）</A>
        <DT><A HREF="javascript:alert(1)">ブックマークレット</A>
    </DL><p>
    <DT><A HREF="https://e2e-bookmark.invalid/root">取り込み確認用ルート</A>
</DL><p>
`

async function settings(page: Page) {
  await page.getByRole('button', { name: '設定', exact: true }).first().click()
  const dialog = page.getByRole('dialog', { name: '設定' })
  await expect(dialog).toBeVisible()
  return dialog
}

async function choose(page: Page, button: () => Promise<void>, name: string, text: string) {
  const chooser = page.waitForEvent('filechooser')
  await button()
  await (await chooser).setFiles({ name, mimeType: name.endsWith('.json') ? 'application/json' : 'text/html', buffer: Buffer.from(text) })
}

test('ブックマーク HTML を新しいフォルダーへ取り込み、登録済みの URL と javascript: は登録しない', async ({ page }) => {
  await openManager(page)
  let dialog = await settings(page)
  const status = dialog.locator('.resident-data [role=status]')
  await choose(page, () => dialog.getByRole('button', { name: 'ブックマーク HTML を取り込む' }).click(), 'bookmarks.html', bookmarks)
  await expect(status).toHaveText('bookmarks.html から 2 件のリンクと 2 個のフォルダーを追加しました。同じ URL の 1 件はスキップしました。' +
    '対象外の 1 件（javascript: や file: など）は登録していません。（ブラウザモック）')
  await choose(page, () => dialog.getByRole('button', { name: 'ブックマーク HTML を取り込む' }).click(), 'bookmarks.html', bookmarks)
  await expect(status).toContainText('0 件のリンクと 0 個のフォルダーを追加しました。同じ URL の 3 件はスキップしました。')
  await dialog.getByRole('button', { name: 'キャンセル' }).click()

  await expect(page.locator('footer')).toContainText('60 件登録済み')
  const folders = page.getByRole('navigation', { name: 'フォルダ' })
  await expect(folders.getByRole('button', { name: /^ブックマーク \(\d{4}-\d{2}-\d{2}\)$/u })).toHaveCount(1)
  await expect(folders.getByRole('button', { name: 'ブックマーク バー', exact: true })).toBeVisible()
  await page.locator('#search').fill('取り込み確認用')
  await expect(itemRow(page, '取り込み確認用ドキュメント')).toContainText('https://e2e-bookmark.invalid/docs?a=1&b=2')
  await expect(itemRow(page, '取り込み確認用ルート')).toBeVisible()

  dialog = await settings(page)
  await choose(page, () => dialog.getByRole('button', { name: 'ブックマーク HTML を取り込む' }).click(), 'notes.html', '<html><body>メモ</body></html>')
  await expect(dialog.getByRole('alert')).toHaveText('ブラウザーのブックマーク HTML（Netscape 形式）ではありません。')
  await dialog.getByRole('button', { name: 'キャンセル' }).click()
  await expect(page.locator('footer')).toContainText('60 件登録済み')
})

test('すべてを JSON に書き出して取り込み、バックアップの世代から元に戻す', async ({ page }) => {
  await openManager(page)
  const dialog = await settings(page)
  const status = dialog.locator('.resident-data [role=status]')
  const generations = dialog.getByRole('list', { name: 'バックアップの世代' }).getByRole('listitem')
  await expect(dialog.getByText('バックアップはまだありません。')).toBeVisible()
  await dialog.getByRole('button', { name: '今すぐ作成' }).click()
  await expect(status).toContainText('バックアップを作成しました')
  await expect(generations).toHaveCount(1)

  const download = page.waitForEvent('download')
  await dialog.getByRole('button', { name: 'すべて JSON に書き出す' }).click()
  const file = await download
  expect(file.suggestedFilename()).toMatch(/^toberune-\d{4}-\d{2}-\d{2}\.json$/u)
  const text = await readFile(await file.path(), 'utf8')
  const data = JSON.parse(text)
  expect(data).toMatchObject({ format: 'toberune-export', version: 1 })
  expect(data.exportedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u)
  expect(data.items).toHaveLength(58)
  expect(data.folders.map((folder: { name: string }) => folder.name)).toEqual(['開発', 'AI・ツール', '個人サイト', '生活'])
  await expect(status).toContainText('58 件のリンクと 4 個のフォルダーを')

  await choose(page, () => dialog.getByRole('button', { name: 'JSON を取り込む' }).click(), 'export.json', text)
  await expect(status).toContainText('export.json から 0 件のリンクと 0 個のフォルダーを追加しました。同じ URL の 58 件はスキップしました。')
  await dialog.getByRole('combobox', { name: '取り込み時に同じ URL があれば' }).selectOption('add')
  await choose(page, () => dialog.getByRole('button', { name: 'JSON を取り込む' }).click(), 'export.json', text)
  await expect(status).toContainText('export.json から 58 件のリンクと 4 個のフォルダーを追加しました。')
  await choose(page, () => dialog.getByRole('button', { name: 'JSON を取り込む' }).click(), 'future.json',
    JSON.stringify({ ...data, version: 2 }))
  await expect(dialog.getByRole('alert')).toContainText('形式バージョンには対応していません')

  await generations.getByRole('button', { name: /の状態に復元$/u }).click()
  await expect(dialog.getByText(/今のデータは「復元前の退避」として保存されます/u)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog.getByRole('button', { name: '復元する' })).toHaveCount(0)
  await expect(dialog).toBeVisible()
  await generations.getByRole('button', { name: /の状態に復元$/u }).click()
  await dialog.getByRole('button', { name: '復元する' }).click()
  await expect(status).toContainText('の状態に戻しました。')
  await expect(generations).toHaveCount(2)
  await expect(generations.first()).toContainText('復元前の退避')
  await dialog.getByRole('button', { name: 'キャンセル' }).click()
  await expect(page.locator('footer')).toContainText('58 件登録済み')
})

test('右クリックで選んだリンクを、その上のフォルダーと一緒に書き出す', async ({ page }) => {
  await openManager(page)
  await itemRow(page, 'GitHub').click({ button: 'right' })
  const download = page.waitForEvent('download')
  await page.getByRole('menuitem', { name: 'ファイルに書き出す', exact: true }).click()
  const data = JSON.parse(await readFile(await (await download).path(), 'utf8'))
  expect(data.items.map((item: { name: string }) => item.name)).toEqual(['GitHub'])
  expect(data.folders.map((folder: { name: string }) => folder.name)).toEqual(['開発'])
  await expect(page.locator('.manager-toast')).toContainText('1 件のリンクと 1 個のフォルダーを toberune-')
})
