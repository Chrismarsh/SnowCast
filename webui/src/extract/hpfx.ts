import type { Dataset } from './catalogue';
import { hpfxScripts } from './hpfxScripts';
import { dateKey, dayMs, validRegion, type Result } from './selection';

// HPFX publishes directories, not a subsetting API. Bind a script to a finite
// set of listings. Do not guess a file name or crawl subdirectories.
const root = 'https://hpfx.collab.science.gc.ca/';
const pad = (n: number, digits = 2) => String(n).padStart(digits, '0');
const hours = (step: number) => Array.from({ length: 24 / step }, (_, i) => pad(i * step));
const alternatives = (values: string[]) => '(' + values.join('|') + ')';
const escapeId = (id: string) => id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const provinces = 'AB BC MB NB NL NS NT NU ON PE QC SK YT'.split(' ');
const radars = 'CASAG CASBE CASBI CASBV CASCL CASCM CASCV CASDR CASET CASFM CASFT CASFW CASGO CASHP CASHR CASKR CASLA CASMA CASMB CASMM CASMR CASPG CASRA CASRF CASSF CASSM CASSN CASSR CASSS CASSU CASVD CASWL'.split(' ');

// Choose a reader only for products with a known geometry. In particular
// AQHI observations are station codes in CSV, while forecasts include points.
export function hpfxClipKind(d: Dataset, ids: string[] = []) {
  if (d.provider !== 'HPFX') return;
  if (['GRIB2', 'GRIB2 + NetCDF', 'NetCDF', 'GeoTIFF', 'GeoJSON', 'Shapefile'].includes(d.kind)) return d.kind;
  if (d.key === 'Weather summaries') return 'XML';
  if (d.key === 'Hydrometric') return 'CSV';
  if (d.key === 'Coastal flooding') return 'GeoJSON polygons';
  if (d.kind === 'JSON' && (d.key.endsWith(' PROGNOS') || d.url.includes('/watersheds/'))) return 'GeoJSON';
  if (d.key === 'AQHI' && ids.length === 1 && ids[0] === 'forecast') return 'GeoJSON';
}

export function hpfxSubset(d: Dataset, ids?: string[]) {
  return !!hpfxClipKind(d, ids);
}

export function hpfxOptions(d: Dataset) {
  const path = new URL(d.url).pathname.replace(/^\/(today|\d{8})\/(WXO-DD\/)?/, '');
  const model = /^(model_|ensemble\/)/.test(path);
  const seasonal = d.key === 'CanSIPS';
  const dated = !seasonal && !/^(reanalysis_|climate\/)/.test(path);
  const cycles = !model || seasonal ? [] :
    /^(RDAQA|OHPS)/.test(d.key) ? hours(1) :
    d.key === 'CaLDAS-NSRPS' ? hours(3) :
    /^(HRDPS|RDPS|REPS|HRDPA|HREPA|RDPA|GDPS analysis|CIOPS|RIOPS|RDWPS|REWPS|WCPS)/.test(d.key) ? hours(6) : hours(12);
  const max = d.key === 'NAEFS' || seasonal ? 0 : parseInt(d.coverage.lead ?? '0', 10);
  const flat = /^(GDWPS|GEWPS|RDWPS|REWPS|GDSPS|RESPS)$/.test(d.key);
  const leads: string[] = [];
  const min = d.key === 'HRDPS-WEonG' ? 1 : path.endsWith('/products/') ? 3 : 0;
  for (let h = min; max && h <= max; h += 1) {
    const step = d.key === 'GDPS-GEML' || (path.endsWith('/raw/') && h > 192) ? 6 :
      /^(REPS|GEPS|GIOPS|GEWPS|REWPS)$/.test(d.key) || (['GDWPS', 'GDPS PROGNOS'].includes(d.key) && h > 84) ? 3 : 1;
    if (h % step === 0) leads.push(pad(h, 3));
  }

  let label = '', options: string[] = [], experiments: string[] = [];
  if (path.includes('/watersheds/')) {
    label = 'Drainage area';
    options = Array.from({ length: 11 }, (_, i) => 'area' + pad(i + 1));
  } else if (['Weather summaries', 'Hydrometric', 'City weather', 'AHCCD', 'LTCE', 'Climate stations'].includes(d.key)) {
    label = 'Province or territory';
    options = provinces;
  } else if (['AQHI', 'Meteocode'].includes(d.key)) {
    label = 'Region';
    options = ['atl', 'ont', 'pnr', 'pyr', 'que'];
  } else if (path.startsWith('radar/')) {
    label = 'Radar site';
    options = radars.filter(s => s !== 'CASRF' || d.key === 'DPQPE');
  } else if (path.startsWith('climate/') && d.kind === 'NetCDF') {
    const scenarios = d.key === 'CMIP6' ? ['ssp126', 'ssp245', 'ssp370', 'ssp585'] :
      d.key === 'CanDCS-U6' ? ['ssp126', 'ssp245', 'ssp585'] : ['RCP2.6', 'RCP4.5', 'RCP8.5'];
    experiments = ['historical', ...scenarios];
  }
  const periods = ['CanGRD', 'CMIP5', 'DCS', 'AHCCD'].includes(d.key) ?
    ['annual', 'monthly', 'DJF', 'MAM', 'JJA', 'SON'] : [];
  return { path, periods, model, seasonal, dated, cycles, leads, flat, label, options, experiments };
}

