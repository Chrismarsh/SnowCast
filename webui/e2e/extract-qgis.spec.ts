import { expect, test, type Page } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  page.on('pageerror', error => { throw error; });
  await page.route(/^https:\/\//, route => route.abort());
  await page.goto('/extract/?demo');
  await expect(page.locator('aside pre')).toContainText('western-cordillera/cogs/swe/');
});

const dialog = (page: Page) => page.getByRole('dialog', { name: 'QGIS connections' });
const action = (page: Page) => page.getByRole('complementary', { name: 'Download settings' })
  .getByRole('button', { name: 'View in QGIS' });
const show = (page: Page) => action(page).click();
async function choose(page: Page, dataset: string) {
  await page.locator('[data-cat="All datasets"]').click();
  await page.locator(`[data-dataset="${dataset}"]`).click();
}

test('copies STAC and single SnowCast raster links without changing the download', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await expect(action(page)).toBeInViewport({ ratio: 1 });
  await expect(page.locator('article').getByRole('button', { name: /QGIS/ })).toHaveCount(0);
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
  await expect(action(page)).toBeFocused();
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
  await page.getByRole('button', { name: 'Downloads', exact: true }).click();
  await expect(action(page)).toBeInViewport({ ratio: 1 });
  const netcdf = page.getByRole('button', { name: 'Download NetCDF', exact: true });
  await expect(netcdf).toBeInViewport({ ratio: 1 });
  const qgis = (await action(page).boundingBox())!;
  expect((await netcdf.boundingBox())!.y).toBeGreaterThan(qgis.y + qgis.height);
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
  await expect(panel.getByLabel('GeoJSON preview path', { exact: true }))
    .toHaveValue(/^\/vsicurl_streaming\/https:\/\/api\.weather\.gc\.ca\/collections\/hydrometric-stations\/items\?.*bbox=.*limit=1000/);
  await expect(wms).toHaveCount(0);
  await page.keyboard.press('Escape');
  for (const dataset of ['GeoMet API:CanDCS-U6', 'HPFX:HRDPS']) {
    await choose(page, dataset);
    await show(page);
    await expect(panel).toContainText('related GeoMet map service');
    await expect(wms).toHaveValue(/^https:\/\/geo\.weather\.gc\.ca\/geomet(-climate)?$/);
    await expect(panel.getByLabel('OGC API URL', { exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
  }
  await choose(page, 'HPFX:NAEFS');
  await expect(page.getByRole('button', { name: /QGIS/ })).toHaveCount(0);
});

test('QGIS regional GeoTIFF follows the map box, forecast cycle and valid time without changing the script', async ({ page }) => {
  await page.route('https://geo.weather.gc.ca/geomet?*', route => route.fulfill({
    contentType: 'text/xml', body: '<Layer><Name>HRDPS.CONTINENTAL_TT</Name>' +
      '<Dimension name="time">2026-12-18T12:00:00Z/2026-12-18T18:00:00Z/PT1H</Dimension>' +
      '<Dimension name="reference_time" default="2026-12-18T12:00:00Z">2026-12-18T00:00:00Z/2026-12-18T12:00:00Z/PT6H</Dimension></Layer>',
  }));
  await choose(page, 'GeoMet:HRDPS');
  await page.getByLabel('West', { exact: true }).fill('-117.45');
  await page.getByLabel('Forecast run').selectOption('2026-12-18T06:00:00Z');
  const before = await page.locator('aside pre').textContent();
  await show(page);
  const panel = dialog(page);
  await panel.getByLabel('Valid time (UTC)').selectOption('2026-12-18T08:00:00Z');
  const url = new URL(await panel.getByLabel('regional raster URL', { exact: true }).inputValue());
  expect(url.searchParams.getAll('SUBSET')[0]).toMatch(/^x\(-117\.45,/);
  expect(url.searchParams.get('TIME')).toBe('2026-12-18T08:00:00Z');
  expect(url.searchParams.get('DIM_REFERENCE_TIME')).toBe('2026-12-18T06:00:00Z');
  await panel.getByLabel('Map layer').selectOption('');
  await expect(panel.getByRole('button', { name: 'Copy regional raster URL' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.locator('aside pre')).toHaveText(before!);
});

test('QGIS loads just one HPFX directory, filters live files and clears old links on failure', async ({ page }) => {
  const folders: string[] = [];
  await page.route('**/api/exports/hpfx', route => {
    const { directory } = route.request().postDataJSON();
    folders.push(directory);
    if (directory.endsWith('007/')) return route.fulfill({ status: 404, json: { error: 'No directory.' } });
    return route.fulfill({ json: { files: ['20261217T00Z_MSC_HRDPS_ACPCP_Sfc_RLatLon0.0225_PT006H.grib2',
      '20261217T00Z_MSC_HRDPS-WEonG_ACPCP_Sfc_RLatLon0.0225_PT006H.grib2'] } });
  });
  await choose(page, 'HPFX:HRDPS');
  await page.getByLabel('Last lead').selectOption('007');
  expect(folders).toEqual([]);
  await show(page);
  const panel = dialog(page);
  const url = panel.getByLabel('archive file URL', { exact: true });
  await expect(url).toHaveValue(/^https:\/\/hpfx\.collab\.science\.gc\.ca\/\d{8}\/WXO-DD\/model_hrdps\/continental\/2.5km\/00\/006\/.*_HRDPS_ACPCP_Sfc_.*\.grib2$/);
  expect(folders).toHaveLength(1);
  await panel.getByLabel('Forecast lead').selectOption('007');
  await expect(url).toHaveCount(0);
  await expect(panel).toContainText('This directory is unavailable');
  expect(folders).toHaveLength(2);
  await expect(panel.getByLabel('WMS URL', { exact: true })).toHaveValue('https://geo.weather.gc.ca/geomet');
});

test('QGIS NetCDF paths respect selected experiments and mobile filename filtering', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.setViewportSize({ width: 360, height: 740 });
  await page.route('**/api/exports/hpfx', route => route.fulfill({ json: {
    files: [...Array.from({ length: 15 }, (_, n) => 'ECCC_AirTemp-Pct' + n + '_Sfc_P1M.nc'), 'ECCC_PrecipAnomaly_Sfc_P1M.nc'],
  } }));
  await choose(page, 'HPFX:CanDCS-U6');
  await page.locator('.field input[value="PrecipAnomaly"]').check();
  await page.getByRole('checkbox', { name: 'SSP2-4.5', exact: true }).check();
  await show(page);
  const panel = dialog(page);
  const path = panel.getByLabel('NetCDF URI', { exact: true });
  await expect(path).toHaveValue(/^NETCDF:https:.*\/historical\/ECCC_AirTemp.*\.nc#mode=bytes$/);
  const search = panel.getByLabel('Filter filenames');
  await search.fill('Precip');
  await expect(panel).toContainText('No filenames match');
  await panel.getByLabel('Archive directory').selectOption({ index: 1 });
  await expect(path).toHaveValue(/scenarios\/ssp245\//);
  await search.fill('Precip');
  await panel.getByRole('button', { name: 'Copy NetCDF URI' }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toMatch(/^NETCDF:https:.*\/ssp245\/ECCC_PrecipAnomaly_Sfc_P1M\.nc#mode=bytes$/);
  expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test('QGIS connects to an hourly Datamart file and related station collections', async ({ page }) => {
  await choose(page, 'archive');
  await show(page);
  const panel = dialog(page);
  await panel.getByLabel('Hour (UTC)').selectOption({ index: 0 });
  await expect(panel.getByLabel('archive file URL', { exact: true }))
    .toHaveValue(/^https:\/\/dd\.weather\.gc\.ca\/.*\/18\/006\/\d{8}T18Z_MSC_HRDPS_TMP_AGL-2m_.*PT006H.grib2$/);
  await page.keyboard.press('Escape');
  await choose(page, 'HPFX:SWOB partners');
  await page.locator('aside').getByRole('button', { name: 'View GeoMet in QGIS' }).click();
  await expect(panel).toContainText('station locations only');
  await expect(panel.getByLabel('collection ID', { exact: true })).toHaveValue('swob-partner-stations');
  await expect(panel.getByLabel('archive file URL', { exact: true })).toHaveCount(0);
});

test('QGIS distinguishes a missing HPFX service from an available forecast and preserves the directory fallback', async ({ page }) => {
  await page.route('**/api/exports/hpfx', route => route.fulfill({ status: 404, json: { error: 'Unknown endpoint.' } }));
  await choose(page, 'HPFX:HRDPS');
  await show(page);
  const panel = dialog(page);
  await expect(panel).toContainText('File lookup is unavailable');
  await expect(panel.getByRole('link', { name: 'Open HPFX directory' })).toHaveAttribute('href', /00\/006\/$/);
  await expect(panel.getByLabel('archive file URL', { exact: true })).toHaveCount(0);
  await expect(panel.getByLabel('WMS URL', { exact: true })).toHaveValue('https://geo.weather.gc.ca/geomet');
  await page.keyboard.press('Escape');
  await page.route('**/api/exports/hpfx', route => route.fulfill({ json: { files: ['hourly_ab_2026121700_e.xml'] } }));
  await choose(page, 'HPFX:Weather summaries');
  await show(page);
  await expect(panel.getByLabel('summary vector path', { exact: true }))
    .toHaveValue(/^\/vsicurl\/https:.*\/xml\/AB\/hourly\/hourly_ab_2026121700_e\.xml\|option:SWAP_COORDINATES=YES$/);
  await expect(panel).toContainText('EPSG:4326');
});
