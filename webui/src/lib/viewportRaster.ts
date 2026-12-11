import { transform, transformExtent } from 'ol/proj';
import type { GeoTIFF, GeoTIFFImage } from 'geotiff';
import type { Asset } from './types';
import { physicalValue } from './data';
import { ensureProjection, openRaster } from './raster';

const MAX_READ_PIXELS = 512 * 512;
const SAMPLE_SIDE = 128;

/** Pixel-space envelope of a geographic view, including rotated affine grids. */
export function viewportWindow(asset: Asset, bounds: number[], width: number, height: number): number[] | undefined {
  ensureProjection(asset.projection, asset.proj4);
  const clipped = [Math.max(bounds[0], asset.bounds[0]), Math.max(bounds[1], asset.bounds[1]),
    Math.min(bounds[2], asset.bounds[2]), Math.min(bounds[3], asset.bounds[3])];
  if (clipped[0] >= clipped[2] || clipped[1] >= clipped[3]) return;
  // Densify edges before the CRS transform so projected domains are not cropped
  // to the transformed four corners of a curved geographic boundary.
  const extent = transformExtent(clipped, 'EPSG:4326', asset.projection, 16);
  const [a, b, c, d, e, f] = asset.transform, determinant = a * e - b * d;
  if (!Number.isFinite(determinant) || determinant === 0) throw new Error('Invalid raster transform');
  const pixels = [[extent[0], extent[1]], [extent[0], extent[3]], [extent[2], extent[1]], [extent[2], extent[3]]].map(([x, y]) => [
    ((e * (x - c) - b * (y - f)) / determinant) * width / asset.shape[1],
    ((-d * (x - c) + a * (y - f)) / determinant) * height / asset.shape[0],
  ]);
  if (!pixels.flat().every(Number.isFinite)) throw new Error('Invalid viewport transform');
  const window = [Math.max(0, Math.floor(Math.min(...pixels.map(p => p[0])))), Math.max(0, Math.floor(Math.min(...pixels.map(p => p[1])))),
    Math.min(width, Math.ceil(Math.max(...pixels.map(p => p[0])))), Math.min(height, Math.ceil(Math.max(...pixels.map(p => p[1]))))];
  return window[0] < window[2] && window[1] < window[3] ? window : undefined;
}

/** Estimate from a bounded COG window, never downloading a whole high-resolution
 * domain for its statistics. Select the finest overview requiring <= 512²
 * decoded cells, then regularly sample <= 128² cells. Overview values can be
 * averages: this is deliberately a display estimate, not the exact published
 * native-cell percentile. Point queries continue to read full resolution.
 */
export async function readViewport(asset: Asset, bounds: number[], signal: AbortSignal,
  open: (url: string) => Promise<GeoTIFF> = openRaster): Promise<number[]> {
  signal.throwIfAborted();
  const tiff = await open(asset.href);
  const count = await tiff.getImageCount();
  const images: { image: GeoTIFFImage; mask: boolean; width: number; height: number }[] = [];
  for (let i = 0; i < count; i++) {
    signal.throwIfAborted();
    const image = await tiff.getImage(i);
    const type = Number(await image.getFileDirectory().loadValue('NewSubfileType') || 0);
    images.push({ image, mask: !!(type & 4), width: image.getWidth(), height: image.getHeight() });
  }
  const candidates = images.filter(i => !i.mask).sort((a, b) => b.width * b.height - a.width * a.height);
  let selected: typeof candidates[number] | undefined, window: number[] | undefined;
  for (const candidate of candidates) {
    const area = viewportWindow(asset, bounds, candidate.width, candidate.height);
    if (!area) return [];
    if (Math.max(area[2] - area[0], area[3] - area[1]) <= 1024 && (area[2] - area[0]) * (area[3] - area[1]) <= MAX_READ_PIXELS) { selected = candidate; window = area; break; }
  }
  // A non-COG or missing overviews must not cause an unbounded decode.
  if (!selected || !window) throw new Error('No bounded COG overview available');
  const maskImage = images.find(i => i.mask && i.width === selected.width && i.height === selected.height);
  if (!maskImage && images.some(i => i.mask)) throw new Error('No matching validity mask for overview');
  const raw = await selected.image.readRasters({ window, samples: [0], interleave: true, signal });
  const mask = maskImage ? await maskImage.image.readRasters({ window, samples: [0], interleave: true, signal }) : undefined;
  signal.throwIfAborted();
  const [a, b, c, d, e, f] = asset.transform;
  const width = window[2] - window[0], height = window[3] - window[1];
  const sx = Math.ceil(width / SAMPLE_SIDE), sy = Math.ceil(height / SAMPLE_SIDE);
  const values: number[] = [];
  for (let y = Math.floor(sy / 2); y < height; y += sy) for (let x = Math.floor(sx / 2); x < width; x += sx) {
    const index = y * width + x;
    if (mask && !mask[index]) continue;
    const value = physicalValue(Number(raw[index]), asset.nodata, asset.scale, asset.offset);
    if (value === null || value <= 0) continue;
    const col = (window[0] + x + .5) * asset.shape[1] / selected.width;
    const row = (window[1] + y + .5) * asset.shape[0] / selected.height;
    const lonlat = transform([a * col + b * row + c, d * col + e * row + f], asset.projection, 'EPSG:4326');
    if (lonlat[0] >= bounds[0] && lonlat[0] <= bounds[2] && lonlat[1] >= bounds[1] && lonlat[1] <= bounds[3]) values.push(value);
  }
  return values;
}