export type ArchiveChoice = {
  start: string; end: string; hour: string; first: string; last: string; option: string; period: string;
  experiments: string[];
};

export function hpfxDefaults(d: Dataset, now = new Date()): ArchiveChoice {
  const { cycles, leads, options, experiments, seasonal, path } = hpfxOptions(d);
  const day = dateKey(now.getTime() - dayMs);
  const start = seasonal ? (path.endsWith('/hindcast/') ? '2020-01' : day.slice(0, 7)) : day;
  // The first WEonG accumulation is only present at later leads.
  const lead = d.key === 'HRDPS-WEonG' ? '018' : leads.includes('006') ? '006' : leads[0] ?? '';
  const hour = d.key === 'HRDPS-WEonG' ? '12' : ['RDPA', 'HRDPA'].includes(d.key) ? '06' : cycles[0] ?? '';
  return { start, end: start, hour, first: lead, last: lead, option: options[0] ?? '', period: 'annual',
    experiments: experiments.slice(0, 1) };
}

export type Listing = { folders: string[]; pattern: string; patterns?: string[]; leads: string[]; kind?: string };
export type ArchivePlan = { links: string[]; listing?: Listing; note?: string; error?: string };

// HPFX climate directory contents differ by experiment and reporting period.
// Use the same partition for the checkbox summaries and the file matchers.
export function experimentFields(d: Dataset, ids: string[], experiment: string, period: string) {
  const fields = d.vars.filter(v => ids.includes(v.id));
  function available(id: string) {
    if (d.key === 'CanDCS-U6' && experiment === 'historical') return !id.endsWith('Anomaly');
    if (period === 'monthly' && id.endsWith('_anom')) {
      if (d.key === 'DCS') return false;
      if (d.key === 'CMIP5') return id === 'TEMP_anom';
    }
    return true;
  }
  return { included: fields.filter(v => available(v.id)), missing: fields.filter(v => !available(v.id)) };
}

