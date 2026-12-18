import { expect, test } from '@playwright/test';

test('GeoMet keeps each collection’s field and experiments together in both scripts', async ({ page }) => {
  page.on('pageerror', error => { throw error; });
  await page.route(/^https:\/\//, route => route.abort());
  await page.route(/^https:\/\/api\.weather\.gc\.ca\/collections\/climate:candcsu6:/, route => {
    const path = new URL(route.request().url()).pathname;
    const mean = path.includes('P30Y-Avg');
    if (path.endsWith('/schema')) {
      return route.fulfill({ json: { properties: mean ? { AirTempAnomaly: {} } : { AirTemp: {}, Precip: {} } } });
    }
    return route.fulfill({ json: {
      extent: {
        scenario: { interval: [['SSP126', 'SSP245', 'SSP585']] },
        ...(mean ? { 'P30Y-Avg': { interval: [['2021-2050']] } } : { temporal: { interval: [['2015', '2100']] } }),
      },
      links: [{ href: path + '/coverage?f=NetCDF', type: 'application/x-netcdf' }],
    } });
  });

  await page.goto('/extract/?demo');
  await page.locator('[data-cat="All datasets"]').click();
  await page.locator('[data-dataset="GeoMet API:CanDCS-U6"]').click();
  await page.locator('.collection').getByLabel('Field').selectOption('Precip');
  const precip = page.getByRole('group', { name: 'Experiments for Precip' });
  await precip.getByLabel('SSP245').check();
  await page.getByRole('checkbox', { name: /climate:candcsu6:projected:annual:P30Y-Avg/ }).check();
  const anomaly = page.getByRole('group', { name: 'Experiments for AirTempAnomaly' });
  await anomaly.getByLabel('SSP126').uncheck();
  // Two files for the first collection cannot mask an incomplete second one.
  await expect(page.getByText('Select at least one experiment for this collection.')).toBeVisible();
  await expect(page.locator('aside pre')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Download NetCDF', exact: true })).toBeDisabled();
  await anomaly.getByLabel('SSP585').check();
  await expect(page.locator('.file-count')).toHaveText('3 files');
  const link = page.getByRole('link', { name: 'Download NetCDF from GeoMet · AirTempAnomaly · SSP585' });
  await expect(link).toHaveAttribute('href', /properties=AirTempAnomaly.*scenario%28SSP585%29/);
  await page.locator('aside').getByRole('button', { name: 'View in QGIS' }).click();
  const dialog = page.getByRole('dialog', { name: 'QGIS connections' });
  await dialog.getByLabel('Selected file').selectOption({ index: 2 });
  await expect(dialog.getByLabel('regional raster URL', { exact: true })).toHaveValue((await link.getAttribute('href'))!);
  await page.keyboard.press('Escape');
  for (const language of ['Python', 'R']) {
    await page.locator('.script').getByRole('button', { name: language, exact: true }).click();
    const code = page.locator('aside pre');
    await expect(code).toContainText('absolute-Precip-SSP126.nc');
    await expect(code).toContainText('absolute-Precip-SSP245.nc');
    await expect(code).toContainText('P30Y-Avg-AirTempAnomaly-SSP585.nc');
    await expect(code).not.toContainText('Precip-SSP585');
    await expect(code).not.toContainText('AirTempAnomaly-SSP126');
  }
});
