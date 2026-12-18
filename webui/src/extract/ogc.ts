import { dateKey, validRegion } from './selection';

export const collection = (id: string) => 'https://api.weather.gc.ca/collections/' + id;
export type Download = { url: string; name: string; format: string; experiment?: string };
type Interval = { interval?: (string | number | (string | number)[])[] };
type Metadata = { extent: Record<string, Interval>; links: { href: string; type: string }[] };
type Properties = Record<string, { title?: string }>;
export type Coverage = {
  properties: Properties; format: string; extension: string; axes: Record<string, string[]>;
  property: string; values: Record<string, string>;
  experiments?: { axis: string; options: string[]; selected: string[] };
  run?: { min: string; max: string; month: string };
  period?: { from: string; to: string; min: string; max: string };
};

// The time extent on /collections describes the collection as a whole.
// Only these /items operations advertise datetime in GeoMet's OpenAPI.
const timed = new Set([
  'ahccd-annual', 'ahccd-monthly', 'ahccd-seasonal', 'aqhi-forecasts-realtime', 'aqhi-observations-realtime',
  'bulletins-realtime', 'citypageweather-realtime', 'climate-daily', 'climate-hourly', 'climate-monthly',
  'climate-normals', 'hurricanes-cyclone-realtime', 'hurricanes-error_cone-realtime', 'hurricanes-track-realtime',
  'hurricanes-wind_radii-realtime', 'hydrometric-annual-peaks', 'hydrometric-annual-statistics',
  'hydrometric-daily-mean', 'hydrometric-monthly-mean', 'hydrometric-realtime', 'marineweather-realtime',
  'metnotes', 'prognos-gdps-realtime', 'prognos-hrdps-realtime', 'prognos-rdps-realtime', 'swob-realtime',
]);
export const hasDate = (id: string) => timed.has(id);

function request(id: string, bounds: number[], f: string) {
  if (!/^[a-zA-Z0-9_:-]+$/.test(id)) throw new Error('Unknown GeoMet collection.');
  if (!validRegion(bounds)) throw new Error('Choose a valid region for the subset.');
  return new URLSearchParams({ f, bbox: bounds.join(',') });
}

export function features(id: string, bounds: number[], start: string, end: string): Download {
  const params = request(id, bounds, 'json');
  if (hasDate(id)) {
    if (![start, end].every(t => Number.isFinite(Date.parse(t)) && dateKey(t) === t) || start > end) {
      throw new Error('Choose a valid start and end date in order.');
    }
    params.set('datetime', start + 'T00:00:00Z/' + end + 'T23:59:59Z');
  }
  params.set('limit', '1000');
  return { name: id, url: collection(id) + '/items?' + params, format: 'GeoJSON' };
}

// A coverage is a collection of variables on a grid. Read the current axes
// from its own landing page, where GeoMet publishes the actual valid times.
export function describe({ extent, links }: Metadata, properties: Properties): Coverage {
  const native = [
    ['application/x-netcdf', 'NetCDF', 'nc'], ['application/x-grib2', 'GRIB', 'grib2'], ['image/tiff', 'GTiff', 'tif'],
  ].find(([mime]) => links.some(l => l.type === mime && l.href.includes('/coverage?')));
  const property = Object.keys(properties)[0];
  if (!property || !native) throw new Error('Missing fields or file format.');
  const axes: Coverage['axes'] = {}, values: Coverage['values'] = {};
  let experiments: Coverage['experiments'];
  for (const [name, axis] of Object.entries(extent)) {
    if (['spatial', 'temporal', 'reference_time'].includes(name) || !axis.interval) continue;
    const choices = axis.interval.flat().map(String);
    if (!choices.length) continue;
    if (name === 'scenario' || name === 'experiment') {
      experiments = { axis: name, options: [...new Set(choices)], selected: [choices[0]] };
      continue;
    }
    if (name === 'member' && choices.length === 2) {
      const [low, high] = choices.map(Number);
      if (high > low && high - low < 1000) {
        axes.member = Array.from({ length: high - low + 1 }, (_, i) => String(low + i));
      }
    }
    axes[name] ??= choices;
    values[name] = name === 'percentile' && choices.includes('50') ? '50' : choices[0];
  }
  // Averages and seasonal products expose named periods via subset instead.
  const [min, max] = extent.temporal?.interval?.flat().map(String) ?? [];
  const [first, last] = extent.reference_time?.interval?.flat().map(String) ?? [];
  const run = first && last ? { min: first, max: last, month: last } : undefined;
  const period = min && max && !run && !Object.keys(axes).some(k => k === 'period' || k.endsWith('-Avg'))
    ? { min, max, from: max, to: max } : undefined;
  return { format: native[1], extension: native[2], properties, property, axes, values, period, run, experiments };
}

