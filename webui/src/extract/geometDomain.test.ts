import { expect, it } from 'vitest';
import { geoContains, geoDefaultRegion, geoDomain, geoSize } from './geometDomain';

it('provides a valid starting selection for each product', () => {
  for (const p of ['HRDPS', 'GDPS', 'HRDPA', 'CAPS'] as const) {
    const bounds = geoDefaultRegion(p);
    expect(geoContains(p, bounds)).toBe(true);
    expect(geoContains(p, [1, 2, 3, NaN])).toBe(false);
  }
});

it('distinguishes the WCS analysis envelope from the rotated forecast grid', () => {
  const tvc = [-134, 68, -133, 69];
  expect(geoContains('CAPS', tvc)).toBe(true);
  expect(geoContains('HRDPS', tvc)).toBe(true);
  expect(geoContains('HRDPA', tvc)).toBe(false);
  expect(geoDomain('HRDPA').getExtent()).toEqual([-133.7, expect.closeTo(27.31585, 4), expect.closeTo(-40.75458, 4), 66.6]);
  expect(geoContains('HRDPA', [-133, 28, -132, 29])).toBe(false);
  expect(geoContains('HRDPS', [-120, 68, -116, 71])).toBe(false);
});

it('follows the Arctic footprint across the dateline and rejects curved-edge crossings', () => {
  expect(geoDomain('CAPS').getExtent()).toEqual([-180, expect.closeTo(43.95519, 4), 180, 85]);
  expect(geoContains('CAPS', [-180, 60, -175, 70])).toBe(true);
  expect(geoContains('CAPS', [175, 60, 180, 70])).toBe(true);
  expect(geoContains('CAPS', [-180, 72, 180, 85])).toBe(true);
  expect(geoContains('CAPS', geoDefaultRegion('HRDPS'))).toBe(false);
  // All four corners are over the grid but its southern edge rises to 56°N between them.
  expect(geoDomain('CAPS').intersectsCoordinate([-125, 52])).toBe(true);
  expect(geoDomain('CAPS').intersectsCoordinate([-70, 52])).toBe(true);
  expect(geoContains('CAPS', [-125, 52, -70, 60])).toBe(false);
});

it('uses the centre latitude for rotated grids, with a minimum of one cell per axis', () => {
  const box = [-115, 59.5, -114, 60.5];
  expect(geoSize('HRDPS', box)).toEqual([22, 44]);
  expect(geoSize('HRDPA', box)).toEqual([22, 44]);
  expect(geoSize('CAPS', box)).toEqual([19, 37]);
  expect(geoContains('GDPS', [-180, -85, 180, 85])).toBe(true);
  expect(geoSize('GDPS', [-180, -60, 180, 60])).toEqual([2400, 800]);
  expect(geoSize('GDPS', [-115, 50, -114.999, 50.001])).toEqual([1, 1]);
});
