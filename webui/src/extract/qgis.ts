import type { Catalogue } from '../lib/types';
import type { Dataset, Field } from './catalogue';
import { hpfxClipKind, type Listing } from './hpfx';
import { api } from './netcdf';
import type { Download } from './ogc';
import { dateKey, type RegionalGrid } from './selection';

// Only read the active panel when the dialog is open. Reuse its actual run,
// date window, experiment filters and validation without a second set of inputs.
export type SourcePanel = {
  qgis(): { grid?: RegionalGrid; listing?: Listing; downloads?: Download[]; message?: string };
};
type Choice = Pick<Field, 'id' | 'name'>;
export type Connection = {
  archive?: boolean;
  features?: Choice[];
  map?: { url: string; title: string; layers: Choice[]; search?: string };
};

function relatedFeatures(key: string, ids: string[]) {
  switch (key) {
    case 'HRDPS PROGNOS': case 'RDPS PROGNOS': case 'GDPS PROGNOS':
      return ['prognos-' + key.split(' ')[0].toLowerCase() + '-realtime'];
    case 'SWOB-ML': return ['swob-realtime', 'swob-stations', 'swob-marine-stations'];
    case 'SWOB partners': return ['swob-partner-stations'];
    case 'Hydrometric': return ['hydrometric-realtime'];
    case 'City weather': return ['citypageweather-realtime'];
    case 'Marine weather': return ['marineweather-realtime'];
    case 'Coastal flooding': return ['coastal-flooding-risk-index'];
    case 'AQHI': return ids.map(id => 'aqhi-' + id + 's-realtime');
    case 'AHCCD': return ['ahccd-annual', 'ahccd-monthly', 'ahccd-seasonal', 'ahccd-trends', 'ahccd-stations'];
    case 'Climate stations': return [...ids.map(id => 'climate-' + id), 'climate-stations'];
    case 'LTCE': return [...ids.map(id => 'ltce-' + id.toLowerCase()), 'ltce-stations'];
    default: return [];
  }
}

const weather = 'https://geo.weather.gc.ca/geomet';
function mapService(dataset: Dataset, datasets: Dataset[], selected: Field[]): Connection['map'] {
  if (dataset.key === 'HRDPA watersheds' || dataset.key === 'RDAQA-Prelim') {
    const layers = selected.map(({ id, name }) => ({ name, id: dataset.key === 'HRDPA watersheds'
      ? 'HRDPA.' + id.slice(-2) + 'F_WATERSHED' : 'RDAQA-Prelim_10km_' + id.replace(/_Sfc$/, '') }));
    return { url: weather, title: 'GeoMet', layers };
  }
  // WCS and WMS share identifiers. Archive and API fields have different
  // names and calendars, so offer their related service separately.
  const direct = dataset.kind === 'WCS';
  const source = direct ? dataset : datasets.find(d => d.kind === 'WCS' &&
    (dataset.row === d.id || d.key === dataset.key));
  if (!source) return;
  const url = new URL(source.url);
  url.search = '';
  return { url: url.href, title: source.source, layers: direct ? selected : [], search: direct ? undefined : source.key };
}

export function qgisSource(dataset: Dataset, datasets: Dataset[], ids: string[]): Connection | undefined {
  if (dataset.provider === 'SnowCast') return {};
  const chosen = new Set(ids);
  const selected = dataset.vars.filter(v => chosen.has(v.id));
  if (dataset.kind === 'OGC Features') return { features: selected };
  const kind = hpfxClipKind(dataset, ids);
  const archive = !!kind && kind !== 'CSV';
  const related = dataset.provider === 'HPFX' ? relatedFeatures(dataset.key, ids) : [];
  const features = related.length ? datasets.filter(d => d.kind === 'OGC Features')
    .flatMap(d => d.vars.filter(v => related.includes(v.id))) : undefined;
  const map = mapService(dataset, datasets, selected);
  if (archive || map || features?.length || dataset.api || dataset.provider === 'Datamart') {
    return { archive, map, features };
  }
}

export function mapUrl(url: string, layer: string) {
  const address = new URL(url);
  if (layer) address.searchParams.set('LAYERS', layer);
  return address.href;
}

// Use a single WCS 2.0.1 GetCoverage URL with the script's grid, without
// relying on the native WCS connector's negotiation or output format.
export function geotiff(grid: RegionalGrid, layer: string, time: string) {
  const { bounds: [west, south, east, north], size: [width, height], run, bands, offset } = grid;
  if (offset || width > 4096 || height > 4096 || width * height > 4_000_000 ||
      !grid.series.some(s => s.field.id === layer && s.times.includes(time))) return;
  const params = new URLSearchParams({ SERVICE: 'WCS', VERSION: '2.0.1', REQUEST: 'GetCoverage',
    COVERAGEID: layer, SUBSETTINGCRS: 'EPSG:4326', OUTPUTCRS: 'EPSG:4326',
    INTERPOLATION: 'NEAREST', FORMAT: 'image/tiff' });
  params.append('SUBSET', 'x(' + west + ',' + east + ')');
  params.append('SUBSET', 'y(' + south + ',' + north + ')');
  params.append('SIZE', 'x(' + width + ')');
  params.append('SIZE', 'y(' + height + ')');
  if (bands) {
    if (bands[layer]) params.set('RANGESUBSET', 'B' + time.slice(0, bands[layer]));
  } else {
    params.set('TIME', time);
    if (run) params.set('DIM_REFERENCE_TIME', run);
  }
  return weather + (bands ? '-climate?' : '?') + params;
}

export function snapshots(catalogue: Catalogue, ids: string[], start: string, end: string) {
  const selected = new Set(ids);
  return catalogue.variables.flatMap(v => {
    if (!selected.has(v.id)) return [];
    const times = v.assets.filter(a => {
      const day = dateKey(a.datetime);
      return day >= start && day <= end;
    }).reverse(); // The catalogue is ordered oldest first.
    return times.length ? [{ title: v.title, unit: v.unit, times }] : [];
  });
}

// Check the connection only when opened. Static installs and older export
// services still support the direct HTTP raster link.
export async function snowcastStac(catalogue: Catalogue, signal: AbortSignal): Promise<string | undefined> {
  const url = new URL(api + '/stac/catalog.json', location.origin);
  try {
    const response = await fetch(url, { mode: 'same-origin', cache: 'no-cache',
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]) });
    if (!response.ok) return;
    const doc = await response.json();
    if (doc?.type !== 'Catalog' || doc.id !== 'snowcast' || !Array.isArray(doc.links)) return;
    const paths = new Set(catalogue.variables.map(v => catalogue.domain?.id + '-' + v.id + '/collection.json'));
    if (doc.links.some((link: { rel: string; href: string }) => link?.rel === 'child' && paths.has(link.href))) {
      return url.href;
    }
  } catch {
    // An HTML fallback, offline service or closed dialog needs no retry here.
  }
}
