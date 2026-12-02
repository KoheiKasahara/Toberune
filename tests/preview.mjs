import { chromium, expect } from '@playwright/test';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const browser = await chromium.launch();
try {
  const context = await browser.newContext();
  const external = [];
  await context.route(/^https?:\/\//, route => {
    external.push(route.request().resourceType());
    return route.abort();
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(pathToFileURL(resolve('artifacts/Toberune-preview.html')).href);
  await expect(page.getByText('GitHub', { exact: true }).first()).toBeVisible();
  await page.getByRole('button', { name: '追加', exact: true }).click();
  const form = page.getByRole('dialog');
  const name = 'オフラインで保存したリンク';
  await form.getByLabel('表示名', { exact: true }).fill(name);
  await form.getByLabel('URL / ファイルパス', { exact: true }).fill('https://example.invalid/offline');
  await form.getByRole('button', { name: '保存', exact: true }).click();
  await expect(form).toBeHidden();
  await page.reload();
  await page.getByRole('searchbox', { name: 'リンクを検索' }).fill(name);
  await expect(page.locator('.listwrap [data-id]')).toHaveCount(1);
  await expect(page.getByText(name, { exact: true })).toBeVisible();
  expect(errors).toEqual([]);
  expect(external).toEqual([]);
} finally {
  await browser.close();
}
