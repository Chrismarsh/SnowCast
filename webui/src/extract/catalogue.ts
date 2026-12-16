import type { ProjectCatalogue } from '../lib/projects';
import { geoFields, type GeoProduct } from './geometFields';
import { hrdpsDates, hrdpsVariables } from './hrdps';
import { dateKey, dayMs, period } from './selection';
import { productGuide } from './productGuide';
import manifest from './catalogue/products.json';
import weather from './catalogue/weather.tsv?raw';
import climate from './catalogue/climate.tsv?raw';
import collections from './catalogue/api.tsv?raw';
import hpfx from './catalogue/hpfx.tsv?raw';

export type Field = {
  id: string; name: string; group: string; unit?: string; level?: string;
  land?: boolean; processing?: 'amount' | 'energy' | 'hourly'; shortName?: string; duplicate?: boolean;
};
export type Dataset = {
  id: string; key: string; name: string; row: string; cat: string; res: string;
  provider: 'GeoMet' | 'SnowCast' | 'HPFX' | 'Datamart';
  source: string; tag: string; kind: string; url: string;
  description: string; documentation: string; note?: string; keywords?: string; api?: boolean; family?: boolean;
  coverage: { short: string; detail: string; lead?: string; fields?: Record<string, string> };
  vars: Field[]; bounds?: number[];
};
export type Preset = { id: string; title: string; ids: string[] };

export const sections: Record<string, string> = manifest.sections;
export type CoverageIndex = {
  checked: string;
  weather: Record<string, [string, string]>;
  archive: [string, string];
};

export function landProduct(dataset?: Dataset): GeoProduct | undefined {
  if (dataset?.source !== 'GeoMet') return;
  switch (dataset.key) {
    case 'HRDPS': case 'HRDPA': case 'GDPS': case 'CAPS': return dataset.key;
  }
}

export function dateRange(start: string, end: string) {
  const from = new Date(start), to = new Date(end);
  const options: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' };
  if (end.slice(0, 4) !== start.slice(0, 4)) delete options.day;
  const format = new Intl.DateTimeFormat('en-GB', options);
  return format.formatRange(from, to).replace(/\s*–\s*/g, '–');
}

// One line per field keeps ECCC identifiers reviewable and out of the JS parser.
// Build the search data once. Never fetch a full WMS capabilities tree in a browser.
function products() {
  const datasets = new Map<string, Dataset>();
  for (const item of manifest.products) {
    const { id, source, key, kind, coverage, path, ...labels } = item;
    const api = source === 'GeoMet API';
    const archive = source === 'HPFX';
    const endpoint = source === 'GeoMet Climate' ? 'geomet-climate' : 'geomet';
    const url = archive ? 'https://hpfx.collab.science.gc.ca/today/' + path
      : api ? 'https://api.weather.gc.ca/collections?f=json'
      : 'https://geo.weather.gc.ca/' + endpoint + '?SERVICE=WCS&VERSION=2.0.1&REQUEST=GetCapabilities';
    const d: Dataset = {
      ...labels, id, key, row: item.row ?? id, source, kind, coverage, api, url, vars: [],
      provider: archive ? 'HPFX' : 'GeoMet', tag: archive ? 'HPFX' : api ? source : 'GeoMet',
      ...productGuide[key],
    };
    datasets.set(id, d);
  }
  for (const raw of [weather, climate, collections, hpfx]) {
    for (const line of raw.trimEnd().split(/\r?\n/).slice(1)) {
      const [product, id, name, group, level, unit, shortName, dates] = line.split('\t');
      const d = datasets.get(product)!;
      d.vars.push({ id, name, group, level, unit, shortName });
      if (dates) (d.coverage.fields ??= {})[id] = dates;
    }
  }
  for (const d of datasets.values()) {
    const product = landProduct(d);
    if (!product) continue;
    // Keep accumulation conversion and export eligibility tied to the
    // existing definitions for the land modelling presets.
    const fields = geoFields(product);
    for (const field of d.vars) {
      const known = fields.find(f => f.id === field.id);
      if (known) Object.assign(field, { land: product !== 'HRDPA', processing: known.processing });
    }
  }
  return [...datasets.values()];
}
const sources = products();

