import type { Dataset } from './catalogue';
import manifest from './catalogue/products.json';

export type DataType = 'Point' | 'Spatial';
export const noGrid = 'No grid';
const unknownGrid = 'Grid size unknown';

// The climate API exposes the same products as GeoMet Climate. CanGRD's
// nominal 50 km spacing is listed on its GeoMet collection pages.
const climateGrids = new Map(manifest.products
  .filter(p => p.source === 'GeoMet Climate' && p.res)
  .map(p => [p.key, p.res]));
climateGrids.set('CanGRD', '50 km');

// OGC Features includes both station records and area-based products.
const features: Record<string, string> = {
  HYDAT: 'Stations', 'Climate stations': 'Stations', AHCCD: 'Stations', SWOB: 'Stations',
  LTCE: 'Stations', PROGNOS: 'Stations', AQHI: 'Locations', 'City weather': 'Locations',
  CHC: 'Storm tracks & areas', 'Marine weather': 'Regions', 'Forecast zones': 'Regions',
  'Weather alerts': 'Regions', 'Coastal flooding': 'Regions', 'MSC footprints': 'Extents',
};

type SpatialInfo = { type: DataType; grid: string; resolutions: string[] };

export function spatialInfo(d: Dataset): SpatialInfo {
  const label = d.kind === 'OGC Features' ? features[d.key] ?? 'Features' : d.res;
  if (label && !/^\d/.test(label)) {
    // Radar GIFs depict the area around each radar, not point observations.
    const grid = label === 'Radar sites' ? 'Radar maps' : label;
    const type = ['Stations', 'Locations', 'Points'].includes(grid) ? 'Point' : 'Spatial';
    return { type, grid, resolutions: [noGrid] };
  }

  const spacing = d.res || climateGrids.get(d.key);
  if (spacing) return { type: 'Spatial', grid: spacing, resolutions: [spacing] };

  // A single API product can include multiple grids (RDPA, CanSIPS).
  if (d.kind === 'OGC Coverages') {
    const km = d.vars.map(v => v.id.match(/:(\d+)km:/)?.[1]).filter(Boolean);
    const sizes = [...new Set(km)].sort((a, b) => Number(a) - Number(b));
    if (sizes.length) return {
      type: 'Spatial', grid: sizes.join(' / ') + ' km', resolutions: sizes.map(n => n + ' km'),
    };
  }
  return { type: 'Spatial', grid: unknownGrid, resolutions: [unknownGrid] };
}

// Keep angular spacings separate from metric sizes. The length of a degree
// of longitude depends on latitude. Rectangular grids sort by the first axis.
function order(label: string): [number, number] {
  if (label.endsWith(' m')) return [0, parseFloat(label)];
  if (label.endsWith(' km')) return [0, parseFloat(label) * 1000];
  if (label.includes('°')) {
    const [n, d = 1] = label.split('°')[0].split('/').map(Number);
    return [1, n / d];
  }
  return [2, 0];
}

export function resolutionOptions(datasets: Dataset[]) {
  const sizes = new Set(datasets.flatMap(d => spatialInfo(d).resolutions));
  return [...sizes].sort((a, b) => {
    const [groupA, sizeA] = order(a), [groupB, sizeB] = order(b);
    return groupA - groupB || sizeA - sizeB;
  });
}
