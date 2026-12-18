import Polygon, { fromExtent } from 'ol/geom/Polygon';
import { buffer, getCenter, intersectsSegment } from 'ol/extent';
import type { GeoProduct } from './geometFields';
import { continentalOutline } from './hrdps';
import { defaultRegion, hrdpsDomain, validRegion } from './selection';

const rad = Math.PI / 180;

// CAPS atmospheric GRIB2 grid definition (section 3, template 3.1).
// Southern pole at 0°N, 96.125°W. Its rotated rectangle contains the North
// Pole, so the geographic southern boundary has one latitude per longitude.
function arcticDomain() {
  const west = -31.633881, east = 33.564377, south = -33.593624, north = 19.904625;
  const corners = [[west, south], [east, south], [east, north], [west, north]];
  const edge = corners.flatMap(([x, y], i) => {
    const [x1, y1] = corners[(i + 1) % corners.length];
    return Array.from({ length: 128 }, (_, k) => {
      const lon = (x + (x1 - x) * k / 128) * rad;
      const lat = (y + (y1 - y) * k / 128) * rad;
      const angle = Math.atan2(Math.sin(lon) * Math.cos(lat), -Math.sin(lat)) / rad;
      return [((angle - 96.125 + 540) % 360) - 180, Math.asin(Math.cos(lon) * Math.cos(lat)) / rad];
    });
  }).sort(([a], [b]) => a - b);

  // Split the edge at ±180° and close along the map's northern limit.
  const [x0, y0] = edge.at(-1)!, [x1, y1] = edge[0];
  const seam = y0 + (y1 - y0) * (180 - x0) / (x1 + 360 - x0);
  return new Polygon([[[-180, seam], ...edge, [180, seam], [180, 85], [-180, 85], [-180, seam]]]);
}

// HRDPA's WCS DescribeCoverage additionally restricts the continental grid
// to 133.7°W–40.7°W, 27.3°N–66.6°N. Requests near Trail Valley Creek fail.
const analysis = new Polygon([continentalOutline(1).map(([x, y]) =>
  [Math.max(-133.7, x), Math.min(66.6, Math.max(27.3, y))])]);

const domains: Record<GeoProduct, Polygon> = {
  HRDPS: hrdpsDomain, HRDPA: analysis, GDPS: fromExtent([-180, -85, 180, 85]), CAPS: arcticDomain(),
};

export function geoDomain(product: GeoProduct): Polygon {
  return domains[product];
}

export function geoDefaultRegion(product: GeoProduct): number[] {
  return product === 'CAPS' ? [-134.8, 68.2, -132.2, 69.2] : defaultRegion(domains[product].getExtent());
}

// GeoMet can return numeric zeros beyond rotated grid boundaries. A box
// with four valid corners can still straddle a curved edge. Permit touching.
export function geoContains(product: GeoProduct, bounds: number[]): boolean {
  const domain = domains[product];
  if (!validRegion(bounds) || !domain.intersectsCoordinate(getCenter(bounds))) return false;
  const interior = buffer(bounds, -1e-10);
  return !domain.getCoordinates()[0].some((p, i, ring) => i > 0 && intersectsSegment(interior, ring[i - 1], p));
}

// WCS resamples in geographic degrees. Approximate the nominal grid spacing
// at the centre latitude for rotated products. GDPS uses a 0.15° grid.
export function geoSize(product: GeoProduct, [w, s, e, n]: number[]): [number, number] {
  const cells = (span: number) => Math.max(1, Math.round(span));
  if (product === 'GDPS') return [cells((e - w) / .15), cells((n - s) / .15)];
  const perDegree = 111.195 / (product === 'CAPS' ? 3 : 2.5);
  return [cells((e - w) * perDegree * Math.cos((s + n) / 2 * rad)), cells((n - s) * perDegree)];
}
