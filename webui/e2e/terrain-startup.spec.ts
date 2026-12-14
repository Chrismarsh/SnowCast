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

async function geographicSnowCoverage(page: Page, region: Region) {
  return page.evaluate(async bounds => {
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
        const samples = [];
        for (const x of [.35, .55, .75]) for (const y of [.2, .4, .6, .8]) {
          const coordinate = [west + (east - west) * x, south + (north - south) * y];
          const p = map.project(coordinate), pixel = new Uint8Array(4);
          const px = Math.floor(p.x * canvas.width / canvas.clientWidth);
          const py = canvas.height - 1 - Math.floor(p.y * canvas.height / canvas.clientHeight);
          if (px >= 0 && py >= 0 && px < canvas.width && py < canvas.height)
            gl.readPixels(px, py, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
          const flat = terrain.pixel(coordinate), composite = terrain.canvas.getContext('2d');
          const rgba = composite?.getImageData(Math.floor(flat[0]), Math.floor(flat[1]), 1, 1).data;
          samples.push({ coordinate, pixel: [...pixel], composite: rgba ? [...rgba] : [], screen: [p.x, p.y] });
        }
        (window as any).__startupSamples = {
          samples, view: terrain.viewState(),
          coordinates: map.getSource('snowcast')?.coordinates,
          flatSize: terrain.flat.getSize(), flatExtent: terrain.flat.getView().calculateExtent(terrain.flat.getSize()),
          compositeSize: [terrain.canvas.width, terrain.canvas.height],
        };
        resolve(samples.filter(({ pixel: [r, , b] }) => b > r + 3).length / samples.length);
      });
      map.triggerRepaint();
    });
  }, regions[region]);
}

test('cold regional terrain load and uncached reload draw every project as COGs arrive', async ({ page }, info) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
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
      await expect.poll(() => geographicSnowCoverage(page, region), { message: `${region} remains complete after the other project arrives` }).toBeGreaterThan(.9);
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
    })));
    const path = info.outputPath('geographic-samples.json');
    await writeFile(path, samples);
    await info.attach('geographic-samples', { path, contentType: 'application/json' });
    throw error;
  } finally {
    gates['western-cordillera'].release(); gates.tvc.release();
  }
});
