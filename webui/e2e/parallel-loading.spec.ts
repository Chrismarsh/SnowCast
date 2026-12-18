import { expect, test, type Page } from '@playwright/test';
import { createCanvas, loadImage } from '@napi-rs/canvas';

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

async function terrainSnowCoverage(page: Page) {
  const image = await loadImage(await page.locator('.maplibregl-canvas').screenshot());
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
    await expect.poll(() => terrainSnowCoverage(page), {
      timeout: 60_000, message: 'Every snow quadrant renders before satellite imagery is released',
    }).toBeGreaterThan(.9);
    expect(imageryResponses).toBe(0);
    imagery.release();
    await expect.poll(() => imageryResponses).toBeGreaterThan(0);
    await expect.poll(() => terrainSnowCoverage(page)).toBeGreaterThan(.9);
    await expect(page.locator('.terrain-error')).toHaveCount(0);
  } finally {
    imagery.release();
  }
});
