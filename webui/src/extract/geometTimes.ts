import type { GeoField, GeoProduct } from './geometFields';

const hour = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString().replace('.000Z', 'Z');

export type Availability = { runs: string[]; origin: number; times: number[] };
export type TimedField = { field: GeoField; times: string[] };

// GeoMet publishes an ISO interval, an explicit (sometimes irregular) list, or
// a singleton. These products have hourly or coarser resolution in UTC.
export function timestamps(value: string): number[] {
  const result = new Set<number>();
  const invalid = new Error('Unrecognized GeoMet time metadata.');
  for (const part of value.split(',')) {
    const parts = part.trim().split('/');
    const first = Date.parse(parts[0]);
    if (!Number.isFinite(first)) throw invalid;
    result.add(first);
    if (parts.length === 1) continue;
    const last = Date.parse(parts[1]);
    const step = Number(/^PT(\d+)H$/.exec(parts[2])?.[1]) * hour;
    if (parts.length !== 3 || !Number.isFinite(last) || last < first ||
        !Number.isFinite(step) || (last > first && !step) || (last - first) / step > 10000) throw invalid;
    // PT0H denotes a single time, never an unbounded loop.
    if (step) for (let ms = first + step; ms <= last; ms += step) result.add(ms);
  }
  return [...result].sort((a, b) => a - b);
}

export function availability(product: GeoProduct, valid: string, references?: string, origin?: string): Availability {
  const times = timestamps(valid);
  if (product === 'HRDPA') return { times, runs: [], origin: 0 };
  if (!references || !origin) throw new Error('Missing forecast initialization.');
  const runs = timestamps(references).map(iso);
  const start = Date.parse(origin);
  if (!Number.isFinite(start) || !runs.includes(iso(start)) || times[0] < start) {
    throw new Error('Inconsistent forecast initialization.');
  }
  return { times, runs, origin: start };
}

// WCS does not include the time dimensions. Ask WMS for the matching layer
// only, never the full (~40 MB) capabilities document.
async function readLayer(product: GeoProduct, field: GeoField, signal: AbortSignal) {
  const url = new URL('https://geo.weather.gc.ca/geomet');
  url.search = new URLSearchParams({
    SERVICE: 'WMS', VERSION: '1.3.0', REQUEST: 'GetCapabilities', LAYER: field.id,
  }).toString();
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]), cache: 'no-cache',
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const xml = new DOMParser().parseFromString(await response.text(), 'application/xml');
  const layer = [...xml.querySelectorAll('Layer > Name')].find(n => n.textContent?.trim() === field.id)?.parentElement;
  const dimension = (name: string) => layer?.querySelector(`Dimension[name="${name}"]`);
  const ref = dimension('reference_time');
  const valid = dimension('time')?.textContent;
  if (!valid) throw new Error('No valid times advertised.');
  return availability(product, valid, ref?.textContent ?? undefined, ref?.getAttribute('default') ?? undefined);
}

// Share completed lookups when users edit a selection. The component owns the
// cache, so a new source or explicit refresh always fetches new metadata.
export async function readTimes(product: GeoProduct, fields: GeoField[],
                                cache: Map<string, Availability>, signal: AbortSignal) {
  const queue = fields.filter(f => !cache.has(f.id));
  async function worker() {
    while (queue.length) {
      signal.throwIfAborted();
      const field = queue.shift()!;
      try {
        const info = await readLayer(product, field, signal);
        if (!signal.aborted) cache.set(field.id, info);
      } catch (e) {
        throw new Error(`${field.title} · ${e instanceof Error ? e.message : 'GeoMet unavailable'}`);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, queue.length) }, worker));
  return fields.map(f => cache.get(f.id)!);
}

export function commonRuns(info: Availability[]) {
  return info[0]?.runs.filter(run => info.every(item => item.runs.includes(run))) ?? [];
}

export function schedule(fields: GeoField[], info: Availability[], run: string | null): TimedField[] {
  // Forecast valid times are advertised for the default cycle. Preserve each
  // field's lead times (including changes in GDPS cadence) in an older run.
  return fields.map((field, i) => {
    const shift = run ? Date.parse(run) - info[i].origin : 0;
    return { field, times: info[i].times.map(t => iso(t + shift)) };
  });
}

export function running(field: GeoField) {
  return field.processing === 'amount' || field.processing === 'energy';
}

export function windowSeries(timeline: TimedField[], run: string | null, start: string, end: string, convert: boolean) {
  return timeline.map(({ field, times }) => {
    const difference = convert && running(field);
    const valid = times.filter(t => start <= t && t <= end && !(difference && t === run));
    // A single extra slab is sufficient even if the time step has changed.
    const previous = difference && valid.length ? times[times.indexOf(valid[0]) - 1] : undefined;
    return { field, times: valid, previous };
  });
}
