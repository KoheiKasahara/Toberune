import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { createItem, itemRow, openManager, reviewImage } from './manager'

async function settings(page: Page) {
  await page.getByRole('button', { name: '設定', exact: true }).first().click()
  const dialog = page.getByRole('dialog', { name: '設定' })
  await expect(dialog).toBeVisible()
  return dialog
}

test('@smoke 高速検索のキーボード選択・起動・Esc復帰', async ({ page }) => {
  await openManager(page)
  await page.getByRole('button', { name: '高速検索', exact: true }).click()
  const search = page.getByRole('combobox', { name: 'リンクを検索', exact: true })
  await expect(search).toBeFocused()
  await search.fill('Toberune')
  const results = page.getByRole('listbox', { name: '検索候補' }).getByRole('option')
  await expect(results).toHaveCount(6)
  await search.press('ArrowDown')
  await expect(results.nth(1)).toHaveAttribute('aria-selected', 'true')
  await reviewImage(page, 'quick-1280x800')
  await search.press('ArrowUp')
  await expect(results.first()).toHaveAttribute('aria-selected', 'true')
  await search.press('Enter')
  await expect(search).toBeHidden()
  await page.keyboard.press('Control+Alt+Space')
  await expect(search).toBeFocused()
  await search.fill('一致しない検索語句')
  await expect(results).toHaveCount(1)
  await expect(results.first()).toHaveText(/「一致しない検索語句」を Web で検索/u)
  await search.press('Escape')
  await expect(itemRow(page, 'GitHub')).toBeVisible()
})

test('高速検索は名前の一致を先に並べ、URL を直接開き、一致しない語を Web で検索する', async ({ page }) => {
  await openManager(page)
  // Many sample targets contain example; the new name match is last in manual order.
  await createItem(page, 'Example 社内ポータル', 'https://intra.invalid/portal')
  await page.keyboard.press('Control+Alt+Space')
  const search = page.getByRole('combobox', { name: 'リンクを検索', exact: true })
  await expect(search).toBeFocused()
  const results = page.getByRole('listbox', { name: '検索候補' }).getByRole('option')
  await search.fill('example')
  await expect(results.first()).toContainText('Example 社内ポータル')
  await expect(results.first()).toContainText('https://intra.invalid/portal')
  await expect(results.first()).toHaveAttribute('aria-selected', 'true')
  await expect(results.nth(1)).toContainText('https://example.com/project/0')

  await search.fill('https://example.org/new')
  await expect(results.first()).toContainText('URL を開く')
  await expect(results.first()).toHaveAttribute('aria-selected', 'true')
  await search.press('Enter')
  await expect(search).toBeHidden()
  await expect(page.getByText('https://example.org/new を開く（ブラウザモック）')).toBeVisible()

  await page.keyboard.press('Control+Alt+Space')
  await expect(search).toBeFocused()
  await search.fill('ぜんぜん一致しない')
  await expect(results).toHaveCount(1)
  await expect(results.first()).toContainText('Google')
  await search.fill('Example')
  await search.press('Control+Enter')
  await expect(search).toBeHidden()
  await expect(page.getByText('「Example」を Web で検索（ブラウザモック）')).toBeVisible()

  // The hotkey closes quick search when it is already open.
  await page.keyboard.press('Control+Alt+Space')
  await expect(search).toBeFocused()
  await page.keyboard.press('Control+Alt+Space')
  await expect(search).toBeHidden()
  await expect(itemRow(page, 'GitHub')).toBeVisible()
})

test('@smoke トレイ復帰とドック・ボタン・画面端の各フロート', async ({ page }) => {
  await openManager(page)
  await page.getByRole('button', { name: '閉じる', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'トレイ収納中' })).toBeVisible()
  await page.getByRole('button', { name: '通常画面を開く', exact: true }).click()
  await expect(itemRow(page, 'GitHub')).toBeVisible()
  const float = page.getByRole('region', { name: 'フロート', exact: true })
  const pin = float.getByRole('button', { name: 'GitHub', exact: true })
  for (const mode of ['dock', 'button', 'edge']) {
    if (mode !== 'dock') {
      const form = await settings(page)
      await form.getByLabel('フロート形式').selectOption(mode)
      await form.getByRole('button', { name: '保存' }).click()
      await expect(form).toBeHidden()
    }
    await page.getByRole('button', { name: 'フロート', exact: true }).click()
    await expect(float).toHaveAttribute('data-mode', mode)
    if (mode === 'button') {
      await expect(pin).toBeHidden()
      await float.getByRole('button', { name: 'フロートを展開' }).click()
      await expect(pin).toBeVisible()
      await pin.click()
      await expect(pin).toBeHidden()
      await float.getByRole('button', { name: 'フロートを展開' }).click()
    } else if (mode === 'edge') {
      await float.hover()
      await expect(pin).toBeVisible()
      const box = await float.boundingBox()
      if (!box) throw new Error('フロートの位置を測れません。')
      await page.mouse.move(box.x > 500 ? 1 : 1278, box.y > 400 ? 1 : 798)
      await expect(pin).toBeHidden()
      await float.hover()
    }
    await expect(pin).toBeVisible()
    if (mode === 'dock') await reviewImage(page, 'float-dock', float)
    await float.getByRole('button', { name: 'フロートのメニュー' }).click()
    await float.getByRole('button', { name: '通常画面を開く' }).click()
    await expect(itemRow(page, 'GitHub')).toBeVisible()
  }
})

