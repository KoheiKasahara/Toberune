import { expect, test } from '@playwright/test'
import { defaultSettings } from '../../src/api/types'

test('desktop manager waits for saved settings and reuses its first page count', async ({ page }) => {
  await page.addInitScript(settings => {
    const calls: { command: string; query?: Record<string, unknown> }[] = []
    Object.assign(window, { desktopCalls: calls })
    window.__TAURI__ = {
      core: {
        async invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
          const query = args?.query as Record<string, unknown> | undefined
          calls.push({ command, query })
          const result = command === 'get_settings' ? settings :
            command === 'list_items' ? { items: [], total: query?.text ? 0 : 730 } :
            command === 'list_folders' ? [] : null
          return result as T
        },
      },
      event: { listen: async () => () => {} },
      webview: { getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }) },
    }
  }, { ...defaultSettings, sort: 'name', descending: true })
  await page.goto('/')
  await expect(page.locator('#sort')).toHaveValue('name-desc')
  await expect(page.locator('footer')).toContainText('730 件登録済み')
  const calls = () => page.evaluate(() => (window as unknown as {
    desktopCalls: { command: string; query?: Record<string, unknown> }[]
  }).desktopCalls)
  const startup = await calls()
  expect(startup.filter(call => call.command === 'get_settings')).toHaveLength(1)
  expect(startup.filter(call => call.command === 'list_items')).toEqual([
    { command: 'list_items', query: expect.objectContaining({ sort: 'name', descending: true, limit: 64 }) },
  ])
  await page.locator('#search').fill('フィルター')
  await expect(page.locator('#count')).toHaveText('0 件')
  await expect(page.locator('footer')).toContainText('730 件登録済み')
  expect((await calls()).filter(call => call.command === 'list_items')).toContainEqual({
    command: 'list_items', query: expect.objectContaining({ text: 'フィルター' }),
  })
})
