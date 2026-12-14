import { expect, test, type Page } from '@playwright/test';
const site = '/?site=./demo-site/site.json&basemap=none&renderer=canvas&scale=local';
const view = '#viewLon=-121&viewLat=59&zoom=11&variable=snowdepthavg&lon=-121&lat=59&project=western-cordillera';
async function ready(page: Page) {
  await expect(page.locator('.timeline-heading')).not.toContainText('Preparing');
  await expect(page.locator('.map-banner')).toHaveCount(0);
}
async function diagnostics(page: Page) {
  await page.getByRole('button', { name: 'Help', exact: true }).click();
  await page.getByRole('button', { name: 'Map diagnostics / slow loading' }).click();
  const report = JSON.parse(await page.getByLabel('Map diagnostic report').inputValue());
  await page.getByRole('button', { name: 'Close dialog' }).click(); return report;
}
async function expectMapColour(page: Page, expected: number[]) {
  await expect.poll(() => page.locator('.ol-layer canvas').evaluateAll((elements, rgba) => {
    const errors = elements.map(el => {
      const c = el as HTMLCanvasElement, ctx = c.getContext('2d');
      if (!ctx) return Infinity;
      const pixel = ctx.getImageData(Math.floor(c.width * .35), Math.floor(c.height * .35), 1, 1).data;
      return Math.max(...Array.from(pixel, (value, i) => Math.abs(value - rgba[i])));
    });
    return Math.min(...errors);
  }, expected), { message: `Rendered map colour should match ${expected.join(',')}` }).toBeLessThanOrEqual(3);
}
test.beforeEach(({ page }) => page.on('pageerror', error => { throw error; }));

test('local depth legend and colours agree, point values stay unchanged, dates share a fixed scale and opt-out restores publication', async ({ page }, info) => {
  await page.goto(site + view); await ready(page);
  await expect(page.getByTestId('local-scale-status')).toHaveText('Local scale · fixed across dates');
  await expect(page.locator('.legend-scope')).toHaveText('Visible area · local scale');
  await expect(page.locator('.legend-labels')).toContainText('0.5+');
  const report = await diagnostics(page);
  expect(report.colourScale.range).toEqual([0, .5]);
  expect(report.projects.every((p: { range: number[] }) => p.range[1] === .5)).toBe(true);
  const value = await page.locator('.large-value').innerText();
  // This probe samples ~0.34 m in the synthetic western-cordillera raster.
  // Check the actual palette colour (including 70% opacity), not an arbitrary
  // snapshot: the legend and diagnostics can update before the canvas paints.
  // Allow small rounding differences between browser Canvas implementations.
  await expectMapColour(page, [111, 110, 226, 179]);
  await page.getByRole('checkbox', { name: 'Adjust colours when zoomed in' }).uncheck(); await ready(page);
  await expect(page.locator('.legend-scope')).toHaveText('Western Cordillera scale');
  await expect(page.locator('.legend-labels')).toContainText('2+');
  await expect(page.locator('.large-value')).toHaveText(value);
  await expectMapColour(page, [165, 229, 239, 179]);
  await page.getByRole('checkbox', { name: 'Adjust colours when zoomed in' }).check(); await ready(page);
  await expect(page.locator('.legend-labels')).toContainText('0.5+');
  await expectMapColour(page, [111, 110, 226, 179]);
  await page.getByRole('button', { name: 'Previous date', exact: true }).click(); await ready(page);
  await expect(page.locator('.large-value')).not.toHaveText(value);
  await expect(page.locator('.legend-labels')).toContainText('0.5+');
  await page.getByRole('button', { name: 'Share location', exact: true }).click();
  expect(new URL(page.url()).searchParams.get('scale')).toBe('local');
  await page.reload(); await ready(page);
  await expect(page.getByTestId('local-scale-status')).toHaveText('Local scale · fixed across dates');
  await page.screenshot({ path: info.outputPath('local-depth-scale.png') });
  await page.getByRole('button', { name: 'Difference', exact: true }).click(); await ready(page);
  await expect(page.getByTestId('local-scale-status')).toHaveText('Local scale · selected date pair');
  await expect(page.locator('.legend-labels')).toContainText('0.1+');
  await page.getByRole('button', { name: 'Value', exact: true }).click(); await ready(page);
  await page.getByRole('button', { name: 'SWE', exact: true }).click(); await ready(page);
  await expect(page.getByTestId('local-scale-status')).toHaveText('Local scale · fixed across dates');
  await expect(page.locator('.legend-labels')).toContainText('200+');
  await page.getByRole('button', { name: 'Temperature', exact: true }).click(); await ready(page);
  await expect(page.getByTestId('local-scale-status')).toHaveText('Local scale · fixed across dates');
  await page.getByRole('button', { name: 'Snow depth', exact: true }).click(); await ready(page);
  await page.getByRole('button', { name: 'Fit model domain' }).click(); await ready(page);
  await expect(page.getByTestId('local-scale-status')).toHaveText('Published scale · fixed across dates');
});

test('a failed local reference leaves the selected older frame usable; zero snow falls back cleanly', async ({ page }) => {
  await page.route('**/*20261112*.tif', route => route.fulfill({ status: 503 }));
  await page.goto('/?catalog=./demo-site/data/western-cordillera/catalog.json&basemap=none&renderer=canvas&scale=local' + view + '&time=2026-11-10T23%3A00%3A00Z');
  await ready(page);
  await expect(page.getByTestId('local-scale-status')).toHaveText('Local estimate unavailable · using published scale');
  await expect(page.locator('.large-value')).not.toContainText('—');
  await expect(page.locator('.legend-labels')).toContainText('2+');
  await page.unroute('**/*20261112*.tif');
  await page.goto(site + '#viewLon=-123&viewLat=59&zoom=14&variable=snowdepthavg'); await ready(page);
  await expect(page.getByTestId('local-scale-status')).toHaveText('No positive snow samples here · using published scale');
});

