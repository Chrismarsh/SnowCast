import { expect, test, type Page } from '@playwright/test';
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
  await page.getByRole('button', { name: 'Download Python script' }).click();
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

test('resizes the sidebar without changing the selection and restores its width on reload', async ({ page }) => {
  await page.goto('/extract/?demo');
  const handle = page.getByRole('separator', { name: 'Resize sidebar' });
  const width = (selector = 'aside') => page.locator(selector).evaluate(el => Math.round(el.getBoundingClientRect().width));
  const drag = async (dx: number) => {
    const box = (await handle.boundingBox())!;
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y, { steps: 5 });
    await page.mouse.up();
  };

  await page.getByLabel('Air temperature').check();
  const script = page.locator('aside pre');
  await expect(script).toContainText('cogs/t/');
  const code = await script.textContent();
  const initial = await width(), map = await width('.canvas');
  await drag(-150);
  await expect.poll(() => width()).toBeGreaterThan(initial);
  expect(await width('.canvas')).toBeLessThan(map);
  const wide = await width();
  await drag(60);
  await expect.poll(() => width()).toBeLessThan(wide);
  await expect(script).toHaveText(code!);
  const saved = await width();
  expect(saved).toBeGreaterThan(initial);
  await page.reload();
  await expect.poll(() => width()).toBe(saved);

  await page.setViewportSize({ width: 840, height: 800 });
  await expect.poll(() => width('.canvas')).toBeGreaterThanOrEqual(400);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect.poll(() => width()).toBe(saved);

  await handle.press('ArrowLeft');
  await expect.poll(() => width()).toBeGreaterThan(saved);
  await handle.press('ArrowRight');
  await expect.poll(() => width()).toBe(saved);
  await handle.press('Home');
  await expect.poll(() => width()).toBeLessThan(initial);
  await handle.press('End');
  await expect.poll(() => width()).toBeGreaterThan(wide);
  await expect.poll(() => width('.canvas')).toBeGreaterThanOrEqual(400);
  await handle.dblclick();
  await expect.poll(() => width()).toBe(initial);
  await handle.press('ArrowLeft');
  await handle.press('Enter');
  await expect.poll(() => width()).toBe(initial);
});

test('mobile HRDPS archive selection works independently of a SnowCast outage', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.route('**/snowcast/site.json', route => route.fulfill({ status: 503 }));
  await page.goto('/extract/');
  await expect(page.getByRole('alert')).toContainText('503');
  await expect(page.getByRole('separator', { name: 'Resize sidebar' })).toBeHidden();
  const map = (await page.locator('.canvas').boundingBox())!;
  expect((await page.locator('aside').boundingBox())!.y).toBeGreaterThanOrEqual(map.y + map.height);
  await page.getByRole('combobox', { name: 'Data source' }).selectOption('archive');
  await page.getByLabel('Relative humidity at 2 m').check();
  await page.getByLabel('West', { exact: true }).fill('-118.75');
  await expect(page.locator('aside pre')).toContainText('TMP_AGL-2m');
  await expect(page.locator('aside pre')).toContainText('RH_AGL-2m');
  await expect(page.locator('aside pre')).toContainText('-118.75');
  await expect(page.locator('.file-count')).toHaveText('48 GRIB2 files');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});

const geomet = 'https://geo.weather.gc.ca/geomet?**';
const utc = (hour: string) => `2026-12-15T${hour}:00:00Z`;

