import { expect, test, type Page } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  page.on('pageerror', error => { throw error; });
  await page.route(/^https:\/\//, route => route.abort());
  await page.goto('/extract/?demo');
  await expect(page.locator('aside pre')).toContainText('western-cordillera/cogs/swe/');
});

const dialog = (page: Page) => page.getByRole('dialog', { name: 'QGIS connections' });
const show = (page: Page) => page.getByRole('button', { name: 'QGIS links' }).click();
async function choose(page: Page, dataset: string) {
  await page.locator('[data-cat="All datasets"]').click();
  await page.locator(`[data-dataset="${dataset}"]`).click();
}

test('copies STAC and single SnowCast raster links without changing the download', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const path = '/api/exports/stac/catalog.json';
  await page.route('**' + path, route => route.fulfill({ json: {
    type: 'Catalog', id: 'snowcast', links: [{ rel: 'child', href: 'western-cordillera-swe/collection.json' }],
  } }));
  const before = await page.locator('aside pre').textContent();
  await show(page);
  const panel = dialog(page);
  const root = new URL(path, page.url()).href;
  await expect(panel.getByLabel('STAC URL', { exact: true })).toHaveValue(root);
  await panel.getByRole('button', { name: 'Copy STAC URL' }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(root);
  const url = panel.getByLabel('raster URL', { exact: true });
  await expect(url).toHaveValue(/western-cordillera\/cogs\/swe\/20261112T230000-.*\.tif$/);
  await panel.getByRole('combobox').selectOption({ label: 'Snow depth · 2026-11-10 23:00' });
  await expect(url).toHaveValue(/western-cordillera\/cogs\/snowdepthavg\/20261110T230000-.*\.tif$/);
  const expected = await url.inputValue();
  await panel.getByRole('button', { name: 'Copy raster URL' }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(expected);
  await page.keyboard.press('Escape');
  await expect(page.locator('aside pre')).toHaveText(before!);
  await page.getByRole('button', { name: 'Latest day' }).click();
  await show(page);
  await expect(panel.locator('option')).toHaveCount(2);
  await expect(url).toHaveValue(/\/swe\/20261112T230000-/);
});

test('an older service still offers mobile raster links and manual copying', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.route('**/api/exports/stac/catalog.json', route => route.fulfill({ status: 404 }));
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
  await choose(page, 'snowcast:tvc');
  await show(page);
  const panel = dialog(page);
  await expect(panel.getByText(/Checking the SnowCast/)).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Copy STAC URL' })).toHaveCount(0);
  const url = panel.getByLabel('raster URL', { exact: true });
  await expect(url).toHaveValue(/tvc\/cogs\/swe\/20261112T180000-/);
  await expect(panel.locator('option')).toHaveCount(6);
  await panel.getByRole('button', { name: 'Copy raster URL' }).click();
  await expect(url).toBeFocused();
  await expect(panel).toContainText('copy the URL manually');
  expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test('offers GeoMet WMS per selected layer and OGC API only for feature collections', async ({ page }) => {
  const panel = dialog(page);
  await choose(page, 'GeoMet:HRDPS');
  await page.locator('.field input[value="HRDPS.CONTINENTAL_HU_2m"]').check();
  await show(page);
  const wms = panel.getByLabel('WMS URL', { exact: true });
  await expect(wms).toHaveValue('https://geo.weather.gc.ca/geomet?LAYERS=HRDPS.CONTINENTAL_TT');
  await panel.getByLabel('Map layer').selectOption('HRDPS.CONTINENTAL_HU_2m');
  await expect(wms).toHaveValue('https://geo.weather.gc.ca/geomet?LAYERS=HRDPS.CONTINENTAL_HU_2m');
  await panel.getByLabel('Map layer').selectOption('');
  await expect(wms).toHaveValue('https://geo.weather.gc.ca/geomet');
  await page.keyboard.press('Escape');
  await choose(page, 'GeoMet Climate:CanGRD');
  await show(page);
  await expect(wms).toHaveValue('https://geo.weather.gc.ca/geomet-climate?LAYERS=CANGRD.ANO.TM_ANNUAL');
  await page.keyboard.press('Escape');
  await choose(page, 'GeoMet API:HYDAT');
  await show(page);
  await expect(panel.getByLabel('OGC API URL', { exact: true })).toHaveValue('https://api.weather.gc.ca/');
  await expect(panel.getByLabel('collection ID', { exact: true })).toHaveValue('hydrometric-stations');
  await expect(wms).toHaveCount(0);
  await page.keyboard.press('Escape');
  for (const dataset of ['GeoMet API:CanDCS-U6', 'HPFX:HRDPS']) {
    await choose(page, dataset);
    await page.getByRole('button', { name: 'GeoMet in QGIS' }).click();
    await expect(panel).toContainText('related GeoMet map service');
    await expect(wms).toHaveValue(/^https:\/\/geo\.weather\.gc\.ca\/geomet(-climate)?$/);
    await expect(panel.getByLabel('OGC API URL', { exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
  }
  await choose(page, 'HPFX:NAEFS');
  await expect(page.getByRole('button', { name: /QGIS/ })).toHaveCount(0);
});
