import { expect, test, type Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { captureCandidates, dataRows, resizeName, reviewImage } from './manager'

const source = pathToFileURL(resolve('docs/prototypes/Toberune-prototype-compact.html'))
const viewports = [{ width: 1280, height: 800 }, { width: 1600, height: 900 }]

test.beforeAll(async () => {
  const html = await readFile(source, 'utf8')
  const digest = createHash('sha256').update(html.replaceAll('\r\n', '\n')).digest('hex')
  expect(digest, '比較元は承認された HTML 原本').toBe('ead6442402acc0e9bfa0ab6f4f5e7403a01a6d9dbdcd85c4073e0b332cdb1fd0')
})

// Exclude the sticky header, partial rows and any clipping by the outer main area.
async function listMetrics(page: Page, rowSelector: string) {
  await page.locator(rowSelector).first().waitFor()
  await page.evaluate(() => document.fonts.ready)
  return page.locator(rowSelector).evaluateAll((rows) => {
    const first = rows[0]
    const rect = first.getBoundingClientRect()
    const header = document.querySelector('.listhead')!.getBoundingClientRect()
    let top = Math.max(0, header.bottom)
    let bottom = window.innerHeight
    const clipping: { node: string; top: number; bottom: number }[] = []
    for (let el = first.parentElement; el; el = el.parentElement) {
      if (/auto|scroll|hidden|clip/.test(getComputedStyle(el).overflowY)) {
        const start = el.getBoundingClientRect().top + el.clientTop
        top = Math.max(top, start)
        bottom = Math.min(bottom, start + el.clientHeight)
        clipping.push({ node: el.className || el.tagName, top: start, bottom: start + el.clientHeight })
      }
    }
    const visible = rows.filter((row) => {
      const box = row.getBoundingClientRect()
      return box.top >= top - 0.01 && box.bottom <= bottom + 0.01
    })
    const nameCell = first.querySelector('.namecell')!
    const nameText = nameCell.lastElementChild!
    const icon = first.querySelector('.typeicon')!.getBoundingClientRect()
    function surface(element: Element) {
      for (let el: Element | null = element; el; el = el.parentElement) {
        const color = getComputedStyle(el).backgroundColor
        if (color !== 'rgba(0, 0, 0, 0)' && color !== 'transparent') return color
      }
      return 'transparent'
    }
    function geometry(selector: string) {
      const el = document.querySelector(selector)
      if (!el) return null
      const box = el.getBoundingClientRect()
      const css = getComputedStyle(el)
      return {
        top: box.top, bottom: box.bottom, height: box.height,
        paddingTop: css.paddingTop, paddingBottom: css.paddingBottom,
        marginTop: css.marginTop, marginBottom: css.marginBottom, overflowY: css.overflowY,
      }
    }
    const sections = ['.app', '.titlebar', '.main', '.tabs', '.toolbar', '.heading', '.listwrap', '.listhead', '.status']
    return {
      top: rect.top,
      visibleTop: top,
      visibleBottom: bottom,
      availableRowPixels: bottom - Math.max(top, rect.top),
      clipping,
      layout: Object.fromEntries(sections.map(selector => [selector, geometry(selector)])),
      fullRows: visible.length,
      rowHeights: [...new Set(visible.map(row => row.getBoundingClientRect().height))],
      iconSize: [icon.width, icon.height],
      nameWidth: nameCell.getBoundingClientRect().width,
      targetWidth: first.querySelector('.targetcell')!.getBoundingClientRect().width,
      nameX: nameText.getBoundingClientRect().left,
      nameFontSize: getComputedStyle(nameText).fontSize,
      sidebarWidth: document.querySelector('aside')!.getBoundingClientRect().width,
      names: visible.map(row => row.querySelector('.namecell')!.lastElementChild!.textContent),
      palette: {
        sidebar: surface(document.querySelector('aside')!),
        header: surface(document.querySelector('.listhead')!),
        row: surface(first),
        footer: surface(document.querySelector('.status')!),
        name: getComputedStyle(nameText).color,
      },
    }
  })
}

// Decode both PNGs in this browser. Font fallback is identical within each pair.
async function comparePixels(page: Page, approved: Buffer, actual: Buffer) {
  return page.evaluate(async ([left, right]) => {
    async function pixels(png: string) {
      const img = new Image()
      img.src = 'data:image/png;base64,' + png
      await img.decode()
      const canvas = document.createElement('canvas')
      canvas.width = img.naturalWidth
      canvas.height = img.naturalHeight
      const ctx = canvas.getContext('2d')!
      ctx.drawImage(img, 0, 0)
      return ctx.getImageData(0, 0, canvas.width, canvas.height).data
    }
    const [a, b] = await Promise.all([pixels(left), pixels(right)])
    let changed = 0
    for (let i = 0; i < a.length; i += 4) {
      const error = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]))
      if (error > 22) changed++
    }
    return changed / (a.length / 4)
  }, [approved.toString('base64'), actual.toString('base64')])
}