async function mockGeoMet(page: Page) {
  await page.route(geomet, async route => {
    const params = new URL(route.request().url()).searchParams;
    expect(params.get('SERVICE')).toBe('WMS');
    expect(params.get('REQUEST')).toBe('GetCapabilities');
    const layer = params.get('LAYER')!;
    const analysis = layer.startsWith('HRDPA');
    // The WMS time dimension describes valid times for the default run.
    // Precipitation totals start at hour 1. Analyses have no model run.
    const first = analysis ? '00' : layer.endsWith('Precip-Accum') ? '13' : '12';
    const reference = analysis ? '' : `<Dimension name="reference_time" default="${utc('12')}">
      ${utc('00')}/${utc('12')}/PT12H</Dimension>`;
    await route.fulfill({
      headers: { 'Access-Control-Allow-Origin': '*' }, contentType: 'text/xml',
      body: `<WMS_Capabilities xmlns="http://www.opengis.net/wms"><Capability><Layer><Layer>
        <Name>${layer}</Name>
        <Dimension name="time" default="${utc('18')}">${utc(first)}/${utc('18')}/PT${analysis ? 6 : 1}H</Dimension>
        ${reference}
      </Layer></Layer></Capability></WMS_Capabilities>`,
    });
  });
}

test('GeoMet presets change wind height and pin a selected forecast run and time range', async ({ page }) => {
  await mockGeoMet(page);
  await page.goto('/extract/?demo');
  await page.getByRole('combobox', { name: 'Data source' }).selectOption('GDPS');
  const script = page.locator('aside pre');
  const preset = page.getByRole('combobox', { name: 'Variable preset' });
  await preset.selectOption('core10');
  await expect(script).toContainText('GDPS_15km_WindSpeed_10m');
  await expect(script).not.toContainText('GDPS_15km_WindDir');
  await preset.selectOption('dir40');
  await expect(script).toContainText('GDPS_15km_WindSpeed_40m');
  await expect(script).toContainText('GDPS_15km_WindDir_40m');
  await expect(script).not.toContainText('GDPS_15km_WindSpeed_10m');
  await expect(script).toContainText('GDPS_15km_AirTemp_2m');

  const convert = page.getByRole('checkbox', { name: /Convert accumulations/ });
  await convert.uncheck();
  await page.getByRole('combobox', { name: 'Forecast run' }).selectOption(utc('00'));
  await page.getByRole('combobox', { name: 'End time' }).selectOption(utc('05'));
  await page.getByRole('combobox', { name: 'Start time' }).selectOption(utc('04'));
  await expect(script).toContainText('DIM_REFERENCE_TIME');
  await expect(script).toContainText(utc('00'));
  await expect(script).toContainText(utc('04'));
  await expect(script).toContainText(utc('05'));
  await expect(page.locator('.file-count')).toHaveText('16 WCS requests');
  // The three running totals need the preceding sample for differencing.
  await convert.check();
  await expect(page.locator('.file-count')).toHaveText('19 WCS requests');
  await expect(script).toContainText(utc('03'));
});

test('mobile switching from CAPS to HRDPA exports only analysis times and fields', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await mockGeoMet(page);
  await page.goto('/extract/?demo');
  const source = page.getByRole('combobox', { name: 'Data source' });
  const script = page.locator('aside pre');
  await source.selectOption('CAPS');
  await page.getByRole('combobox', { name: 'Variable preset' }).selectOption('wind');
  await expect(script).toContainText('CAPS_3km_WindSpeed_10m');
  await expect(script).toContainText('CAPS_3km_WindDir_40m');
  await page.getByRole('searchbox', { name: 'Filter variables' }).fill('40 m');
  await page.getByRole('checkbox', { name: /Wind direction at 40 m/ }).uncheck();
  // Filtering the list must preserve selections currently hidden from view.
  await expect(script).toContainText('CAPS_3km_WindSpeed_10m');
  await expect(script).not.toContainText('CAPS_3km_WindDir_40m');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);

  await source.selectOption('HRDPA');
  await expect(script).toContainText('HRDPA_2.5km_Precip-Accum6h');
  await expect(script).not.toContainText('CAPS_3km');
  await expect(script).not.toContainText('DIM_REFERENCE_TIME');
  await expect(page.getByRole('combobox', { name: 'Forecast run' })).toHaveCount(0);
  await page.getByRole('combobox', { name: 'Start time' }).selectOption(utc('06'));
  await page.getByRole('combobox', { name: 'End time' }).selectOption(utc('12'));
  await expect(page.locator('.file-count')).toHaveText('2 WCS requests');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download Python script' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('hrdpa.py');
  expect(await readFile(await file.path(), 'utf8')).toBe(await script.textContent());
  await source.selectOption('snowcast');
  await expect(script).toContainText('western-cordillera/cogs/swe/');
});

