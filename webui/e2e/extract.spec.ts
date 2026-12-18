import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';

test.beforeEach(async ({ page }) => {
  page.on('pageerror', error => { throw error; });
  // No network or external tiles are required for selection and generation.
  await page.route(/^https:\/\//, route => route.abort());
});

const endpoint = '**/api/exports';
const job = { id: 'a'.repeat(32), done: 0, total: 2 };
const directDownload = (page: Page) => page.getByRole('button', { name: 'Download NetCDF', exact: true });
const scriptDownload = (page: Page, language: 'Python' | 'R') =>
  page.getByRole('button', { name: `Download ${language} script`, exact: true });

const sourcePicker = (page: Page) => page.getByRole('region', { name: 'Choose a dataset' });
const selection = (page: Page) => page.getByRole('status', { name: 'Data source' });

async function choose(page: Page, id: string) {
  const picker = sourcePicker(page);
  await picker.locator('[data-cat="All datasets"]').click();
  const choice = picker.locator(`[data-dataset="${id}"]`);
  await choice.click();
  await expect(choice).toHaveAttribute('aria-pressed', 'true');
}

async function expectUnavailable(page: Page, reason: RegExp) {
  await expect(directDownload(page)).toBeVisible();
  await expect(directDownload(page)).toBeDisabled();
  await expect(directDownload(page)).toHaveAccessibleDescription(reason);
  await expect(page.locator('.netcdf').getByText(reason)).toBeVisible();
}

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

  const west = page.getByLabel('West', { exact: true });
  const old = await west.inputValue();
  await page.getByRole('button', { name: 'Draw region' }).click();
  const canvas = (await page.locator('.canvas').boundingBox())!;
  await page.mouse.move(canvas.x + canvas.width * .35, canvas.y + canvas.height * .3);
  await page.mouse.down();
  await page.mouse.move(canvas.x + canvas.width * .55, canvas.y + canvas.height * .55, { steps: 10 });
  await page.mouse.up();
  await expect(west).not.toHaveValue(old);
  const drawn = await west.inputValue();
  await expect(script).toContainText(`bbox = [${drawn},`);
  await page.getByRole('button', { name: 'Zoom to selection' }).click();
  await page.getByRole('button', { name: 'Expand map' }).click();
  const map = page.getByRole('dialog', { name: 'Download area' });
  await expect(map.locator('.ol-viewport')).toBeVisible();
  await map.getByRole('button', { name: 'Done' }).click();
  await expect(page.locator('.canvas .ol-viewport')).toBeVisible();
  await expect(west).toHaveValue(drawn);

  await expect(script).toBeVisible();
  const toggle = page.locator('.script').getByText('Show code', { exact: true });
  await toggle.click();
  await expect(script).toBeHidden();
  await toggle.click();
  await expect(script).toBeVisible();
  const code = await script.textContent();
  await page.getByRole('button', { name: 'Copy code' }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(code);
  const download = page.waitForEvent('download');
  await scriptDownload(page, 'Python').click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('snowcast.py');
  expect(await readFile(await file.path(), 'utf8')).toBe(code);
});

