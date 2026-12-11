import { expect, it, vi } from 'vitest';
import type { GeoTIFF } from 'geotiff';
import type { Asset } from './types';
import { viewportWindow, readViewport } from './viewportRaster';
import { differenceAsset } from './difference';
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
it('samples the viewport, excludes masks/nodata and retains signed physical values including zero', async () => {
  const raster = image(4, 4, [-9999, NaN, 0, -1, 2, 3, 40000, 5, ...Array(8).fill(2)]);
  const mask = image(4, 4, [1, 1, 1, 1, 1, 1, 0, 1, ...Array(8).fill(1)], true);
  const values = await readViewport(asset, asset.bounds, new AbortController().signal, file([raster, mask]));
  expect(values.map(v => Number(v.toFixed(3)))).toEqual([-.2, -.3, 0, .1, .3, ...Array(8).fill(0)]);
  expect(raster.readRasters.mock.calls[0][0].window).toEqual([0, 0, 4, 4]);
});
it('subtracts the same cells after each physical conversion and requires both dates and masks to be valid', async () => {
  const from = { ...asset, href: '/from.tif', scale: 1, offset: -2 };
  const to = { ...asset, scale: 2, offset: 0 };
  const a = image(4, 4, [0, 2, -9999, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
  const b = image(4, 4, [0, 1, 2, 3, -9999, 5, 0, 3, 8, 9, 10, 11, 12, 13, 14, 15]);
  const am = image(4, 4, Array.from({ length: 16 }, (_, i) => Number(i !== 5)), true);
  const bm = image(4, 4, Array.from({ length: 16 }, (_, i) => Number(i !== 3)), true);
  const open = async (url: string) => file(url === from.href ? [a, am] : [b, bm])();
  const values = await readViewport(differenceAsset(from, to), asset.bounds, new AbortController().signal, open);
  expect(values).toEqual([2, 2, -5, 0, 9, 10, 11, 12, 13, 14, 15, 16]);
  expect(a.readRasters.mock.calls[0][0].window).toEqual(b.readRasters.mock.calls[0][0].window);
  const reversed = await readViewport(differenceAsset(to, from), asset.bounds, new AbortController().signal, open);
  reversed.forEach((v, i) => expect(v).toBeCloseTo(-values[i]));
});
it('selects a shared bounded overview rather than subtracting different resolutions', async () => {
  const grid = { ...asset, shape: [2048, 2048], transform: [4 / 2048, 0, 0, 0, -4 / 2048, 4], scale: 1, offset: 0 };
  const from = { ...grid, href: '/from.tif' };
  const fullA = image(2048, 2048), fullB = image(2048, 2048), onlyA = image(256, 256), onlyB = image(512, 512);
  const sharedA = image(128, 128), sharedB = image(128, 128);
  const open = async (url: string) => file(url === from.href ? [fullA, onlyA, sharedA] : [fullB, onlyB, sharedB])();
  const values = await readViewport(differenceAsset(from, grid), grid.bounds, new AbortController().signal, open);
  expect(values).toHaveLength(128 * 128); expect(values.every(v => v === 0)).toBe(true);
  for (const i of [fullA, fullB, onlyA, onlyB]) expect(i.readRasters).not.toHaveBeenCalled();
  for (const i of [sharedA, sharedB]) expect(i.readRasters).toHaveBeenCalledOnce();
  const noShared = async (url: string) => file(url === from.href ? [fullA, onlyA] : [fullB, onlyB])();
  await expect(readViewport(differenceAsset(from, grid), grid.bounds, new AbortController().signal, noShared)).rejects.toThrow('bounded');
  for (const i of [fullA, fullB, onlyA, onlyB]) expect(i.readRasters).not.toHaveBeenCalled();
});
it('rejects incompatible difference grids before reading and a missing mask on either endpoint', async () => {
  const from = { ...asset, href: '/from.tif' };
  const open = vi.fn(file([image(4, 4)]));
  await expect(readViewport(differenceAsset({ ...from, transform: [1, 0, .1, 0, -1, 4] }, asset), asset.bounds, new AbortController().signal, open)).rejects.toThrow('different raster grids');
  expect(open).not.toHaveBeenCalled();
  const badMask = async (url: string) => file(url === from.href ? [image(4, 4), image(2, 2, undefined, true)] : [image(4, 4)])();
  await expect(readViewport(differenceAsset(from, asset), asset.bounds, new AbortController().signal, badMask)).rejects.toThrow('mask');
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