test('preserves a partially overlapping box but blocks a GeoMet request outside the grid', async ({ page }) => {
  await mockGeoMet(page);
  await page.goto('/extract/?demo');
  const source = page.getByRole('combobox', { name: 'Data source' });
  await source.selectOption('GDPS');
  const south = page.getByLabel('South', { exact: true });
  const north = page.getByLabel('North', { exact: true });
  await north.fill('72');
  await south.fill('65');
  await source.selectOption('HRDPS');
  await expect(page.locator('.script .warning')).toContainText('whole box');
  await expect(north).toHaveValue('72');
  await expect(page.locator('aside pre')).toHaveCount(0);
  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(page.locator('aside pre')).toContainText('HRDPS.CONTINENTAL_TT');
  await source.selectOption('CAPS');
  await expect(page.locator('.source .warning')).toContainText('default region');
  await expect(page.locator('aside pre')).toContainText('CAPS_3km_AirTemp_2m');
});

test('unavailable GeoMet times block stale downloads and can be retried', async ({ page }) => {
  await mockGeoMet(page);
  await page.route(geomet, route => route.fulfill({
    headers: { 'Access-Control-Allow-Origin': '*' }, status: 503,
  }), { times: 1 });
  await page.goto('/extract/?demo');
  const script = page.locator('aside pre');
  await expect(script).toContainText('western-cordillera/cogs/swe/');
  await page.getByRole('combobox', { name: 'Data source' }).selectOption('HRDPS');
  const retry = page.getByRole('button', { name: 'Retry' });
  await expect(page.getByRole('alert')).toContainText('503');
  await expect(script).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Download Python script' })).toHaveCount(0);
  await retry.click();
  await expect(script).toContainText('HRDPS.CONTINENTAL_TT');
  await expect(script).not.toContainText('grib2');
  await expect(script).toContainText('output = "hrdps_geomet.nc"');
  await page.getByRole('button', { name: 'Downloads' }).click();
  await expect(page.getByRole('region', { name: 'Data download scripts' })).toBeFocused();
  await expect(page.getByRole('button', { name: 'Download Python script' })).toBeInViewport();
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

const endpoint = '**/api/exports';
const job = { id: 'a'.repeat(32), done: 0, total: 2 };
const directDownload = (page: Page) => page.getByRole('button', { name: 'Download NetCDF', exact: true });

test('direct SnowCast download uses catalogue IDs and delivers a queued file with a manual link', async ({ page }) => {
  let polls = 0;
  await page.route(endpoint, route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { enabled: true } });
    expect(route.request().headers()['content-type']).toBe('application/json');
    expect(route.request().postDataJSON()).toEqual({
      source: 'snowcast', project: 'western-cordillera', bounds: expect.any(Array),
      fields: [
        { id: 'swe', assets: [expect.stringMatching(/^western-cordillera:swe:20261112T230000-/)] },
        { id: 'snowdepthavg', assets: [expect.stringMatching(/^western-cordillera:snowdepthavg:20261112T230000-/)] },
      ],
    });
    return route.fulfill({ status: 202, json: { ...job, state: 'queued', position: 2 } });
  });
  await page.route(endpoint + '/' + job.id, route => route.fulfill({
    json: ++polls === 1 ? { ...job, state: 'running', done: 1 } : { ...job, state: 'ready', done: 2 },
  }));
  await page.route(endpoint + '/' + job.id + '/file', route => route.fulfill({
    headers: { 'Content-Disposition': 'attachment; filename="snowcast.nc"' },
    contentType: 'application/x-netcdf', body: 'test NetCDF',
  }));
  await page.goto('/extract/?demo');
  await page.getByRole('button', { name: 'Latest day' }).click();
  const download = page.waitForEvent('download');
  await directDownload(page).click();
  await expect(page.locator('.netcdf')).toContainText('Queued · Position 2');
  await expect(page.getByRole('progressbar')).toHaveAttribute('value', '1');
  const file = await download;
  expect(file.suggestedFilename()).toBe('snowcast.nc');
  expect(await readFile(await file.path(), 'utf8')).toBe('test NetCDF');
  const link = page.getByRole('link', { name: 'Download NetCDF again' });
  await expect(link).toHaveAttribute('href', /^blob:/);
  await page.getByLabel('Air temperature').check();
  await expect(link).toHaveCount(0);
  await expect(directDownload(page)).toBeEnabled();
  await page.getByLabel('Data source').selectOption('archive');
  await expect(directDownload(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Download Python script' })).toBeEnabled();
});

test('mobile GeoMet downloads check the request limit and keep Python on a busy server', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await mockGeoMet(page);
  await page.route(endpoint, route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { enabled: true } });
    const data = route.request().postDataJSON();
    expect(data).toMatchObject({ source: 'GDPS', run: utc('12'), convert: true });
    expect(data.fields).toContainEqual({
      id: 'GDPS_15km_Precip-Accum', times: [utc('17'), utc('18')], previous: utc('16'),
    });
    return route.fulfill({ status: 429, json: { error: 'Queue is full.' } });
  });
  await page.goto('/extract/?demo');
  await page.getByLabel('Data source').selectOption('GDPS');
  await page.getByRole('button', { name: 'Clear all' }).click();
  await page.getByRole('button', { name: 'Select all' }).click();
  await expect(directDownload(page)).toBeDisabled();
  await expect(page.locator('.netcdf')).toContainText('60 GeoMet requests');
  await page.getByLabel('Variable preset').selectOption('core10');
  await page.getByLabel('Start time').selectOption(utc('17'));
  await page.getByRole('button', { name: 'Downloads', exact: true }).click();
  await expect(directDownload(page)).toBeInViewport();
  await directDownload(page).click();
  await expect(page.getByRole('alert')).toContainText('Queue is full');
  await expect(page.getByRole('button', { name: 'Download Python script' })).toBeEnabled();
  await expect(directDownload(page)).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});