test('changes project and dates, reports gaps and prevents invalid downloads', async ({ page }) => {
  await page.goto('/extract/?demo');
  await choose(page, 'snowcast:tvc');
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
  const initial = await width(), map = await width('.canvas'), editor = await width('article');
  await drag(-150);
  await expect.poll(() => width()).toBeGreaterThan(initial);
  expect(await width('.canvas')).toBeGreaterThan(map);
  expect(await width('article')).toBeLessThan(editor);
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
  await expect(page.getByRole('alert').filter({ hasText: '503' })).toBeVisible();
  await expect(page.getByRole('separator', { name: 'Resize sidebar' })).toBeHidden();
  const editor = (await page.locator('article').boundingBox())!;
  expect((await page.locator('aside .canvas').boundingBox())!.y).toBeGreaterThanOrEqual(editor.y + editor.height);
  await choose(page, 'archive');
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

test('source and field information can be read without changing a download', async ({ page }) => {
  await page.goto('/extract/?demo');
  await expect(page.locator('.dataset-description')).toContainText('Canadian Hydrological Model');
  const script = page.locator('aside pre');
  const original = await script.textContent();
  await page.getByRole('button', { name: 'About the sources' }).click();
  const sources = page.getByRole('dialog', { name: 'About the sources' });
  await expect(sources).toContainText('Web Coverage Service');
  await expect(sources).toContainText('HPFX archive');
  await sources.getByRole('button', { name: 'Close' }).click();

  const info = page.getByRole('button', { name: 'Info about Snow water equivalent' });
  await info.press('Enter');
  const details = page.getByRole('dialog', { name: 'Snow water equivalent' });
  await expect(details).toContainText('melted');
  await expect(details).toContainText('9–12 Nov 2026');
  await expect(details.locator('code')).toHaveText('swe');
  await page.keyboard.press('Escape');
  await expect(info).toBeFocused();
  await page.getByRole('button', { name: 'Info about Air temperature' }).click();
  await page.getByRole('dialog', { name: 'Air temperature' }).getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('checkbox', { name: /Air temperature/ })).not.toBeChecked();
  await expect(script).toHaveText(original!);
});

test('field details track the GeoMet export units and fit a phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 710 });
  await mockGeoMet(page);
  await page.goto('/extract/?demo');
  await choose(page, 'GeoMet:HRDPS');
  await expect(page.locator('.dataset-description')).toContainText('High Resolution Deterministic Prediction System');
  await page.getByLabel('Variable preset').selectOption('core10');
  const info = page.getByRole('button', { name: 'Info about Incoming shortwave radiation' });
  const details = page.getByRole('dialog', { name: 'Incoming shortwave radiation' });
  await info.click();
  await expect(details).toContainText('mean flux');
  await expect(details.getByText('W/m²', { exact: true })).toBeVisible();
  const link = new URL((await details.getByRole('link', { name: 'Grid metadata (XML)' }).getAttribute('href'))!);
  expect(link.searchParams.get('REQUEST')).toBe('DescribeCoverage');
  expect(link.searchParams.get('COVERAGEID')).toBe('HRDPS.CONTINENTAL_N4');
  expect(await details.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await details.getByRole('button', { name: 'Close' }).click();
  await page.getByLabel('Convert accumulations').uncheck();
  await info.click();
  await expect(details.getByText('J/m²', { exact: true })).toBeVisible();
  await expect(details).not.toContainText('mean flux');
});

test('pairs each NWP source with its coverage and opens the HPFX archive', async ({ page }) => {
  await mockGeoMet(page);
  await page.route('**/coverage.json', route => route.fulfill({ json: {
    checked: new Date().toISOString(),
    archive: ['2026-10-26', '2026-12-16'],
    weather: { 'GeoMet:HRDPS': ['2026-12-13', '2026-12-16'] },
  } }));
  await page.route(endpoint, route => route.fulfill({ json: { enabled: true } }));
  await page.goto('/extract/?demo');
  await expect(directDownload(page)).toBeEnabled();
  const picker = sourcePicker(page);
  await picker.locator('[data-cat="NWP"]').click();
  await expect(picker.getByText('Temporal coverage', { exact: true })).toBeVisible();
  const row = picker.locator('.result').filter({ has: page.locator('[data-dataset="GeoMet:HRDPS"]') });
  const ranges = row.locator('.period');
  await expect(ranges.locator('.lead')).toHaveText(['+48 h', '+48 h']);
  await expect(row.locator('[data-dataset="GeoMet:HRDPS"]')).toContainText('13–16 Dec 2026');
  await expect(row.locator('[data-dataset="HPFX:HRDPS"]')).toContainText('26 Oct–16 Dec 2026');
  await picker.locator('[data-source="HPFX"]').click();
  await expect(picker.locator('[data-dataset="GeoMet:HRDPS"]')).toHaveCount(0);
  await picker.getByRole('button', { name: /^HRDPS · Continental forecast · HPFX/ }).click();
  await expectUnavailable(page, /unavailable for this selection/);
  await expect(page.getByLabel('Clip to download area')).toBeChecked();
  await page.locator('.field').first().getByRole('button').click();
  await expect(page.getByRole('link', { name: 'Archive folder' })).toHaveAttribute('href', /model_hrdps/);
  await page.keyboard.press('Escape');
  const code = page.locator('aside pre');
  await expect(code).toContainText('hpfx.collab.science.gc.ca');
  await expect(code).toContainText('model_hrdps/continental/2.5km');
  await expect(code).not.toContainText('cogs/swe/');
  await expect(page.locator('.source-details summary')).toContainText('26 Oct–16 Dec 2026');
  await page.getByRole('button', { name: 'Switch to GeoMet' }).click();
  await expect(page.locator('.source-details summary')).toContainText('13–16 Dec 2026');
  await expect(directDownload(page)).toBeEnabled();
});

test('the source list stays open above the variables while comparing datasets', async ({ page }) => {
  await mockGeoMet(page);
  await page.goto('/extract/?demo');
  const picker = sourcePicker(page);
  const search = picker.getByRole('searchbox');
  await expect(search).toBeInViewport();
  await expect(selection(page)).toContainText('Western Cordillera');
  await picker.getByRole('link', { name: 'Skip to selection' }).press('Enter');
  await expect(selection(page)).toBeFocused();
  await search.fill('forecast');
  await picker.locator('[data-cat="NWP"]').click();
  await picker.locator('[data-source="GeoMet"]').click();
  for (const model of ['HRDPS', 'GDPS']) {
    const option = picker.locator(`[data-dataset="GeoMet:${model}"]`);
    await option.click();
    await expect(page.getByRole('heading', { name: model + ' variables' })).toBeVisible();
    await page.getByRole('searchbox', { name: 'Filter variables' }).focus();
    await expect(option).toHaveAttribute('aria-pressed', 'true');
    await expect(search).toHaveValue('forecast');
    await expect(picker.locator('[data-cat="NWP"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(picker.locator('[data-source="GeoMet"]')).toHaveAttribute('aria-pressed', 'true');
  }
  const box = (await picker.boundingBox())!;
  expect((await page.locator('.fields').boundingBox())!.y).toBeGreaterThanOrEqual(box.y + box.height);
  await search.fill('no such dataset xyz');
  await expect(selection(page)).toContainText('GDPS');
  await picker.getByRole('button', { name: 'Show selected' }).click();
  await expect(search).toHaveValue('');
  await expect(picker.locator('[data-dataset="GeoMet:GDPS"]')).toBeFocused();
});

test('data type and resolution filters distinguish stations, areas and multi-grid products', async ({ page }) => {
  await page.goto('/extract/?demo');
  const picker = sourcePicker(page);
  const type = picker.getByRole('combobox', { name: 'Data type' });
  const resolution = picker.getByRole('combobox', { name: 'Spatial resolution' });
  const grid = (key: string) => picker.locator('.result')
    .filter({ has: page.locator(`[data-dataset="GeoMet API:${key}"]`) }).locator('.grid');
  await expect(selection(page)).toContainText('Western Cordillera');
  await type.selectOption('Spatial');
  await expect(grid('HYDAT')).toHaveCount(0);
  await resolution.selectOption('No grid');
  await expect(grid('Forecast zones')).toHaveText('Regions');
  await expect(grid('RDPA')).toHaveCount(0);
  await resolution.selectOption('15 km');
  await expect(grid('Forecast zones')).toHaveCount(0);
  await expect(grid('RDPA')).toHaveText('10 / 15 km');
  await resolution.selectOption('10 km');
  await expect(grid('RDPA')).toHaveText('10 / 15 km');
  await type.selectOption('Point');
  await expect(resolution).toBeDisabled();
  await expect(resolution).toHaveValue('');
  await expect(grid('HYDAT')).toHaveText('Stations');
  await expect(grid('RDPA')).toHaveCount(0);
  await expect(selection(page)).toContainText('Western Cordillera');
  await picker.getByRole('button', { name: 'Show selected' }).click();
  await expect(type).toHaveValue('');
  await expect(resolution).toBeEnabled();
  await expect(picker.locator('[data-dataset="snowcast:western-cordillera"]')).toBeFocused();
});

test('mobile keyboard search passes the matching field to the variable list', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 710 });
  await mockGeoMet(page);
  await page.goto('/extract/?demo');
  const search = sourcePicker(page).getByRole('searchbox');
  await expect(sourcePicker(page).locator('[data-dataset="snowcast:western-cordillera"]')).toBeInViewport();
  await expect(sourcePicker(page).locator('[data-cat="Land & snow"]')).toBeInViewport({ ratio: 1 });
  await expect(sourcePicker(page).getByRole('button', { name: 'Show selected' })).toBeInViewport({ ratio: 1 });
  await expect(sourcePicker(page).getByRole('combobox', { name: 'Data type' })).toBeInViewport({ ratio: 1 });
  await expect(sourcePicker(page).getByRole('combobox', { name: 'Spatial resolution' })).toBeInViewport({ ratio: 1 });
  await expect(search).toBeInViewport();
  await search.fill('HRDPS.CONTINENTAL_WD_40m');
  await expect(sourcePicker(page).locator('[data-dataset]')).toHaveCount(1);
  expect(await sourcePicker(page).evaluate(el => el.scrollWidth)).toBeLessThanOrEqual(320);
  await search.press('ArrowDown');
  const match = sourcePicker(page).locator('[data-dataset="GeoMet:HRDPS"]');
  await expect(match).toBeFocused();
  await match.press('Enter');
  await expect(match).toHaveAttribute('aria-pressed', 'true');
  await expect(search).toHaveValue('HRDPS.CONTINENTAL_WD_40m');
  await expect(search).toBeInViewport();
  await match.press('Escape');
  await expect(search).toBeFocused();
  const variables = page.locator('.groups input');
  await expect(variables).toHaveCount(1);
  await expect(variables).toHaveValue('HRDPS.CONTINENTAL_WD_40m');
  await variables.check();
  await page.getByRole('button', { name: /^Selected / }).click();
  await expect(page.locator('aside pre')).toContainText('HRDPS.CONTINENTAL_WD_40m');
  await expect(page.getByRole('checkbox', { name: /Wind direction at 40 m/ })).toBeChecked();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('climate fields are paged and searchable beyond the initial page', async ({ page }) => {
  await page.goto('/extract/?demo');
  await sourcePicker(page).locator('[data-cat="Climate"]').click();
  const scenarios = sourcePicker(page).getByRole('button', { name: /^CMIP6 · .*GeoMet Climate/ });
  await expect(scenarios).toContainText('1900–2100');
  await scenarios.click();
  const variables = page.locator('.groups input');
  await expect(variables).toHaveCount(70);
  await page.getByRole('button', { name: 'Show 70 more' }).click();
  await expect(variables).toHaveCount(140);
  const id = await variables.last().inputValue();
  await page.getByRole('searchbox', { name: 'Filter variables' }).fill(id);
  await expect(variables).toHaveCount(1);
  await expect(variables).toHaveValue(id);
});

test('point collections link to the GeoMet API using the selected box', async ({ page }) => {
  await page.goto('/extract/?demo');
  await sourcePicker(page).getByRole('searchbox').fill('hydrometric-stations');
  await sourcePicker(page).getByRole('button', { name: /^HYDAT · .*GeoMet API/ }).click();
  await page.getByRole('checkbox', { name: /hydrometric-stations/ }).check();
  await page.getByRole('button', { name: /Info about Hydrometric Data - Monitoring Stations/ }).click();
  await expect(page.getByRole('link', { name: 'Collection details' })).toHaveAttribute('href',
    'https://api.weather.gc.ca/collections/hydrometric-stations?f=html');
  await page.keyboard.press('Escape');
  const link = page.locator('a[href^="https://api.weather.gc.ca/collections/hydrometric-stations/items?"]');
  await expect(link).toBeVisible();
  await expectUnavailable(page, /unavailable for this selection/);
  await page.getByLabel('West', { exact: true }).fill('-118.75');
  const coords = await Promise.all(['West', 'South', 'East', 'North'].map(
    name => page.getByLabel(name, { exact: true }).inputValue()));
  expect(new URL((await link.getAttribute('href'))!).searchParams.get('bbox')).toBe(coords.join(','));
});

test('mixing extended WCS fields with land variables keeps scripts but disables server exports', async ({ page }) => {
  await mockGeoMet(page);
  await page.route(endpoint, route => route.fulfill({ json: { enabled: true } }));
  await page.goto('/extract/?demo');
  await choose(page, 'GeoMet:HRDPS');
  await expect(directDownload(page)).toBeEnabled();
  const extra = 'HRDPS.CONTINENTAL.CONV_ML-LI.400';
  await page.getByRole('searchbox', { name: 'Filter variables' }).fill(extra);
  const field = page.locator(`.groups input[value="${extra}"]`);
  await field.check();
  const script = page.locator('aside pre');
  await expect(script).toContainText(extra);
  await expect(script).toContainText('HRDPS.CONTINENTAL_TT');
  await expect(script).toContainText(utc('12'));
  await expectUnavailable(page, /unavailable for this selection/);
  await field.uncheck();
  await expect(directDownload(page)).toBeEnabled();
  await expect(script).not.toContainText(extra);
});

test('GeoMet presets change wind height and pin a selected forecast run and time range', async ({ page }) => {
  await mockGeoMet(page);
  await page.goto('/extract/?demo');
  await choose(page, 'GeoMet:GDPS');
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
  const script = page.locator('aside pre');
  await choose(page, 'GeoMet:CAPS');
  await page.getByRole('combobox', { name: 'Variable preset' }).selectOption('wind');
  await expect(script).toContainText('CAPS_3km_WindSpeed_10m');
  await expect(script).toContainText('CAPS_3km_WindDir_40m');
  await page.getByRole('searchbox', { name: 'Filter variables' }).fill('40 m');
  await page.getByRole('checkbox', { name: /Wind direction at 40 m/ }).uncheck();
  // Filtering the list must preserve selections currently hidden from view.
  await expect(script).toContainText('CAPS_3km_WindSpeed_10m');
  await expect(script).not.toContainText('CAPS_3km_WindDir_40m');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);

  await choose(page, 'GeoMet:HRDPA');
  await expect(script).toContainText('HRDPA_2.5km_Precip-Accum6h');
  await expect(script).not.toContainText('CAPS_3km');
  await expect(script).not.toContainText('DIM_REFERENCE_TIME');
  await expect(page.getByRole('combobox', { name: 'Forecast run' })).toHaveCount(0);
  await page.getByRole('combobox', { name: 'Start time' }).selectOption(utc('06'));
  await page.getByRole('combobox', { name: 'End time' }).selectOption(utc('12'));
  await expect(page.locator('.file-count')).toHaveText('2 WCS requests');
  const download = page.waitForEvent('download');
  await scriptDownload(page, 'Python').click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('hrdpa.py');
  expect(await readFile(await file.path(), 'utf8')).toBe(await script.textContent());
  await choose(page, 'snowcast:western-cordillera');
  await expect(script).toContainText('western-cordillera/cogs/swe/');
});

test('preserves a partially overlapping box but blocks a GeoMet request outside the grid', async ({ page }) => {
  await mockGeoMet(page);
  await page.goto('/extract/?demo');
  await choose(page, 'GeoMet:GDPS');
  const south = page.getByLabel('South', { exact: true });
  const north = page.getByLabel('North', { exact: true });
  await north.fill('72');
  await south.fill('65');
  await choose(page, 'GeoMet:HRDPS');
  await expectUnavailable(page, /whole box/);
  await expect(north).toHaveValue('72');
  await expect(page.locator('aside pre')).toHaveCount(0);
  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(page.locator('aside pre')).toContainText('HRDPS.CONTINENTAL_TT');
  await choose(page, 'GeoMet:CAPS');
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
  await choose(page, 'GeoMet:HRDPS');
  const retry = page.getByRole('button', { name: 'Retry' });
  await expect(page.getByRole('alert')).toContainText('503');
  await expect(script).toHaveCount(0);
  await expect(scriptDownload(page, 'Python')).toHaveCount(0);
  await retry.click();
  await expect(script).toContainText('HRDPS.CONTINENTAL_TT');
  await expect(script).not.toContainText('grib2');
  await expect(script).toContainText('output = "hrdps_geomet.nc"');
  await page.getByRole('button', { name: 'Downloads' }).click();
  await expect(page.getByRole('region', { name: 'Direct download' })).toBeFocused();
  await expect(directDownload(page)).toBeInViewport();
  await expect(scriptDownload(page, 'Python')).toBeVisible();
});

test('retry keeps the current project when an earlier catalogue recovers', async ({ page }) => {
  const west = '**/demo-site/data/western-cordillera/catalog.json';
  await page.route(west, route => route.fulfill({ status: 503 }));
  await page.goto('/extract/?demo');
  const selector = selection(page);
  await expect(selector).toContainText('Trail Valley Creek');
  await page.getByRole('button', { name: 'Latest day' }).click();
  const code = await page.locator('aside pre').textContent();
  await page.unroute(west);
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(sourcePicker(page).locator('[data-dataset^="snowcast:"]')).toHaveCount(3);
  await expect(selector).toContainText('Trail Valley Creek');
  await expect(page.locator('aside pre')).toHaveText(code!);
});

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
  await choose(page, 'archive');
  await expectUnavailable(page, /unavailable for this selection/);
  await expect(scriptDownload(page, 'Python')).toBeEnabled();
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
  await choose(page, 'GeoMet:GDPS');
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
  await expect(scriptDownload(page, 'Python')).toBeEnabled();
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
  await page.route(endpoint, route => route.fulfill({ json: { enabled: false } }));
  await page.goto('/extract/?demo');
  await page.getByRole('button', { name: 'Downloads', exact: true }).click();
  await expectUnavailable(page, /NetCDF service is unavailable/);
  const scripts = page.getByRole('region', { name: 'Data download scripts' });
  await expect(scripts.getByText('Download data with a script', { exact: true })).toBeVisible();
  await expect(scripts.getByRole('button', { name: /^(?:Python|R) script$/ })).toHaveCount(0);
  await expect(scripts).toContainText('python snowcast.py');
  await expect(scripts).toContainText('download the selected data as snowcast.nc');
  const languages = scripts.getByRole('group', { name: 'Script language' });
  await expect(languages.getByRole('button', { name: 'Python' })).toHaveAttribute('aria-pressed', 'true');
  await languages.getByRole('button', { name: 'R', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(scripts).toContainText('Rscript snowcast.R');
  const script = scripts.getByLabel('Generated R code');
  await expect(script).toBeVisible();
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
  await scripts.getByRole('button', { name: 'Copy code' }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(code);
  const download = page.waitForEvent('download');
  await scriptDownload(page, 'R').click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('snowcast.R');
  expect(await readFile(await file.path(), 'utf8')).toBe(code);

  await choose(page, 'GeoMet:HRDPS');
  await expect(script).toContainText('HRDPS.CONTINENTAL_TT');
  await expect(scripts).toContainText('Rscript hrdps_geomet.R');
  await page.getByLabel('Variable preset').selectOption('dir40');
  await expect(script).toContainText('HRDPS.CONTINENTAL_WD_40m');
  await expect(script).toContainText('increment <-');
  await page.getByLabel('Convert accumulations').uncheck();
  await expect(script).not.toContainText('increment <-');
  await choose(page, 'GeoMet:HRDPA');
  await expect(script).toContainText('HRDPA_2.5km_Precip-Accum6h');
  await expect(script).not.toContainText('DIM_REFERENCE_TIME');
  await page.getByRole('button', { name: 'Clear all' }).click();
  await expect(scriptDownload(page, 'R')).toHaveCount(0);
  await expect(directDownload(page)).toBeDisabled();
});

test('the mobile archive provides a choice of Python and R without the NetCDF service', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 710 });
  await page.goto('/extract/?demo');
  await choose(page, 'archive');
  await page.getByRole('button', { name: 'Downloads', exact: true }).click();
  await expectUnavailable(page, /unavailable for this selection/);
  const scripts = page.getByRole('region', { name: 'Data download scripts' });
  await scripts.getByRole('button', { name: 'R', exact: true }).click();
  await expect(scriptDownload(page, 'R')).toBeInViewport();
  await expect(scripts.getByLabel('Generated R code')).toContainText('TMP_AGL-2m');
  await expect(scripts.locator('.script-help')).toContainText('Rscript hrdps.R');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await scripts.getByRole('button', { name: 'Python', exact: true }).click();
  await expect(scripts.getByLabel('Generated Python code')).toContainText('cfgrib');
  await expect(scriptDownload(page, 'Python')).toBeVisible();
});