export function externalDatasets(index?: CoverageIndex, now = new Date()): Dataset[] {
  const periods = hrdpsDates(now);
  const archive: Dataset = {
    id: 'archive', row: 'archive', key: 'HRDPS', name: 'Recent archive · Hourly series', cat: 'NWP',
    source: 'Datamart', provider: 'Datamart', tag: 'Datamart', kind: 'GRIB2', res: '2.5 km',
    url: 'https://eccc-msc.github.io/open-data/msc-data/nwp_hrdps/readme_hrdps-datamart_en/',
    documentation: productGuide.HRDPS.documentation,
    description: 'SnowCast joins hours 1–6 from successive High Resolution Deterministic Prediction System forecasts into an hourly series on the native continental grid.',
    coverage: { short: dateRange(periods.min, periods.max), detail: 'Complete days using hours 1–6 from successive runs.' },
    vars: hrdpsVariables.map(v => ({ id: v.id, name: v.title, group: 'Hourly forecasts', unit: v.unit })),
  };
  const yesterday = dateKey(now.getTime() - dayMs).replaceAll('-', '');
  const fresh = index && Math.abs(now.getTime() - Date.parse(index.checked)) < 2 * dayMs;
  const dated = sources.map((d, i) => {
    const entry = manifest.products[i];
    if (entry.path === 'coastal_flooding_risk_outlooks/') {
      return { ...d, url: d.url.replace('/today/', '/' + yesterday + '/') };
    }
    const span = entry.dated ? index?.archive : index?.weather?.[d.id];
    if (!Array.isArray(span) || span.length !== 2 ||
        !span.every(t => typeof t === 'string' && Number.isFinite(Date.parse(t))) ||
        Date.parse(span[0]) > Date.parse(span[1])) return d;
    const [start, end] = span;
    if (!fresh) {
      // Use a measured window length when a deployment misses an index
      // refresh. Do not fabricate today's dates from old endpoints.
      const days = 1 + Math.round((Date.parse(end) - Date.parse(start)) / dayMs);
      if (days > 92 || d.key === 'Lightning') return d;
      const short = 'About ' + days + (days === 1 ? ' day' : ' days');
      const detail = 'Last indexed range ' + dateRange(start, end) + ' UTC. Coverage may have changed.';
      return { ...d, coverage: { ...d.coverage, short, detail } };
    }
    const detail = entry.dated ? 'HPFX archive folders. Individual products and cycles may have gaps.'
      : 'GeoMet range across all fields. Choose variables to check their shared times.';
    return { ...d, coverage: { ...d.coverage, short: dateRange(start, end), detail } };
  });
  return [...dated, archive];
}

export function snowcastDataset(project: ProjectCatalogue): Dataset {
  const { id, name, catalogue, url } = project;
  const { min, max } = period(catalogue);
  const first = catalogue.variables[0]?.assets[0];
  const fields: Record<string, string> = {};
  const vars = catalogue.variables.map(v => {
    const dates = v.assets.map(a => dateKey(a.datetime)).sort();
    if (dates.length) fields[v.id] = dateRange(dates[0], dates.at(-1)!);
    return { id: v.id, name: v.title, group: 'Model outputs', unit: v.unit };
  });
  return {
    id: 'snowcast:' + id, row: 'snowcast:' + id, key: 'SnowCast', name, cat: 'Land & snow',
    source: 'SnowCast', provider: 'SnowCast', tag: 'SnowCast', kind: 'COG', url, vars,
    res: first?.projection === 'EPSG:4326' ? Number(Math.abs(first.transform[0]).toPrecision(3)) + '°' : '',
    description: 'SnowCast uses the Canadian Hydrological Model (CHM) to simulate how snow accumulates, moves and melts across the terrain. Each snapshot shows conditions at a specific time.',
    documentation: 'https://snowcast.ca/v3/about.html', keywords: 'CHM ' + id,
    coverage: { short: dateRange(min, max), fields, detail: 'Published snapshots vary by field and can be daily or weekly.' },
  };
}
