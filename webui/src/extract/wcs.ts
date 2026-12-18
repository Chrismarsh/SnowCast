import type { Dataset, Field } from './catalogue';
import { geoContains, geoSize } from './geometDomain';
import type { GeoProduct } from './geometFields';
import { geoSnippet } from './geometSnippet';
import { geoRSnippet } from './geometSnippetR';
import { commonRuns, schedule, windowSeries, type Availability, type TimedField } from './geometTimes';
import { validRegion, type Result } from './selection';
import { climateReaders } from './wcsClimate';

export type WcsLayer = Availability & { extent?: number[]; bandWidth?: number; monthly: boolean };
export const wcsLimit = 32; // Each selected field requires a separate capabilities request.
const iso = (time: number) => new Date(time).toISOString().replace('.000Z', 'Z');
const shiftMonths = (time: number, months: number) => {
  const date = new Date(time);
  return date.setUTCMonth(date.getUTCMonth() + months);
};

// In addition to hourly forecasts, the full catalogue includes ten-minute
// lightning, multi-decade precipitation, and calendar month/year series.
export function wcsTimes(text: string) {
  const stamps = new Set<number>();
  const error = new Error('Unrecognized GeoMet time range.');
  for (const interval of text.trim().split(',')) {
    const parts = interval.split('/');
    const first = Date.parse(parts[0]);
    if (!Number.isFinite(first)) throw error;
    stamps.add(first);
    if (parts.length === 1) continue;
    const last = Date.parse(parts[1]);
    const step = /^P(T?)(\d+)([HMYD])$/.exec(parts[2]);
    if (parts.length !== 3 || !Number.isFinite(last) || last < first || !step) throw error;
    const n = +step[2], period = step[1] + step[3];
    const months = n * (period === 'M' ? 1 : period === 'Y' ? 12 : 0);
    const ms = n * ({ TH: 3_600_000, TM: 60_000, D: 86_400_000 }[period] ?? 0);
    if (first < last && !months && !ms) throw error;
    for (let t = first; t < last;) {
      t = months ? shiftMonths(t, months) : t + ms;
      if (t <= last) stamps.add(t);
      if (stamps.size > 100_000) throw error;
    }
  }
  return [...stamps].sort((a, b) => a - b);
}

export function wcsAvailability(field: Field, climate: boolean, valid?: string, refs?: string, origin?: string): WcsLayer {
  if (!valid && climate) {
    const period = /(\d{4})[-–]\d{4}/.exec(field.id + ' ' + field.name);
    if (period) return { times: [Date.parse(period[1])], origin: 0, runs: [], bandWidth: 0, monthly: false };
  }
  if (!valid) throw new Error('No dates listed.');
  const times = wcsTimes(valid);
  const runs = refs ? wcsTimes(refs).map(iso) : [];
  const start = origin ? Date.parse(origin) : 0;
  if (refs && (!Number.isFinite(start) || !runs.includes(iso(start)))) throw new Error('No matching model run.');
  const monthly = valid.includes('/P1M');
  return { times, runs, origin: start, monthly, bandWidth: climate ? monthly ? 7 : 4 : undefined };
}

async function layer(field: Field, climate: boolean, signal: AbortSignal) {
  const url = new URL(climate ? 'https://geo.weather.gc.ca/geomet-climate' : 'https://geo.weather.gc.ca/geomet');
  url.search = new URLSearchParams({
    SERVICE: 'WMS', VERSION: '1.3.0', REQUEST: 'GetCapabilities', LAYER: field.id,
  }).toString();
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]), cache: 'no-cache',
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const xml = new DOMParser().parseFromString(await response.text(), 'application/xml');
  const item = [...xml.querySelectorAll('Layer > Name')].find(el => el.textContent?.trim() === field.id)?.parentElement;
  if (!item) throw new Error('Layer missing from the current catalogue.');
  const ref = item.querySelector('Dimension[name="reference_time"]');
  const result = wcsAvailability(field, climate, item.querySelector('Dimension[name="time"]')?.textContent?.trim(),
    ref?.textContent?.trim(), ref?.getAttribute('default') ?? undefined);
  const box = item.querySelector('EX_GeographicBoundingBox');
  if (box) {
    const extent = ['westBoundLongitude', 'southBoundLatitude', 'eastBoundLongitude', 'northBoundLatitude']
      .map(name => Number(box.querySelector(name)?.textContent));
    if (extent.every(Number.isFinite) && extent[2] > extent[0]) result.extent = extent;
  }
  return result;
}

export async function fetchLayers(fields: Field[], climate: boolean, cache: Map<string, WcsLayer>, signal: AbortSignal) {
  const queue = fields.filter(f => !cache.has(f.id));
  async function worker() {
    while (queue.length) {
      signal.throwIfAborted();
      const field = queue.shift()!;
      try {
        const result = await layer(field, climate, signal);
        if (!signal.aborted) cache.set(field.id, result);
      } catch (e) {
        throw new Error(field.id + ' · ' + (e instanceof Error ? e.message : 'GeoMet unavailable.'));
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, queue.length) }, worker));
  return fields.map(field => cache.get(field.id)!);
}

