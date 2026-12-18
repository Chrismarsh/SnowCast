import { describe, expect, it } from 'vitest';
import { externalDatasets, type Dataset, type Field } from './catalogue';
import { allDatasets, allSources, matchesField, searchDatasets, tokenize } from './picker';
import { noGrid, resolutionOptions, spatialInfo } from './spatial';

const sections = { NWP: 'Numerical weather prediction', Hydrology: 'Hydrology' };
const wind: Field = { id: 'HRDPS.CONTINENTAL_WD_40m', name: 'Wind direction at 40 m', group: 'Wind', level: '40 m' };
const model: Dataset = {
  key: 'HRDPS', id: 'weather', name: 'Continental forecast', cat: 'NWP', row: 'NWP|hrdps', res: '2.5 km',
  provider: 'GeoMet', source: 'GeoMet', tag: 'GeoMet', kind: 'WCS', url: '', description: '', documentation: '',
  vars: [wind], coverage: { short: 'Recent runs', detail: '' },
};
const archive: Dataset = { ...model, id: 'archive', provider: 'HPFX', source: 'HPFX', tag: 'HPFX', kind: 'GRIB2',
  vars: [{ ...wind, id: 'WD_AGL-40m' }] };
const stations: Dataset = { ...model, id: 'api', key: 'HYDAT', row: 'Hydrology|hydat', cat: 'Hydrology',
  kind: 'OGC Features', res: '', name: 'Stations',
  vars: [{ id: 'hydrometric-stations', name: 'Monitoring stations', group: 'Data collections' }] };
const data = [model, stations, archive];

describe('dataset filters', () => {
  it('counts paired datasets once and keeps station data', () => {
    const { rows, counts } = searchDatasets(data, sections, allSources, '');
    expect(counts).toEqual({ [allDatasets]: 2, NWP: 1, Hydrology: 1 });
    expect(rows[0].choices.map(c => c.dataset.id)).toEqual(['weather', 'archive']);
    expect(searchDatasets(data, sections, 'HPFX', '').rows[0].dataset).toBe(archive);
    expect(searchDatasets(data, sections, allSources, 'hydrometric').rows[0].dataset).toBe(stations);
  });

  it('forwards only variable terms and keeps sources with matching fields', () => {
    expect(searchDatasets(data, sections, allSources, 'HRDPS wind 40 m').rows[0].choices
      .map(c => c.filter)).toEqual(['wind 40m', 'wind 40m']);
    expect(searchDatasets(data, sections, allSources, wind.id).rows[0].choices).toHaveLength(1);
    expect(searchDatasets(data, sections, allSources, 'HRDPS wind 2 m').rows).toHaveLength(0);
    expect(searchDatasets(data, sections, allSources, 'numerical').rows[0].choices[0].filter).toBe('');
  });

  it('combines type, resolution and source with search before grouping and counting', () => {
    const result = searchDatasets(data, sections, allSources, 'wind 40 m', 'Spatial', '2.5 km');
    expect(result.counts).toEqual({ [allDatasets]: 1, NWP: 1 });
    expect(result.rows[0].choices.map(c => c.filter)).toEqual(['wind 40m', 'wind 40m']);
    expect(searchDatasets(data, sections, 'HPFX', '', 'Spatial', '2.5 km').rows[0].dataset).toBe(archive);
    expect(searchDatasets(data, sections, 'HPFX', '', 'Point').rows).toHaveLength(0);
    expect(searchDatasets(data, sections, allSources, '', 'Point').rows[0].dataset).toBe(stations);
    expect(searchDatasets(data, sections, allSources, '', '', noGrid).counts).toEqual({ [allDatasets]: 1, Hydrology: 1 });
  });

  it('matches exact heights, including decimals, and requires all terms on one field', () => {
    const temp = { ...wind, id: 'TT', name: 'Température at 1.5 m', level: '1.5 m', group: 'Air' };
    expect(matchesField(temp, tokenize('temperature 1.5 m'))).toBe(true);
    expect(matchesField(temp, tokenize('15 m'))).toBe(false);
    expect(matchesField({ ...temp, level: undefined }, tokenize('5m'))).toBe(false);
    expect(searchDatasets([{ ...model, vars: [wind, temp] }], sections, allSources, 'wind 1.5 m').rows).toHaveLength(0);
  });
});

describe('catalogue geography', () => {
  const all = externalDatasets();
  const info = (id: string) => spatialInfo(all.find(d => d.id === id)!);

  it('labels every product and distinguishes sites, areas, rasters and radar images', () => {
    expect(all.filter(d => ['', '—', 'Grid size unknown', 'Features'].includes(spatialInfo(d).grid))).toEqual([]);
    expect(info('GeoMet API:HYDAT')).toEqual({ type: 'Point', grid: 'Stations', resolutions: [noGrid] });
    expect(info('HPFX:City weather').type).toBe('Point');
    expect(info('GeoMet API:Forecast zones')).toEqual({ type: 'Spatial', grid: 'Regions', resolutions: [noGrid] });
    expect(info('HPFX:HRDPA watersheds').type).toBe('Spatial');
    expect(info('HPFX:DPQPE')).toEqual({ type: 'Spatial', grid: 'Radar maps', resolutions: [noGrid] });
    expect(info('GeoMet API:CanGRD').grid).toBe('50 km');
    expect(info('GeoMet API:CanDCS-U6').grid).toBe('1/12°');
  });

  it('matches each API collection spacing without converting angular grids to kilometres', () => {
    expect(info('GeoMet API:RDPA').resolutions).toEqual(['10 km', '15 km']);
    expect(info('GeoMet API:CanSIPS').resolutions).toEqual(['100 km', '250 km']);
    for (const size of ['10 km', '15 km']) {
      const { rows } = searchDatasets(all, sections, 'GeoMet', 'RDPA', 'Spatial', size);
      const rdpa = rows.find(r => r.dataset.id === 'GeoMet API:RDPA')!;
      const terms = tokenize(rdpa.choices[0].filter);
      expect(rdpa.dataset.vars.find(v => matchesField(v, terms))?.name).toContain(size);
    }
    const snow = { ...model, key: 'SnowCast', kind: 'COG', res: '0.001°' };
    const sizes = resolutionOptions([...all, snow]);
    expect(sizes.slice(0, 5)).toEqual(['100 m', '500 m', '1 km', '2 km', '2.5 km']);
    expect(sizes.slice(-8)).toEqual(['0.001°', '0.022° × 0.031°', '1/12°', '0.09°', '0.2°', '0.5°', '1°', noGrid]);
    expect(spatialInfo({ ...snow, res: '' })).toMatchObject({ type: 'Spatial', grid: 'Grid size unknown' });
  });
});
