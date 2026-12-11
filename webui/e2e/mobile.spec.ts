import { expect, test, type Page } from '@playwright/test';

const site = '/?site=./demo-site/site.json&basemap=none&renderer=canvas#viewLon=-121&viewLat=59&zoom=11';
async function ready(page: Page) {
  await expect(page.locator('.mobile-date')).not.toContainText('Loading');
  await expect(page.locator('.map-banner')).toHaveCount(0);
}
async function fits(page: Page) {
  expect(await page.evaluate(() => ({ width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight })))
    .toEqual(page.viewportSize());
}

test.use({ isMobile: true, hasTouch: true });
test.beforeEach(({ page }) => page.on('pageerror', error => { throw error; }));

for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 844 }]) {
  test(`phone ${viewport.width}px leaves room for the map and preserves dates, settings and point values`, async ({ page }, info) => {
    await page.setViewportSize(viewport);
    await page.goto(site); await ready(page); await fits(page);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const top = (await page.locator('.variable-tabs').boundingBox())!;
    const bottom = (await page.locator('.map-bottom').boundingBox())!;
    // No default stack of controls should consume the pan/tap area.
    expect(bottom.y - top.y - top.height).toBeGreaterThan(200);
    for (const button of await page.locator('.mobile-dock button, .mobile-playback button, .variable-tabs button').all()) {
      const box = (await button.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(44); expect(box.width).toBeGreaterThanOrEqual(44);
    }
    await page.getByRole('button', { name: 'Snow depth', exact: true }).tap(); await ready(page);
    await expect(page.locator('.legend')).toContainText('Snow depth');
    await page.getByRole('button', { name: 'Previous date', exact: true }).tap(); await ready(page);
    await expect(page.locator('.mobile-date strong')).toContainText('11 Nov');
    await page.screenshot({ path: info.outputPath('map.png') });

    await page.getByRole('button', { name: 'Dates and comparison' }).tap();
    const dates = page.getByRole('dialog', { name: 'Dates & comparison' });
    await expect(dates).toBeVisible(); await expect(page.getByRole('dialog')).toHaveCount(1);
    await expect(dates.locator('.date-track .current')).toBeInViewport();
    await dates.getByRole('button', { name: 'Difference', exact: true }).tap();
    await expect(dates.getByRole('combobox', { name: 'From', exact: true })).toBeVisible();
    await dates.getByRole('button', { name: 'Value', exact: true }).tap();
    await expect(dates.locator('.date-track .current')).toBeInViewport();
    await page.getByRole('button', { name: 'Close Dates & comparison', exact: true }).tap();
    await expect(page.getByRole('button', { name: 'Dates and comparison' })).toBeFocused();
    await ready(page);

    await page.getByRole('button', { name: 'Choose map layers', exact: true }).tap();
    const layers = page.getByRole('dialog', { name: 'Map layers', exact: true });
    await expect(layers).toBeVisible();
    await layers.getByRole('checkbox', { name: 'Hide zero snow' }).check();
    await layers.getByRole('checkbox', { name: 'Adjust snow colours when zoomed in' }).uncheck();
    await page.screenshot({ path: info.outputPath('layers.png') });
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Choose map layers', exact: true })).toBeFocused();
    await expect(page.locator('.mobile-date strong')).toContainText('11 Nov');

    // A tap in the exposed map opens details without scrolling the page away.
    await page.touchscreen.tap(viewport.width / 2, (top.y + top.height + bottom.y) / 2);
    const details = page.getByRole('dialog', { name: 'Location details', exact: true });
    await expect(details).toBeVisible();
    await expect(details.locator('.large-value')).not.toContainText('…');
    await expect(details.locator('.large-value')).not.toContainText('—');
    const value = await details.locator('.large-value').innerText();
    await expect(details.getByRole('button', { name: 'Download CSV', exact: true })).toBeEnabled();
    await details.getByRole('button', { name: 'Download CSV', exact: true }).scrollIntoViewIfNeeded();
    await page.getByRole('button', { name: 'Close Location details', exact: true }).tap();
    await page.getByRole('button', { name: 'Point details', exact: true }).tap();
    await expect(details.locator('.large-value')).toHaveText(value);
    await expect(details.locator('.large-value')).toBeInViewport();
    await page.getByRole('button', { name: 'Close Location details', exact: true }).tap();
    await fits(page);
  });
}

test('landscape sheets fit, dismiss outside, and resizing restores desktop controls', async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await page.goto(site); await ready(page); await fits(page);
  await page.getByRole('button', { name: 'Places', exact: true }).tap();
  const places = page.getByRole('dialog', { name: 'Places', exact: true });
  await expect(places).toBeVisible();
  const box = (await places.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(0); expect(box.y + box.height).toBeLessThanOrEqual(390);
  await page.touchscreen.tap(20, 80);
  await expect(places).not.toBeVisible();
  await page.getByRole('button', { name: 'Choose map layers', exact: true }).tap();
  await expect(page.getByRole('dialog', { name: 'Map layers', exact: true })).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByLabel('Zoom to project')).toBeVisible();
  await expect(page.getByLabel('Location details', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Zoom in', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Choose map layers', exact: true }).click();
  await expect(page.getByLabel('Basemap', { exact: true })).toBeVisible();
});
