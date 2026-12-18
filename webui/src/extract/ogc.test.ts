import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { coverages, describe, features } from './ogc';
import { apiScripts } from './ogcScripts';

const bounds = [-122, 48, -115, 55];
const stations = features('hydrometric-stations', bounds, '', '');
const daily = features('hydrometric-daily-mean', bounds, '2012-01-01', '2012-01-02');
const links = [{ href: 'https://api.weather.gc.ca/collections/example/coverage?f=NetCDF', type: 'application/x-netcdf' }];
const props = { pr: { title: 'Precipitation' } };

it('uses a region for every feature collection and dates only for timed items', () => {
  const station = new URL(stations.url);
  expect(station.pathname).toBe('/collections/hydrometric-stations/items');
  expect(station.searchParams.get('bbox')).toBe(bounds.join(','));
  expect(station.searchParams.has('datetime')).toBe(false);
  expect(new URL(daily.url).searchParams.get('datetime')).toBe('2012-01-01T00:00:00Z/2012-01-02T23:59:59Z');
  expect(() => features('climate-hourly', bounds, '2012-02-30', '2012-03-15')).toThrow();
  expect(() => features('swob-realtime', bounds, '2012-03-01', '2012-02-01')).toThrow();
  expect(() => features('weather-alerts', [100, 20, 10, 20], '', '')).toThrow();
  expect(() => features('../invalid', bounds, '', '')).toThrow();
});

it('uses the advertised native format and a closed monthly time range with axis selections', () => {
  const id = 'climate:dcs:projected:monthly:absolute';
  const c = describe({ links, extent: {
    temporal: { interval: [['2006-01', '2100-12']] }, percentile: { interval: [[5, 50, 95]] },
    scenario: { interval: [['RCP2.6', 'RCP4.5']] },
  } }, props);
  c.experiments!.selected = ['RCP4.5'];
  const [file] = coverages(id, bounds, c);
  const request = new URL(file.url);
  expect(file.name).toBe('climate-dcs-projected-monthly-absolute-pr-RCP4.5.nc');
  expect(request.pathname).toBe('/collections/' + id + '/coverage');
  expect(Object.fromEntries(request.searchParams)).toEqual({
    f: 'NetCDF', bbox: bounds.join(','), properties: 'pr',
    datetime: '2100-12/2100-12', subset: 'percentile(50),scenario(RCP4.5)',
  });
  c.period!.from = '2005-11';
  expect(() => coverages(id, bounds, c)).toThrow();
  const mean = describe({ links, extent: {
    temporal: { interval: [['2030', '2040']] }, 'P20Y-Avg': { interval: [['2021-2040', '2041-2060']] },
  } }, props);
  expect(mean.period).toBeUndefined();
});

it('keeps experiments and fields scoped to each collection and prevents duplicate file writes', () => {
  const id = 'climate:candcsu6:projected:annual:P30Y-Avg';
  const c = describe({ links, extent: {
    scenario: { interval: [['SSP126', 'SSP245', 'SSP585']] }, 'P30Y-Avg': { interval: [['2021-2050']] },
  } }, { AirTempAnomaly: {}, PrecipAnomaly: {} });
  expect(c.experiments!.selected).toEqual(['SSP126']);
  c.property = 'PrecipAnomaly';
  c.experiments!.selected = ['SSP585', 'SSP126', 'SSP126'];
  const files = coverages(id, bounds, c);
  expect(files.map(f => f.experiment)).toEqual(['SSP126', 'SSP585']);
  const script = apiScripts(files, false);
  for (const file of files) {
    const query = new URL(file.url).searchParams;
    expect(query.get('properties')).toBe('PrecipAnomaly');
    expect(query.get('subset')).toBe('P30Y-Avg(2021-2050),scenario(' + file.experiment + ')');
    expect(file.name).toContain('-PrecipAnomaly-' + file.experiment + '.nc');
    for (const code of [script.code, script.rCode]) {
      expect(code).toContain(file.name);
      expect(code).toContain(file.url);
    }
  }
  c.experiments!.selected = [];
  expect(() => coverages(id, bounds, c)).toThrow('Select at least one experiment');
  c.experiments!.selected = ['SSP370'];
  expect(() => coverages(id, bounds, c)).toThrow('available field');
  c.experiments!.selected = ['SSP126'];
  c.property = 'Precip';
  expect(() => coverages(id, bounds, c)).toThrow('available field');
});

