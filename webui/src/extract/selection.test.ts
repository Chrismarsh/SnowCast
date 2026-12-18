import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Asset, Catalogue } from '../lib/types';
import { hrdpsVariables } from './hrdps';
import { buildRequest, defaultRegion, period, readCatalogues, type Selection } from './selection';

const bounds = [-125, 48, -110, 60];
const dates = { min: '2026-11-08', max: '2026-11-10' };
const request = { bounds: [-117, 50, -115, 52], start: dates.min, end: dates.max, ids: ['swe', 't'] };
const asset = (id: string, datetime: string): Asset => ({
  id, href: `cogs/${id}.tif`, datetime, bounds, projection: 'EPSG:4326',
  shape: [120, 150], transform: [.1, 0, -125, 0, -.1, 60], nodata: null, scale: 1, offset: 0,
});
const catalogue = (): Catalogue => ({
  version: 1, title: 'West', domain: { id: 'west', name: 'West' }, sample_data: true,
  generated_at: '2026-11-11T02:00:00Z', latest_time: '2026-11-10T23:00:00Z', window_days: 10, bounds,
  variables: [
    { id: 'swe', label: 'SWE', title: 'Snow water equivalent', unit: 'mm', range: [0, 400], palette: 'snow',
      assets: [asset('early', '2026-11-08T23:00:00Z'), asset('late', '2026-11-10T23:00:00Z')] },
    { id: 't', label: 'Temperature', title: 'Air temperature', unit: '°C', range: [-25, 10], palette: 'temperature',
      assets: [asset('temp', '2026-11-11T01:00:00+02:00')] },
  ],
});
const select = (overrides: Partial<Selection>) => buildRequest({ ...request, ...overrides }, dates, catalogue());
afterEach(() => vi.unstubAllGlobals());

describe('SnowCast data selection', () => {
  it('reads only the aliased JSON and puts public URLs in the script, preserving external assets', async () => {
    const site = new URL('https://data.example.org/snowcast/site.json');
    const data = catalogue();
    const external = 'https://archive.example.org/early.tif';
    data.variables[0].assets[0].href = external;
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({
      version: 1, title: 'SnowCast', domains: [{ ...data.domain, catalogue: 'data/west/catalog.json' }],
    })).mockResolvedValueOnce(Response.json(data));
    vi.stubGlobal('fetch', fetch);
    const { projects } = await readCatalogues(site, 'https://snowcast.ca/v3/', new AbortController().signal);
    expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([site.href, 'https://data.example.org/snowcast/data/west/catalog.json']);
    const { code, plan } = buildRequest(request, dates, projects[0].catalogue);
    expect(JSON.parse(plan!.body)).toEqual({
      source: 'snowcast', project: 'west', bounds: request.bounds,
      fields: [{ id: 'swe', assets: ['early', 'late'] }, { id: 't', assets: ['temp'] }],
    });
    // 'late' and 'temp' use different offsets for the same valid instant.
    expect(plan!.bytes).toEqual(20 * 20 * 2 * 2 * 4);
    expect(code).toContain(external);
    expect(code).toContain('https://snowcast.ca/v3/data/west/cogs/late.tif');
    expect(code).not.toContain('data.example.org');
  });

  it('counts published files across inclusive UTC days and reports gaps for each variable', () => {
    expect(period(catalogue())).toEqual(dates);
    const { count, notes } = select({});
    expect(count).toBe(3);
    expect(notes?.join(' ')).toMatch(/Snow water equivalent.*2\/3.*Air temperature.*1\/3/);
    const last = select({ start: dates.max });
    expect(last.count).toBe(2);
    expect(last.code).not.toContain('early.tif');
    expect(last.notes).toEqual([]);
  });

  it('does not silently drop a selected variable with no files', () => {
    expect(select({ end: dates.min }).error).toMatch(/air temperature/i);
    expect(select({ ids: ['swe'], end: dates.min }).count).toBe(1);
  });

  it('rejects incompatible grids before generating either script', () => {
    const data = catalogue();
    data.variables[1].assets[0].transform[2] += .05;
    expect(buildRequest(request, dates, data).error).toMatch(/grid/i);
  });

  it.each([
    { start: '2026-11-10', end: '2026-11-09' }, { end: '2026-11-11' }, { start: '' }, { ids: [] }, { ids: ['unknown'] },
    { bounds: [-115, 50, -117, 52] }, { bounds: [-115, 50, NaN, 51] }, { bounds: [-110, 51, -109, 52] },
  ])('withholds code for invalid or empty requests %o', overrides => {
    const result = select(overrides);
    expect(result.error).toBeTruthy();
    expect(result.code).toBeUndefined();
    expect(result.rCode).toBeUndefined();
  });

  it('distinguishes the complete grid from a region crossing its edge', () => {
    const oneDay = { start: dates.max };
    expect(select({ ...oneDay, bounds }).notes).toEqual([]);
    expect(select({ ...oneDay, bounds: [-112, 50, -109, 52] }).notes?.join(' ')).toMatch(/inside/i);
    expect(select({ ...oneDay, bounds: defaultRegion(bounds) }).notes).toEqual([]);
    expect(select({ ...oneDay, bounds: [-111.11, 50.52, -109, 52] }).plan?.bytes).toBe(12 * 15 * 2 * 4);
  });

  it('keeps both scripts available for a sparse grid beyond the server budget', () => {
    const data = catalogue();
    data.variables[0].assets.pop();
    for (const v of data.variables) {
      v.assets[0].transform = [.01, 0, -125, 0, -.01, 60];
      v.assets[0].shape = [1200, 1500];
    }
    const { code, rCode, plan } = buildRequest({ ...request, bounds }, dates, data);
    expect(rCode).toContain('snowcast.nc');
    expect(code).toContain('snowcast.nc');
    expect(plan?.bytes).toBe(1200 * 1500 * 2 * 2 * 4);
    expect(plan?.reason).toContain('25 MiB');
  });

  it('checks coverage against the selected grid even if the overall project is wider', () => {
    const data = catalogue();
    data.bounds = [-125, 48, -100, 60];
    const result = buildRequest({ ...request, ids: ['swe'], bounds: [-104, 50, -103, 52] }, dates, data);
    expect(result.error).toMatch(/outside/i);
  });
});

it('withholds both scripts for a stale variable from another source', () => {
  expect(buildRequest(request, dates)).toEqual({ error: expect.stringContaining('HRDPS archive') });
});

it('uses the curved continental HRDPS grid and counts hourly fields by UTC day', () => {
  const hourly = { ...request, ids: hrdpsVariables.slice(0, 2).map(v => v.id) };
  expect(buildRequest(hourly, dates).count).toBe(3 * 24 * 2);
  expect(buildRequest(hourly, dates).plan).toBeUndefined();
  // Inside the geographic bounding rectangle, well outside the rotated grid.
  expect(buildRequest({ ...hourly, bounds: [-150, 29, -149, 30] }, dates).error).toMatch(/outside/i);
});