export function hpfxPlan(d: Dataset, ids: string[], c: ArchiveChoice, now = new Date()): ArchivePlan {
  const { path, model, seasonal, dated, cycles, leads, flat, options, experiments, periods } = hpfxOptions(d);
  const fail = (error: string) => ({ links: [d.url], error });
  if (!ids.length || !ids.every(id => d.vars.some(v => v.id === id))) return fail('Select at least one field or product.');
  if (cycles.length && !cycles.includes(c.hour)) return fail('Choose a UTC run hour.');
  if (options.length && !options.includes(c.option)) return fail('Choose an archive option.');
  if (periods.length && !periods.includes(c.period)) return fail('Choose a reporting period.');
  if (c.period === 'monthly' && d.key === 'CanGRD' && ids.some(id => id.endsWith('_trend'))) {
    return fail('This series is published annually or seasonally. Choose a different reporting period.');
  }
  const selected = leads.filter(h => h >= c.first && h <= c.last);
  if (leads.length && (!selected.length || !leads.includes(c.first) || !leads.includes(c.last))) {
    return fail('Choose a valid range of forecast hours.');
  }
  const bases: string[] = [];
  if (dated) {
    const first = Date.parse(c.start), last = Date.parse(c.end);
    if (!Number.isFinite(first) || !Number.isFinite(last) || first > last || c.end > dateKey(now.getTime()) ||
        dateKey(first) !== c.start || dateKey(last) !== c.end) return fail('Check the inclusive UTC dates.');
    // Limit expansion to the recent HPFX feed. Older data disappear as the archive rolls.
    if (last - first >= 60 * dayMs) return fail('Choose at most 60 days of the rolling HPFX archive.');
    for (let day = first; day <= last; day += dayMs) {
      const stamp = dateKey(day).replaceAll('-', '');
      const base = root + stamp + '/' + (path.startsWith('coastal_flooding_') ? '' : 'WXO-DD/') + path;
      bases.push(d.key === 'NAEFS' ? base + stamp + '/' : base);
    }
  } else bases.push(root + 'today/' + path);

  const fields = alternatives(ids.map(escapeId));
  const plan = (suffixes: string[], pattern?: string, note?: string, hours: string[] = []): ArchivePlan => {
    const folders = bases.flatMap(base => [...new Set(suffixes)].map(suffix => base + suffix));
    return { links: folders, listing: pattern ? { folders, pattern, leads: hours, kind: hpfxClipKind(d, ids) } : undefined, note };
  };
  if (seasonal) {
    if (!/^\d{4}-(0[1-9]|1[012])$/.test(c.start)) return fail('Choose a year and month.');
    const period = path.endsWith('/verification/') ? c.start.slice(0, 4) : c.start.replace('-', '/');
    return plan([period + '/'], '^' + c.start.replace('-', '') + '_MSC_[^_]+_' + fields + '_',
      'Includes all available monthly and seasonal leads for the selected month.');
  }
  if (d.key === 'NAEFS') return plan(ids.map(id => c.hour + '/' + id + '/raw/'), undefined,
    'Choose a station file in each selected XML directory.');
  if (model) {
    const resolution = path.startsWith('model_ciops/') || path.startsWith('model_rdwps/') ? d.res.replace(' ', '') + '/' : '';
    let pattern = '_' + fields + '_';
    // Fields from sibling models can share both a directory and a timestamp.
    if (/^(HRDPS|HRDPS-WEonG|RDAQA|RDAQA-Prelim|RDAQA-FW)$/.test(d.key)) pattern = '_MSC_' + d.key + pattern;
    if (d.key === 'HRDLPS') pattern = pattern.replaceAll('-Accum_', '-Accum[0-9]+h_');
    if (['RDPA', 'HRDPA'].includes(d.key)) {
      const matches = ids.filter(id => !/_T\d\dZ$/.test(id) || id.endsWith('_T' + c.hour + 'Z'));
      if (matches.length !== ids.length) return fail('Select only totals ending at the chosen UTC hour. Request each 24-hour window separately.');
      pattern = '_MSC_' + alternatives(ids.map(id => escapeId(id.replace(/_T\d\dZ$/, '')))) + '_';
    }
    if (flat) pattern += '.*_PT' + alternatives(selected) + 'H[.]';
    return plan([resolution + c.hour + '/'], pattern,
      'Only files present at the chosen cycle and forecast hours are downloaded. Fields can have different schedules.',
      flat ? [] : selected);
  }
  if (path.startsWith('reanalysis_')) {
    const area = path.includes('/watersheds/') ? '_DrainageArea' + c.option.slice(-2) : '';
    const tokens = ids.map(id => escapeId(id).replace('_', area + '_'));
    return plan([area ? c.option + '/' : ''], '_MSC_' + alternatives(tokens) + '_', 'Files contain the complete time series.');
  }
  if (!experiments.length) return otherProducts(d, ids, fields, c.option, c.period, plan);
  if (!c.experiments.length || c.experiments.some(e => !experiments.includes(e))) {
    return fail('Choose at least one listed experiment.');
  }
  const folders: string[] = [], patterns: string[] = [];
  let note: string | undefined;
  for (const experiment of experiments.filter(e => c.experiments.includes(e))) {
    const { included } = experimentFields(d, ids, experiment, c.period);
    if (!included.length) continue;
    const selectedIds = included.map(v => v.id);
    const part = otherProducts(d, selectedIds, alternatives(selectedIds.map(escapeId)), experiment, c.period, plan);
    if (!part.listing) return fail('No files listed for ' + experiment + '.');
    for (const folder of part.listing.folders) {
      folders.push(folder);
      patterns.push(part.listing.pattern);
    }
    note = part.note;
  }
  if (!folders.length) return fail('No selected fields are available. Change the experiment, fields or reporting period.');
  return { links: folders, listing: { folders, pattern: patterns[0], patterns, leads: [], kind: d.kind }, note };
}

