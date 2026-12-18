import { describe, expect, it } from 'vitest';
import { externalDatasets } from './catalogue';
import { hpfxDefaults, hpfxPlan } from './hpfx';
import { geotiff, mapUrl, qgisSource } from './qgis';
import { archiveFiles, datamartFile } from './qgisFiles';
import type { RegionalGrid } from './selection';

const now = new Date('2026-12-18T15:00:00Z');
const datasets = externalDatasets(undefined, now);
const get = (id: string) => datasets.find(d => d.id === id)!;
const hpfx = (key: string, fields: string[]) => qgisSource(get('HPFX:' + key), datasets, fields);

describe('QGIS connections', () => {
  it('distinguishes native files, related services and unsupported archive products', () => {
    const unavailable = datasets.filter(d => !qgisSource(d, datasets, [d.vars[0].id])).map(d => d.key);
    expect(unavailable.sort()).toEqual(['24 h accumulation', 'Coastal outlooks', 'DPQPE', 'Meteocode', 'NAEFS', 'Scribe']);
    expect(hpfx('Weather summaries', ['today'])).toMatchObject({ archive: true });
    expect(hpfx('SWOB partners', ['ab-firewx'])?.features?.map(v => v.id)).toEqual(['swob-partner-stations']);
    expect(hpfx('Climate stations', ['monthly'])?.features?.map(v => v.id)).toEqual(['climate-stations', 'climate-monthly']);
    expect(hpfx('AQHI', ['observation'])).toMatchObject({ archive: false, features: [{ id: 'aqhi-observations-realtime' }] });
    expect(hpfx('AQHI', ['forecast'])).toMatchObject({ archive: true, features: [{ id: 'aqhi-forecasts-realtime' }] });
    expect(hpfx('HRDPS PROGNOS', [])?.features?.[0].id).toBe('prognos-hrdps-realtime');
    expect(hpfx('RDAQA-Prelim', ['PM2.5_Sfc'])?.map?.layers[0].id).toBe('RDAQA-Prelim_10km_PM2.5');
    const water = hpfx('HRDPA watersheds', ['WATERSHED-24'])!.map!;
    expect(mapUrl(water.url, water.layers[0].id)).toBe('https://geo.weather.gc.ca/geomet?LAYERS=HRDPA.24F_WATERSHED');
  });

  it('matches the exact archive directory, field, level and allowed filename', () => {
    const d = get('HPFX:HRDPS');
    const listing = hpfxPlan(d, ['TMP_AGL-2m'], hpfxDefaults(d, now), now).listing!;
    const path = listing.folders[0] + '006/';
    const file = '20261217T00Z_MSC_HRDPS_TMP_AGL-2m_RLatLon0.0225_PT006H.grib2';
    const names = ['../' + file, file + '.idx', file, file.replace('2m', '20m'), file.replace('HRDPS', 'HRDPS-WEonG')];
    expect(archiveFiles(listing, 0, path, names)).toEqual([{ name: file, url: path + file, format: 'GRIB2' }]);
  });

  it('respects per-directory scenario membership and excludes unrelated fields', () => {
    const d = get('HPFX:CanDCS-U6');
    const listing = hpfxPlan(d, ['AirTemp', 'PrecipAnomaly'],
      { ...hpfxDefaults(d, now), experiments: ['historical', 'ssp245'] }, now).listing!;
    const names = ['AirTemp', 'PrecipAnomaly', 'Precip'].map(field => 'ECCC_' + field + '-Pct10_Sfc_P1M.nc');
    const selected = listing.folders.map((folder, i) => archiveFiles(listing, i, folder, names).map(f => f.name));
    expect(selected).toEqual([names.slice(0, 1), names.slice(0, 2)]);
  });

  it('uses the same 1–6 hour Datamart cycle rule as the hourly series across year boundaries', () => {
    const file = (hour: number) => datamartFile('TMP_AGL-2m', '2026-01-01', hour)?.url;
    expect(file(0)).toBe('https://dd.weather.gc.ca/20251231/WXO-DD/model_hrdps/continental/2.5km/18/006/' +
      '20251231T18Z_MSC_HRDPS_TMP_AGL-2m_RLatLon0.0225_PT006H.grib2');
    expect(file(1)).toContain('/00/001/20260101T00Z');
    expect(file(6)).toContain('/00/006/20260101T00Z');
    expect(file(7)).toContain('/06/001/20260101T06Z');
    expect(file(24)).toBeUndefined();
    expect(datamartFile('../', '2026-01-01', 0)).toBeUndefined();
  });

  it('uses one validated source sample, the exact grid and UTC run or climate band', () => {
    const id = 'HRDPS.CONTINENTAL_TT', time = '2026-12-18T19:00:00Z';
    const grid: RegionalGrid = {
      run: '2026-12-18T18:00:00Z', bounds: [-116, 51, -115, 52], size: [28, 44],
      series: [{ field: { id, name: 't', title: 'Temperature', unit: '°C', group: '' }, times: [time] }],
    };
    const weather = new URL(geotiff(grid, id, time)!);
    expect(weather.searchParams.getAll('SIZE')).toEqual(['x(28)', 'y(44)']);
    expect(weather.searchParams.getAll('SUBSET')).toEqual(['x(-116,-115)', 'y(51,52)']);
    expect(Object.fromEntries(weather.searchParams)).toMatchObject({ REQUEST: 'GetCoverage', FORMAT: 'image/tiff',
      COVERAGEID: id, TIME: time, DIM_REFERENCE_TIME: grid.run, OUTPUTCRS: 'EPSG:4326' });
    for (const width of [7, 4, 0]) {
      const climate = new URL(geotiff({ ...grid, run: null, bands: { [id]: width } }, id, time)!);
      expect(climate.pathname).toBe('/geomet-climate');
      expect(climate.searchParams.get('RANGESUBSET')).toBe(width ? 'B' + time.slice(0, width) : null);
      expect(climate.searchParams.has('TIME')).toBe(false);
    }
    expect(geotiff(grid, id, grid.run!)).toBeUndefined();
    expect(geotiff({ ...grid, offset: -360 }, id, time)).toBeUndefined();
    expect(geotiff({ ...grid, size: [2001, 2001] }, id, time)).toBeUndefined();
  });
});
