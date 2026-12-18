import { expect, test, type Page } from '@playwright/test';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { writeArrayBuffer } from 'geotiff';

// Keep both providers deterministic; only the explicit gates control latency.
const tile = createCanvas(512, 512), context = tile.getContext('2d');
context.fillStyle = '#d8d3c3'; context.fillRect(0, 0, 512, 512);
const basemapPNG = tile.toBuffer('image/png');
const dem = context.createImageData(512, 512);
for (let y = 0; y < 512; y++) for (let x = 0; x < 512; x++) {
  const height = 32768 + Math.round(1000 + 1800 * Math.exp(-((x - 256) ** 2 + (y - 256) ** 2) / 18000));
  dem.data.set([height >> 8, height % 256, 0, 255], (y * 512 + x) * 4);
}
context.putImageData(dem, 0, 0);
const demPNG = tile.toBuffer('image/png');

function gate() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

async function ready(page: Page) {
  await expect(page.locator('.timeline-heading')).not.toContainText('Preparing');
  await expect(page.locator('.map-banner')).toHaveCount(0);
}

async function flatPixels(page: Page, kind: 'snow' | 'basemap') {
  return page.locator('.ol-layer canvas').evaluateAll((canvases, target) => {
    let count = 0;
    for (const canvas of canvases) {
      const c = canvas as HTMLCanvasElement;
      const pixels = c.getContext('2d')?.getImageData(0, 0, c.width, c.height).data;
      if (!pixels) continue;
      for (let i = 0; i < pixels.length; i += 4) {
        const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2], a = pixels[i + 3];
        if (target === 'snow' ? a > 100 && b > r + 30 && b > g + 15
          : a > 250 && r === 216 && g === 211 && b === 195) count++;
      }
    }
    return count;
  }, kind);
}

async function snowViewportCoverage(page: Page, selector = '.maplibregl-canvas') {
  const image = await loadImage(await page.locator(selector).screenshot());
  const surface = createCanvas(image.width, image.height), ctx = surface.getContext('2d');
  ctx.drawImage(image, 0, 0);
  const coverage = [];
  // Every unobstructed quadrant must draw, not just the first completed tile.
  for (const [left, top] of [[.15, .25], [.5, .25], [.15, .45], [.5, .45]]) {
    let snow = 0, count = 0;
    for (let y = top; y < top + .2; y += .02) for (let x = left; x < left + .35; x += .02) {
      const [r, g, b] = ctx.getImageData(Math.floor(x * image.width), Math.floor(y * image.height), 1, 1).data;
      if (b > r + 30 && b > g + 15) snow++;
      count++;
    }
    coverage.push(snow / count);
  }
  return Math.min(...coverage);
}

async function captureTerrain(page: Page) {
  await page.route('**/src/lib/terrainMap.ts*', async route => {
    const response = await route.fetch();
    const body = await response.text();
    await route.fulfill({ response, body: `${body}
const originalExtent = TerrainMap.prototype.extent;
TerrainMap.prototype.extent = function() {
  window.__pendingTerrain = this; return originalExtent.call(this);
};` });
  });
}

async function wheelTerrain(page: Page, delta: number, duringZoom = () => {}) {
  const before = await page.evaluate(() => (window as any).__pendingTerrain.map.getZoom());
  await page.mouse.wheel(0, delta);
  await expect.poll(() => page.evaluate(({ before, delta }) => {
    const zoom = (window as any).__pendingTerrain.map.getZoom();
    return delta < 0 ? zoom > before : zoom < before;
  }, { before, delta })).toBe(true);
  duringZoom();
  await expect.poll(() => page.evaluate(() => (window as any).__pendingTerrain.map.isMoving())).toBe(false);
}

