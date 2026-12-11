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
async function expectSnowColour(page: Page, expected: number[]) {
  await expect.poll(() => page.locator('.ol-layer canvas').evaluateAll((elements, rgba) => {
    const errors = elements.map(el => {
      const c = el as HTMLCanvasElement, ctx = c.getContext('2d');
      if (!ctx) return Infinity;
      const pixel = ctx.getImageData(Math.floor(c.width * .35), Math.floor(c.height * .35), 1, 1).data;
      return Math.max(...Array.from(pixel, (value, i) => Math.abs(value - rgba[i])));
    });
    return Math.min(...errors);
  }, expected), { message: `Rendered snow colour should match ${expected.join(',')}` }).toBeLessThanOrEqual(3);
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
  await expectSnowColour(page, [111, 110, 226, 179]);
  await page.getByRole('checkbox', { name: 'Adjust snow colours when zoomed in' }).uncheck(); await ready(page);
  await expect(page.locator('.legend-scope')).toHaveText('Western Cordillera scale');
  await expect(page.locator('.legend-labels')).toContainText('2+');
  await expect(page.locator('.large-value')).toHaveText(value);
  await expectSnowColour(page, [165, 229, 239, 179]);
  await page.getByRole('checkbox', { name: 'Adjust snow colours when zoomed in' }).check(); await ready(page);
  await expect(page.locator('.legend-labels')).toContainText('0.5+');
  await expectSnowColour(page, [111, 110, 226, 179]);
  await page.getByRole('button', { name: 'Previous date', exact: true }).click(); await ready(page);
  await expect(page.locator('.large-value')).not.toHaveText(value);
  await expect(page.locator('.legend-labels')).toContainText('0.5+');
  await page.getByRole('button', { name: 'Share location', exact: true }).click();
  expect(new URL(page.url()).searchParams.get('scale')).toBe('local');
  await page.reload(); await ready(page);
  await expect(page.getByTestId('local-scale-status')).toHaveText('Local scale · fixed across dates');
  await page.screenshot({ path: info.outputPath('local-depth-scale.png') });
  await page.getByRole('button', { name: 'Difference', exact: true }).click(); await ready(page);
  await expect(page.getByTestId('local-scale-status')).toHaveText('Published scale · fixed across dates');
  await page.getByRole('button', { name: 'Value', exact: true }).click(); await ready(page);
  await page.getByRole('button', { name: 'SWE', exact: true }).click(); await ready(page);
  await expect(page.getByTestId('local-scale-status')).toHaveText('Local scale · fixed across dates');
  await expect(page.locator('.legend-labels')).toContainText('200+');
  await page.getByRole('button', { name: 'Temperature', exact: true }).click(); await ready(page);
  await expect(page.getByTestId('local-scale-status')).toHaveText('Published scale · fixed across dates');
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
