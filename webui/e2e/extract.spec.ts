import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';

test.beforeEach(async ({ page }) => {
  page.on('pageerror', error => { throw error; });
  // No network or external tiles are required for selection and generation.
  await page.route(/^https:\/\//, route => route.abort());
});

test('draws a box and exports the same Python shown in the sidebar', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/extract/?demo');
  const script = page.locator('aside pre');
  await expect(script).toContainText('western-cordillera/cogs/swe/');
  await expect(script).toContainText('snowdepthavg');
  await expect(script).not.toContainText('cogs/t/');
  await page.getByLabel('Air temperature').check();
  await page.getByRole('button', { name: 'Latest day' }).click();
  await expect(script).toContainText('cogs/t/');
  await expect(script).toContainText('2026-11-12T23:00:00Z');
  await expect(script).not.toContainText('2026-11-11');
  await expect(page.locator('.file-count')).toHaveText('3 COG files');

  const canvas = (await page.locator('.canvas').boundingBox())!;
  const west = page.getByLabel('West', { exact: true });
  const old = await west.inputValue();
  await page.getByRole('button', { name: 'Draw region' }).click();
  await page.mouse.move(canvas.width * .35, canvas.y + canvas.height * .3);
  await page.mouse.down();
  await page.mouse.move(canvas.width * .55, canvas.y + canvas.height * .55, { steps: 10 });
  await page.mouse.up();
  await expect(west).not.toHaveValue(old);
  await expect(script).toContainText(`bbox = [${await west.inputValue()},`);
  await page.getByRole('button', { name: 'Zoom to selection' }).click();

  const code = await script.textContent();
  await page.getByRole('button', { name: 'Expand code' }).click();
  await expect(page.locator('dialog[open] pre')).toHaveText(code!);
  await page.getByRole('dialog').getByRole('button', { name: 'Copy code' }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(code);
  await page.keyboard.press('Escape');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download .py' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('snowcast.py');
  expect(await readFile(await file.path(), 'utf8')).toBe(code);
});

test('changes project and dates, reports gaps and prevents invalid downloads', async ({ page }) => {
  await page.goto('/extract/?demo');
  await page.getByLabel('SnowCast project').selectOption({ label: 'Trail Valley Creek' });
  const script = page.locator('aside pre');
  await expect(script).toContainText('tvc/cogs/');
  await expect(script).not.toContainText('western-cordillera');
  await expect(page.locator('.script .warning')).toContainText('3/4 days');
  await page.getByLabel('Start date').fill('2026-11-11');
  await page.getByLabel('End date').fill('2026-11-11');
  await expect(script).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Copy code' })).toHaveCount(0);
  await page.getByRole('button', { name: 'All dates' }).click();
  await page.getByLabel('North', { exact: true }).fill('40');
  await expect(script).toHaveCount(0);
  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(script).toContainText('2026-11-12T18:00:00Z');
  await page.getByRole('button', { name: 'Select all' }).click();
  await page.getByRole('button', { name: 'Clear all' }).click();
  await expect(script).toHaveCount(0);
});

test('mobile HRDPS selection works independently of a SnowCast outage', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.route('**/snowcast/site.json', route => route.fulfill({ status: 503 }));
  await page.goto('/extract/');
  await expect(page.getByRole('alert')).toContainText('503');
  await page.getByRole('button', { name: 'HRDPS' }).click();
  await page.getByLabel('Relative humidity at 2 m').check();
  await page.getByLabel('West', { exact: true }).fill('-118.75');
  await expect(page.locator('aside pre')).toContainText('TMP_AGL-2m');
  await expect(page.locator('aside pre')).toContainText('RH_AGL-2m');
  await expect(page.locator('aside pre')).toContainText('-118.75');
  await expect(page.locator('.file-count')).toHaveText('48 GRIB2 files');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});

test('retry keeps the current project when an earlier catalogue recovers', async ({ page }) => {
  const west = '**/demo-site/data/western-cordillera/catalog.json';
  await page.route(west, route => route.fulfill({ status: 503 }));
  await page.goto('/extract/?demo');
  const selector = page.getByLabel('SnowCast project');
  await expect(selector).toHaveValue('tvc');
  await page.getByRole('button', { name: 'Latest day' }).click();
  const code = await page.locator('aside pre').textContent();
  await page.unroute(west);
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(selector.locator('option')).toHaveCount(3);
  await expect(selector).toHaveValue('tvc');
  await expect(page.locator('aside pre')).toHaveText(code!);
});
