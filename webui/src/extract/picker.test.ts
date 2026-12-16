import { describe, expect, it } from 'vitest';
import type { Dataset, Field } from './catalogue';
import { allDatasets, allSources, matchesField, searchDatasets, tokenize } from './picker';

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
  name: 'Stations', vars: [{ id: 'hydrometric-stations', name: 'Monitoring stations', group: 'Data collections' }] };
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

  it('matches exact heights, including decimals, and requires all terms on one field', () => {
    const temp = { ...wind, id: 'TT', name: 'Température at 1.5 m', level: '1.5 m', group: 'Air' };
    expect(matchesField(temp, tokenize('temperature 1.5 m'))).toBe(true);
    expect(matchesField(temp, tokenize('15 m'))).toBe(false);
    expect(matchesField({ ...temp, level: undefined }, tokenize('5m'))).toBe(false);
    expect(searchDatasets([{ ...model, vars: [wind, temp] }], sections, allSources, 'wind 1.5 m').rows).toHaveLength(0);
  });
});