test('changing a selection discards a pending response before it can start a stale download', async ({ page }) => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => release = resolve);
  let fetched = false;
  await page.route(endpoint + '/**/file', route => { fetched = true; return route.abort(); });
  await page.route(endpoint, async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { enabled: true } });
    await pending;
    await route.fulfill({ status: 202, json: { ...job, state: 'ready', done: 2 } });
  });
  await page.goto('/extract/?demo');
  await directDownload(page).click();
  await expect(page.getByRole('progressbar')).toBeAttached();
  const aborted = page.waitForEvent('requestfailed', req => req.method() === 'POST');
  await page.getByRole('button', { name: 'Latest day' }).click();
  await aborted;
  release();
  await expect(directDownload(page)).toBeEnabled();
  expect(fetched).toBe(false);
});

test('retrying a status outage and a busy file transfer reuses the same export', async ({ page }) => {
  let submitted = 0;
  const ready = { ...job, state: 'ready', done: 2 };
  await page.route(endpoint, route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { enabled: true } });
    submitted++;
    return route.fulfill({ status: 202, json: { ...job, state: 'queued' } });
  });
  await page.route(endpoint + '/' + job.id, route => route.fulfill({ json: ready }));
  await page.route(endpoint + '/' + job.id, route =>
    route.fulfill({ status: 503, json: { error: 'Offline' } }), { times: 1 });
  const file = endpoint + '/' + job.id + '/file';
  await page.route(file, route => route.fulfill({ contentType: 'application/x-netcdf', body: 'test NetCDF' }));
  await page.route(file, route => route.fulfill({ status: 429, json: { error: 'Transfer busy' } }), { times: 1 });
  await page.goto('/extract/?demo');
  await directDownload(page).click();
  await expect(page.getByRole('alert')).toContainText('Offline');
  await page.getByRole('button', { name: 'Retry download' }).click();
  await expect(page.getByRole('alert')).toContainText('Transfer busy');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Retry download' }).click();
  expect((await download).suggestedFilename()).toBe('snowcast.nc');
  expect(submitted).toBe(1);
});