export function wcsTimeline(fields: Field[], info: WcsLayer[], preferred: string) {
  const runs = commonRuns(info);
  const run = runs.includes(preferred) ? preferred : runs.at(-1) ?? null;
  const forecast = info.some(v => v.runs.length);
  const variables = fields.map(f => ({
    id: f.id, name: f.shortName || f.id.replace(/[^A-Za-z0-9_]/g, '_'), title: f.name, group: f.group, unit: f.unit ?? '',
  }));
  const series = schedule(variables, info, run);
  // Calendar months, rather than a fixed number of seconds, separate CanSIPS runs.
  if (run) info.forEach((v, i) => {
    if (!v.monthly) return;
    const origin = new Date(v.origin), date = new Date(run);
    const shift = 12 * (date.getUTCFullYear() - origin.getUTCFullYear()) + date.getUTCMonth() - origin.getUTCMonth();
    series[i].times = v.times.map(t => iso(shiftMonths(t, shift)));
  });
  const times = [...new Set(series.flatMap(s => s.times))].sort();
  return { runs, run, forecast, series, times };
}

export function wcsSize(resolution: string, bounds: number[], product?: GeoProduct): [number, number] {
  if (product) return geoSize(product, bounds);
  const [west, south, east, north] = bounds;
  const cells = (n: number) => Math.max(1, Math.round(n));
  if (resolution.endsWith('°')) {
    const fraction = resolution === '1/12°' ? 12 : 1 / parseFloat(resolution);
    return [cells((east - west) * fraction), cells((north - south) * fraction)];
  }
  // Use ~10 km for CanGRD where projected spacing differs between axes.
  const km = (parseFloat(resolution) || 10) / (resolution.endsWith(' m') ? 1000 : 1);
  const scale = 111.195 / km;
  return [cells((east - west) * scale * Math.cos((south + north) * Math.PI / 360)), cells((north - south) * scale)];
}

export function wcsRequest(dataset: Dataset, bounds: number[], info: WcsLayer[], timeline: TimedField[],
                           run: string | null, start: string, end: string, product?: GeoProduct): Result {
  if (!validRegion(bounds)) return { error: 'Enter a valid region with west < east and south < north.' };
  if (product && !geoContains(product, bounds)) return { error: 'Keep the whole box inside this grid. Move it or reset the region.' };
  if (info.some(i => i.runs.length) && !run) return { error: 'No shared run. Choose fewer variables or separate forecasts and analyses.' };
  if (!start || !end || start > end) return { error: 'Choose start and end times in order.' };
  const [w, s, e, n] = bounds;
  // OHPS advertises and requires longitudes one revolution west of
  // WGS84. Shift the request only. Keep the map and output grid in WGS84.
  let offset: number | undefined;
  for (const { extent } of info) {
    if (!extent) continue;
    const shift = extent[2] < -180 ? -360 : extent[0] > 180 ? 360 : 0;
    if (offset !== undefined && offset !== shift) return { error: 'Choose fields with a shared longitude range.' };
    offset = shift;
    const [west, south, east, north] = [extent[0] - shift, extent[1], extent[2] - shift, extent[3]];
    if (w < west || s < south || e > east || n > north) {
      return { error: `Move the region inside the selected grid. Longitude ${west.toFixed(2)} to ${east.toFixed(2)}, latitude ${south.toFixed(2)} to ${north.toFixed(2)}.` };
    }
  }
  if (!timeline.length) return { error: 'Select at least one field.' };
  const series = windowSeries(timeline, run, start, end, false);
  const missing = series.find(v => !v.times.length);
  if (missing) return { error: `No samples for ${missing.field.title}. Widen the range or deselect the field.` };
  const size = wcsSize(dataset.res, bounds, product);
  if (size.some(n => n > 4096) || size[0] * size[1] > 4_000_000) return { error: 'Choose a smaller region for WCS tiles.' };
  const count = series.reduce((n, s) => n + s.times.length, 0);
  if (count > 5000) return { error: 'Shorten the range or select fewer variables to stay within 5,000 WCS requests per script.' };
  const bands = Object.fromEntries(series.map((s, i) => [s.field.id, info[i].bandWidth ?? 0]));
  const source = { key: dataset.key, offset, readers: dataset.source === 'GeoMet Climate' ? climateReaders(bands) : undefined };
  const notes = [];
  if (count > 250 || count * size[0] * size[1] > 125_000_000) notes.push('Large download. Try a smaller selection first.');
  if (info.some(i => i.bandWidth === 0)) notes.push('Period summaries use the first year as their time label. Full periods appear in field names.');
  return {
    code: geoSnippet(source, bounds, size, run, series, false),
    rCode: geoRSnippet(source, bounds, size, run, series, false),
    count, notes, grid: { bounds, size, run, series, offset, bands: source.readers ? bands : undefined },
  };
}
