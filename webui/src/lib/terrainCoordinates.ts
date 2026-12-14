import { transform } from 'ol/proj';
import type { Extent } from 'ol/extent';

/** Clockwise corners of the rendered Mercator image, preserving its world copy.
 * A pitched overview can extend past the antimeridian. Wrapping each longitude
 * separately (as toLonLat does) folds that image over the rest of the world.
 */
export function terrainImageCoordinates(e: Extent): [[number, number], [number, number], [number, number], [number, number]] {
  const corner = (x: number, y: number): [number, number] => {
    const [lon, lat] = transform([x, y], 'EPSG:3857', 'EPSG:4326');
    return [lon, lat];
  };
  return [corner(e[0], e[3]), corner(e[2], e[3]), corner(e[2], e[1]), corner(e[0], e[1])];
}
