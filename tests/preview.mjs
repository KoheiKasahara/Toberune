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
  await page.reload();
  await expect(page.getByText('GitHub', { exact: true }).first()).toBeVisible();
  expect(errors).toEqual([]);
  expect(external).toEqual([]);
} finally {
  await browser.close();
}
