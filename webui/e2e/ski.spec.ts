import { expect, test, type Page } from '@playwright/test';
import { gzipSync } from 'node:zlib';

const site = '/?site=./demo-site/site.json&basemap=none&renderer=canvas';
const view = '#viewLon=-116&viewLat=51&zoom=13';
const features = [
  { type: 'Feature', properties: { kind: 'run', name: 'Test run', difficulty: 'easy', difficultyConvention: 'north_america' }, geometry: { type: 'LineString', coordinates: [[-116.03, 51], [-115.97, 51]] } },
  { type: 'Feature', properties: { kind: 'lift', name: 'Test chair', liftType: 'chair_lift' }, geometry: { type: 'LineString', coordinates: [[-116.02, 50.995], [-115.98, 50.995]] } },
  { type: 'Feature', properties: { kind: 'area', name: 'Test ski area' }, geometry: { type: 'Point', coordinates: [-116, 51.006] } },
];
function bundle() { return { type: 'FeatureCollection', features, snowcast: { version: 1, enabled: true, updated_at: '2026-12-11T00:00:00Z', source_updated_at: '2026-12-10T00:00:00Z' } }; }
async function ready(page: Page) { await expect(page.locator('.timeline-heading')).not.toContainText('Preparing'); await expect(page.locator('.map-banner')).toHaveCount(0); }
async function layers(page: Page) { await page.getByRole('button', { name: 'Choose map layers' }).click(); }
async function pixels(page: Page, rgb: number[]) {
  return page.locator('.ol-layer canvas').evaluateAll((elements, colour) => elements.some(el => {
    const c = el as HTMLCanvasElement, data = c.getContext('2d')?.getImageData(0, 0, c.width, c.height).data;
    return data?.some((v, i) => i % 4 === 0 && v === colour[0] && data[i + 1] === colour[1] && data[i + 2] === colour[2] && data[i + 3] > 0);
  }), rgb);
}

test.beforeEach(async ({ page }) => { page.on('pageerror', error => { throw error; }); });

test('optional compressed ski overlay draws both line types and leaves model playback and point queries intact', async ({ page }, info) => {
  let requests = 0, upstream = 0;
  page.on('request', r => { if (r.url().includes('tiles.openskimap.org')) upstream++; });
  await page.route('**/demo-site/ski.geojson.gz', route => { requests++; return route.fulfill({ contentType: 'application/gzip', body: gzipSync(JSON.stringify(bundle())) }); });
  await page.goto(site + view); await ready(page); await layers(page);
  const toggle = page.getByRole('checkbox', { name: 'Ski runs & lifts' });
  await expect(toggle).not.toBeChecked(); expect(requests).toBe(0);
  await toggle.check();
  const controls = page.getByLabel('Ski runs and lifts settings');
  await expect(controls).toContainText('10 Dec 2026');
  // At the default 90%, OpenLayers blends the stroke with its white halo.
  await expect(page.getByLabel('Ski overlay opacity')).toHaveValue('0.9');
  await page.getByLabel('Ski overlay opacity').fill('1');
  await expect.poll(() => pixels(page, [22, 136, 58])).toBe(true);
  await expect.poll(() => pixels(page, [174, 36, 141])).toBe(true);
  await page.getByRole('button', { name: 'Close map layers' }).click();
  const map = page.getByLabel('Interactive snowpack map');
  const bounds = (await map.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await expect(page.getByRole('tooltip')).toContainText('Test run');
  await page.getByRole('button', { name: 'Previous date', exact: true }).click(); await ready(page);
  await page.getByRole('button', { name: 'Difference', exact: true }).click(); await ready(page);
  expect(requests).toBe(1); expect(upstream).toBe(0);
  await page.getByLabel('Interactive snowpack map').click({ position: { x: 450, y: 320 } });
  await expect(page.locator('.large-value')).not.toContainText('…');
  await expect(page.getByRole('button', { name: 'Difference CSV' })).toBeEnabled();
  await page.getByRole('button', { name: 'Share location', exact: true }).click();
  expect(new URL(page.url()).searchParams.get('ski')).toBe('1');
  await page.screenshot({ path: info.outputPath('ski-overlay.png') });
  await page.reload(); await ready(page); await layers(page);
  await expect(toggle).toBeChecked();
  await toggle.uncheck();
  await expect.poll(() => pixels(page, [174, 36, 141])).toBe(false);
});

test('missing data is recoverable and failed refresh keeps the previous ski layer', async ({ page }) => {
  let fail = true;
  await page.route('**/demo-site/ski.geojson.gz', route => fail ? route.fulfill({ status: 404 }) : route.fulfill({ json: bundle() }));
  await page.goto(site + '&ski=1&skiOpacity=1' + view); await ready(page); await layers(page);
  const controls = page.getByLabel('Ski runs and lifts settings');
  await expect(controls).toContainText('has not been published');
  fail = false;
  await page.getByRole('button', { name: 'Reload ski overlay' }).click();
  await expect(controls).toContainText('10 Dec 2026');
  fail = true;
  await page.getByRole('button', { name: 'Reload ski overlay' }).click();
  await expect(controls).toContainText('Showing the previous data');
  await expect.poll(() => pixels(page, [174, 36, 141])).toBe(true);
});

test('mobile controls fit, opacity persists, and empty regions are explained', async ({ page }) => {
  await page.route('**/demo-site/ski.geojson.gz', route => route.fulfill({ json: { ...bundle(), features: [] } }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(site + '&ski=1&skiOpacity=0' + view); await ready(page); await layers(page);
  const controls = page.getByLabel('Ski runs and lifts settings');
  await expect(controls).toContainText('No mapped ski features');
  await expect(controls).toContainText('hidden at 0%');
  await expect(page.getByLabel('Ski overlay opacity')).toHaveValue('0');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
