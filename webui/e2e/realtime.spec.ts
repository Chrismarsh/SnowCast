import { test, expect, type Page } from '@playwright/test';

const site = '/?site=./demo-site/site.json&basemap=none&renderer=canvas';
const bins = Array.from({ length: 24 }, (_, bin) => ({ bin, years: 0, first: null, last: null, q25: null, median: null, q75: null, samples: bin === 6 ? [[2025, 80]] : [] }));
const source = { citation: 'Synthetic observations', source_url: 'https://example.org/telemetry', through: '2026-11-12' };
const historical = { ...source, doi: 'https://example.org/archive', licence: 'Example', licence_url: 'https://example.org' };
const common = { renderer: 'snow-stations-v1', release: 'v1', variables: { swe: 'mm', depth: 'm' } };
const datasets = [
  { ...common, ...historical, id: 'canswe', label: 'CanSWE', description: 'Historical', index: 'observations/canswe/index-ab12.json' },
  { ...common, ...source, kind: 'realtime', id: 'realtime', label: 'Real time', description: 'Daily telemetry', index: 'observations/realtime/index-ab12.json' },
];
const base = { lat: 51, lon: -118, elevation: 2000, agency: 'Example', method: 'Telemetry', automated: true, first: '2026-11-10', last: '2026-11-12', counts: { swe: 3, depth: 3 } };
const stations = [
  { ...base, id: 'near', name: 'Nearby live station', lon: -118.001, href: 'stations/near-ab12.json.gz' },
  { ...base, id: 'depth', name: 'Depth-only live station', lon: -118.02, counts: { swe: 0, depth: 3 }, href: 'stations/depth-ab12.json.gz' },
  { ...base, id: 'outside', name: 'Outside live station', lat: 60, lon: -135, href: 'stations/outside-ab12.json.gz' },
  { ...base, id: 'unconfirmed', name: 'Unconfirmed units station', lat: 60, lon: -135.2, first: null, last: null, counts: { swe: 0, depth: 0 }, notes: 'Snow-depth values are withheld pending confirmation of source units.', href: 'stations/unconfirmed-ab12.json.gz' },
];

async function fixtures(page: Page) {
  await page.route('**/observations.json', r => r.fulfill({ json: { version: 1, datasets } }));
  await page.route('**/observations/*/index-*.json', r => {
    const live = r.request().url().includes('/realtime/');
    return r.fulfill({ json: { version: 1, dataset: { name: live ? 'Real time' : 'CanSWE', version: 'v1', ...(live ? { ...source, kind: 'realtime', checked_at: '2026-11-12T23:00:00Z' } : historical) }, minimum_years: 10, summary: 'Synthetic', nearby_km: 100,
      stations: live ? stations : [{ ...base, id: 'history', name: 'Historical station', first: '2024-11-10', last: '2024-11-12', href: 'stations/history-ab12.json.gz' }] } });
  });
  await page.route('**/observations/*/stations/*.gz', r => {
    const id = r.request().url().split('/').at(-1)!.split('-ab12')[0];
    const live = id !== 'history';
    const dates = [10, 11, 12].map(d => `${live ? 2026 : 2024}-11-${d}`);
    return r.fulfill({ json: { version: 1, id, records: id === 'unconfirmed' ? [] : dates.map((d, i) => [d, id === 'depth' ? null : 10 + i * 200, .2 + i * .1, '', '', '', '']),
      seasonal: { swe: bins, depth: bins }, ...(live ? { observed_at: Object.fromEntries(dates.map(d => [d, { swe: `${d}T22:00:00Z`, depth: `${d}T21:00:00Z` }])) } : {}) } });
  });
}

