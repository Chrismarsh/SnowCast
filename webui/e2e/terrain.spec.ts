import { expect, test, type Page, type Route } from '@playwright/test';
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

async function greyTerrain(page: Page) {
  const image = await loadImage(await page.locator('.maplibregl-canvas').screenshot());
  const surface = createCanvas(image.width, image.height), context = surface.getContext('2d');
  context.drawImage(image, 0, 0);
  const brightness: number[] = [];
  // Ignore coloured scientific/point/ski symbols and the surrounding controls.
  for (let y = .25; y < .65; y += .02) for (let x = .15; x < .85; x += .02) {
    const [r, g, b, a] = context.getImageData(Math.floor(x * image.width), Math.floor(y * image.height), 1, 1).data;
    if (a && Math.max(r, g, b) - Math.min(r, g, b) <= 3) brightness.push((r + g + b) / 3);
  }
  brightness.sort((a, b) => a - b);
  const percentile = (p: number) => brightness[Math.floor((brightness.length - 1) * p)] ?? 0;
  return { samples: brightness.length, median: percentile(.5), spread: percentile(.9) - percentile(.1) };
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

test('monochrome terrain keeps snow, overlays and the shared view without imagery requests', async ({ page }, info) => {
  test.setTimeout(120_000);
  const errors: string[] = [], imageryRequests: string[] = [];
  let terrainTiles = 0, skiRequests = 0;
  page.on('pageerror', error => errors.push(error.message));
  await page.route('https://tiles.mapterhorn.com/tilejson.json', route => route.fulfill({ json: {
    tilejson: '3.0.0', tiles: ['https://tiles.mapterhorn.com/{z}/{x}/{y}.png'], minzoom: 0, maxzoom: 12,
    encoding: 'terrarium', tileSize: 512,
  } }));
  await page.route('https://tiles.mapterhorn.com/**/*.png', route => { terrainTiles++; return route.fulfill({ contentType: 'image/png', body: demPNG }); });
  await page.route(/^https:\/\/[^/]*(?:arcgisonline\.com|openstreetmap\.org)\//, route => {
    imageryRequests.push(route.request().url());
    return route.fulfill({ contentType: 'image/png', body: basePNG });
  });
  await page.route('**/demo-site/ski.geojson.gz', route => {
    skiRequests++;
    return route.fulfill({ json: {
      type: 'FeatureCollection',
      features: [{ type: 'Feature', properties: { kind: 'lift', name: 'Test chair', liftType: 'chair_lift' },
        geometry: { type: 'LineString', coordinates: [[-116.02, 50.995], [-115.98, 50.995]] } }],
      snowcast: { version: 1, enabled: true, updated_at: '2026-12-11T00:00:00Z', source_updated_at: '2026-12-10T00:00:00Z' },
    } });
  });
  await page.goto('/?site=./demo-site/site.json&basemap=mapterhorn-light&renderer=canvas&ski=1&skiOpacity=1#viewLon=-116&viewLat=51&zoom=12&pitch=45&bearing=15&lon=-116&lat=51&project=western-cordillera');
  await expect(page.locator('.maplibregl-canvas')).toBeVisible();
  await expect(page.locator('.large-value')).toHaveText('269.5mm');
  await expect.poll(async () => Math.min(...await snowCoverage(page))).toBeGreaterThan(.9);
  await page.getByLabel('Terrain tilt').fill('35');
  await expect.poll(() => new URLSearchParams(new URL(page.url()).hash.slice(1)).get('pitch')).toBe('35.00');
  await page.getByRole('button', { name: 'Previous date', exact: true }).click();
  await expect(page.locator('.large-value')).toHaveText('247.1mm');
  const opacity = page.getByLabel(/^Opacity/);
  await opacity.fill('0');
  await expect.poll(async () => {
    const grey = await greyTerrain(page);
    return grey.samples > 400 && grey.spread > 8;
  }, { message: 'Light terrain has visible monochrome relief' }).toBe(true);
  const lightGrey = await greyTerrain(page);
  await opacity.fill('0.7');
  const canvas = await page.locator('.maplibregl-canvas').elementHandle();
  const view = () => {
    const hash = new URLSearchParams(new URL(page.url()).hash.slice(1));
    return {
      camera: ['viewLon', 'viewLat', 'zoom', 'pitch', 'bearing', 'lon', 'lat'].map(key => [key, Number(hash.get(key))]),
      project: hash.get('project'), time: hash.get('time'),
    };
  };
  const before = view(), selectedTime = await page.locator('.selected-time').innerText();
  let checkedDark = false;
  for (const id of ['mapterhorn-dark', 'mapterhorn-light', 'mapterhorn-dark']) {
    await page.getByRole('button', { name: 'Choose map layers', exact: true }).click();
    await page.getByLabel('Basemap', { exact: true }).selectOption(id);
    await expect(page.getByRole('checkbox', { name: 'Ski runs & lifts' })).toBeChecked();
    await expect(page.getByLabel('Ski runs and lifts settings')).toContainText('10 Dec 2026');
    await page.getByRole('button', { name: 'Close map layers', exact: true }).click();
    if (id === 'mapterhorn-dark' && !checkedDark) {
      await opacity.fill('0');
      await expect.poll(async () => {
        const grey = await greyTerrain(page);
        return grey.samples > 400 && grey.spread > 8 && grey.median < lightGrey.median - 50;
      }, { message: 'Dark terrain retains relief and is visibly darker than light terrain' }).toBe(true);
      await opacity.fill('0.7');
      checkedDark = true;
    }
    await expect.poll(async () => Math.min(...await snowCoverage(page))).toBeGreaterThan(.9);
    expect(await canvas!.evaluate(element => element.isConnected)).toBe(true);
    expect(view()).toEqual(before);
    await expect(page.locator('.selected-time')).toHaveText(selectedTime);
    await expect(page.locator('.large-value')).toHaveText('247.1mm');
  }
  expect(skiRequests).toBe(1);
  await page.getByRole('button', { name: 'Share location', exact: true }).click();
  expect(new URL(page.url()).searchParams.get('basemap')).toBe('mapterhorn-dark');
  expect(new URL(page.url()).searchParams.get('ski')).toBe('1');
  expect(view()).toEqual(before);
  await page.screenshot({ path: info.outputPath('terrain-dark-grey.png') });
  await page.reload();
  await expect(page.locator('.maplibregl-canvas')).toBeVisible();
  await expect(page.locator('.large-value')).toHaveText('247.1mm');
  await expect.poll(async () => Math.min(...await snowCoverage(page))).toBeGreaterThan(.9);
  expect(view()).toEqual(before);
  await page.getByRole('button', { name: 'Choose map layers', exact: true }).click();
  await expect(page.getByLabel('Basemap', { exact: true })).toHaveValue('mapterhorn-dark');
  await expect(page.getByRole('checkbox', { name: 'Ski runs & lifts' })).toBeChecked();
  expect(imageryRequests).toEqual([]);
  // Exercise source removal and recreation as well as grey paint changes.
  const restoredCanvas = await page.locator('.maplibregl-canvas').elementHandle();
  for (const id of ['mapterhorn', 'mapterhorn-light', 'mapterhorn']) {
    await page.getByLabel('Basemap', { exact: true }).selectOption(id);
    await page.getByRole('button', { name: 'Close map layers', exact: true }).click();
    await expect.poll(async () => Math.min(...await snowCoverage(page))).toBeGreaterThan(.9);
    expect(await restoredCanvas!.evaluate(element => element.isConnected)).toBe(true);
    expect(view()).toEqual(before);
    await expect(page.locator('.large-value')).toHaveText('247.1mm');
    await page.getByRole('button', { name: 'Choose map layers', exact: true }).click();
  }
  await expect.poll(() => imageryRequests.length).toBeGreaterThan(0);
  await page.getByLabel('Basemap', { exact: true }).selectOption('none');
  await expect(page.locator('.maplibregl-canvas')).toHaveCount(0);
  await expect(page.getByLabel('Interactive snowpack map', { exact: true })).toBeInViewport();
  await expect(page.locator('.large-value')).toHaveText('247.1mm');
  await expect(page.locator('.terrain-error')).toHaveCount(0);
  expect(terrainTiles).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});

