import { expect, it } from 'vitest';
import { fromLonLat } from 'ol/proj';
import { terrainImageCoordinates } from './terrainCoordinates';

it.each([
  [-135, 48, -110, 70],
  [-205, 20, -70, 84],
  [150, 10, 225, 80],
])('preserves the image footprint for bounds %j', (west, south, east, north) => {
  const extent = [...fromLonLat([west, south]), ...fromLonLat([east, north])];
  const corners = terrainImageCoordinates(extent);
  const expected = [[west, north], [east, north], [east, south], [west, south]];
  corners.forEach((point, i) => point.forEach((value, j) => expect(value).toBeCloseTo(expected[i][j], 8)));
  expect(corners[1][0] - corners[0][0]).toBeCloseTo(east - west, 8);
  expect(corners[0][0]).toBeLessThan(corners[1][0]);
});