test('幅32pxのフロートで通知がピンを覆わず、メニューで読める', async ({ page }) => {
  // The browser preview leaves a 5px margin outside the dock.
  await page.setViewportSize({ width: 37, height: 82 })
  await page.goto('/?window=float')
  const dock = page.getByRole('region', { name: 'フロート', exact: true })
  await expect(dock).toHaveCSS('width', '32px')
  const pin = dock.getByRole('button', { name: 'GitHub', exact: true })
  const before = await pin.screenshot()
  const message = '高速検索のホットキーを登録できませんでした。設定で別のキーを選んでください。'
  await page.evaluate(text => {
    window.dispatchEvent(new CustomEvent('toberune:resident-notice', { detail: { text, error: true } }))
  }, message)
  const menu = dock.getByRole('button', { name: 'フロートのメニュー（通知あり）' })
  await expect(menu).toBeVisible()
  expect((await pin.screenshot()).equals(before)).toBe(true)
  await dock.getByRole('button', { name: '通常画面を開く' }).click({ trial: true })
  await pin.click({ trial: true })
  await menu.click()
  await page.setViewportSize({ width: 305, height: 240 })
  await expect(dock.getByRole('alert')).toContainText(message)
  await dock.getByRole('button', { name: '通知を閉じる' }).click()
  await dock.getByRole('button', { name: 'メニューを閉じる' }).click()
  await expect(dock.getByRole('button', { name: 'フロートのメニュー', exact: true })).toBeVisible()
})

test('ブラウザを完全に閉じて開き直すと登録データと外観・閉じる設定が復元する', async ({ playwright, baseURL }) => {
  const temp = await realpath(tmpdir())
  const profile = await mkdtemp(join(temp, 'toberune-e2e-'))
  const options = {
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
    baseURL, viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, locale: 'ja-JP',
    colorScheme: 'light' as const, timezoneId: 'Asia/Tokyo', reducedMotion: 'reduce' as const,
  }
  let context: BrowserContext | undefined
  try {
    context = await playwright.chromium.launchPersistentContext(profile, options)
    const first = context.pages()[0]
    await openManager(first)
    const lightText = await itemRow(first, 'GitHub').evaluate(el => getComputedStyle(el).color)
    await createItem(first, '再起動確認用の資料', 'https://example.invalid/retained')
    const before = await settings(first)
    await before.getByRole('combobox', { name: '外観', exact: true }).selectOption('dark')
    await before.getByRole('combobox', { name: '×ボタンの動作', exact: true }).selectOption('float')
    await before.getByLabel('高速検索のホットキー').fill('Alt+Shift+K')
    await before.getByRole('button', { name: '保存', exact: true }).click()
    await expect(before).toBeHidden()
    await context.close()

    context = await playwright.chromium.launchPersistentContext(profile, options)
    const after = context.pages()[0]
    await openManager(after)
    const darkText = await itemRow(after, 'GitHub').evaluate(el => getComputedStyle(el).color)
    expect(darkText).not.toBe(lightText)
    await reviewImage(after, 'dark-1280x800')
    await after.locator('#search').fill('retained')
    await expect(itemRow(after, '再起動確認用の資料')).toBeVisible()
    const saved = await settings(after)
    await expect(saved.getByRole('combobox', { name: '外観', exact: true })).toHaveValue('dark')
    await expect(saved.getByRole('combobox', { name: '×ボタンの動作', exact: true })).toHaveValue('float')
    await expect(saved.getByLabel('高速検索のホットキー')).toHaveValue('Alt+Shift+K')
    await saved.getByRole('button', { name: 'キャンセル' }).click()
    await after.keyboard.press('Alt+Shift+k')
    await expect(after.getByRole('combobox', { name: 'リンクを検索' })).toBeFocused()
  } finally {
    await context?.close()
    if (dirname(profile) === temp && basename(profile).startsWith('toberune-e2e-')) {
      await rm(profile, { recursive: true, force: true, maxRetries: 3 })
    }
  }
})

test('設定の編集中に別窓が保存・再表示・高速検索をしても未保存の入力を保持する', async ({ page, context }) => {
  await openManager(page)
  const first = await settings(page)
  const hotkey = first.getByLabel('高速検索のホットキー')
  await hotkey.fill('Alt+Shift+K')

  const secondPage = await context.newPage()
  await openManager(secondPage)
  const second = await settings(secondPage)
  await second.getByRole('combobox', { name: '外観', exact: true }).selectOption('dark')
  await second.getByRole('button', { name: '保存' }).click()
  await expect(second).toBeHidden()
  await page.bringToFront()
  await expect(first.getByRole('combobox', { name: '外観', exact: true })).toHaveValue('dark')
  await expect(hotkey).toHaveValue('Alt+Shift+K')

  // Reopening an already visible settings window through the shared API preserves its focused field.
  await hotkey.focus()
  await page.evaluate(async () => {
    const modulePath = '/src/api/index.ts'
    const { api } = await import(modulePath) as typeof import('../../src/api')
    await api.showWindow('settings')
  })
  await expect(hotkey).toBeFocused()
  await expect(hotkey).toHaveValue('Alt+Shift+K')

  const cancel = first.getByRole('button', { name: 'キャンセル' })
  await cancel.focus()
  await page.keyboard.press('Control+Alt+Space')
  const quick = page.getByRole('combobox', { name: 'リンクを検索', exact: true })
  await expect(quick).toBeFocused()
  await quick.press('Escape')
  await expect(first).toBeVisible()
  await expect(hotkey).toHaveValue('Alt+Shift+K')
  await cancel.click()
  await expect(itemRow(page, 'GitHub')).toBeVisible()
  const reopened = await settings(page)
  await expect(reopened.getByLabel('高速検索のホットキー')).toHaveValue('Ctrl+Alt+Space')
  await expect(reopened.getByRole('combobox', { name: '外観', exact: true })).toHaveValue('dark')
})
