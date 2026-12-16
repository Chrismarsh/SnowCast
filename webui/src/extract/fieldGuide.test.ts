import { describe, expect, it } from 'vitest';
import { externalDatasets, landProduct, type Dataset } from './catalogue';
import { fieldMeaning } from './fieldGuide';
import { geoFields } from './geometFields';

const products = externalDatasets();
const product = (id: string) => products.find(d => d.id === id)!;
function meaning(dataset: string, id: string) {
  const d = product(dataset);
  return fieldMeaning(d, d.vars.find(f => f.id === id)!);
}

describe('variable guide', () => {
  it('distinguishes daily means from instantaneous hydrometric peaks', () => {
    expect(meaning('GeoMet API:HYDAT', 'hydrometric-annual-statistics')).toContain('daily averages');
    expect(meaning('GeoMet API:HYDAT', 'hydrometric-annual-peaks')).toContain('instantaneous');
  });

  it('explains all curated GeoMet and Datamart fields', () => {
    for (const d of products) {
      const model = landProduct(d);
      const fields = model ? geoFields(model) : d.provider === 'Datamart' ? d.vars : [];
      for (const f of fields) expect(meaning(d.id, f.id), f.id).toBeTruthy();
    }
    expect(meaning('GeoMet:HRDPA', 'HRDPA-Prelim_2.5km_Precip-Accum6h')).toContain('preliminary analysis uses');
    expect(meaning('GeoMet:HRDPA', 'HRDPA_2.5km_Precip-Accum6h')).toContain('final analysis runs later');
  });

  it('distinguishes snow thickness, stored water and snowfall across sources', () => {
    const snowcast: Dataset = { ...product('archive'), provider: 'SnowCast' };
    const chm = (id: string) => fieldMeaning(snowcast, { id, name: id, group: 'Model outputs' });
    expect(chm('swe')).toContain('melted');
    expect(chm('snowdepthavg')).toContain('thickness');
    expect(chm('t')).toContain('air');
    expect(chm('swe')).toBe(meaning('HPFX:HRDPS', 'SDWE_Sfc'));
    expect(chm('snowdepthavg')).toBe(meaning('GeoMet:HRDPS', 'HRDPS.CONTINENTAL_SD'));
    expect(meaning('GeoMet:HRDPS', 'HRDPS.CONTINENTAL_SN')).toContain('falling snow');
  });

  it('retains the meaning of climate anomalies and ensemble percentiles', () => {
    for (const d of products.filter(d => d.source === 'GeoMet Climate')) {
      expect(d.vars.filter(f => !fieldMeaning(d, f)).map(f => f.id), d.key).toEqual([]);
    }
    const median = meaning('GeoMet Climate:CMIP6', 'CMIP6_SnowDepthAnomaly-Pct50_1900-2014_P1Y');
    expect(median).toContain('reference period');
    expect(median).toContain('ensemble median');
    expect(meaning('GeoMet Climate:CMIP6', 'CMIP6_SnowDepth-Pct5_1900-2014_P1Y')).toContain('5th percentile');
  });

  it('distinguishes a threshold probability from a percentile, average or individual forecast', () => {
    expect(meaning('GeoMet:GEPS', 'GEPS.DIAG.12_SNMM.ERGE2.5')).toContain('at least 2.5 mm of liquid water equivalent over 12 hours');
    expect(meaning('GeoMet:CanSIPS', 'CanSIPS_100km_AirTemp-ProbGT10Pct-2m')).toContain('Chance of exceeding the 10th percentile');
    expect(meaning('GeoMet:GEPS', 'GEPS.DIAG.6_PRMM.ERC50')).toContain('ensemble median');
    expect(meaning('GeoMet:GEPS', 'GEPS.DIAG.3_TT.ERMEAN')).toContain('average across ensemble members');
    expect(meaning('GeoMet:RESPS', 'RESPS-Atlantic-North-West_9km_StormSurge_01')).toContain('one simulation');
  });

  it('respects the current reference axes and separates wave heights from surge', () => {
    expect(meaning('GeoMet:CIOPS-East', 'CIOPS-East_SeaWaterVelocityX_1.5m')).toContain('X-axis');
    expect(meaning('GeoMet:GDWPS', 'GDWPS_25km_HTSGW_PT1H')).toContain('highest third');
    expect(meaning('HPFX:GDWPS', 'HTSGW_Sfc')).toContain('highest third');
    expect(meaning('GeoMet:GDSPS', 'GDSPS_15km_StormSurge')).toContain('water level');
  });

  it('avoids guessing for unknown or similarly named variables and collections', () => {
    const d = product('GeoMet:HRDPS');
    for (const name of ['Snow depth uncertainty', 'Probability of precipitation', 'constructor']) {
      expect(fieldMeaning(d, { id: 'other', name, group: 'Other' })).toBeUndefined();
    }
    expect(fieldMeaning({ ...d, api: true }, d.vars[0])).toBeUndefined();
  });
});
