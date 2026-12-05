/* global process, console, window, document, MutationObserver, requestAnimationFrame, performance, setTimeout, clearTimeout */
// Disposable hosted Windows runner only. Uses the real desktop build, SQLite and Tauri IPC.
import { chromium } from '@playwright/test'
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

if (process.platform !== 'win32' || process.env.GITHUB_ACTIONS !== 'true' ||
    process.env.RUNNER_ENVIRONMENT !== 'github-hosted') {
  throw new Error('Run only on a disposable GitHub-hosted Windows runner.')
}
if (!process.argv[2]) throw new Error('Pass the path to the Windows release executable.')
const listener = createServer()
const port = await new Promise((done, fail) => {
  listener.once('error', fail)
  listener.listen(0, '127.0.0.1', () => {
    const { port } = listener.address()
    listener.close(error => error ? fail(error) : done(port))
  })
})
const profile = await mkdtemp(join(tmpdir(), 'toberune-webview-'))
const app = spawn(resolve(process.argv[2]), [], {
  stdio: 'ignore',
  env: {
    ...process.env,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-address=127.0.0.1 --remote-debugging-port=' + port,
    WEBVIEW2_USER_DATA_FOLDER: profile,
  },
})
let startupError
app.once('error', error => { startupError = error })
let browser
try {
  const endpoint = 'http://127.0.0.1:' + port
  const expires = Date.now() + 45_000
  while (!browser && Date.now() < expires) {
    if (startupError) throw startupError
    if (app.exitCode !== null) throw new Error('The native application exited during startup.')
    try { browser = await chromium.connectOverCDP(endpoint, { timeout: 2_000 }) }
    catch { await delay(250) }
  }
  if (!browser) throw new Error('The native WebView2 did not accept a local CDP connection.')
  const context = browser.contexts()[0]
  if (!context) throw new Error('No native WebView2 context.')
  const page = context.pages()[0] ?? await context.waitForEvent('page', { timeout: 30_000 })
  const input = page.locator('#search')
  await input.waitFor({ timeout: 30_000 })
  const fixture = await page.evaluate(async () => {
    const invoke = window.__TAURI__?.core.invoke
    if (!invoke) throw new Error('The test did not attach to a native Tauri window.')
    const existing = await invoke('list_items', { query: { limit: 0 } })
    if (existing.total !== 0) throw new Error('Expected an empty disposable database. Refusing to seed.')
    for (let first = 0; first < 100_000; first += 1000) {
      const inputs = Array.from({ length: 1000 }, (_, offset) => {
        const n = first + offset
        const index = String(n).padStart(6, '0')
        return {
          name: '業務資料 ' + index, target: 'https://example.invalid/projects/' + index,
          kind: 'web', folderId: null, memo: n % 23 === 0 ? '設計仕様' : '議事録',
          tags: ['業務'], aliases: ['索引' + index], favorite: false, pinned: false, args: [],
        }
      })
      await invoke('create_items', { inputs })
    }
    return (await invoke('list_items', { query: { limit: 0 } })).total
  })
  if (fixture !== 100_000) throw new Error('Unexpected fixture size: ' + fixture)
  await page.waitForFunction(() => document.querySelector('#count')?.textContent === '100000 件', null, { timeout: 30_000 })

  for (const [label, term, count, first] of [
    ['selective', '索引050000', 1, '業務資料 050000'],
    ['common', '業務資料', 100_000, '業務資料 000000'],
    ['two_character', '仕様', 4348, '業務資料 000000'],
  ]) {
    const samples = []
    for (let i = 0; i < 24; i++) {
      // Force a distinct, settled result before each trial, including common queries.
      await input.fill('一致しないベンチマーク準備')
      await page.locator('[data-list-surface] .empty').waitFor()
      await page.evaluate(({ term, count, first }) => {
        const field = document.querySelector('#search')
        window.__toberuneMeasure = new Promise((done, fail) => {
          field.addEventListener('input', event => {
            if (field.value !== term) { fail(new Error('Unexpected input value')); return }
            const start = event.timeStamp
            const timer = setTimeout(() => {
              observer.disconnect()
              fail(new Error('Timed out waiting for the expected result: ' + term))
            }, 10_000)
            const observer = new MutationObserver(() => {
              const row = document.querySelector('[data-group="results"][data-index="0"] .namecell b')
              if (document.querySelector('#count')?.textContent !== count + ' 件' ||
                  row?.textContent !== first || !row.getClientRects().length) return
              observer.disconnect()
              requestAnimationFrame(() => requestAnimationFrame(() => {
                clearTimeout(timer)
                done(performance.now() - start)
              }))
            })
            observer.observe(document.querySelector('.main'), { subtree: true, childList: true, characterData: true })
          }, { capture: true, once: true })
        })
        // The result is awaited after Playwright injects an input event.
        window.__toberuneMeasure.catch(() => {})
      }, { term, count, first })
      await input.fill(term)
      const sample = await page.evaluate(() => window.__toberuneMeasure)
      if (!Number.isFinite(sample) || sample < 0) throw new Error('Invalid paint timing.')
      if (i >= 3) samples.push(sample)
    }
    samples.sort((a, b) => a - b)
    console.log(JSON.stringify({
      metric: 'input-to-render-frame', records: fixture, label, count, samples: samples.length,
      medianMs: +samples[10].toFixed(2), p95Ms: +samples[19].toFixed(2), maxMs: +samples.at(-1).toFixed(2),
    }))
  }
} finally {
  if (browser) await browser.close().catch(() => {})
  if (app.exitCode === null && app.pid) app.kill()
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 }).catch(error => {
    console.warn('The disposable WebView2 profile could not be removed:', error.code)
  })
}