for (const mobile of [false, true]) {
  test(`real-time data alongside historical observations and model (${mobile ? 'mobile' : 'desktop'})`, async ({ page }, info) => {
    page.on('pageerror', error => { throw error; });
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    await fixtures(page);
    await page.goto(site);
    await page.getByRole('button', { name: 'Choose map layers' }).click();
    await page.getByRole('checkbox', { name: 'CanSWE stations' }).check();
    await page.getByRole('button', { name: /Historical station/ }).click();
    await expect(page.locator('.station-chart path')).toHaveAttribute('d', /[ML]/);
    await expect(page.locator('.realtime-point')).toHaveCount(0);
    await page.getByRole('checkbox', { name: 'Show real-time observations' }).check();
    await expect(page.locator('.realtime-point')).toHaveCount(3);
    await expect(page.locator('.realtime-comparison')).toContainText('SnowCast values remain at Historical station');
    await expect(page.locator('.live-latest')).toContainText('2026-11-12T22:00:00Z');
    await expect(page.locator('.chart-legend')).toContainText('Individual year medians');
    await expect(page.locator('.chart-legend')).toContainText('Real time · 2026–2027');
    await page.getByRole('button', { name: 'Observations', exact: true }).click();
    await expect(page.locator('.station-chart')).toHaveAttribute('aria-label', /2024–2025/);
    await expect(page.locator('.realtime-point')).toHaveCount(3); // Observation-year picker never hides current telemetry.
    await page.locator('.station-chart').scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()!.width);
    await page.screenshot({ path: info.outputPath('realtime-comparison.png') });
    await page.getByRole('checkbox', { name: 'Show real-time observations' }).uncheck();
    await expect(page.locator('.realtime-point')).toHaveCount(0);
    await page.getByRole('checkbox', { name: 'Show real-time observations' }).check();
    await expect(page.locator('.realtime-point')).toHaveCount(3);
    if (!mobile) {
      await page.getByRole('button', { name: 'Snow depth', exact: true }).click();
      await page.getByLabel('Real-time comparison station').selectOption('depth');
      await expect(page.locator('.live-latest')).toContainText('2026-11-12T21:00:00Z');
      await page.getByRole('button', { name: 'SWE', exact: true }).click();
      await expect(page.getByLabel('Real-time comparison station')).toHaveValue('near');
      await expect(page.locator('.live-latest')).toContainText('2026-11-12T22:00:00Z');
    }
  });
}

test('real-time source includes outside-domain and unavailable stations with honest status', async ({ page }) => {
  await fixtures(page);
  await page.goto(site);
  await page.getByRole('button', { name: 'Choose map layers' }).click();
  await page.getByLabel('Observations', { exact: true }).selectOption('realtime');
  await page.getByRole('checkbox', { name: 'Real time stations' }).check();
  await page.getByRole('button', { name: /Outside live station/ }).click();
  await expect(page.locator('.station-comparison')).toContainText('Outside model coverage');
  await expect(page.locator('.last-observation')).toContainText('2026-11-12T22:00:00Z');
  await expect(page.getByRole('button', { name: 'Seasonal context' })).toHaveCount(0);
  await expect(page.locator('.station-comparison')).not.toContainText('this is not a live observation feed');
  await page.getByRole('button', { name: 'Choose map layers' }).click();
  await page.getByRole('button', { name: /Unconfirmed units station/ }).click();
  await expect(page.locator('.station-comparison')).toContainText('withheld pending confirmation');
  await expect(page.locator('.station-state')).toContainText('Missing observations are not zero');
});

test('a real-time index outage leaves CanSWE and model visible and can be retried', async ({ page }) => {
  await fixtures(page);
  let fail = true;
  await page.route('**/observations/realtime/index-*.json', route => fail ? route.fulfill({ status: 503 }) : route.fallback());
  await page.goto(site);
  await page.getByRole('button', { name: 'Choose map layers' }).click();
  await page.getByRole('checkbox', { name: 'CanSWE stations' }).check();
  await page.getByRole('button', { name: /Historical station/ }).click();
  await page.getByRole('checkbox', { name: 'Show real-time observations' }).check();
  await expect(page.locator('.realtime-comparison')).toContainText('HTTP 503');
  await expect(page.locator('.station-chart path')).toHaveAttribute('d', /[ML]/);
  fail = false;
  await page.getByRole('button', { name: 'Retry real-time observations' }).click();
  await expect(page.locator('.realtime-point')).toHaveCount(3);
});
