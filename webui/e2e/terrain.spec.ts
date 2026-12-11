import { expect, test, type Page } from '@playwright/test';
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

async function snowCoverage(page: Page) {
  const image = await loadImage(await page.locator('.maplibregl-canvas').screenshot());
  const surface = createCanvas(image.width, image.height), context = surface.getContext('2d');
  context.drawImage(image, 0, 0);
  // Check each quadrant of the unobstructed map, not just that some snow drew.
  const fractions = [];
  for (const [left, top] of [[.15, .25], [.5, .25], [.15, .45], [.5, .45]]) {
    let snow = 0, count = 0;
    for (let y = top; y < top + .2; y += .02) for (let x = left; x < left + .35; x += .02) {
      const [r, g, b] = context.getImageData(Math.floor(x * image.width), Math.floor(y * image.height), 1, 1).data;
      if (b > r + 30 && b > g + 15) snow++;
      count++;
    }
    fractions.push(snow / count);
  }
  return fractions;
}

test('3D snow covers the wider view after repeated zoom outs', async ({ page }, info) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('https://tiles.mapterhorn.com/tilejson.json', route => route.fulfill({ json: {
    tilejson: '3.0.0', tiles: ['https://tiles.mapterhorn.com/{z}/{x}/{y}.png'], minzoom: 0, maxzoom: 12,
    encoding: 'terrarium', tileSize: 512,
  } }));
  await page.route('https://tiles.mapterhorn.com/**/*.png', route => route.fulfill({ contentType: 'image/png', body: demPNG }));
  await page.route('https://server.arcgisonline.com/**', route => route.fulfill({ contentType: 'image/png', body: basePNG }));
  await page.goto('/?site=./demo-site/site.json&basemap=mapterhorn&renderer=canvas#viewLon=-116&viewLat=51&zoom=12&pitch=45&bearing=15');
  await expect(page.locator('.timeline-heading')).not.toContainText('Preparing');
  await expect.poll(async () => Math.min(...await snowCoverage(page))).toBeGreaterThan(.9);
  let zoom = 12;
  const changeZoom = async (delta: number) => {
    zoom += delta;
    await page.getByRole('button', { name: delta > 0 ? 'Zoom in' : 'Zoom out', exact: true }).click();
    // The URL is updated on moveend; wait for the requested view, not a timer
    // or an intermediate frame that still has the previous snow footprint.
    await expect.poll(() => Number(new URLSearchParams(new URL(page.url()).hash.slice(1)).get('zoom'))).toBe(zoom);
  };
  for (let cycle = 0; cycle < 3; cycle++) {
    for (let step = 0; step < 2; step++) await changeZoom(-1);
    await expect.poll(async () => Math.min(...await snowCoverage(page)), { message: `Wider view ${cycle + 1}` }).toBeGreaterThan(.9);
    if (cycle < 2) for (let step = 0; step < 2; step++) await changeZoom(1);
  }
  // Updates at unchanged coordinates must also clear every cached patch.
  const opacity = page.getByLabel(/^Opacity/);
  await opacity.fill('0');
  await expect.poll(async () => Math.max(...await snowCoverage(page))).toBeLessThan(.02);
  await opacity.fill('0.7');
  await expect.poll(async () => Math.min(...await snowCoverage(page))).toBeGreaterThan(.9);
  await expect(page.locator('.terrain-error')).toHaveCount(0);
  expect(errors).toEqual([]);
  await page.screenshot({ path: info.outputPath('terrain-zoom-out.png') });
});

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

test.describe('phone terrain', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  test('tilt controls open in Layers and preserve the map when dismissed', async ({ page }) => {
    page.on('pageerror', error => { throw error; });
    await page.route('https://tiles.mapterhorn.com/tilejson.json', route => route.fulfill({ json: {
      tilejson: '3.0.0', tiles: ['https://tiles.mapterhorn.com/{z}/{x}/{y}.png'], minzoom: 0, maxzoom: 12,
      encoding: 'terrarium', tileSize: 512,
    } }));
    await page.route('https://tiles.mapterhorn.com/**/*.png', route => route.fulfill({ contentType: 'image/png', body: demPNG }));
    await page.route('https://server.arcgisonline.com/**', route => route.fulfill({ contentType: 'image/png', body: basePNG }));
    await page.goto('/?site=./demo-site/site.json&basemap=mapterhorn&renderer=canvas#viewLon=-116&viewLat=51&zoom=12&pitch=45&bearing=15');
    await expect(page.locator('.maplibregl-canvas')).toBeVisible();
    await expect(page.locator('.map-banner')).toHaveCount(0);
    await expect(page.locator('.terrain-tools')).toHaveCount(0);
    await page.getByRole('button', { name: 'Choose map layers', exact: true }).tap();
    await page.getByLabel('Terrain tilt').fill('35');
    await expect.poll(() => new URLSearchParams(new URL(page.url()).hash.slice(1)).get('pitch')).toBe('35.00');
    await page.getByRole('button', { name: 'Close Map layers', exact: true }).tap();
    await expect(page.locator('.maplibregl-canvas')).toBeVisible();
    await page.getByRole('button', { name: 'Choose map layers', exact: true }).tap();
    await expect(page.getByLabel('Terrain tilt')).toHaveValue('35');
    await page.getByRole('button', { name: 'Top down / north', exact: true }).tap();
    await expect.poll(() => new URLSearchParams(new URL(page.url()).hash.slice(1)).get('pitch')).toBe('0.00');
    await page.getByLabel('Basemap', { exact: true }).selectOption('none');
    await expect(page.locator('.maplibregl-canvas')).toHaveCount(0);
    await expect(page.getByLabel('Terrain tilt')).toHaveCount(0);
    await expect(page.locator('.terrain-error')).toHaveCount(0);
  });
});
