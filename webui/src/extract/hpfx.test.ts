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
});
