import { expect, test, type Page } from '@playwright/test';
import { createCanvas } from '@napi-rs/canvas';
import { writeFile } from 'node:fs/promises';

// Flat terrain keeps projected geographic sample positions exact. The source
// still uses MapLibre's terrain tiles and draped-texture cache.
const dem = createCanvas(512, 512), context = dem.getContext('2d');
context.fillStyle = 'rgb(128, 0, 0)'; context.fillRect(0, 0, 512, 512);
const demPNG = dem.toBuffer('image/png');
const regions = {
  'western-cordillera': [-125, 48, -110, 60],
  tvc: [-135, 67, -130, 70],
} as const;
type Region = keyof typeof regions;
test.use({ viewport: { width: 1440, height: 1000 } });

function gate() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

async function expectConsistentFlatViewport(page: Page) {
  await expect.poll(() => page.evaluate(() => {
    const flat = (window as any).__startupTerrain?.flat;
    if (!flat) return Infinity;
    const view = flat.getView(), actual = view.calculateExtent(), rendered = view.calculateExtent(flat.getSize());
    (window as any).__startupViewport = { actual, rendered, size: flat.getSize(), resolution: view.getResolution() };
    return Math.max(...actual.map((value: number, i: number) => Math.abs(value - rendered[i]))) / view.getResolution();
  }), { message: 'The OpenLayers view and rendered texture use the same viewport size' }).toBeLessThan(1);
}