export function hpfxRequest(plan: ArchivePlan, bounds?: number[]): Result {
  if (!plan.listing || plan.error) return { error: plan.error };
  if (bounds && !plan.listing.kind) return { error: 'Local subsetting is unavailable for this file type.' };
  if (bounds && !validRegion(bounds)) return { error: 'Choose a valid download area.' };
  return hpfxScripts(plan.listing, bounds);
}

function otherProducts(
  d: Dataset, ids: string[], fields: string, option: string, period: string,
  plan: (suffixes: string[], pattern?: string, note?: string) => ArchivePlan,
): ArchivePlan {
  // File-per-station catalogues can have tens of thousands of entries per
  // province. Link to the selected directories instead of bulk scraping them.
  const station = 'Open the selected directories to choose individual stations.';
  const experiment = option === 'historical' ? 'historical/' : 'scenarios/' + option + '/';
  const frequency = period === 'annual' ? 'annual/' : period === 'monthly' ?
    (d.key === 'AHCCD' ? 'monthly/' : 'monthly_ens/') : 'seasonal/' + period + '/';
  switch (d.key) {
    case 'HRDPA watersheds':
      return plan(ids.map(id => id.slice(-2) + '/'), '^CMC_HRDPA_WATERSHED-', 'Includes all shapefile components.');
    case 'SWOB-ML':
      return plan(ids.map(id => id === 'swob-ml' ? '' : id + '/'), undefined, station);
    case 'SWOB partners':
      return plan(ids.map(id => id + '/'), undefined, station);
    case 'Weather summaries':
      return plan(ids.map(id => option + '/' + id + '/'), '[.]xml$');
    case 'Hydrometric':
      return plan(ids.map(id => option + '/' + id.split('/')[0] + '/'), '_hydrometric[.]csv$',
        'Each file includes both level and discharge.');
    case 'AQHI':
      return plan(ids.map(id => option + '/' + id + '/realtime/' + (id === 'observation' ? 'csv/' : 'json/')), '[.](csv|json)$');
    case 'DPQPE':
    case '24 h accumulation':
      return plan([option + '/'], '_' + fields + '[.]gif$', 'All images from this radar site on the selected dates.');
    case 'Scribe':
      return plan([''], '^SCRIBE[.]NWCSTG[.]');
    case 'Meteocode':
      return plan([option + '/csv/'], '_' + fields + '[.]csv$');
    case 'City weather':
      return plan([option + '/'], undefined, 'Choose an issue hour and city report in the archive.');
    case 'Marine weather':
      return plan(ids.map(id => id + '/'), undefined, 'Choose an issue hour and region in the archive.');
    case 'Coastal flooding':
      return plan([''], '_CoastalFloodingRiskIndex_.*[.]json$');
    case 'Coastal outlooks':
      return plan(ids.map(id => id + '/'), '_CoastalFloodingRiskIndex_.*[.]png$');
    case 'AHCCD':
      return plan([frequency + option + '/'], '_' + fields + '_', 'Includes all matching stations.');
    case 'Climate stations':
      return plan(ids.map(id => id + '/csv/' + (id === 'normals' ? '1981-2010/' : '') + option + '/'), undefined, station);
    case 'LTCE':
      return plan(ids.map(id => 'daily/' + id.toLowerCase() + '/' + option + '/'), undefined, station);
    case 'CanGRD':
      return plan(ids.map(id => frequency + id.split('_')[1] + '/'),
        alternatives(ids.map(id => {
          const [field, stat] = id.split('_');
          return '_' + (stat === 'anomaly' ? 'anom' : 'trend') + '_ps50km_' + escapeId(field) + '_';
        })), 'Some trends are unavailable for individual fields.');
    case 'CMIP5':
    case 'DCS':
      return plan(ids.map(id => experiment + frequency + (id.endsWith('_anom') ? 'anomaly/' : 'absolute/')),
        alternatives(ids.map(id => (id.endsWith('_anom') ? '_anom_' : '_abs_') + '.*_' + escapeId(id.replace(/_anom$/, '')) + '_')),
        'Includes all published percentiles.');
    case 'Climate indices':
      return plan([experiment], '_' + fields + '_');
    case 'SPEI':
      return plan(ids.map(id => experiment + id + '/'), '_SPEI_');
    case 'CMIP6':
    case 'CanDCS-U6':
      return plan([experiment], '_' + fields + '(-Pct[0-9]+)?_Sfc_', 'Includes all available reporting periods and percentiles.');
    default:
      return plan([''], undefined, 'Choose individual files in the archive.');
  }
}
