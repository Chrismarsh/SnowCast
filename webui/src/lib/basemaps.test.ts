import { expect, it } from 'vitest';
import { basemapIds, basemaps, initialBasemap, isBasemap, isTerrainBasemap } from './basemaps';

it('defaults to Esri topographic, remembers choices, and gives explicit links precedence', () => {
  expect(initialBasemap(null, null)).toBe('terrain');
  expect(initialBasemap(null, 'osm')).toBe('osm');
  expect(initialBasemap(null, 'satellite')).toBe('satellite');
  expect(initialBasemap('none', 'satellite')).toBe('none');
  expect(initialBasemap('osm', 'none')).toBe('osm');
  expect(initialBasemap('auto', 'none')).toBe('terrain');
  expect(initialBasemap(null, 'invalid')).toBe('terrain');
  expect(basemaps.none.url).toBeUndefined();
});

it.each(['mapterhorn', 'mapterhorn-light', 'mapterhorn-dark'] as const)('restores and shares the %s terrain basemap independently of the page theme', id => {
  expect(basemapIds).toContain(id);
  expect(isBasemap(id)).toBe(true);
  expect(isTerrainBasemap(id)).toBe(true);
  expect(initialBasemap(id, 'osm')).toBe(id);
  expect(initialBasemap(null, id)).toBe(id);
  expect(initialBasemap(null, id, true)).toBe(id);
  expect(initialBasemap('none', id)).toBe('none');
  expect(basemaps[id].url).toBeUndefined();
});

it('keeps ordinary raster and data-only basemaps in 2D', () => {
  for (const id of ['osm', 'terrain', 'satellite', 'dark', 'none'] as const) {
    expect(isTerrainBasemap(id)).toBe(false);
  }
});