for (const viewport of viewports) {
  const size = viewport.width + 'x' + viewport.height
  test('@visual 承認済み A と固定データの一覧 ' + size, async ({ page, context }, info) => {
    await page.setViewportSize(viewport)
    const prototype = await context.newPage()
    await prototype.setViewportSize(viewport)
    await prototype.goto(source.href)
    const prototypeRows = '.listwrap .tile'
    await expect(prototype.locator(prototypeRows)).toHaveCount(58)
    const original = await listMetrics(prototype, prototypeRows)
    if (captureCandidates) await reviewImage(prototype, 'reference-' + size)

    // Hide only the demo theme bar for the equal-application-area comparison.
    await prototype.addStyleTag({ content: '.demo { display: none !important } #app { height: 100dvh !important }' })
    const approved = await listMetrics(prototype, prototypeRows)
    await page.goto('/')
    const actual = await listMetrics(page, dataRows)
    if (captureCandidates) await reviewImage(page, 'manager-' + size)

    // Twenty corresponding names and row separators, excluding auxiliary icons.
    const band = { width: 250, height: 20 * 24 }
    const [refPng, appPng] = await Promise.all([
      prototype.screenshot({ clip: { x: Math.round(approved.nameX), y: Math.round(approved.top), ...band } }),
      page.screenshot({ clip: { x: Math.round(actual.nameX), y: Math.round(actual.top), ...band } }),
    ])
    const changed = await comparePixels(page, refPng, appPng)
    const metrics = JSON.stringify({ viewport, original, approved, actual, nameBandChangedFraction: changed }, null, 2)
    console.log(size + ' rows original/equal-area/app=' + [original.fullRows, approved.fullRows, actual.fullRows].join('/') +
      ' nameWidth=' + actual.nameWidth + ' nameBandChangedFraction=' + changed)
    await info.attach('視覚比較', { contentType: 'application/json', body: metrics })
    if (captureCandidates) await writeFile(info.outputPath('metrics-' + size + '.json'), metrics)

    try {
      expect(actual.fullRows).toBeGreaterThanOrEqual(approved.fullRows)
      expect(actual.names.slice(0, approved.fullRows)).toEqual(approved.names)
      expect(actual.rowHeights).toEqual(approved.rowHeights)
      expect(actual.rowHeights).toEqual([24])
      expect(actual.iconSize).toEqual(approved.iconSize)
      expect(actual.iconSize).toEqual([16, 16])
      expect(actual.sidebarWidth).toBe(approved.sidebarWidth)
      expect(actual.nameFontSize).toBe(approved.nameFontSize)
      expect(actual.palette).toEqual(approved.palette)
      expect(actual.nameWidth).toBeGreaterThan(actual.targetWidth)
      expect(actual.nameWidth).toBeGreaterThanOrEqual(Math.floor(approved.nameWidth * 0.95))
      expect(changed, '承認版と製品の表示名・罫線のピクセル差分').toBeLessThan(0.04)
    } catch (failure) {
      console.error('Visual comparison ' + size + '\n' + metrics)
      throw failure
    }
    if (!captureCandidates) await reviewImage(page, 'manager-' + size)

    for (const [screen, selector, width] of [
      [prototype, prototypeRows, approved.nameWidth], [page, dataRows, actual.nameWidth],
    ] as const) {
      await screen.locator('#search').fill('Toberune 要件定義書')
      await expect(screen.locator(selector)).toHaveCount(6)
      await resizeName(screen, 180 - Math.round(width))
      const text = screen.locator(selector).first().locator('.namecell > :last-child')
      await expect(text).toHaveText('Toberune 要件定義書・画面仕様レビュー 01')
      await expect(text).toHaveCSS('text-overflow', 'ellipsis')
      expect(await text.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true)
      expect(await text.evaluate(el => el.closest('[title]')?.getAttribute('title'))).toContain(await text.textContent())
    }
    if (viewport.width === 1280) await reviewImage(page, 'search-narrow-1280x800')
    await prototype.close()
  })
}
