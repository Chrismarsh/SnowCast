import { describe, expect, it } from 'vitest';
import { geoFields, geoPresets } from './geometFields';

const forecasts = ['HRDPS', 'GDPS', 'CAPS'] as const;

describe('GeoMet land surface fields', () => {
  it('keeps WCS IDs, NetCDF names and visible labels unambiguous', () => {
    const expected = { HRDPS: 36, GDPS: 32, CAPS: 35, HRDPA: 6 };
    for (const product of [...forecasts, 'HRDPA'] as const) {
      const fields = geoFields(product);
      expect(fields).toHaveLength(expected[product]);
      for (const key of ['id', 'name', 'title'] as const) {
        expect(new Set(fields.map(f => f[key])).size).toBe(fields.length);
      }
      for (const field of fields) {
        expect(field.id.startsWith(product)).toBe(true);
        expect(field.name).toMatch(/^[a-z][a-z0-9_]*$/);
        expect(field.unit).toBeTruthy();
      }
    }
  });

  it('uses the 2 m humidity field, product-specific wind units and reported soil depths', () => {
    expect(geoFields('HRDPS')).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'HRDPS.CONTINENTAL_HU_2m', name: 'specific_humidity_2m', unit: 'kg/kg' }),
      expect.objectContaining({ id: 'HRDPS.CONTINENTAL_I1', name: 'soil_water_0_10cm', unit: 'm³/m³' }),
      expect.objectContaining({ id: 'HRDPS.CONTINENTAL_I1_0-1cm', name: 'soil_water_0_1cm' }),
    ]));
    for (const product of forecasts) {
      const fields = geoFields(product);
      expect(fields[0]).toMatchObject({ name: 'air_temperature_2m', unit: '°C' });
      expect(fields.find(f => f.name === 'wind_direction_40m')?.unit).toBe(product === 'GDPS' ? 'deg true' : '°');
      expect(fields.some(f => f.name === 'swe')).toBe(product !== 'GDPS');
    }
  });

  it('distinguishes running totals, one-hour totals, instantaneous rates and snowpack storage', () => {
    for (const product of forecasts) {
      const fields = geoFields(product);
      expect(fields.filter(f => f.processing === 'amount').map(f => f.name)).toEqual([
        'precipitation', 'rain', 'snowfall', 'freezing_rain', 'ice_pellets',
      ]);
      expect(fields.filter(f => f.processing === 'energy')).toEqual(fields.filter(f => f.unit === 'J/m²'));
      expect(fields.find(f => f.name === 'instant_precipitation_rate')?.processing).toBeUndefined();
      expect(fields.find(f => f.name === 'swe')?.processing).toBeUndefined();
    }
    expect(forecasts.flatMap(p => geoFields(p)).filter(f => f.processing === 'hourly').map(f => f.id))
      .toEqual(['HRDPS.CONTINENTAL.DIAG_PR_PT1H', 'GDPS_15km_Precip-Accum1h']);
  });

  it('preserves HRDPA stages and analysis end times without forecast processing', () => {
    expect(geoPresets('HRDPA')).toEqual([]);
    const fields = geoFields('HRDPA');
    expect(fields[0].id).toBe('HRDPA_2.5km_Precip-Accum6h');
    for (const field of fields) {
      expect(field.unit).toBe('mm');
      expect(field.processing).toBeUndefined();
      expect(field.title).toContain(field.id.includes('Prelim') ? 'Preliminary' : 'Final');
      expect(field.title).toContain(field.id.endsWith('6h') ? '6 h' :
        field.id.endsWith('T06Z') ? '24 h ending 06 UTC' : '24 h ending 12 UTC');
    }
  });
});

describe.each(forecasts)('%s presets', product => {
  const fields = geoFields(product);
  const presets = geoPresets(product);
  const names = (id: string) => presets.find(p => p.id === id)!.ids.map(key => fields.find(f => f.id === key)!.name);

  it('pairs wind speed and optional direction at a single height, retaining 2 m thermodynamics', () => {
    for (const height of [10, 40]) {
      const forcing = [
        'air_temperature_2m', 'specific_humidity_2m', 'surface_pressure', 'precipitation',
        'downward_shortwave', 'downward_longwave', `wind_speed_${height}m`,
      ];
      expect(names('core' + height)).toEqual(forcing);
      expect(names('dir' + height)).toEqual([...forcing, `wind_direction_${height}m`]);
    }
  });

  it('includes only available levels and variables in the wind, profile and evaluation sets', () => {
    expect(names('wind')).toEqual(['wind_speed_10m', 'wind_direction_10m', 'wind_speed_40m', 'wind_direction_40m']);
    expect(names('profile')).toEqual([
      'wind_speed_40m', 'wind_direction_40m', 'air_temperature_40m', 'specific_humidity_40m',
      ...(product === 'GDPS' ? [] : ['relative_humidity_40m', 'dew_point_40m', 'air_density_40m']),
    ]);
    expect(names('states')).toContain('snow_depth');
    expect(names('states')).toContain('sensible_heat_flux');
    expect(names('states')).not.toContain('snowfall');
  });
});
