import { describe, expect, it } from 'vitest';
import { gzipSync } from 'node:zlib';
import Feature from 'ol/Feature';
import { parseSki, readSkiResponse, runColour, skiDescription } from './ski';

const bundle = { type: 'FeatureCollection', features: [], snowcast: { version: 1, enabled: true,
  updated_at: '2026-12-11T00:00:00Z', source_updated_at: '2026-12-10T00:00:00Z' } };

describe('ski data and regional styling', () => {
  it('reads gzip snapshots and already HTTP-decoded responses', async () => {
    const body = JSON.stringify(bundle);
    expect(await readSkiResponse(new Response(body))).toEqual(bundle);
    expect(await readSkiResponse(new Response(new Uint8Array(gzipSync(body))))).toEqual(bundle);
  });
  it('distinguishes an empty region from disabled or malformed data', () => {
    expect(parseSki(bundle).count).toBe(0);
    expect(() => parseSki({ ...bundle, snowcast: { ...bundle.snowcast, enabled: false } })).toThrow('not enabled');
    expect(() => parseSki({ type: 'FeatureCollection', features: [] })).toThrow('Invalid');
    expect(() => parseSki({ ...bundle, features: [{}] })).toThrow('feature');
  });
  it('follows North American, European and Japanese difficulty conventions', () => {
    expect(runColour('intermediate', 'north_america')).toBe('#2068cd');
    expect(runColour('intermediate', 'europe')).toBe('#c52c37');
    expect(runColour('intermediate', 'japan')).toBe('#c52c37');
    expect(runColour('easy', 'europe')).toBe('#2068cd');
    expect(runColour('easy', 'north_america')).toBe('#16883a');
    expect(runColour('expert', 'north_america')).toBe('#202126');
    expect(runColour('extreme', 'north_america')).toBe('#e47715');
    expect(runColour('', '')).toBe('#6a7380');
  });
  it('keeps feature labels as text with useful unnamed fallbacks', () => {
    expect(skiDescription(new Feature({ kind: 'lift', liftType: 'chair_lift' }))).toBe('Ski lift · chair lift');
    expect(skiDescription(new Feature({ kind: 'run', name: '<script>', difficulty: 'easy' }))).toBe('<script> · easy');
  });
});
