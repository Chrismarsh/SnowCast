import { describe, expect, it } from 'vitest';
import { geoFields } from './geometFields';
import { geoRequest, rangeOptions } from './geometRequest';
import { availability, commonRuns, schedule, timestamps, windowSeries } from './geometTimes';

const t = (lead: number) => new Date(Date.UTC(2026, 11, 31, lead)).toISOString().replace('.000Z', 'Z');
const interval = (start: number, end: number, hours: number) => `${t(start)}/${t(end)}/PT${hours}H`;
const box = [-116, 50, -115, 51];
const fields = geoFields('GDPS');
const find = (name: string) => fields.find(f => f.name === name)!;

describe('GeoMet advertised time dimensions', () => {
  it('supports explicit lists, regular steps, singletons and zero-duration intervals', () => {
    expect(timestamps([interval(0, 3, 1), t(3), t(6)].join(','))).toEqual([0, 1, 2, 3, 6].map(n => Date.parse(t(n))));
    expect(timestamps(interval(0, 0, 0))).toEqual(timestamps(t(0)));
    for (const bad of ['', 'null', interval(0, 12, 0), interval(6, 0, 1), '2026-12-31/bad/PT1H']) {
      expect(() => timestamps(bad)).toThrow();
    }
    expect(() => availability('GDPS', t(0))).toThrow(/initialization/);
    expect(() => availability('CAPS', t(0), interval(0, 12, 12), t(24))).toThrow(/initialization/);
  });

  it('intersects cycles per layer and preserves irregular valid leads across a year boundary', () => {
    const a = availability('GDPS', [0, 1, 2, 5].map(n => t(24 + n)).join(','), interval(0, 24, 12), t(24));
    const b = availability('GDPS', interval(15, 18, 3), interval(0, 12, 12), t(12));
    expect(commonRuns([a, b])).toEqual([t(0), t(12)]);
    const rows = schedule([find('wind_speed_40m'), find('snow_density')], [a, b], t(12));
    expect(rows[0].times).toEqual([12, 13, 14, 17].map(t));
    expect(rows[1].times).toEqual([15, 18].map(t));
    const options = rangeOptions(rows, t(12), false);
    expect(options.latest).toBeUndefined();
    expect(options.start).toBe(t(13));
    expect(options.end).toBe(t(18));
    expect(geoRequest('GDPS', box, rows, t(12), t(13), t(14), false).error).toMatch(/Snow density/);
    const valid = geoRequest('GDPS', box, rows, t(12), t(13), t(18), false);
    expect(valid.count).toBe(5);
    expect(valid.notes?.join()).toContain('NaN');
  });

  it('counts preceding samples for conversion and never differences fixed-hour fields', () => {
    const rows = ['downward_shortwave', 'precipitation', 'precipitation_1h'].map((name, i) => ({
      field: find(name), times: [0, 1, 2, 5].slice(i ? 1 : 0).map(t),
    }));
    const converted = windowSeries(rows, t(0), t(2), t(5), true);
    expect(converted.map(s => s.previous)).toEqual([t(1), t(1), undefined]);
    expect(windowSeries(rows, t(0), t(0), t(1), true)[0].times).toEqual([t(1)]);
    expect(rangeOptions(rows, t(0), true).latest).toBe(t(5));
    const request = (convert: boolean) => geoRequest('GDPS', box, rows, t(0), t(2), t(5), convert);
    expect(request(true).count).toBe(8);
    expect(JSON.parse(request(true).plan!.body)).toEqual({
      source: 'GDPS', bounds: box, run: t(0), convert: true,
      fields: rows.map(({ field }, i) => ({ id: field.id, times: [t(2), t(5)], previous: i < 2 ? t(1) : null })),
    });
    expect(request(true).notes?.join()).toContain('leave gaps');
    expect(request(false).count).toBe(6);
    expect(geoRequest('GDPS', box, rows, t(0), t(2), t(1), true).error).toBeTruthy();
    expect(geoRequest('CAPS', box, rows, t(0), t(1), t(2), false).error).toMatch(/inside/);
  });

  it('allows 60 GeoMet requests and counts the preceding sample against that limit', () => {
    const row = { field: find('precipitation'), times: Array.from({ length: 61 }, (_, i) => t(i + 1)) };
    const request = (end: number, convert: boolean) =>
      geoRequest('GDPS', box, [row], t(0), t(2), t(end), convert);
    expect(request(60, true).plan?.reason).toBeUndefined();
    expect(request(61, false).plan?.reason).toBeUndefined();
    expect(request(61, true).plan?.reason).toContain('60 GeoMet');
    expect(request(61, true).code).toContain('gdps.nc');
  });

  it('keeps HRDPA in absolute time, with separate six-hour and overlapping daily products', () => {
    const info = [interval(0, 42, 6), interval(6, 30, 24), interval(12, 36, 24)]
      .map(valid => availability('HRDPA', valid));
    const rows = schedule(geoFields('HRDPA').slice(0, 3), info, null);
    expect(commonRuns(info)).toEqual([]);
    const { start, end } = rangeOptions(rows, null, true);
    expect([start, end]).toEqual([t(24), t(42)]);
    const result = geoRequest('HRDPA', box, rows, null, start, end, true);
    expect(result.count).toBe(6);
    expect(JSON.parse(result.plan!.body)).toMatchObject({ run: null, convert: false, source: 'HRDPA' });
    expect(result.code).not.toContain('DIM_REFERENCE_TIME');
  });
});
