import type { Listing } from './hpfx';
import { hrdpsVariables } from './hrdps';
import { api } from './netcdf';
import type { Download } from './ogc';
import { dateKey } from './selection';

// The archive scripts take leads 001–006 from successive runs. A valid time
// on a cycle boundary belongs to the previous run, including at midnight.
export function datamartFile(field: string, day: string, hour: number): Download | undefined {
  const valid = Date.parse(day);
  if (!hrdpsVariables.some(v => v.id === field) || !Number.isFinite(valid) || dateKey(valid) !== day ||
      !Number.isInteger(hour) || hour < 0 || hour > 23) return;
  const lead = (hour + 5) % 6 + 1;
  const run = new Date(valid + (hour - lead) * 3600000).toISOString();
  const stamp = run.slice(0, 10).replaceAll('-', ''), cycle = run.slice(11, 13);
  const step = String(lead).padStart(3, '0');
  const name = stamp + 'T' + cycle + 'Z_MSC_HRDPS_' + field + '_RLatLon0.0225_PT' + step + 'H.grib2';
  const url = 'https://dd.weather.gc.ca/' + stamp + '/WXO-DD/model_hrdps/continental/2.5km/' + cycle + '/' + step + '/' + name;
  return { name, url, format: 'GRIB' };
}

const formats: Record<string, string> = {
  grib2: 'GRIB2', tif: 'GeoTIFF', tiff: 'GeoTIFF', nc: 'NetCDF',
  shp: 'Shapefile', json: 'GeoJSON', geojson: 'GeoJSON', xml: 'GML',
};

// Filter only exact files actually present in the one selected directory.
// Use the same per-experiment expression as the Python and R scripts.
export function archiveFiles(listing: Listing, index: number, directory: string, names: string[]): Download[] {
  const pattern = new RegExp(listing.patterns?.[index] ?? listing.pattern);
  return names.flatMap(name => {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.+-]*$/.test(name) || !pattern.test(name)) return [];
    const format = formats[name.slice(name.lastIndexOf('.') + 1).toLowerCase()];
    if (format === 'GML' && listing.kind !== 'XML') return [];
    if (!format || (format === 'GeoJSON' && !listing.kind?.startsWith('GeoJSON'))) return [];
    return [{ name, url: directory + name, format }];
  });
}

export async function archiveNames(directory: string, signal: AbortSignal): Promise<string[]> {
  const path = new URL(directory).pathname.slice(1);
  const response = await fetch(api + '/hpfx', {
    method: 'POST', mode: 'same-origin', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ directory: path }), signal: AbortSignal.any([signal, AbortSignal.timeout(18000)]),
  });
  if (response.status === 429) throw new Error('The archive lookup is busy. Try again in a moment.');
  if (response.status === 404 && response.headers.get('Content-Type')?.includes('application/json')) {
    const status = await response.json();
    if (status.error && status.error !== 'Unknown endpoint.') throw new Error('This directory is unavailable. Try another date or forecast hour.');
  }
  if (response.ok) {
    const data = await response.json();
    if (Array.isArray(data?.files) && data.files.every((f: unknown) => typeof f === 'string')) return data.files;
  }
  throw new Error('File lookup is unavailable. Open the HPFX directory to choose a file.');
}