async function geographicSnowCoverage(page: Page, region: Region, visibleOnly = false) {
  return page.evaluate(async ({ bounds, visibleOnly }) => {
    const terrain = (window as any).__startupTerrain, map = terrain?.map;
    if (!map) return 0;
    return new Promise<number>(resolve => {
      // Reading in the render callback captures the actual drawn WebGL buffer
      // before it is discarded. It also excludes HTML controls over the map.
      map.once('render', () => {
        const canvas = map.getCanvas() as HTMLCanvasElement;
        const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
        if (!gl) { resolve(0); return; }
        const [west, south, east, north] = bounds;
        const points = [];
        for (const x of [.35, .55, .75]) for (const y of [.2, .4, .6, .8]) {
          const coordinate = [west + (east - west) * x, south + (north - south) * y];
          const p = map.project(coordinate);
          const px = Math.floor(p.x * canvas.width / canvas.clientWidth);
          const py = canvas.height - 1 - Math.floor(p.y * canvas.height / canvas.clientHeight);
          if (visibleOnly && (px < 0 || py < 0 || px >= canvas.width || py >= canvas.height)) continue;
          points.push({ coordinate, px, py, screen: [p.x, p.y] });
        }
        const visible = points.filter(({ px, py }) => px >= 0 && py >= 0 && px < canvas.width && py < canvas.height);
        const left = Math.min(...visible.map(p => p.px)), bottom = Math.min(...visible.map(p => p.py));
        const width = visible.length ? Math.max(...visible.map(p => p.px)) - left + 1 : 0;
        const height = visible.length ? Math.max(...visible.map(p => p.py)) - bottom + 1 : 0;
        const pixels = new Uint8Array(width * height * 4);
        // A single bounded read avoids one GPU/CPU synchronization per sample.
        if (visible.length) gl.readPixels(left, bottom, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        const samples = points.map(({ coordinate, px, py, screen }) => {
          const pixel = px >= 0 && py >= 0 && px < canvas.width && py < canvas.height
            ? [...pixels.slice(((py - bottom) * width + px - left) * 4, ((py - bottom) * width + px - left) * 4 + 4)]
            : [0, 0, 0, 0];
          const flat = terrain.pixel(coordinate), composite = terrain.canvas.getContext('2d');
          const rgba = composite?.getImageData(Math.floor(flat[0]), Math.floor(flat[1]), 1, 1).data;
          return { coordinate, pixel, composite: rgba ? [...rgba] : [], screen };
        });
        (window as any).__startupSamples = {
          samples, view: terrain.viewState(),
          coordinates: map.getSource('snowcast')?.coordinates,
          mapBounds: map.getBounds().toArray(),
          flatSize: terrain.flat.getSize(), flatExtent: terrain.flat.getView().calculateExtent(terrain.flat.getSize()),
          flatCenter: terrain.flat.getView().getCenter(), flatResolution: terrain.flat.getView().getResolution(),
          viewport: { client: [canvas.clientWidth, canvas.clientHeight], intrinsic: [canvas.width, canvas.height] },
          compositeSize: [terrain.canvas.width, terrain.canvas.height],
        };
        resolve(samples.length >= 6 ? samples.filter(({ pixel: [r, , b] }) => b > r + 3).length / samples.length : 0);
      });
      map.triggerRepaint();
    });
  }, { bounds: regions[region], visibleOnly });
}

async function mockTerrain(page: Page) {
  // Capture the map only inside this test. Production does not expose a global
  // renderer or need a special testing mode.
  await page.route('**/src/lib/terrainMap.ts*', async route => {
    const response = await route.fetch();
    const body = await response.text();
    await route.fulfill({ response, body: `${body}\nconst originalExtent = TerrainMap.prototype.extent;\nTerrainMap.prototype.extent = function() { window.__startupTerrain = this; return originalExtent.call(this); };` });
  });
  await page.route('https://tiles.mapterhorn.com/tilejson.json', route => route.fulfill({ json: {
    tilejson: '3.0.0', tiles: ['https://tiles.mapterhorn.com/{z}/{x}/{y}.png'], minzoom: 0, maxzoom: 12,
    encoding: 'terrarium', tileSize: 512,
  } }));
  await page.route('https://tiles.mapterhorn.com/**/*.png', route => route.fulfill({ contentType: 'image/png', body: demPNG }));
}

test('cold regional terrain load and uncached reload draw every project as COGs arrive', async ({ page }, info) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await mockTerrain(page);
  const requests = { 'western-cordillera': 0, tvc: 0 };
  let gates = { 'western-cordillera': gate(), tvc: gate() };
  for (const region of Object.keys(regions) as Region[]) {
    await page.route(`**/data/${region}/cogs/swe/*.tif`, async route => {
      requests[region]++;
      await gates[region].promise;
      await route.continue();
    });
  }
  const drawBoth = async (first: Region, second: Region) => {
    await expect(page.locator('.maplibregl-canvas')).toBeVisible();
    await expect.poll(() => requests[first] > 0 && requests[second] > 0).toBe(true);
    const firstResponse = page.waitForResponse(response => response.url().includes(`/data/${first}/cogs/swe/`) && response.status() < 400);
    gates[first].release();
    await (await firstResponse).finished();
    gates[second].release();
    await expect(page.locator('.map-banner')).toHaveCount(0);
    await expectConsistentFlatViewport(page);
    await expect.poll(() => page.evaluate(() => {
      const terrain = (window as any).__startupTerrain;
      const coordinates = terrain?.map.getSource('snowcast')?.coordinates;
      if (!coordinates) return false;
      const extent = terrain.flat.getView().calculateExtent(terrain.flat.getSize());
      const expectedSpan = (extent[2] - extent[0]) / (2 * Math.PI * 6378137) * 360;
      const west = coordinates[0][0], east = coordinates[1][0];
      (window as any).__startupCoordinates = { coordinates, extent, expectedSpan };
      // The pitched regional view extends west of the antimeridian. Folding
      // that corner into +180 reverses/compresses the scientific image quad.
      return west < -180 && west < east && Math.abs((east - west) - expectedSpan) < 1e-7;
    }), { message: 'The wide terrain image keeps its unwrapped Mercator footprint' }).toBe(true);
    for (const region of Object.keys(regions) as Region[]) {
      await expect.poll(() => geographicSnowCoverage(page, region), { timeout: 60_000,
        message: `${region} remains complete after the other project arrives` }).toBeGreaterThan(.9);
    }
    await expect(page.locator('.terrain-error')).toHaveCount(0);
  };
  try {
    // No shared camera: exercise the asynchronous initial all-projects fit.
    await page.goto('/?site=./demo-site/site.json&basemap=mapterhorn-dark');
    await expect.poll(() => page.evaluate(() => {
      const map = (window as any).__startupTerrain?.map;
      if (!map) return false;
      const canvas = map.getCanvas();
      return [[-117.5, 54], [-132.5, 68.5]].every(coordinate => {
        const p = map.project(coordinate);
        return p.x > 0 && p.y > 0 && p.x < canvas.clientWidth && p.y < canvas.clientHeight;
      });
    }), { message: 'Automatic initial fit includes both project centres' }).toBe(true);
    // Deliberately cross -180 rather than depending on the particular camera
    // chosen by automatic fitting. The shared reload must retain this view.
    await page.evaluate(() => (window as any).__startupTerrain.map.jumpTo({ center: [-140, 59], zoom: 3, pitch: 50, bearing: 0 }));
    await drawBoth('western-cordillera', 'tvc');
    await page.getByRole('button', { name: 'Share map', exact: true }).click();
    const sharedView = new URL(page.url()).hash;
    expect(sharedView).toContain('zoom=');
    await page.screenshot({ path: info.outputPath('terrain-regional-startup.png') });
    gates = { 'western-cordillera': gate(), tvc: gate() };
    requests['western-cordillera'] = 0; requests.tvc = 0;
    // Routing disables the browser cache, so reload refetches both projects.
    // Reverse completion order to ensure the final canvas is not whichever
    // project happened to render first.
    await page.reload();
    await drawBoth('tvc', 'western-cordillera');
    expect(new URL(page.url()).hash).toBe(sharedView);
    expect(errors).toEqual([]);
  } catch (error) {
    const samples = JSON.stringify(await page.evaluate(() => ({
      samples: (window as any).__startupSamples, coordinates: (window as any).__startupCoordinates,
      viewport: (window as any).__startupViewport,
    })));
    const path = info.outputPath('geographic-samples.json');
    await writeFile(path, samples);
    await info.attach('geographic-samples', { path, contentType: 'application/json' });
    throw error;
  } finally {
    gates['western-cordillera'].release(); gates.tvc.release();
  }
});

