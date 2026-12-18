import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  page.on('pageerror', error => { throw error; });
  await page.route(/^https:\/\//, route => route.abort());
  await page.goto('/extract/?demo');
  await page.locator('[data-cat="All datasets"]').click();
});

test('HPFX maps the selected fields to each experiment in both regional scripts', async ({ page }) => {
  await page.locator('[data-dataset="HPFX:CanDCS-U6"]').click();
  const historical = page.getByRole('checkbox', { name: 'Historical', exact: true });
  const ssp = page.getByRole('checkbox', { name: 'SSP2-4.5', exact: true });
  const code = page.locator('aside pre');
  await expect(historical).toBeChecked();
  await expect(page.getByLabel('Clip to download area')).toBeChecked();
  await page.getByLabel('West', { exact: true }).fill('-117.45');
  await page.locator('.field input[value="PrecipAnomaly"]').check();
  await ssp.check();
  await expect(historical).toHaveAccessibleDescription(/Air temperature.*Unavailable here.*Precipitation anomaly/);
  await expect(ssp).toHaveAccessibleDescription('Air temperature, Precipitation anomaly');
  await expect(code).toContainText('[-117.45,');
  await expect(code).toContainText('xr.open_dataset');
  await expect(page.locator('.file-count')).toHaveText('2 fields · 2 experiments');
  for (const language of ['Python', 'R']) {
    await page.getByRole('button', { name: language, exact: true }).click();
    await expect(code).toContainText('10km/historical/');
    await expect(code).toContainText('scenarios/ssp245/');
    await expect(code).not.toContainText('ssp126');
    await expect(code).toContainText('(AirTemp|PrecipAnomaly)');
    await expect(code).toContainText('_(AirTemp)');
  }
  await expect(code).toContainText('c(-117.45,');
  await expect(code).toContainText('clip_nc');
  await page.getByLabel('Clip to download area').uncheck();
  await expect(code).not.toContainText('clip_nc');
  await expect(page.getByRole('application', { name: 'Region map' })).toBeVisible();
  await historical.uncheck();
  await expect(code).not.toContainText('/historical/');
  await ssp.uncheck();
  await expect(code).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Download NetCDF', exact: true }))
    .toHaveAccessibleDescription(/Choose at least one listed experiment/);
  await page.locator('aside .dates').getByRole('button', { name: 'Reset' }).click();
  await expect(historical).toBeChecked();
  await expect(code).toContainText('clip_nc');
});

test('HPFX retains map edits for ensembles and station points, and explains directory-only access', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 850 });
  await page.locator('[data-dataset="HPFX:REPS"]').click();
  await page.getByLabel('West', { exact: true }).fill('-118.5');
  const code = page.locator('aside pre');
  await expect(code).toContainText('cfgrib.open_datasets');
  await expect(code).toContainText('[-118.5,');
  await page.locator('[data-dataset="HPFX:AHCCD"]').click();
  await expect(page.getByLabel('Clip to download area')).toBeChecked();
  await expect(code).toContainText('[-118.5,');
  await expect(code).toContainText('FeatureCollection');
  await page.locator('[data-dataset="HPFX:NAEFS"]').click();
  await expect(code).toHaveCount(0);
  await expect(page.getByText(/Choose a station file/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Download NetCDF', exact: true })).toBeDisabled();
  await expect(page.getByRole('application', { name: 'Region map' })).toHaveCount(0);
});

test('GeoMet Climate supports browsing several experiments without losing chosen layers', async ({ page }) => {
  await page.locator('[data-dataset="GeoMet Climate:CanDCS-U6"]').click();
  const group = page.getByRole('group', { name: 'Filter variables by experiment' });
  await group.getByLabel('Historical').uncheck();
  await group.getByLabel('SSP1-2.6').uncheck();
  await expect(page.locator('.field').first()).toContainText('SSP2-4.5');
  await expect(page.getByText(/Hidden selections are still included/)).toBeVisible();
  await page.locator('.field input').first().check();
  await page.locator('.views').getByRole('button', { name: 'Selected 2' }).click();
  await expect(page.locator('.field')).toHaveCount(2);
  await expect(page.locator('.field').first()).toContainText('Historical');
});