async function terrainBufferCoverage(page: Page) {
  // Read the rendered buffer before swap, excluding HTML controls over a small
  // viewport. A single read avoids repeated GPU synchronization per sample.
  return page.evaluate(() => new Promise<number>(resolve => {
    const map = (window as any).__pendingTerrain.map;
    map.once('render', () => {
      const canvas = map.getCanvas() as HTMLCanvasElement;
      const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
      if (!gl) { resolve(0); return; }
      const pixels = new Uint8Array(canvas.width * canvas.height * 4);
      gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      const coverage = [];
      for (const [left, top] of [[.15, .25], [.5, .25], [.15, .45], [.5, .45]]) {
        let snow = 0, count = 0;
        for (let y = top; y < top + .2; y += .02) for (let x = left; x < left + .35; x += .02) {
          const index = ((canvas.height - 1 - Math.floor(y * canvas.height)) * canvas.width + Math.floor(x * canvas.width)) * 4;
          const [r, g, b] = pixels.slice(index, index + 3);
          if (b > r + 30 && b > g + 15) snow++;
          count++;
        }
        coverage.push(snow / count);
      }
      resolve(Math.min(...coverage));
    });
    map.triggerRepaint();
  }));
}

test.beforeEach(({ page }) => page.on('pageerror', error => { throw error; }));

test('cold 2D startup requests the basemap before the catalogue and renders snow before basemap tiles finish', async ({ page }) => {
  const catalogue = gate(), basemap = gate();
  let catalogueRequests = 0, basemapRequests = 0;
  await page.route('**/demo-site/site.json', async route => {
    catalogueRequests++;
    await catalogue.promise;
    await route.continue();
  });
  await page.route('https://server.arcgisonline.com/**', async route => {
    basemapRequests++;
    await basemap.promise;
    await route.fulfill({ contentType: 'image/png', body: basemapPNG });
  });
  try {
    // No shared camera: the basemap must not need model bounds to begin.
    await page.goto('/?site=./demo-site/site.json&basemap=terrain&renderer=canvas', { waitUntil: 'domcontentloaded' });
    await expect.poll(() => catalogueRequests).toBeGreaterThan(0);
    await expect.poll(() => basemapRequests, { message: 'Basemap requests start while the catalogue is still pending' }).toBeGreaterThan(0);
    await expect(page.locator('.map-message')).toContainText('Loading simulation catalogue');
    expect(new URL(page.url()).hash).not.toContain('viewLon=');
    catalogue.release();
    await ready(page);
    await expect.poll(() => flatPixels(page, 'snow'), { message: 'Snow is visible while every basemap tile remains pending' }).toBeGreaterThan(1000);
  } finally {
    catalogue.release(); basemap.release();
  }
});

test('the 2D basemap renders while model COG requests are still pending', async ({ page }) => {
  const model = gate();
  let cogRequests = 0;
  await page.route('**/cogs/swe/*.tif', async route => {
    cogRequests++;
    await model.promise;
    await route.continue();
  });
  await page.route('https://server.arcgisonline.com/**', route => route.fulfill({ contentType: 'image/png', body: basemapPNG }));
  try {
    await page.goto('/?site=./demo-site/site.json&basemap=terrain&renderer=canvas', { waitUntil: 'domcontentloaded' });
    await expect.poll(() => cogRequests).toBeGreaterThan(0);
    await expect(page.locator('.map-banner')).toContainText('Loading');
    await expect.poll(() => flatPixels(page, 'basemap'), { message: 'Basemap pixels draw before any model raster response' }).toBeGreaterThan(1000);
    model.release();
    await ready(page);
    await expect.poll(() => flatPixels(page, 'snow')).toBeGreaterThan(1000);
  } finally {
    model.release();
  }
});

test('zooming before the catalogue arrives preserves the chosen camera', async ({ page }) => {
  const catalogue = gate();
  let imageryRequests = 0;
  await page.route('**/demo-site/site.json', async route => {
    await catalogue.promise;
    await route.continue();
  });
  await page.route('https://server.arcgisonline.com/**', route => {
    imageryRequests++;
    return route.fulfill({ contentType: 'image/png', body: basemapPNG });
  });
  const camera = () => {
    const hash = new URLSearchParams(new URL(page.url()).hash.slice(1));
    return ['viewLon', 'viewLat', 'zoom'].map(key => hash.get(key));
  };
  try {
    await page.goto('/?site=./demo-site/site.json&basemap=terrain&renderer=canvas', { waitUntil: 'domcontentloaded' });
    await expect.poll(() => imageryRequests).toBeGreaterThan(0);
    expect(camera()).toEqual([null, null, null]);
    await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
    await expect.poll(() => camera().every(value => value !== null), {
      timeout: 5_000, message: 'An explicit zoom commits the chosen view before the catalogue arrives',
    }).toBe(true);
    const chosen = camera();
    catalogue.release();
    await ready(page);
    expect(camera()).toEqual(chosen);
  } finally {
    catalogue.release();
  }
});

