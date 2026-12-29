import { expect, test, type Locator, type Page } from '@playwright/test'

export const dataRows = '.listwrap .tiles.list [role="row"][data-id]'
export const longName = '地方自治体向け情報公開システム・年度末の運用引継ぎと画面仕様レビュー・'.repeat(3) + '確定版'

export function itemRow(page: Page, name: string) {
  return page.locator(dataRows).filter({ has: page.getByText(name, { exact: true }) })
}

export async function openManager(page: Page) {
  await page.goto('/')
  await expect(page.locator('#search')).toBeVisible()
  await expect(itemRow(page, 'GitHub')).toBeVisible()
}

export async function createItem(page: Page, name: string, target: string, fields: Record<string, string> = {}) {
  await page.getByRole('button', { name: '追加', exact: true }).click()
  const form = page.getByRole('dialog')
  await form.getByLabel('表示名', { exact: true }).fill(name)
  await form.getByLabel('URL / ファイルパス', { exact: true }).fill(target)
  for (const [label, value] of Object.entries(fields)) await form.getByLabel(label, { exact: true }).fill(value)
  await form.getByRole('button', { name: '保存', exact: true }).click()
  await expect(form).toBeHidden()
}

export async function resizeName(page: Page, delta: number) {
  const column = page.locator('.listhead > :first-child')
  const width = await column.evaluate(el => el.getBoundingClientRect().width)
  const handle = page.locator('.resize-handle').first()
  const bounds = await handle.boundingBox()
  if (!bounds) throw new Error('表示名の列境界が表示されていません。')
  const x = bounds.x + bounds.width / 2
  const y = bounds.y + bounds.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + delta, y, { steps: 8 })
  await page.mouse.up()
  const expected = Math.round(width + delta)
  await expect.poll(async () => Math.abs((await column.evaluate(el => el.getBoundingClientRect().width)) - expected)).toBeLessThanOrEqual(1)
  return expected
}

export const captureCandidates = process.env.TOBERUNE_CAPTURE_CANDIDATES === '1'

// Full-screen baselines apply to the fixed Windows Chromium renderer; the live
// approved HTML comparison runs on all Playwright Chromium platforms.
export async function reviewImage(page: Page, name: string, target: Page | Locator = page) {
  await expect(page.locator('.manager-toast:visible')).toHaveCount(0)
  await page.mouse.move(1, 1)
  if (captureCandidates) {
    await target.screenshot({ path: test.info().outputPath(name + '.png'), animations: 'disabled', caret: 'hide' })
  } else if (process.platform === 'win32' && !process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE) {
    // The product leaves Japanese glyphs to the OS fallback for 'Segoe UI'. The reviewed
    // baselines come from the Windows CI runner, whose fallback is Yu Gothic, while recent
    // Windows 11 builds fall back to Yu Gothic UI. Pin the runner's font only while comparing.
    const font = await page.addStyleTag({
      content: "*, *::before, *::after { font-family: 'Segoe UI', 'Yu Gothic', system-ui, sans-serif !important }",
    })
    try {
      await expect(target).toHaveScreenshot(name + '.png', { maxDiffPixelRatio: 0.002 })
    } finally {
      await font.evaluate(el => (el as Element).remove())
    }
  }
}