// Constant physical values make exact palette and endpoint checks deterministic,
// while retaining real COG decoding, validity masks, projection and compositing.
async function constantValues(page: Page, offsets: () => Record<string, number[]>) {
  await page.route('**/catalog.json', async route => {
    const response = await route.fetch(), catalogue = await response.json();
    for (const v of catalogue.variables) for (const a of v.assets) {
      const values = offsets()[v.id];
      if (values) { a.scale = 0; a.offset = values[new Date(a.datetime).getUTCDate() - 9]; }
    }
    await route.fulfill({ json: catalogue });
  });
}
async function expectLocalRange(page: Page, range: number[], difference = false) {
  await expect(page.getByTestId('local-scale-status')).toHaveText(difference ? 'Local scale · selected date pair' : 'Local scale · fixed across dates');
  const report = await diagnostics(page);
  expect(report.colourScale.range).toEqual(range);
  expect(report.projects.every((p: { range: number[] }) => JSON.stringify(p.range) === JSON.stringify(range))).toBe(true);
}

test('temperature rescales negative and zero values, stays fixed through dates and preserves point values on opt-out', async ({ page }) => {
  let zero = false;
  await constantValues(page, () => ({ t: zero ? [0, 0, 0, 0] : [-24, -23, -22, -20] }));
  await page.goto(site + view.replace('variable=snowdepthavg', 'variable=t')); await ready(page);
  await expectLocalRange(page, [-21, -19]);
  await expect(page.locator('.large-value')).toHaveText('-20°C');
  await expectMapColour(page, [240, 222, 196, 179]);
  await page.getByRole('button', { name: 'Previous date', exact: true }).click(); await ready(page);
  await expectLocalRange(page, [-21, -19]);
  await expect(page.locator('.large-value')).toHaveText('-22°C');
  await expectMapColour(page, [40, 75, 163, 179]);
  await page.getByRole('checkbox', { name: 'Adjust colours when zoomed in' }).uncheck(); await ready(page);
  expect((await diagnostics(page)).projects.every((p: { range: number[] }) => JSON.stringify(p.range) === '[-25,10]')).toBe(true);
  await expect(page.locator('.large-value')).toHaveText('-22°C');
  await page.getByRole('checkbox', { name: 'Adjust colours when zoomed in' }).check();
  await expectLocalRange(page, [-21, -19]);
  zero = true; await page.reload(); await ready(page);
  await expectLocalRange(page, [-1, 1]);
  await expect(page.locator('.large-value')).toHaveText('0°C');
  await expectMapColour(page, [240, 222, 196, 179]);
});

for (const c of [
  { id: 'swe', values: [100, 100, 120, 145], limit: 30, olderLimit: 50, minimum: 10, published: 400, value: '25mm', colour: [56, 124, 184, 179], reverse: [200, 113, 25, 179] },
  { id: 'snowdepthavg', values: [.1, .1, .25, .37], limit: .2, olderLimit: .3, minimum: .1, published: 2, value: '0.12m', colour: [89, 156, 200, 179], reverse: [229, 148, 52, 179] },
  { id: 't', values: [-24, -23, -22, -20], limit: 2, olderLimit: 3, minimum: 1, published: 35, value: '2°C', colour: [178, 24, 43, 179], reverse: [33, 102, 172, 179] },
]) {
  test(`${c.id} Difference uses signed local colours, follows the pair, reverses symmetrically and keeps no change neutral`, async ({ page }) => {
    await constantValues(page, () => ({ [c.id]: c.values }));
    await page.goto(site + view.replace('variable=snowdepthavg', `variable=${c.id}`) + '&mode=difference'); await ready(page);
    await expectLocalRange(page, [-c.limit, c.limit], true);
    await expect(page.locator('.large-value')).toHaveText('+' + c.value);
    await expectMapColour(page, c.colour);
    await page.getByRole('checkbox', { name: 'Adjust colours when zoomed in' }).uncheck(); await ready(page);
    expect((await diagnostics(page)).projects.every((p: { range: number[] }) => JSON.stringify(p.range) === JSON.stringify([-c.published, c.published]))).toBe(true);
    await expect(page.locator('.large-value')).toHaveText('+' + c.value);
    await page.getByRole('checkbox', { name: 'Adjust colours when zoomed in' }).check();
    await expectLocalRange(page, [-c.limit, c.limit], true);
    await expectMapColour(page, c.colour);
    await page.getByRole('button', { name: 'Swap from and to dates' }).click(); await ready(page);
    await expectLocalRange(page, [-c.limit, c.limit], true);
    await expect(page.locator('.large-value')).toHaveText('-' + c.value);
    await expectMapColour(page, c.reverse);
    await page.getByRole('button', { name: 'Swap from and to dates' }).click(); await ready(page);
    await page.getByRole('combobox', { name: 'From', exact: true }).selectOption({ label: '10 Nov 2026, 00:00 UTC' }); await ready(page);
    await expectLocalRange(page, [-c.olderLimit, c.olderLimit], true);
    await page.getByRole('button', { name: 'Share location', exact: true }).click();
    await page.reload(); await ready(page);
    await expectLocalRange(page, [-c.olderLimit, c.olderLimit], true);
    await page.getByRole('combobox', { name: 'From', exact: true }).selectOption({ label: '12 Nov 2026, 00:00 UTC' }); await ready(page);
    await expectLocalRange(page, [-c.minimum, c.minimum], true);
    await expectMapColour(page, [247, 247, 247, 179]);
  });
}