test('3D snow renders while satellite basemap imagery remains pending and survives its arrival', async ({ page }) => {
  test.setTimeout(120_000);
  const imagery = gate();
  let imageryRequests = 0, imageryResponses = 0;
  await page.route('https://tiles.mapterhorn.com/tilejson.json', route => route.fulfill({ json: {
    tilejson: '3.0.0', tiles: ['https://tiles.mapterhorn.com/{z}/{x}/{y}.png'], minzoom: 0, maxzoom: 12,
    encoding: 'terrarium', tileSize: 512,
  } }));
  await page.route('https://tiles.mapterhorn.com/**/*.png', route => route.fulfill({ contentType: 'image/png', body: demPNG }));
  await page.route('https://server.arcgisonline.com/**', async route => {
    imageryRequests++;
    await imagery.promise;
    await route.fulfill({ contentType: 'image/png', body: basemapPNG });
    imageryResponses++;
  });
  try {
    await page.goto('/?site=./demo-site/site.json&basemap=mapterhorn#viewLon=-116&viewLat=51&zoom=12&pitch=45&bearing=15', { waitUntil: 'domcontentloaded' });
    await expect.poll(() => imageryRequests).toBeGreaterThan(0);
    await ready(page);
    await expect.poll(() => snowViewportCoverage(page), {
      timeout: 60_000, message: 'Every snow quadrant renders before satellite imagery is released',
    }).toBeGreaterThan(.9);
    expect(imageryResponses).toBe(0);
    imagery.release();
    await expect.poll(() => imageryResponses).toBeGreaterThan(0);
    await expect.poll(() => snowViewportCoverage(page)).toBeGreaterThan(.9);
    await expect(page.locator('.terrain-error')).toHaveCount(0);
  } finally {
    imagery.release();
  }
});

for (const view of [
  { name: '2D Canvas', basemap: 'terrain', renderer: 'canvas', terrain: false },
  { name: '2D WebGL', basemap: 'terrain', renderer: 'webgl', terrain: false },
  { name: '3D terrain', basemap: 'mapterhorn', renderer: 'canvas', terrain: true },
]) test(`zooming during startup preserves ${view.name} snow while the basemap is pending`, async ({ page }) => {
  test.setTimeout(120_000);
  const imagery = gate(), model = gate();
  let imageryRequests = 0, imageryResponses = 0, modelRequests = 0;
  await page.route('https://tiles.mapterhorn.com/tilejson.json', route => route.fulfill({ json: {
    tilejson: '3.0.0', tiles: ['https://tiles.mapterhorn.com/{z}/{x}/{y}.png'], minzoom: 0, maxzoom: 12,
    encoding: 'terrarium', tileSize: 512,
  } }));
  await page.route('https://tiles.mapterhorn.com/**/*.png', route => route.fulfill({ contentType: 'image/png', body: demPNG }));
  await page.route('https://server.arcgisonline.com/**', async route => {
    imageryRequests++;
    await imagery.promise;
    await route.fulfill({ contentType: 'image/png', body: basemapPNG });
    imageryResponses++;
  });
  await page.route('**/cogs/swe/*.tif', async route => {
    modelRequests++;
    await model.promise;
    await route.continue();
  });
  try {
    await page.goto(`/?site=./demo-site/site.json&basemap=${view.basemap}&renderer=${view.renderer}#viewLon=-116&viewLat=51&zoom=10&pitch=45&bearing=15`, { waitUntil: 'domcontentloaded' });
    await expect.poll(() => imageryRequests).toBeGreaterThan(0);
    await expect.poll(() => modelRequests).toBeGreaterThan(0);
    if (view.terrain) await expect(page.locator('.maplibregl-canvas')).toBeVisible();
    await expect(page.locator('.map-banner')).toContainText('Loading');
    for (const zoom of [11, 12]) {
      await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
      await expect.poll(() => Number(new URLSearchParams(new URL(page.url()).hash.slice(1)).get('zoom'))).toBe(zoom);
    }
    // Neither a changed view nor an unfinished basemap may declare this frame
    // ready before its COGs arrive, or strand it on the obsolete viewport.
    await expect(page.locator('.map-banner')).toContainText('Loading');
    expect(imageryResponses).toBe(0);
    model.release();
    await ready(page);
    const selector = view.terrain ? '.maplibregl-canvas' : '.map-workspace';
    await expect.poll(() => snowViewportCoverage(page, selector), {
      timeout: 60_000, message: 'Snow covers the zoomed viewport before basemap imagery completes',
    }).toBeGreaterThan(.9);
    expect(imageryResponses).toBe(0);
    imagery.release();
    await expect.poll(() => imageryResponses).toBeGreaterThan(0);
    await expect.poll(() => snowViewportCoverage(page, selector)).toBeGreaterThan(.9);
    await expect(page.locator('.terrain-error')).toHaveCount(0);
  } finally {
    model.release(); imagery.release();
  }
});