test('switching to grey terrain recovers while satellite imagery is still pending', async ({ page }) => {
  test.setTimeout(90_000);
  const errors: string[] = [], pendingImagery: Route[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('https://tiles.mapterhorn.com/tilejson.json', route => route.fulfill({ json: {
    tilejson: '3.0.0', tiles: ['https://tiles.mapterhorn.com/{z}/{x}/{y}.png'], minzoom: 0, maxzoom: 12,
    encoding: 'terrarium', tileSize: 512,
  } }));
  await page.route('https://tiles.mapterhorn.com/**/*.png', route => route.fulfill({ contentType: 'image/png', body: demPNG }));
  // Leave these requests unsettled throughout the recovery assertions.
  await page.route('https://server.arcgisonline.com/**', route => { pendingImagery.push(route); });
  try {
    await page.goto('/?site=./demo-site/site.json&basemap=mapterhorn&renderer=canvas#viewLon=-116&viewLat=51&zoom=12&pitch=45&bearing=15');
    await expect.poll(() => pendingImagery.length).toBeGreaterThan(0);
    await page.getByRole('button', { name: 'Choose map layers', exact: true }).click();
    await page.getByLabel('Basemap', { exact: true }).selectOption('mapterhorn-light');
    await page.getByRole('button', { name: 'Close map layers', exact: true }).click();
    await expect.poll(async () => Math.min(...await snowCoverage(page))).toBeGreaterThan(.9);
    await expect(page.locator('.terrain-error')).toHaveCount(0);
    await expect(page.locator('.map-banner')).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await Promise.allSettled(pendingImagery.map(route => route.abort()));
  }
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
  for (const basemap of ['mapterhorn', 'mapterhorn-light', 'mapterhorn-dark']) test(`${basemap} tilt controls open in Layers and preserve the map when dismissed`, async ({ page }) => {
    page.on('pageerror', error => { throw error; });
    await page.route('https://tiles.mapterhorn.com/tilejson.json', route => route.fulfill({ json: {
      tilejson: '3.0.0', tiles: ['https://tiles.mapterhorn.com/{z}/{x}/{y}.png'], minzoom: 0, maxzoom: 12,
      encoding: 'terrarium', tileSize: 512,
    } }));
    await page.route('https://tiles.mapterhorn.com/**/*.png', route => route.fulfill({ contentType: 'image/png', body: demPNG }));
    await page.route('https://server.arcgisonline.com/**', route => route.fulfill({ contentType: 'image/png', body: basePNG }));
    await page.goto(`/?site=./demo-site/site.json&basemap=${basemap}&renderer=canvas#viewLon=-116&viewLat=51&zoom=12&pitch=45&bearing=15`);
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
