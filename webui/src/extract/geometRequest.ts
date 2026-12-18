import { geoContains, geoSize } from './geometDomain';
import type { GeoProduct } from './geometFields';
import { geoSnippet } from './geometSnippet';
import { geoRSnippet } from './geometSnippetR';
import { planExport } from './netcdf';
import { running, windowSeries, type TimedField } from './geometTimes';
import { validRegion, type Result } from './selection';

export function rangeOptions(timeline: TimedField[], run: string | null, convert: boolean) {
  const perField = timeline.map(({ field, times }) =>
    convert && running(field) ? times.filter(t => t !== run) : times);
  const times = [...new Set(perField.flat())].sort();
  const latest = [...times].reverse().find(t => perField.every(ts => ts.includes(t)));
  if (!times.length) return { times, start: '', end: '', latest };
  // Default to the first six forecast hours, or the most recent day of
  // analyses. Include at least one sample of each selected cadence.
  const last = times.at(-1)!;
  let start = times[0], end = last;
  if (run) {
    const first = perField.map(ts => ts.find(t => t > run) ?? ts[0]).filter(Boolean).sort();
    start = first[0];
    const six = Date.parse(run) + 6 * 3600000;
    end = times.find(t => t >= first.at(-1)! && Date.parse(t) >= six) ?? last;
  } else {
    const earliest = perField.map(ts => ts.at(-1)!).sort()[0];
    start = times.find(t => t === earliest || Date.parse(t) > Date.parse(last) - 86400000) ?? last;
  }
  return { times, start, end, latest };
}

export function geoRequest(product: GeoProduct, bounds: number[], timeline: TimedField[],
                           run: string | null, start: string, end: string, convert: boolean): Result {
  if (!validRegion(bounds)) return { error: 'Enter a valid region with west < east and south < north.' };
  if (!geoContains(product, bounds)) {
    return { error: 'Keep the whole box inside this grid. Move it or reset the region.' };
  }
  if (!timeline.length) return { error: 'Select at least one variable.' };
  if (!start || !end || start > end) return { error: 'Choose a valid start and end time in order.' };
  const series = windowSeries(timeline, run, start, end, convert);
  const missing = series.find(s => !s.times.length);
  if (missing) return { error: `No ${missing.field.title} samples in this period. Widen the time range or deselect the field.` };
  const size = geoSize(product, bounds);
  const count = series.reduce((n, s) => n + s.times.length + Number(!!s.previous), 0);
  const notes: string[] = [];
  const union = new Set(series.flatMap(s => s.times));
  if (series.some(s => s.times.length !== union.size)) {
    notes.push('Times differ by field. Missing samples are left as NaN.');
  }
  if (series.some(s => s.field.processing === 'hourly' &&
    s.times.some((t, i) => i > 0 && Date.parse(t) - Date.parse(s.times[i - 1]) > 3600000))) {
    notes.push('Some 1 h totals are spaced more than an hour apart and leave gaps.');
  }
  if (series.some(s => s.previous)) notes.push('Includes preceding samples to convert accumulations.');
  if (count > 250 || count * size[0] * size[1] > 125_000_000) {
    notes.push('Large download. Try a smaller area, fewer variables or a shorter period first.');
  }
  const plan = planExport({
    source: product, bounds, run, convert: !!run && convert,
    fields: series.map(s => ({ id: s.field.id, times: s.times, previous: s.previous ?? null })),
  }, size, union.size, count);
  return {
    code: geoSnippet(product, bounds, size, run, series, convert),
    rCode: geoRSnippet(product, bounds, size, run, series, convert),
    count, notes, plan, grid: { bounds, size, run, series },
  };
}
