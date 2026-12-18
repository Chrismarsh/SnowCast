import { expect, it } from 'vitest';
import type { Dataset, Field } from './catalogue';
import { wcsAvailability, wcsRequest, wcsSize, wcsTimeline, wcsTimes } from './wcs';

const field: Field = { id: 'RDPS_10km_AirTemp_2m', name: 'Air temperature', group: 'Temperature', unit: '°C' };
const box = [-117, 51, -115, 53];
const dataset = { source: 'GeoMet', key: 'RDPS', res: '10 km' } as Dataset;
const climate = { ...dataset, source: 'GeoMet Climate', key: 'CMIP6', res: '1°' };

it('reads short, long, fixed and calendar intervals without guessing a month length', () => {
  expect(wcsTimes('2026-12-16T14:30:00Z/2026-12-16T17:30:00Z/PT10M')).toHaveLength(19);
  expect(wcsTimes('2012-10-03T06:00:00Z/2026-12-16T06:00:00Z/PT6H').length).toBeGreaterThan(20000);
  expect(wcsTimes('2020/2020/PT0H')).toHaveLength(1);
  expect(wcsTimes('2019/2021/P1Y')).toEqual(['2019', '2020', '2021'].map(Date.parse));
  expect(wcsTimes('2024-01/2024-03/P1M')).toEqual(['2024-01', '2024-02', '2024-03'].map(Date.parse));
  expect(() => wcsTimes('2020/2021/PT0H')).toThrow();
  expect(() => wcsAvailability(field, false)).toThrow();
});

it('shifts seasonal lead months across February and pins the selected run', () => {
  const run = '2024-02-01T00:00:00Z';
  const info = [wcsAvailability(field, false, '2024-03/2024-05/P1M', '2024-02/2024-03/P1M', '2024-03')];
  const timeline = wcsTimeline([field], info, run);
  expect(timeline.times).toEqual([run, '2024-03-01T00:00:00Z', '2024-04-01T00:00:00Z']);
  const result = wcsRequest(dataset, box, info, timeline.series, timeline.run, run, timeline.times[1]);
  expect(result.count).toBe(2);
  expect(result.plan).toBeUndefined();
  expect(result.code).toContain('DIM_REFERENCE_TIME=run');
  expect(result.rCode).toContain('output <- "geomet_rdps.nc"');
});

it('uses one Climate band per year/month and no time parameter for fixed summaries', () => {
  const fields = ['CMIP6_ANNUAL', 'CMIP6_MONTHLY', 'CMIP6_2021-2040'].map(id => ({ ...field, id }));
  const info = fields.map((f, i) => wcsAvailability(f, true, ['2020/2021/P1Y', '2021-01/2021-02/P1M'][i]));
  const timeline = wcsTimeline(fields, info, '');
  expect(timeline.times[1]).toBe('2021-01-01T00:00:00Z');
  const result = wcsRequest(climate, box, info, timeline.series, null, timeline.times[1], timeline.times[2]);
  expect(result.count).toBe(4);
  expect(result.notes?.[0]).toContain('Period summaries');
  expect(result.code).toContain('"CMIP6_ANNUAL":4,"CMIP6_MONTHLY":7,"CMIP6_2021-2040":0');
  for (const script of [result.code, result.rCode]) {
    expect(script).toContain('geomet-climate?');
    expect(script).toContain('RANGESUBSET');
    expect(script).not.toContain('TIME=');
    expect(script).toContain('image/tiff');
  }
});

it('checks extent and request size before preparing scripts', () => {
  expect(wcsSize('1/12°', box)).toEqual([24, 24]);
  expect(wcsSize('100 m', box)[1]).toBe(2224);
  const info = [{ ...wcsAvailability(field, false, '2021'), extent: [-85, 40, -75, 50] }];
  const { series, times } = wcsTimeline([field], info, '');
  expect(wcsRequest(dataset, box, info, series, null, times[0], times[0]).error).toContain('Longitude');
  expect(wcsRequest({ ...dataset, res: '100 m' }, [-84, 41, -76, 49], info, series,
    null, times[0], times[0]).error).toContain('smaller region');
});

it('retains the curated footprint and NetCDF names on mixed WCS selections', () => {
  const mixed = [{ ...field, shortName: 'air_temperature' }, { ...field, id: 'HRDPS.EXTRA' }];
  const info = mixed.map(f => wcsAvailability(f, false, '2021'));
  const { series, times } = wcsTimeline(mixed, info, '');
  expect(series[0].field.name).toBe('air_temperature');
  const result = wcsRequest(dataset, [0, 5, 1, 6], info, series, null, times[0], times[0], 'HRDPS');
  expect(result.error).toContain('inside this grid');
});

it('rejects incompatible model runs and large selections before rendering code', () => {
  const forecast = wcsAvailability(field, false, '2021', '2021', '2021');
  const historical = wcsAvailability(field, false, '2013-01-01/2024-01-01/PT6H');
  const mixed = wcsTimeline([field, field], [forecast, historical], '');
  const { times, series } = wcsTimeline([field], [historical], '');
  expect(wcsRequest(dataset, box, [forecast, historical], mixed.series, mixed.run, times[0], times[0])
    .error).toContain('No shared run');
  expect(wcsRequest(dataset, box, [historical], series, null, times[0], times.at(-1)!).error).toContain('5,000');
});

it('requests OHPS in the advertised longitude interval while keeping the output in WGS84', () => {
  const data = { ...dataset, key: 'OHPS', res: '100 m' };
  const river = { ...field, id: 'OHPS_100m_RiverVelocity' };
  const run = '2026-12-16T06:00:00Z', valid = '2026-12-16T08:00:00Z';
  const info = [{ ...wcsAvailability(river, false, valid, run, run), extent: [-434.472012, 45.256504, -430.007794, 47.549511] }];
  const { series } = wcsTimeline([river], info, run);
  const bounds = [-73.55, 45.50, -73.51, 45.53];
  const result = wcsRequest(data, bounds, info, series, run, valid, valid);
  expect(result.error).toBeUndefined();
  expect(result.code).toContain('west, south, east, north = ' + JSON.stringify(bounds));
  expect(result.code).toContain('offset = -360');
  expect(result.code).toContain('x({west + offset},{east + offset})');
  expect(result.rCode).toContain('offset <- -360');
  expect(result.rCode).toContain('check("lon", lon + offset)');
  expect(wcsRequest(data, box, info, series, run, valid, valid).error).toContain('Longitude -74.47 to -70.01');
});