export async function readCoverage(id: string, signal: AbortSignal) {
  async function read(suffix: string) {
    const response = await fetch(collection(id) + suffix + '?f=json',
      { signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]) });
    if (!response.ok) throw new Error('GeoMet HTTP ' + response.status);
    return response.json();
  }
  const [meta, schema] = await Promise.all([read(''), read('/schema')]);
  return describe(meta, schema.properties);
}

function validTime(id: string, value: string, example: string) {
  if (value.replace(/\d/g, '0') !== example.replace(/\d/g, '0')) return false;
  if (id.startsWith('weather:rdpa:')) {
    const day = value.slice(0, 10);
    const hours = id.includes(':24') ? day < '2018-11-06' ? ['12'] : ['06', '12'] : ['00', '06', '12', '18'];
    return Number.isFinite(Date.parse(day)) && dateKey(day) === day && hours.includes(value.slice(11, 13));
  }
  return /^\d{4}(-[01]\d)?$/.test(value) && Number.isFinite(Date.parse(value));
}

export function coverages(id: string, bounds: number[], c: Coverage): Download[] {
  // The CanSIPS hindcast advertises GRIB but that response fails on
  // regional requests. GeoMet serves the same subset as CoverageJSON.
  const hindcast = id === 'weather:cansips:100km:hindcast';
  const params = request(id, bounds, hindcast ? 'json' : c.format);
  params.set('properties', c.property);
  if (c.period) {
    const { from, to, min, max } = c.period;
    if (![from, to].every(t => validTime(id, t, min)) || from > to || from < min || to > max) {
      throw new Error('Choose valid times between ' + min + ' and ' + max + ' in order.');
    }
    // A closed interval also works with monthly collections that reject
    // a single timestamp, e.g. climate:spei-1:historical.
    params.set('datetime', from + '/' + to);
  }
  const parts = Object.entries(c.values).map(([name, value]) => name + '(' + value + ')');
  if (c.run) {
    const { month, min, max } = c.run;
    if (!validTime(id, month, min) || month < min || month > max) {
      throw new Error('Choose a run between ' + min + ' and ' + max + '.');
    }
    // The member endpoints accept the initialization via datetime. The
    // 250 km service rejects a simultaneous reference_time subset.
    if (!id.endsWith(':members')) parts.push('reference_time(' + month + ')');
    if (id.endsWith(':members') || hindcast) params.set('datetime', month + '/' + month);
  }
  // Each collection advertises its own fields and scenarios. Request one
  // scenario per file so scripts and individual links use the same subsets.
  const { experiments } = c;
  const file = (experiment?: string): Download => {
    const subset = experiments ? [...parts, experiments.axis + '(' + experiment + ')'] : parts;
    if (subset.length) params.set('subset', subset.join(','));
    const suffix = experiment ? '-' + c.property + '-' + experiment : '';
    const name = id.replaceAll(':', '-') + suffix + '.' + (hindcast ? 'covjson' : c.extension);
    return { url: collection(id) + '/coverage?' + params, name, format: hindcast ? 'CoverageJSON' : c.format, experiment };
  };
  if (!experiments) return [file()];
  const { selected, options } = experiments;
  if (!selected.length) throw new Error('Select at least one experiment for this collection.');
  if (!Object.hasOwn(c.properties, c.property) || !selected.every(value => options.includes(value)) ||
      ![c.property, ...selected].every(value => /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value))) {
    throw new Error('Choose an available field and experiments for this collection.');
  }
  return options.filter(value => selected.includes(value)).map(file);
}