for (const basemap of ['mapterhorn-light', 'mapterhorn']) {
  test(`${basemap} keeps snow across wheel zooms while terrain metadata and tiles arrive late`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 960, height: 640 });
    await page.mouse.move(320, 300);
    await captureTerrain(page);
    const metadata = gate(), elevation = gate(), model = gate();
    let metadataRequests = 0, elevationRequests = 0, modelRequests = 0, modelResponses = 0;
    page.on('response', response => {
      if (response.url().includes('/cogs/swe/') && response.ok()) modelResponses++;
    });
    await page.route('https://tiles.mapterhorn.com/tilejson.json', async route => {
      metadataRequests++;
      await metadata.promise;
      await route.fulfill({ json: {
        tilejson: '3.0.0', tiles: ['https://tiles.mapterhorn.com/{z}/{x}/{y}.png'], minzoom: 0, maxzoom: 12,
        encoding: 'terrarium', tileSize: 512,
      } });
    });
    await page.route('https://tiles.mapterhorn.com/**/*.png', async route => {
      elevationRequests++;
      await elevation.promise;
      await route.fulfill({ contentType: 'image/png', body: demPNG });
    });
    await page.route('https://server.arcgisonline.com/**', route => route.fulfill({ contentType: 'image/png', body: basemapPNG }));
    await page.route('**/cogs/swe/*.tif', async route => {
      modelRequests++;
      await model.promise;
      await route.continue();
    });
    try {
      await page.goto(`/?site=./demo-site/site.json&basemap=${basemap}#viewLon=-116&viewLat=51&zoom=10&pitch=45&bearing=15`, { waitUntil: 'domcontentloaded' });
      await expect.poll(() => metadataRequests).toBeGreaterThan(0);
      await expect.poll(() => modelRequests).toBeGreaterThan(0);
      await expect.poll(() => page.evaluate(() => !!(window as any).__pendingTerrain)).toBe(true);
      await wheelTerrain(page, -300);
      metadata.release();
      await expect.poll(() => elevationRequests).toBeGreaterThan(0);
      await wheelTerrain(page, -300);
      model.release();
      await expect.poll(() => modelResponses).toBeGreaterThan(0);
      // Let elevation alter the terrain footprint during another camera move.
      await wheelTerrain(page, -300, elevation.release);
      await ready(page);
      await expect.poll(() => terrainBufferCoverage(page), {
        timeout: 60_000, message: 'Snow covers the final view after delayed terrain arrives during zoom',
      }).toBeGreaterThan(.9);
      await wheelTerrain(page, 300);
      await expect.poll(() => terrainBufferCoverage(page)).toBeGreaterThan(.9);
      await expect(page.locator('.terrain-error')).toHaveCount(0);
    } finally {
      metadata.release(); elevation.release(); model.release();
    }
  });
}

