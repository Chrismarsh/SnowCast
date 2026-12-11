import { expect, it, vi } from 'vitest';
import type { GeoTIFF } from 'geotiff';
import type { Asset } from './types';
import { viewportWindow, readViewport } from './viewportRaster';
const asset: Asset = { id: 'depth', href: '/depth.tif', datetime: '', projection: 'EPSG:4326', bounds: [0, 0, 4, 4],
  transform: [1, 0, 0, 0, -1, 4], shape: [4, 4], nodata: -9999, scale: .1, offset: -.2 };
function image(width: number, height: number, values?: number[], mask = false) {
  return { getWidth: () => width, getHeight: () => height, getFileDirectory: () => ({ loadValue: async () => mask ? 4 : 0 }),
    readRasters: vi.fn(async ({ window }: { window: number[] }) => values ? Float32Array.from(values) : new Float32Array((window[2] - window[0]) * (window[3] - window[1])).fill(1)) };
}
const file = (images: ReturnType<typeof image>[]) => async () => ({ getImageCount: async () => images.length, getImage: async (i: number) => images[i] }) as unknown as GeoTIFF;
it('clips the requested view to the native grid and returns nothing outside the domain', () => {
  expect(viewportWindow(asset, [1, 1, 3, 3], 4, 4)).toEqual([1, 1, 3, 3]);
  expect(viewportWindow(asset, [-5, -5, 5, 5], 4, 4)).toEqual([0, 0, 4, 4]);
  expect(viewportWindow(asset, [5, 5, 6, 6], 4, 4)).toBeUndefined();
  expect(viewportWindow(asset, [1, 1, 3, 3], 2, 2)).toEqual([0, 0, 2, 2]);
  expect(() => viewportWindow({ ...asset, transform: [0, 0, 0, 0, 0, 0] }, asset.bounds, 4, 4)).toThrow('Invalid raster');
});
it('samples only the viewport, excludes masks/nodata and converts physical scale/offset before filtering zero', async () => {
  const raster = image(4, 4, [-9999, NaN, 0, -1, 2, 3, 40000, 5, ...Array(8).fill(2)]);
  const mask = image(4, 4, [1, 1, 1, 1, 1, 1, 0, 1, ...Array(8).fill(1)], true);
  const values = await readViewport(asset, asset.bounds, new AbortController().signal, file([raster, mask]));
  expect(values).toHaveLength(2); expect(values[0]).toBeCloseTo(.1); expect(values[1]).toBeCloseTo(.3);
  expect(raster.readRasters.mock.calls[0][0].window).toEqual([0, 0, 4, 4]);
});
it('selects a bounded overview and caps the number of samples without reading the full-resolution domain', async () => {
  const raster = image(2048, 2048), overview = image(256, 256);
  const values = await readViewport({ ...asset, shape: [2048, 2048], transform: [4 / 2048, 0, 0, 0, -4 / 2048, 4], scale: 1, offset: 0 },
    asset.bounds, new AbortController().signal, file([raster, overview]));
  expect(raster.readRasters).not.toHaveBeenCalled(); expect(overview.readRasters).toHaveBeenCalledOnce();
  expect(values).toHaveLength(128 * 128);
});
it('fails safely for missing overviews, missing overview masks, read errors or cancellation', async () => {
  const big = { ...asset, shape: [2048, 2048], transform: [4 / 2048, 0, 0, 0, -4 / 2048, 4] };
  const raster = image(2048, 2048), overview = image(256, 256), mask = image(2048, 2048, undefined, true);
  await expect(readViewport(big, big.bounds, new AbortController().signal, file([raster]))).rejects.toThrow('bounded');
  await expect(readViewport(big, big.bounds, new AbortController().signal, file([raster, overview, mask]))).rejects.toThrow('mask');
  const controller = new AbortController(); controller.abort();
  await expect(readViewport(asset, asset.bounds, controller.signal, file([raster]))).rejects.toThrow();
  expect(raster.readRasters).not.toHaveBeenCalled();
});
