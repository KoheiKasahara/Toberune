/* global window, document, requestAnimationFrame, setTimeout, clearTimeout, performance */
import process from 'node:process'
import console from 'node:console'
import { chromium } from '@playwright/test'
import { spawn } from 'node:child_process'
import { mkdtemp } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

// The fixture populates the disposable runner's real application database.
if (process.platform !== 'win32' || process.env.GITHUB_ACTIONS !== 'true' ||
    process.env.RUNNER_ENVIRONMENT !== 'github-hosted') throw Error('Requires a fresh hosted Windows runner')
const profile = await mkdtemp(path.join(tmpdir(), 'toberune-webview-'))
const socket = createServer()
await new Promise((resolve, reject) => socket.once('error', reject).listen(0, '127.0.0.1', resolve))
const { port } = socket.address()
await new Promise(resolve => socket.close(resolve))
const endpoint = 'http://127.0.0.1:' + port
const app = spawn(path.resolve('target/release/toberune.exe'), [], {
  env: { ...process.env, WEBVIEW2_USER_DATA_FOLDER: profile, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}` },
})
let browser
try {
  for (let attempt = 0; attempt < 300; attempt++) {
    if (app.exitCode !== null) throw Error('Application exited during startup')
    const response = await fetch(endpoint + '/json/version').catch(() => null)
    if (response?.ok) break
    await delay(100)
  }
  browser = await chromium.connectOverCDP(endpoint, { timeout: 10000 })
  const context = browser.contexts()[0]
  const page = context.pages()[0] ?? await context.waitForEvent('page')
  page.setDefaultTimeout(30000)
  const input = page.locator('#search')
  await input.waitFor()
  await page.evaluate(async () => {
    const { invoke } = window.__TAURI__.core
    if ((await invoke('list_items', { query: { limit: 0 } })).total !== 0) throw Error('Expected empty database')
    for (let start = 0; start < 100000; start += 1000) {
      const inputs = Array.from({ length: 1000 }, (_, i) => {
        const index = start + i
        const n = String(index).padStart(6, '0')
        return { name: '業務資料 ' + n, target: 'https://example.invalid/projects/' + n, kind: 'web', folderId: null,
          memo: index % 23 === 0 ? '設計仕様' : '議事録', tags: ['分類' + String(index % 40).padStart(2, '0')],
          aliases: ['索引' + n], favorite: index % 7 === 0, pinned: false, args: [] }
      })
      await invoke('create_items', { inputs })
    }
  })
  await page.waitForFunction(() => document.querySelector('#count')?.textContent === '100000 件')
  const cases = [
    { query: '索引050000', count: 1, first: '業務資料 050000' },
    { query: '業務資料', count: 100000, first: '業務資料 000000' },
    { query: '仕様', count: 4348, first: '業務資料 000000' },
  ]
  const samples = cases.map(() => [])
  for (let round = 0; round < 24; round++) {
    for (const [index, test] of cases.entries()) {
      await page.evaluate(({ count, first }) => {
        window.searchPaint = new Promise((resolve, reject) => {
          const timeout = setTimeout(() => reject(Error('Expected search result did not render')), 10000)
          document.querySelector('#search').addEventListener('input', event => {
            function frame() {
              const row = document.querySelector('.listwrap .namecell b')
              if (row?.textContent === first && row.getBoundingClientRect().height > 0 &&
                  document.querySelector('#count').textContent === count + ' 件') {
                requestAnimationFrame(() => { clearTimeout(timeout); resolve(performance.now() - event.timeStamp) })
              } else requestAnimationFrame(frame)
            }
            requestAnimationFrame(frame)
          }, { once: true, capture: true })
        })
      }, test)
      await input.fill(test.query)
      const elapsed = await page.evaluate(() => window.searchPaint)
      if (round >= 3) samples[index].push(elapsed)
    }
  }
  console.log('WebView2', browser.version(), '100000 records, input event through frame after matching row and total')
  for (const [index, values] of samples.entries()) {
    values.sort((a, b) => a - b)
    console.log(cases[index].query, 'medianMs', values[10].toFixed(2), 'p95Ms', values[19].toFixed(2))
  }
} finally {
  app.kill()
  await browser?.close().catch(() => {})
}