test('grey terrain keeps an in-flight raster through wheel zoom and local colour changes', async ({ page }) => {
  test.setTimeout(120_000);
  await captureTerrain(page);
  // The ordinary compressed demo fits inside the 64 KiB metadata prefix.
  // This matching uncompressed raster makes pixel reads independently pending.
  const raster = Buffer.from(writeArrayBuffer(new Float32Array(256 * 256).fill(275), {
    width: 256, height: 256, ModelPixelScale: [15 / 256, 12 / 256, 0],
    ModelTiepoint: [0, 0, 0, -125, 60, 0], GeographicTypeGeoKey: 4326, GDAL_NODATA: '-9999',
  }));
  const payload = gate(), statistics = gate();
  let metadataRequests = 0, payloadRequests = 0;
  // Tag only display reads. Viewport statistics still use their real reader
  // and must finish while the display's raster payload remains held.
  await page.route('**/src/lib/rasterRequests.ts*', async route => {
    const response = await route.fetch();
    const body = await response.text();
    await route.fulfill({ response, body: `${body}
const originalLoad = RasterRequests.prototype.load;
RasterRequests.prototype.load = function(url, headers, signal) {
  const tagged = new Headers(headers); tagged.set('x-snowcast-test-model', '1');
  return originalLoad.call(this, url, tagged, signal);
};` });
  });
  await page.route('**/western-cordillera/catalog.json', async route => {
    const response = await route.fetch();
    const catalogue = await response.json();
    const swe = catalogue.variables.find((variable: { id: string }) => variable.id === 'swe');
    swe.range = [0, 1000];
    for (const asset of swe.assets) asset.bytes = raster.byteLength;
    await route.fulfill({ response, json: catalogue });
  });
  await page.route('**/cogs/swe/*.tif', async route => {
    const request = route.request(), range = request.headers().range?.match(/^bytes=(\d+)-(\d+)$/);
    if (!range) throw new Error('Raster reads must use byte ranges');
    const start = Number(range[1]), end = Math.min(Number(range[2]), raster.byteLength - 1);
    if (request.headers()['x-snowcast-test-model']) {
      if (start === 0 && Number(range[2]) === 65535) metadataRequests++;
      else if (end >= 65536) { payloadRequests++; await payload.promise; }
    } else if (end >= 65536) await statistics.promise;
    await route.fulfill({ status: 206, contentType: 'image/tiff', headers: {
      'Content-Range': `bytes ${start}-${end}/${raster.byteLength}`,
      'Content-Length': String(end - start + 1),
    }, body: raster.subarray(start, end + 1) });
  });
  await page.route('https://tiles.mapterhorn.com/tilejson.json', route => route.fulfill({ json: {
    tilejson: '3.0.0', tiles: ['https://tiles.mapterhorn.com/{z}/{x}/{y}.png'], minzoom: 0, maxzoom: 12,
    encoding: 'terrarium', tileSize: 512,
  } }));
  await page.route('https://tiles.mapterhorn.com/**/*.png', route => route.fulfill({ contentType: 'image/png', body: demPNG }));
  try {
    await page.goto('/?catalog=./demo-site/data/western-cordillera/catalog.json&basemap=mapterhorn-light&scale=local#viewLon=-116&viewLat=51&zoom=10&pitch=45&bearing=15', { waitUntil: 'domcontentloaded' });
    await expect.poll(() => payloadRequests).toBeGreaterThan(0);
    expect(metadataRequests).toBe(1);
    await expect.poll(() => page.evaluate(() => !!(window as any).__pendingTerrain)).toBe(true);
    const previousZoom = await page.evaluate(() => (window as any).__pendingTerrain.map.getZoom());
    const canvas = (await page.locator('.maplibregl-canvas').boundingBox())!;
    await page.mouse.move(canvas.x + canvas.width / 2, canvas.y + canvas.height * .45);
    await page.mouse.wheel(0, -800);
    await expect.poll(() => page.evaluate(() => (window as any).__pendingTerrain.map.getZoom())).toBeGreaterThan(previousZoom);
    await expect.poll(() => page.evaluate(() => (window as any).__pendingTerrain.map.isMoving())).toBe(false);
    statistics.release();
    await expect(page.getByTestId('local-scale-status')).toHaveText('Local scale · fixed across dates');
    await expect(page.locator('.legend-labels')).toContainText('400+');
    await expect(page.locator('.map-banner')).toContainText('Loading');
    expect(metadataRequests, 'Restyling the same pending raster must preserve its source and metadata').toBe(1);
    payload.release();
    await ready(page);
    await expect.poll(() => terrainBufferCoverage(page), { timeout: 60_000 }).toBeGreaterThan(.9);
    await expect(page.locator('.terrain-error')).toHaveCount(0);
  } finally {
    statistics.release(); payload.release();
  }
});