test('R script downloads follow the selected variables and dates across sources', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await mockGeoMet(page);
  await page.goto('/extract/?demo');
  await page.getByRole('button', { name: 'Downloads', exact: true }).click();
  const scripts = page.getByRole('region', { name: 'Data download scripts' });
  await expect(scripts.getByRole('heading')).toHaveText('Download data with a script');
  await expect(scripts).toContainText('python snowcast.py');
  await expect(scripts).toContainText('download the selected data as snowcast.nc');
  await expect(scripts.getByRole('button', { name: 'Python', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await scripts.getByRole('button', { name: 'R', exact: true }).click();
  await expect(scripts).toContainText('Rscript snowcast.R');
  const script = scripts.getByLabel('Generated R code');
  await expect(script).toContainText('western-cordillera/cogs/swe/');
  await expect(script).toContainText('library(terra)');
  await expect(script).not.toContainText('/cogs/t/');
  await page.getByLabel('Air temperature').check();
  await page.getByRole('button', { name: 'Latest day' }).click();
  await expect(script).toContainText('/cogs/t/');
  await expect(script).not.toContainText('2026-11-11');
  await page.getByLabel('West', { exact: true }).fill('-117.99');
  await expect(script).toContainText('-117.99');
  const code = await script.textContent();
  await scripts.getByRole('button', { name: 'Expand code' }).click();
  const dialog = page.getByRole('dialog', { name: 'R download script' });
  await expect(dialog.locator('pre')).toHaveText(code!);
  await dialog.getByRole('button', { name: 'Copy code' }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(code);
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Download R script' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('snowcast.R');
  expect(await readFile(await file.path(), 'utf8')).toBe(code);
  await page.keyboard.press('Escape');

  const sources = page.getByLabel('Data source');
  await sources.selectOption('HRDPS');
  await expect(script).toContainText('HRDPS.CONTINENTAL_TT');
  await expect(scripts).toContainText('Rscript hrdps_geomet.R');
  await page.getByLabel('Variable preset').selectOption('dir40');
  await expect(script).toContainText('HRDPS.CONTINENTAL_WD_40m');
  await expect(script).toContainText('increment <-');
  await page.getByLabel('Convert accumulations').uncheck();
  await expect(script).not.toContainText('increment <-');
  await sources.selectOption('HRDPA');
  await expect(script).toContainText('HRDPA_2.5km_Precip-Accum6h');
  await expect(script).not.toContainText('DIM_REFERENCE_TIME');
  await page.getByRole('button', { name: 'Clear all' }).click();
  await expect(scripts.getByRole('button', { name: 'Download R script' })).toHaveCount(0);
});

test('the mobile archive provides a choice of Python and R without the NetCDF service', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 710 });
  await page.goto('/extract/?demo');
  await page.getByLabel('Data source').selectOption('archive');
  await page.getByRole('button', { name: 'Downloads', exact: true }).click();
  await page.getByRole('button', { name: 'R', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Download R script' })).toBeInViewport();
  await expect(page.getByLabel('Generated R code')).toContainText('TMP_AGL-2m');
  await expect(page.locator('.script-help')).toContainText('Rscript hrdps.R');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.getByRole('button', { name: 'Python', exact: true }).click();
  await expect(page.getByLabel('Generated Python code')).toContainText('cfgrib');
  await expect(page.getByRole('button', { name: 'Download Python script' })).toBeVisible();
});