it('checks the special RDPA accumulation hours and keeps the native GRIB', () => {
  const c = describe({ links: [{ ...links[0], type: 'application/x-grib2' }],
    extent: { temporal: { interval: [['2011-04-06T12Z', '2012-10-02T12Z']] } } }, props);
  const id = 'weather:rdpa:15km:24f';
  expect(coverages(id, bounds, c)[0].name).toMatch(/\.grib2$/);
  c.period!.from = '2012-01-01T06Z';
  expect(() => coverages(id, bounds, c)).toThrow();
  c.period!.from = '2012-01-01T12Z';
  expect(new URL(coverages(id, bounds, c)[0].url).searchParams.get('datetime')).toBe('2012-01-01T12Z/2012-10-02T12Z');
});

it.runIf(spawnSync('python', ['--version']).status === 0)('runs the scripts against short pages and a native response', () => {
  const grid = describe({ links, extent: {} }, props);
  const [raster] = coverages('climate:cmip5:projected:annual:anomaly', bounds, grid);
  const pages = apiScripts([stations, daily], true);
  const native = apiScripts([raster], false);
  expect(pages.rCode).toContain(stations.url);
  expect(pages.rCode).toContain('offset <- offset + n');
  expect(native.rCode).toContain(raster.url);
  const run = spawnSync('python', ['-c', `
import io, json, os, tempfile, urllib.request
from pathlib import Path
tmp = tempfile.TemporaryDirectory()
os.chdir(tmp.name)
def mock(url, timeout):
    if '/coverage?' in url:
        return io.BytesIO(b'CDF')
    offset = int(url.split('&offset=')[1])
    assert offset in (0, 2)
    return io.BytesIO(json.dumps({"features": [{}, {}], "links": [{"rel": "next"}] if offset == 0 else []}).encode())
urllib.request.urlopen = mock
${pages.code}
assert len(list(folder.glob("*.geojson"))) == 4
${native.code}
assert (folder / "${raster.name}").read_bytes() == b'CDF'
`], { encoding: 'utf8' });
  expect(run.status, run.stderr).toBe(0);
});

it('pins the CanSIPS initialization month and uses CoverageJSON for regional hindcasts', () => {
  const c = describe({ links: [{ ...links[0], type: 'application/x-grib2' }],
    extent: { reference_time: { interval: [['1990-01', '2020-12']] }, member: { interval: [[1, 40]] },
      period: { interval: ['P00M', 'P01M'] } } }, props);
  expect(c.axes.member).toHaveLength(40);
  c.run!.month = '2019-06';
  const [file] = coverages('weather:cansips:100km:hindcast', bounds, c);
  const query = new URL(file.url).searchParams;
  expect(file.name).toMatch(/\.covjson$/);
  expect(query.get('f')).toBe('json');
  expect(query.get('subset')).toBe('member(1),period(P00M),reference_time(2019-06)');
  const member = describe({ links, extent: {
    reference_time: { interval: [['2013-04', '2026-04']] }, member: { interval: [[1, 20]] },
  } }, props);
  const q = new URL(coverages('weather:cansips:250km:forecast:members', bounds, member)[0].url).searchParams;
  expect(q.get('subset')).toBe('member(1)');
  expect(q.get('datetime')).toBe('2026-04/2026-04');
  c.run!.month = '2021-01';
  expect(() => coverages('weather:cansips:100km:hindcast', bounds, c)).toThrow();
});