test.describe('wide desktop terrain', () => {
  test.use({ viewport: { width: 2048, height: 1317 } });
  test('the reported 60 degree SWE view remains complete after an uncached reload', async ({ page }, info) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await mockTerrain(page);
    // User's reported camera, with the fixture site/date replacing production.
    await page.goto('/?site=./demo-site/site.json&basemap=mapterhorn-dark&ski=0#viewLon=-118.525296&viewLat=53.589888&zoom=6.0678&variable=swe&pitch=60.00&bearing=0.00');
    try {
      for (let load = 0; load < 2; load++) {
        await expect(page.locator('.maplibregl-canvas')).toBeVisible();
        await expect(page.locator('.map-banner')).toHaveCount(0);
        await expectConsistentFlatViewport(page);
        const camera = await page.evaluate(() => (window as any).__startupTerrain.viewState());
        for (const [key, value] of Object.entries({ lon: -118.525296, lat: 53.589888, zoom: 6.0678, pitch: 60, bearing: 0 })) {
          expect(camera[key], `Reported camera ${key} on load ${load + 1}`).toBeCloseTo(value, 4);
        }
        await expect.poll(() => geographicSnowCoverage(page, 'western-cordillera', true), {
          // Software WebGL in CI can take over 20 s to finish a large frame
          // and read it back, even when all geographic samples are correct.
          timeout: 60_000,
          message: `Visible Western Cordillera SWE is complete on ${load ? 'reload' : 'cold startup'}`,
        }).toBeGreaterThan(.9);
        await expect(page.locator('.terrain-error')).toHaveCount(0);
        if (load === 0) await page.reload();
      }
      expect(errors).toEqual([]);
    } catch (error) {
      const path = info.outputPath('reported-view-samples.json');
      await writeFile(path, JSON.stringify(await page.evaluate(() => (window as any).__startupSamples)) || '{}');
      await info.attach('reported-view-samples', { path, contentType: 'application/json' });
      throw error;
    }
  });
});
