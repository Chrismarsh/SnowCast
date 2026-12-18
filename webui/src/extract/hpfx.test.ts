import { describe, expect, it } from 'vitest';
import { externalDatasets } from './catalogue';
import { hpfxDefaults, hpfxOptions, hpfxPlan, hpfxRequest, hpfxSubset } from './hpfx';

const now = new Date('2026-12-16T03:00:00Z');
const archive = externalDatasets(undefined, now).filter(d => d.provider === 'HPFX');
const get = (key: string) => archive.find(d => d.key === key)!;
const defaults = (key: string) => hpfxDefaults(get(key), now);
const plan = (key: string, ids: string[]) => hpfxPlan(get(key), ids, defaults(key), now);

describe('HPFX archive', () => {
  it('keeps an actionable directory for each source, including point data', () => {
    for (const d of archive) {
      const p = hpfxPlan(d, [d.vars[0].id], hpfxDefaults(d, now), now);
      expect(p.error, d.id).toBeUndefined();
      expect(p.links[0]).toMatch(/^https:\/\/hpfx\.collab\.science\.gc\.ca\/(today|20261215)\//);
      if (p.listing) expect(() => new RegExp(p.listing!.pattern)).not.toThrow();
      else expect(p.note).toBeTruthy();
    }
    expect(plan('SWOB partners', ['ab-firewx']).links[0]).toMatch(/partners\/ab-firewx\/$/);
    expect(hpfxSubset(get('SWOB partners'))).toBe(false);
    expect(plan('NAEFS', ['APCP-SFC']).links[0]).toContain('/xml/20261215/00/APCP-SFC/raw/');
    expect(plan('Coastal outlooks', ['aspc']).links[0]).toContain('/20261215/coastal_flooding_risk_outlooks/aspc/');
  });

  it('uses inclusive UTC cycles and exact model and level tokens', () => {
    const d = get('HRDPS');
    const choice = { ...defaults('HRDPS'), start: '2026-12-14', hour: '12', first: '004' };
    const p = hpfxPlan(d, ['TMP_AGL-2m'], choice, now);
    expect(p.links).toEqual(['14','15'].map(day =>
      'https://hpfx.collab.science.gc.ca/202612' + day + '/WXO-DD/model_hrdps/continental/2.5km/12/'));
    expect(p.listing!.leads).toEqual(['004', '005', '006']);
    const pattern = new RegExp(p.listing!.pattern);
    const file = '20261215T12Z_MSC_HRDPS_TMP_AGL-2m_RLatLon0.0225_PT006H.grib2';
    expect(pattern.test(file)).toBe(true);
    expect(pattern.test(file.replace('HRDPS', 'HRDPS-WEonG'))).toBe(false);
    expect(pattern.test(file.replace('2m', '20m'))).toBe(false);
    expect(hpfxPlan(d, [], choice, now).error).toBeTruthy();
    expect(hpfxPlan(d, ['TMP_AGL-2m'], { ...choice, start: '2026-12-31' }, now).error).toBeTruthy();
  });

  it('accounts for product-specific subdirectories, accumulated fields and lead intervals', () => {
    const waves = plan('RDWPS', ['HTSGW_Sfc']);
    expect(waves.links[0]).toContain('national/2.5km/00/');
    expect(waves.listing!.leads).toEqual([]);
    const file = '20261215T00Z_MSC_RDWPS_HTSGW_Sfc_RLatLon0.0225_PT006H.grib2';
    expect(file).toMatch(new RegExp(waves.listing!.pattern));
    expect(file.replace('006', '008')).not.toMatch(new RegExp(waves.listing!.pattern));
    const runoff = plan('HRDLPS', ['Runoff-Accum_Sfc']);
    expect('_HRDLPS_Runoff-Accum006h_Sfc_').toMatch(new RegExp(runoff.listing!.pattern));
    expect(hpfxOptions(get('GDPS-GEML')).leads.slice(0, 3)).toEqual(['000', '006', '012']);
    expect(hpfxOptions(get('GEPS')).leads.filter(h => h >= '192').slice(0, 2)).toEqual(['192', '198']);
    expect(plan('HRDPA', ['HRDPA_APCP-Accum24h_Sfc_T12Z']).error).toMatch(/24-hour/);
  });

  it('generates both scripts and clips only when requested', () => {
    const p = plan('HRDPS', ['TMP_AGL-2m']);
    const subset = hpfxRequest(p, [-118, 51, -116, 52]);
    expect(subset.code).toContain('[-118,51,-116,52]');
    expect(subset.code).toContain('tile.to_netcdf');
    expect(subset.rCode).toContain('c(-118, 51, -116, 52)');
    expect(subset.rCode).toContain('ncvar_put');
    expect(subset.plan).toBeUndefined();
    expect(hpfxRequest(p, [-115, 51, -116, 52]).error).toBeTruthy();
    expect(hpfxRequest(p).code).not.toContain('xarray');
    expect(hpfxRequest(p).rCode).not.toContain('terra');
  });

  it('only lists compatible fields for each selected experiment', () => {
    const d = get('CanDCS-U6');
    const c = { ...defaults(d.key), experiments: ['historical', 'ssp245', 'ssp585'] };
    const p = hpfxPlan(d, ['AirTemp', 'PrecipAnomaly'], c, now);
    expect(p.links.map(url => url.split('10km/')[1])).toEqual(['historical/', 'scenarios/ssp245/', 'scenarios/ssp585/']);
    const patterns = p.listing!.patterns!.map(s => new RegExp(s));
    expect(patterns.map(re => re.test('_AirTemp-Pct10_Sfc_'))).toEqual([true, true, true]);
    expect(patterns.map(re => re.test('_PrecipAnomaly-Pct50_Sfc_'))).toEqual([false, true, true]);
    expect(patterns.some(re => re.test('_AirTempAnomaly-Pct50_Sfc_'))).toBe(false);
    const subset = hpfxPlan(d, ['PrecipAnomaly'], c, now);
    expect(subset.links).toEqual(p.links.slice(1));
    expect(plan(d.key, ['AirTempAnomaly']).error).toMatch(/No selected fields/);
    for (const experiments of [[], ['ssp370'], ['../']]) {
      expect(hpfxPlan(d, ['AirTemp'], { ...c, experiments }, now).listing).toBeUndefined();
    }
  });

  it('respects reporting periods and matches each climate archive directory once', () => {
    const experiments = ['historical', 'RCP2.6'];
    const monthly = (key: string) => ({ ...defaults(key), experiments, period: 'monthly' });
    const dcs = hpfxPlan(get('DCS'), ['TMEAN_anom', 'TMEAN', 'TMIN'], monthly('DCS'), now);
    expect(dcs.links).toHaveLength(2);
    expect(dcs.links.every(link => link.endsWith('monthly_ens/absolute/'))).toBe(true);
    expect(dcs.listing!.pattern).not.toContain('anom');
    const cmip = hpfxPlan(get('CMIP5'), ['TEMP_anom', 'SNDPT_anom'], monthly('CMIP5'), now);
    expect(cmip.links).toHaveLength(2);
    expect(cmip.listing!.pattern).toContain('TEMP');
    expect(cmip.listing!.pattern).not.toContain('SNDPT');
    for (const d of archive.filter(d => hpfxOptions(d).experiments.length)) {
      const c = { ...hpfxDefaults(d, now), experiments: hpfxOptions(d).experiments };
      const p = hpfxPlan(d, d.vars.map(v => v.id), c, now);
      expect(new Set(p.links).size).toBe(p.links.length);
      expect(p.listing!.patterns).toHaveLength(p.links.length);
      expect(p.links.length).toBeGreaterThanOrEqual(c.experiments.length);
    }
  });

  it('enables local clipping on gridded products and georeferenced features', () => {
    for (const key of ['GEPS', 'CanSIPS', 'CAPS', 'CanGRD', 'HRDLPS', 'CanDCS-U6', 'HRDPS PROGNOS',
      'AHCCD', 'Weather summaries', 'HRDPA watersheds', 'Coastal flooding']) {
      expect(hpfxSubset(get(key)), key).toBe(true);
    }
    expect(hpfxSubset(get('AQHI'), ['forecast'])).toBe(true);
    expect(hpfxSubset(get('AQHI'), ['observation', 'forecast'])).toBe(false);
    expect(hpfxSubset(get('DPQPE'))).toBe(false);
    const p = hpfxRequest(plan('HRDPA watersheds', ['WATERSHED-06']), [-68, 45, -66, 47]);
    expect(p.code).toContain('".shp", ".shx", ".dbf", ".prj"');
    expect(p.rCode).toContain('".shp", ".shx", ".dbf", ".prj"');
  });
});
