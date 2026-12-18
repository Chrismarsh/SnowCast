import type { Catalogue } from '../lib/types';
import type { Dataset } from './catalogue';
import { api } from './netcdf';
import { dateKey } from './selection';

// WMS and WCS share the published layer IDs. A GeoMet API coverage or
// archive may have a related WMS product but its identifiers are different.
export function qgisSource(dataset: Dataset, datasets: Dataset[]) {
  if (dataset.provider === 'SnowCast' || dataset.kind === 'OGC Features' || dataset.kind === 'WCS') return dataset;
  return datasets.find(d => d.kind === 'WCS' && (dataset.row === d.id || d.key === dataset.key));
}

export function mapUrl(source: Dataset, layer: string) {
  const address = new URL(source.url);
  address.search = '';
  if (layer) address.searchParams.set('LAYERS', layer);
  return address.href;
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
