import { expect, test } from '@playwright/test';
import { createCanvas, loadImage } from '@napi-rs/canvas';

// Deterministic DEM: a hill in Terrarium encoding. No public tile servers in tests.
const dem = createCanvas(512, 512), ctx = dem.getContext('2d');
const pixels = ctx.createImageData(512, 512);
for (let y = 0; y < 512; y++) for (let x = 0; x < 512; x++) {
  const height = 32768 + Math.round(1000 + 1800 * Math.exp(-((x - 256) ** 2 + (y - 256) ** 2) / 18000));
  const i = (y * 512 + x) * 4;
  pixels.data.set([height >> 8, height % 256, 0, 255], i);
}
ctx.putImageData(pixels, 0, 0);
const demPNG = dem.toBuffer('image/png');
ctx.fillStyle = '#d8d3c3'; ctx.fillRect(0, 0, 512, 512);
const basePNG = dem.toBuffer('image/png');

test('3D terrain drapes scientific data, queries, shares camera and returns to 2D', async ({ page }, info) => {
  // Software WebGL in CI can take longer than the ordinary Canvas maps.
  test.setTimeout(120_000);
  const errors: string[] = [];
  let terrainTiles = 0;
  page.on('pageerror', error => errors.push(error.message));
  await page.route('https://tiles.mapterhorn.com/tilejson.json', route => route.fulfill({ json: {
    tilejson: '3.0.0', tiles: ['https://tiles.mapterhorn.com/{z}/{x}/{y}.png'], minzoom: 0, maxzoom: 12,
    encoding: 'terrarium', tileSize: 512, attribution: 'Mapterhorn test DEM',
  } }));
  await page.route('https://tiles.mapterhorn.com/**/*.png', route => { terrainTiles++; return route.fulfill({ contentType: 'image/png', body: demPNG }); });
  await page.route('https://server.arcgisonline.com/**', route => route.fulfill({ contentType: 'image/png', body: basePNG }));
  await page.goto('/?site=./demo-site/site.json&basemap=mapterhorn&renderer=canvas#viewLon=-116&viewLat=51&zoom=12&pitch=45&bearing=15');
  await expect(page.locator('.maplibregl-canvas')).toBeVisible();
  await expect(page.locator('.terrain-error')).toHaveCount(0);
  await expect(page.locator('.timeline-heading')).not.toContainText('Preparing', { timeout: 60_000 });
  await expect(page.locator('.map-banner')).toHaveCount(0);
  await expect.poll(() => page.locator('.ol-layer canvas').evaluateAll(elements => elements.some(el => {
    const canvas = el as HTMLCanvasElement;
    const data = canvas.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height).data;
    return data?.some((value, i) => i % 4 === 3 && value > 0);
  }))).toBe(true);
  await expect.poll(async () => {
    const image = await loadImage(await page.locator('.maplibregl-canvas').screenshot());
    const surface = createCanvas(image.width, image.height), context = surface.getContext('2d');
    context.drawImage(image, 0, 0);
    const data = context.getImageData(0, 0, image.width, image.height).data;
    let snowPixels = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i + 2] > data[i] + 30 && data[i + 2] > data[i + 1] + 15) snowPixels++;
    return snowPixels;
  }).toBeGreaterThan(1000);
  expect(terrainTiles).toBeGreaterThan(0);
  await page.screenshot({ path: info.outputPath('terrain.png') });
  await page.getByLabel('Terrain tilt').fill('35');
  await page.getByLabel('Interactive 3D snowpack map').click({ position: { x: 600, y: 400 } });
  await page.getByRole('button', { name: 'Share location', exact: true }).click();
  expect(new URLSearchParams(new URL(page.url()).hash.slice(1)).get('pitch')).toBe('35.00');
  expect(new URLSearchParams(new URL(page.url()).hash.slice(1)).get('bearing')).toBe('15.00');
  await page.getByLabel('Interactive 3D snowpack map').click({ position: { x: 600, y: 400 } });
  await expect(page.locator('.large-value')).not.toContainText('…');
  await page.getByRole('button', { name: 'Previous date', exact: true }).click();
  await expect(page.locator('.map-banner')).toHaveCount(0);
  await page.getByRole('button', { name: 'Choose map layers' }).click();
  await page.locator('#basemap-select').selectOption('none');
  await expect(page.locator('.maplibregl-canvas')).toHaveCount(0);
  await expect(page.getByLabel('Interactive snowpack map', { exact: true })).toBeInViewport();
  await page.locator('#basemap-select').selectOption('mapterhorn');
  await expect(page.locator('.maplibregl-canvas')).toBeVisible();
  await expect(page.locator('.terrain-error')).toHaveCount(0);
  expect(errors).toEqual([]);
});


test('terrain provider errors are visible and switching to 2D recovers', async ({ page }) => {
  await page.route('https://tiles.mapterhorn.com/**', route => route.fulfill({ status: 503, body: 'Unavailable' }));
  await page.route('https://server.arcgisonline.com/**', route => route.fulfill({ contentType: 'image/png', body: basePNG }));
  await page.goto('/?site=./demo-site/site.json&basemap=mapterhorn&renderer=canvas#viewLon=-116&viewLat=51&zoom=12');
  await expect(page.locator('.terrain-error')).toContainText('503');
  await page.getByRole('button', { name: 'Choose map layers' }).click();
  await page.locator('#basemap-select').selectOption('none');
  await expect(page.locator('.terrain-error')).toHaveCount(0);
  await expect(page.locator('.maplibregl-canvas')).toHaveCount(0);
  await expect(page.locator('.map-banner')).toHaveCount(0);
});
